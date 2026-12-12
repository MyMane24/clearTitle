"""The run manager: drives one verification run from start to report.

A run loads (or starts) the Case File, lets the Lead work through
``agent.iter()``, records every step in the live feed, saves the Case File
after every step, and writes a new report version once the closure gate
passes. A crashed or budget-limited run leaves a saved Case File, so the next
run continues from it instead of starting over. The runner contains no legal
knowledge: that lives in prompts and skills.
"""

from __future__ import annotations

import re
import uuid
from dataclasses import dataclass
from datetime import date

from pydantic_ai import UsageLimits
from pydantic_ai.exceptions import ModelHTTPError, UsageLimitExceeded
from pydantic_ai.usage import RunUsage

from backend.config import (
    CLEARTITLE_AGENT_PROVIDER,
    VERIFY_EXAMINER_MODEL,
    VERIFY_LEAD_CALL_BUDGET,
    VERIFY_LEAD_MODEL,
    VERIFY_REPORT_MODEL,
    VERIFY_RUN_COST_LIMIT_USD,
)
from backend.integrations.llm.agent_llm import AgentLLMError
from backend.logger import get_logger
from backend.services.agent_model_settings import AgentModelSelection, model_override
from backend.services.verification import case_file as cf
from backend.services.verification.agents import (
    chain_check_agent,
    property_today_agent,
    transfer_agent,
)
from backend.services.verification.context import (
    render_case_file,
    render_chain_check_prompt,
    render_property_today_prompt,
    render_transfer_prompt,
)
from backend.services.verification.cost import CostLimitError, estimate_cost
from backend.services.verification.deps import TextCache, VerifyDeps
from backend.services.verification.events import record_node
from backend.services.verification.examiner import pre_examine_documents
from backend.services.verification.gates import closure_problems, unexamined_documents
from backend.services.verification.report import basis, write_report
from backend.services.verification.store import Store

logger = get_logger(__name__)

DONE, INCOMPLETE, ERROR = "done", "incomplete", "error"


def check_cost(
    lead_usage: RunUsage, sub_usage: RunUsage, selection: AgentModelSelection | None = None
) -> None:
    """Stop the run once its estimated cost passes ``VERIFY_RUN_COST_LIMIT_USD``.

    Raises:
        CostLimitError: The Lead and examiner calls so far cost more than the cap.
    """
    if selection:
        lead = estimate_cost(lead_usage, selection.model, selection.provider)
        sub = estimate_cost(sub_usage, selection.model, selection.provider)
    else:
        lead = estimate_cost(lead_usage, VERIFY_LEAD_MODEL)
        sub = estimate_cost(sub_usage, VERIFY_EXAMINER_MODEL)
    if lead is None or sub is None:
        return
    if lead + sub > VERIFY_RUN_COST_LIMIT_USD:
        raise CostLimitError(
            f"the run's estimated cost ${lead + sub:.3f} passed the ${VERIFY_RUN_COST_LIMIT_USD:.2f} cap"
        )


@dataclass
class Models:
    """The model for each role. Tests pass FunctionModels here."""

    lead: object
    examiner: object
    report: object
    selection: AgentModelSelection | None = None


def default_models() -> Models:
    from backend.integrations.llm.agent_models import build_agent_model

    selection = model_override()
    provider = selection.provider if selection else CLEARTITLE_AGENT_PROVIDER or "openai"
    return Models(
        lead=build_agent_model(selection.model if selection else VERIFY_LEAD_MODEL, provider=provider),
        examiner=build_agent_model(selection.model if selection else VERIFY_EXAMINER_MODEL, provider=provider),
        report=build_agent_model(selection.model if selection else VERIFY_REPORT_MODEL, provider=provider),
        selection=selection,
    )


def prepare_case_file(
    store: Store, case_id: str, *, fresh: bool = False
) -> tuple[cf.CaseFile, int, list[str]] | None:
    """Load the Case File (fresh if the title chain changed) and add new documents.

    A ``fresh`` run discards the saved Case File, so every document is examined
    again. Returns ``(case, version, notes)``, or None when there is no title
    chain to verify.
    """
    phase_a = store.phase_a(case_id)
    if not phase_a or not phase_a.get("title_chain"):
        return None
    documents = store.documents(case_id)
    loaded = store.load_case_file(case_id)
    if loaded and not fresh and loaded[0].phase_a_hash == phase_a.get("phase_a_hash"):
        case, version = loaded
    else:
        case = cf.from_phase_a(case_id, phase_a, documents)
        version = loaded[1] if loaded else 0
        if loaded:
            case.report_basis = loaded[0].report_basis
        if loaded and not fresh:
            _carry_over_examinations(store, loaded[0], case)
    return case, version, sync_documents(case, documents)


def _carry_over_examinations(store: Store, old: cf.CaseFile, new: cf.CaseFile) -> None:
    """Keep examiner reports from a reset Case File when the document text is unchanged."""
    for doc_id, entry in new.documents.items():
        previous = old.documents.get(doc_id)
        if not (previous and previous.examined and previous.report and previous.text_hash):
            continue
        if cf.text_hash(store.text(new.case_id, doc_id)) == previous.text_hash:
            entry.examined, entry.report = True, previous.report
            entry.text_hash = previous.text_hash


def sync_documents(case: cf.CaseFile, documents: list[dict]) -> list[str]:
    """Add newly processed documents and reopen requests whose upload failed.

    Returns notes describing what changed.
    """
    notes = []
    for entry in case.documents.values():
        if entry.examination_error:  # retry documents an earlier run could not examine
            entry.examination_error = None
    structured = {doc["doc_id"]: doc for doc in documents if doc.get("status") == "structured"}
    for doc_id, doc in structured.items():
        if doc_id not in case.documents:
            case.documents[doc_id] = cf.document_entry(doc)
            notes.append(f"New document {doc_id} ({doc.get('document_type')}).")
    for item in case.requests:
        if item.status == "received" and item.doc_id not in structured:
            notes.append(f"The document uploaded for {item.id} could not be processed.")
            item.status, item.doc_id = "open", None
    return notes


def _transfer_label(transfer: cf.Transfer) -> str:
    """Short buyer-facing label for a transfer in the live step feed."""
    tx = transfer.transaction
    kind = (tx.transaction_type or "Transfer").strip()
    date_text = (tx.executed_date or tx.registration_date or "").strip()
    year_match = re.search(r"\b(?:19|20)\d{2}\b", date_text)
    prefix = f"{year_match.group(0)} {kind}" if year_match else kind
    sellers = ", ".join(tx.transferors[:2])
    buyers = ", ".join(tx.transferees[:2])
    if sellers and buyers:
        return f"{prefix} ({sellers} to {buyers})"
    return prefix


def task_prompt(
    case: cf.CaseFile, deps: VerifyDeps, kind: str, notes: list[str], fresh: bool = False
) -> str:
    arrived = [item for item in case.requests if item.status == "received"]
    if fresh:
        lines = [
            "Verify the title chain of this case from the beginning. Case documents have been "
            "examined into the Case File below; open any document's full numbered report with "
            "examine_document, load relevant specialist playbooks with load_playbook as each "
            "transfer requires, and verify transfers oldest first."
        ]
    elif kind == "incremental" and arrived:
        lines = [
            "The buyer uploaded documents for these requests. Open each new document's report, "
            "then record again every transfer (or part of the property today) the request is for: "
            "mark the document found if it proves what was needed, or keep it missing if it "
            "does not. Then close. Do not re-examine unchanged documents.",
            *(
                f"- {item.id}: {item.document} -> document {item.doc_id} "
                f"(for {', '.join(item.needed_for)})"
                for item in arrived
            ),
        ]
    else:
        lines = [
            "Verify the title chain of this case. Continue from the Case File below: "
            "documents already examined keep their saved reports."
        ]
    if notes:
        lines += ["", "Changes since the last run:", *(f"- {note}" for note in notes)]
    return "\n".join(
        [f"Today's date: {date.today().isoformat()}.", "", *lines, "", render_case_file(case, deps.gate_context, lean=False)]
    )


async def run(
    case_id: str, *, store: Store, models: Models | None = None, kind: str = "full", fresh: bool = False
) -> dict:
    """Run verification for a case and return ``{status, run_id, ...}``.

    ``fresh`` starts from an empty Case File, so every document is examined again.
    """
    prepared = prepare_case_file(store, case_id, fresh=fresh)
    if prepared is None:
        return {"case_id": case_id, "status": ERROR, "reason": "build the title chain first"}
    case, version, notes = prepared
    run_id = str(uuid.uuid4())
    store.create_run(run_id, case_id, kind)
    emit = store.sink(case_id, run_id)
    deps = VerifyDeps(
        case=case,
        text_of=TextCache(lambda doc_id: store.text(case_id, doc_id)),
        emit=emit,
    )
    version = store.save_case_file(case, version)
    lead_usage = RunUsage()
    status, error, result = ERROR, None, {}
    emit("run", f"Verification started ({'fresh' if fresh else kind})", run_id)
    try:
        if models is None:
            models = default_models()
        deps.examiner_model = models.examiner

        def _save_progress() -> None:
            nonlocal version
            version = store.save_case_file(case, version)

        async def _run_stage(agent, prompt: str, *, max_calls: int | None = None) -> str:
            remaining = VERIFY_LEAD_CALL_BUDGET - lead_usage.requests
            if remaining <= 0:
                raise UsageLimitExceeded(f"The next request would exceed the request_limit of {VERIFY_LEAD_CALL_BUDGET}")
            limit = min(remaining, max_calls) if max_calls is not None else remaining
            async with agent.iter(
                prompt,
                deps=deps,
                model=models.lead,
                usage_limits=UsageLimits(request_limit=limit),
            ) as stage_run:
                async for node in stage_run:
                    record_node(node, emit)
                    _save_progress()
                    combined = RunUsage()
                    combined.incr(lead_usage)
                    combined.incr(stage_run.usage)
                    check_cost(combined, deps.sub_usage, models.selection)
                lead_usage.incr(stage_run.usage)
                return stage_run.result.output.summary

        # Stage 1 (once): parallel pre-examination of any unread documents.
        pending_docs = unexamined_documents(case)
        if models.examiner is not None and pending_docs:
            emit("run", f"Examining {len(pending_docs)} document(s) in parallel", run_id)
            await pre_examine_documents(deps, on_document_done=_save_progress)
            check_cost(lead_usage, deps.sub_usage, models.selection)

        arrived = [item for item in case.requests if item.status == "received"]
        is_incremental = kind == "incremental" and bool(arrived)
        closing = ""

        # Stage 2 (once, full runs only): reconcile the 30-year chain structure.
        if not is_incremental and not any(t.recorded for t in case.window()):
            emit("run", "Checking 30-year title chain structure", run_id)
            closing = await _run_stage(
                chain_check_agent,
                render_chain_check_prompt(case, deps.gate_context),
                max_calls=8,
            )

        # Stage 3 (loops ONLY over transfers to verify, fresh desk per transfer).
        if is_incremental:
            needed_ids = {ref for item in arrived for ref in item.needed_for}
            targets = [t for t in case.window() if t.id in needed_ids or not t.recorded]
            total_targets = len(targets)
            for idx, target in enumerate(targets, 1):
                emit(
                    "transfer",
                    f"Verifying transfer {idx} of {total_targets}: {_transfer_label(target)}",
                    target.id,
                )
                deps.current_transfer_id = target.id
                try:
                    closing = await _run_stage(
                        transfer_agent,
                        render_transfer_prompt(case, target, deps.gate_context, notes=notes),
                        max_calls=12,
                    )
                finally:
                    deps.current_transfer_id = None
        else:
            max_passes = max(20, len(case.transfers) * 3)
            for _ in range(max_passes):
                window = case.window()
                next_transfer = next((t for t in window if not t.recorded), None)
                if next_transfer is None:
                    break
                done_count = sum(1 for t in window if t.recorded)
                emit(
                    "transfer",
                    f"Verifying transfer {done_count + 1} of {len(window)}: "
                    f"{_transfer_label(next_transfer)}",
                    next_transfer.id,
                )
                deps.current_transfer_id = next_transfer.id
                try:
                    closing = await _run_stage(
                        transfer_agent,
                        render_transfer_prompt(case, next_transfer, deps.gate_context, notes=notes),
                        max_calls=12,
                    )
                finally:
                    deps.current_transfer_id = None

        # Stage 4 (once): Property Today & Closure (or when incremental upload targets a section).
        section_arrived = any(
            ref in cf.SECTIONS for item in arrived for ref in item.needed_for
        )
        if section_arrived or closure_problems(deps.gate_context):
            emit("run", "Checking property today and closing case file", run_id)
            closing = await _run_stage(
                property_today_agent,
                render_property_today_prompt(case, deps.gate_context, notes=notes),
                max_calls=20,
            )

        emit("run", "All checks closed. Writing the due diligence report.", run_id)
        previous = store.latest_report(case_id)
        report = await write_report(
            case,
            models.report,
            version=(previous.version + 1) if previous else 1,
            previous_basis=case.report_basis,
            usage=deps.sub_usage,
        )
        store.save_report(case_id, report)
        case.report_basis = basis(case, report.opinion)
        emit("report", f"Report v{report.version}: {report.opinion.replace('_', ' ')}", run_id)
        status, result = DONE, {"report_version": report.version, "summary": closing}
    except UsageLimitExceeded as exc:
        status, error = INCOMPLETE, f"model-call budget reached: {exc}"
        emit("run", "Stopped: the model-call budget was reached. Run again to continue.", run_id)
    except CostLimitError as exc:
        status, error = INCOMPLETE, str(exc)
        emit("run", f"Stopped: {exc}. Progress is saved; run again to continue.", run_id)
    except (ModelHTTPError, AgentLLMError) as exc:
        error = (
            f"{exc.model_name}: Error code: {exc.status_code}"
            if isinstance(exc, ModelHTTPError) else str(exc)
        )
        emit("run", "The model provider request failed. Progress is saved.", run_id)
    except Exception as exc:
        logger.exception("verification_failed case_id=%s run_id=%s", case_id, run_id)
        status, error = ERROR, f"{type(exc).__name__}: {exc}"
        emit("run", "Verification failed. Progress is saved; run again to continue.", run_id)
    finally:
        try:
            store.save_case_file(case, version)
        except Exception:
            logger.exception("case_file_save_failed case_id=%s", case_id)
        usage = {
            "lead_requests": lead_usage.requests,
            "sub_requests": deps.sub_usage.requests,
            "input_tokens": lead_usage.input_tokens + deps.sub_usage.input_tokens,
            "output_tokens": lead_usage.output_tokens + deps.sub_usage.output_tokens,
            "cache_read_tokens": lead_usage.cache_read_tokens + deps.sub_usage.cache_read_tokens,
        }
        store.finish_run(run_id, status, usage, error)
    return {"case_id": case_id, "run_id": run_id, "status": status, "error": error, **result}
