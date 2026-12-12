"""Context engineering for the Lead Examiner.

Two jobs:

* ``render_case_file`` turns the Case File into a compact text snapshot. The
  Lead gets it from the ``view_case_file`` tool and in its first prompt. It is
  delivered as tool output, never as instructions, because it contains text
  taken from documents.
* ``compact_history`` is a history processor. History stays append-only, so the
  provider's prompt cache keeps re-sent context cheap, until it grows past
  ``VERIFY_COMPACT_AT_CHARS``. Then every older tool result and long tool-call
  argument is replaced at once by a one-line reference, and history is
  append-only again. Nothing is lost: what the agent established is in the Case
  File.
"""

from __future__ import annotations

from dataclasses import replace
from datetime import date

from pydantic_ai import RunContext
from pydantic_ai.messages import (
    ModelMessage,
    ModelRequest,
    ModelResponse,
    ToolCallPart,
    ToolReturnPart,
)

from backend.config import VERIFY_COMPACT_AT_CHARS
from backend.services.verification.case_file import (
    SECTIONS,
    CaseFile,
    DocumentEntry,
    Transfer,
    section_ok,
    transfer_result,
)
from backend.services.verification.gates import (
    GateContext,
    closure_problems,
    is_deed_type,
    unused_unexpected,
)

CLEARED = (
    "[Older result cleared to save context. What you recorded is in view_case_file; a saved "
    "examiner report reopens at no cost with examine_document.]"
)


def render_case_file(case: CaseFile, ctx: GateContext | None = None, lean: bool = False) -> str:
    """A compact, readable snapshot of the Case File for the model.

    ``lean`` leaves out each document's recitals and unexpected findings. The first
    prompt uses it: that prompt is never compacted, so it is re-sent on every call.
    """
    start = case.window_start()
    lines = [f"CASE FILE (case {case.case_id})"]
    earlier = case.transfers[:start]
    if earlier:
        lines += [
            "",
            "EARLIER HISTORY (before the 30-year root — background only, DO NOT call record_transfer)",
        ]
        for transfer in earlier:
            transaction = transfer.transaction
            date = transaction.executed_date or transaction.registration_date or "undated"
            lines.append(
                f"- {transfer.id} | {transaction.transaction_type} | {date} | "
                f"{transaction.transaction_number or 'no number'} | "
                f"{', '.join(transaction.transferors) or '?'} -> {', '.join(transaction.transferees)} | "
                f"sources: {', '.join(ref.doc_id for ref in transaction.source_refs)} | "
                "before the root: not verified"
            )
    window = case.transfers[start:]
    lines += [
        "",
        f"TRANSFERS TO VERIFY ({len(window)}, oldest first — start from [ROOT])",
    ]
    for offset, transfer in enumerate(window):
        transaction = transfer.transaction
        date = transaction.executed_date or transaction.registration_date or "undated"
        state = transfer_result(transfer) or "NOT VERIFIED" if transfer.recorded else "NOT VERIFIED"
        tags = " [added during verification]" if transfer.origin == "verification" else ""
        tags += " [ROOT]" if offset == 0 else ""
        lines.append(
            f"- {transfer.id}{tags} | {transaction.transaction_type} | {date} | "
            f"{transaction.transaction_number or 'no number'} | "
            f"{', '.join(transaction.transferors) or '?'} -> {', '.join(transaction.transferees)} | "
            f"sources: {', '.join(ref.doc_id for ref in transaction.source_refs)} | {state}"
        )
        if transfer.connects and not transfer.connects.ok:
            lines.append(f"    BREAK: {transfer.connects.note}")
        lines += [
            f"    missing: {doc.name} ({doc.request_id})"
            for doc in transfer.documents
            if doc.status == "missing"
        ]
        lines += [f"    concern [{c.severity}]: {c.text}"[:200] for c in transfer.concerns]
        lines += [
            f"    legal basis for concern {index}: {', '.join(concern.authority_ids)}"
            for index, concern in enumerate(transfer.concerns, start=1)
            if concern.authority_ids
        ]
    lines += ["", "PROPERTY TODAY"]
    for name in SECTIONS:
        section = case.section(name)
        if section is None:
            lines.append(f"- {name}: NOT RECORDED")
            continue
        lines.append(f"- {name}: {'in order' if section_ok(section) else 'see concerns'}")
        lines += [f"    concern [{c.severity}]: {c.text}"[:200] for c in section.concerns]
        lines += [
            f"    legal basis for concern {index}: {', '.join(concern.authority_ids)}"
            for index, concern in enumerate(section.concerns, start=1)
            if concern.authority_ids
        ]
    unused = {(doc_id, number) for doc_id, number, _ in unused_unexpected(case)}
    lines += [
        "",
        "DOCUMENTS (full numbered examiner facts for every examined document; cite by fact "
        "number, e.g. F3; FOLLOW UP marks unexpected findings not yet cited or set aside)",
    ]
    for entry in case.documents.values():
        state = "examined" if entry.examined else "NOT EXAMINED"
        if entry.examination_error:
            state = f"NOT EXAMINABLE ({entry.examination_error})"
        lines.append(
            f"- {entry.doc_id} | {entry.document_type} | {entry.filename} | {state} | "
            f"{(entry.report.summary if entry.report else entry.summary) or ''}"
        )
        if entry.report and not lean:
            report = entry.report
            for label, items in (
                ("instrument", report.instrument),
                ("party", report.parties),
                ("schedule", report.schedule),
                ("consideration", report.consideration),
                ("recital", report.recitals),
                ("encumbrance", report.encumbrances),
                ("restriction", report.restrictions),
                ("answer", report.answers),
            ):
                for fact in items:
                    ref = f"F{report.number_of(fact)} p.{fact.page}"
                    if hasattr(fact, "capacity"):
                        detail = f"{fact.name} ({fact.role}, {fact.capacity}"
                        detail += f", for {fact.represented_by})" if fact.represented_by else ")"
                    else:
                        detail = fact.text
                    lines.append(f"    {label} {ref}: {detail}")
            for fact in report.unexpected:
                number = f"F{report.number_of(fact)}"
                mark = " FOLLOW UP" if (entry.doc_id, number) in unused else ""
                lines.append(f"    unexpected{mark} {number} p.{fact.page}: {fact.text}")
    lines += _section(
        "REQUESTS TO THE BUYER (filed by the application from missing documents)",
        [
            f"{item.id} [{item.status}] {item.document} (for {', '.join(item.needed_for) or '-'})"
            + (f" -> arrived as {item.doc_id}" if item.status == "received" else "")
            for item in case.requests
        ],
    )
    if ctx is not None:
        remaining = closure_problems(ctx)
        lines += _section("STILL TO DO BEFORE CLOSING", remaining or ["Nothing: you may close."])
    return "\n".join(lines)


def _render_document_header(entry: DocumentEntry) -> str:
    state = "examined" if entry.examined else "NOT EXAMINED"
    if entry.examination_error:
        state = f"NOT EXAMINABLE ({entry.examination_error})"
    summary = (entry.report.summary if entry.report else entry.summary) or ""
    return f"- {entry.doc_id} | {entry.document_type} | {entry.filename} | {state} | {summary}"


def _render_document_facts(
    entry: DocumentEntry, unused: set[tuple[str, str]], *, recitals_only: bool = False
) -> list[str]:
    if not entry.report:
        return []
    report = entry.report
    lines: list[str] = []
    sections = (
        (("recital", report.recitals),)
        if recitals_only
        else (
            ("instrument", report.instrument),
            ("party", report.parties),
            ("schedule", report.schedule),
            ("consideration", report.consideration),
            ("recital", report.recitals),
            ("encumbrance", report.encumbrances),
            ("restriction", report.restrictions),
            ("answer", report.answers),
        )
    )
    for label, items in sections:
        for fact in items:
            ref = f"F{report.number_of(fact)} p.{fact.page}"
            if hasattr(fact, "capacity"):
                detail = f"{fact.name} ({fact.role}, {fact.capacity}"
                detail += f", for {fact.represented_by})" if fact.represented_by else ")"
            else:
                detail = fact.text
            lines.append(f"    {label} {ref}: {detail}")
    for fact in report.unexpected:
        number = f"F{report.number_of(fact)}"
        mark = " FOLLOW UP" if (entry.doc_id, number) in unused else ""
        lines.append(f"    unexpected{mark} {number} p.{fact.page}: {fact.text}")
    return lines


def _format_transfer_line(transfer: Transfer, *, is_root: bool = False, before_root: bool = False) -> str:
    transaction = transfer.transaction
    dated = transaction.executed_date or transaction.registration_date or "undated"
    if before_root:
        state = "before the root: not verified"
    elif transfer.recorded:
        state = transfer_result(transfer) or "NOT VERIFIED"
    else:
        state = "NOT VERIFIED"
    tags = " [added during verification]" if transfer.origin == "verification" else ""
    tags += " [ROOT]" if is_root else ""
    return (
        f"- {transfer.id}{tags} | {transaction.transaction_type} | {dated} | "
        f"{transaction.transaction_number or 'no number'} | "
        f"{', '.join(transaction.transferors) or '?'} -> {', '.join(transaction.transferees)} | "
        f"sources: {', '.join(ref.doc_id for ref in transaction.source_refs)} | {state}"
    )


def render_chain_check_prompt(case: CaseFile, ctx: GateContext | None = None) -> str:
    """Stage 2 prompt: reconcile the 30-year title chain using summaries and recitals only."""
    unused = {(doc_id, number) for doc_id, number, _ in unused_unexpected(case)}
    start = case.window_start()
    lines = [
        f"Today's date: {date.today().isoformat()}.",
        "",
        "STAGE 2 — CHAIN CHECK (run once before verifying transfers).",
        "Review the title chain against every examined document's summary and recitals.",
        "Insert any supported missing transfer within the 30-year window (an uploaded earlier "
        "acquisition deed, documented succession, or recited partition) using insert_transfer, "
        "and remove any duplicate or foreign transfer using remove_transfer.",
        "Do NOT verify transfers yet. When the chain order is complete and accurate, close.",
        "",
        f"CASE FILE (case {case.case_id})",
    ]
    if case.transfers[:start]:
        lines += ["", "EARLIER HISTORY (before 30-year root — background only)"]
        lines += [_format_transfer_line(t, before_root=True) for t in case.transfers[:start]]
    window = case.transfers[start:]
    lines += ["", f"TRANSFERS TO VERIFY ({len(window)}, oldest first)"]
    lines += [_format_transfer_line(t, is_root=(idx == 0)) for idx, t in enumerate(window)]
    lines += ["", "DOCUMENTS (summaries, recitals and unexpected findings)"]
    for entry in case.documents.values():
        lines.append(_render_document_header(entry))
        lines += _render_document_facts(entry, unused, recitals_only=True)
    return "\n".join(lines)


def render_transfer_prompt(
    case: CaseFile,
    transfer: Transfer,
    ctx: GateContext | None = None,
    *,
    notes: list[str] | None = None,
) -> str:
    """Stage 3 prompt: isolated, fresh-desk verification of ONE transfer.

    Shows:
    - 3-line summary of the previous transfer (acquirers, property, status) without its deeds
    - FULL untruncated Fact Sheets for this transfer's source_refs (and arrived uploads for it)
    - 1-line index of remaining non-prior-deed documents so the LLM can open any additional
      supporting evidence required by transfer/property-type skills (examine_document / read_pages)
    """
    unused = {(doc_id, number) for doc_id, number, _ in unused_unexpected(case)}
    window = case.window()
    index = window.index(transfer)
    is_root = index == 0
    previous = window[index - 1] if index > 0 else None

    arrived_for_this = [
        item for item in case.requests if item.status == "received" and transfer.id in item.needed_for
    ]
    focus_doc_ids = {ref.doc_id for ref in transfer.transaction.source_refs if ref.doc_id in case.documents}
    focus_doc_ids |= {item.doc_id for item in arrived_for_this if item.doc_id and item.doc_id in case.documents}

    prior_deed_ids: set[str] = set()
    for earlier in window[:index]:
        for ref in earlier.transaction.source_refs:
            entry = case.documents.get(ref.doc_id)
            if entry is not None and is_deed_type(entry.document_type):
                prior_deed_ids.add(ref.doc_id)
    prior_deed_ids -= focus_doc_ids

    lines = [
        f"Today's date: {date.today().isoformat()}.",
        "",
        f"STAGE 3 — VERIFY THIS SINGLE TRANSFER: {transfer.id}"
        + (" [ROOT]" if is_root else ""),
        _format_transfer_line(transfer, is_root=is_root),
        "",
        "RULES FOR THIS STEP:",
        "- Focus ONLY on verifying THIS transfer on its own merits, then call record_transfer and close.",
        "- Determine the exact transfer type and property.type conveyed by THIS transfer "
        "(agricultural_land, converted_plot, layout_site, house, flat, commercial, other) and "
        "call load_playbook for every specialist skill triggered by this transfer or property type.",
        "- Do NOT limit yourself to the open source_refs below: check every proof legally required "
        "by the instructions and loaded playbooks. Open any other relevant uploaded document from "
        "the index below using examine_document (zero cost) or read_pages, and list any legally "
        "required proof that is NOT uploaded with status='missing'.",
        "- Put ONLY conveyance proofs for THIS transfer in record_transfer.documents (never layout "
        "sanctions, building permits, CC/OC, mortgages, or tax receipts — those belong in Stage 4).",
    ]
    if previous is not None:
        prev_result = transfer_result(previous) or "not recorded"
        prev_prop = (
            f"type={previous.property.type}, survey={previous.property.survey or 'not stated'}, "
            f"extent={previous.property.extent or 'not stated'}"
            if previous.property
            else "not recorded"
        )
        lines += [
            "",
            "PREVIOUS TRANSFER OUTCOME (already recorded — DO NOT re-verify or repeat its issues):",
            f"- {previous.id}: {previous.transaction.transaction_type} "
            f"({previous.transaction.executed_date or previous.transaction.registration_date or 'undated'}) | "
            f"acquirers: {', '.join(previous.transaction.transferees)} | status: {prev_result}",
            f"- Previous property: {prev_prop}",
            "- Do NOT re-read the previous transfer's deeds, do NOT re-check whether the previous "
            "acquirer validly acquired title, and do NOT repeat the previous transfer's defects or "
            "missing documents on THIS transfer. Only check whether THIS transfer's transferors "
            "match the previous acquirers (connects) and whether THIS transfer is legally proved.",
        ]
    if arrived_for_this:
        lines += [
            "",
            "NEWLY UPLOADED DOCUMENT(S) FOR THIS TRANSFER:",
            *(f"- {item.id}: {item.document} -> {item.doc_id}" for item in arrived_for_this),
        ]
    if notes:
        lines += ["", "NOTES:", *(f"- {note}" for note in notes)]

    lines += ["", "OPEN DOCUMENTS FOR THIS TRANSFER (full untruncated Fact Sheets; cite by F-number)"]
    if focus_doc_ids:
        for doc_id in case.documents:
            if doc_id not in focus_doc_ids:
                continue
            entry = case.documents[doc_id]
            lines.append(_render_document_header(entry))
            lines += _render_document_facts(entry, unused)
    else:
        lines.append("- None cited in source_refs; check the document index below or request missing proof.")

    other_ids = [doc_id for doc_id in case.documents if doc_id not in focus_doc_ids and doc_id not in prior_deed_ids]
    lines += [
        "",
        "OTHER CASE DOCUMENTS (1-line index — open with examine_document(doc_id) if needed for THIS transfer)",
    ]
    for doc_id in other_ids:
        lines.append(_render_document_header(case.documents[doc_id]))
    if prior_deed_ids:
        lines += [
            "",
            "EARLIER VERIFIED TRANSFERS' DEEDS (excluded — already verified; do not re-read): "
            + ", ".join(sorted(prior_deed_ids)),
        ]
    active_requests = [item for item in case.requests if item.status in ("open", "received")]
    if active_requests:
        lines += _section(
            "EXISTING ACTIVE REQUESTS (reuse request_id if asking for the same document)",
            [
                f"{item.id} [{item.status}] {item.document} (for {', '.join(item.needed_for) or '-'})"
                for item in active_requests
            ],
        )
    return "\n".join(lines)


def render_property_today_prompt(
    case: CaseFile, ctx: GateContext | None = None, *, notes: list[str] | None = None
) -> str:
    """Stage 4 prompt: verify property today (encumbrances, revenue, tax/approvals) and close."""
    unused = {(doc_id, number) for doc_id, number, _ in unused_unexpected(case)}
    window = case.window()
    lines = [
        f"Today's date: {date.today().isoformat()}.",
        "",
        "STAGE 4 — PROPERTY TODAY & CLOSURE (run once after all transfers are verified).",
        "Load encumbrances, revenue_records and land_use_approvals (plus disputes_and_access or "
        "waterbody_constraints if triggered) with load_playbook.",
        "Record encumbrances, revenue_records and tax_and_approvals with record_property_today, "
        "checking approvals matching the current property.type (e.g. layout sanction for "
        "layout_site; building permit, sanctioned plan and municipal CC/OC for house/flat).",
        "File each missing approval, release deed, updated EC, current property card/mutation, or "
        "tax receipt ONCE with no duplicate or overlapping requests.",
        "Cite or dismiss (set_aside) any remaining FOLLOW UP unexpected findings, then close.",
        "",
        "VERIFIED TITLE CHAIN SUMMARY (already recorded — do not re-verify transfers)",
    ]
    for idx, t in enumerate(window):
        prop = f" [{t.property.type}]" if t.property else ""
        lines.append(_format_transfer_line(t, is_root=(idx == 0)) + prop)
    lines += ["", "PROPERTY TODAY STATUS"]
    for name in SECTIONS:
        section = case.section(name)
        lines.append(
            f"- {name}: {'in order' if section_ok(section) else 'see concerns'}"
            if section is not None
            else f"- {name}: NOT RECORDED"
        )
    if notes:
        lines += ["", "NOTES:", *(f"- {note}" for note in notes)]
    arrived_section_docs = {
        item.doc_id
        for item in case.requests
        if item.status == "received"
        and item.doc_id
        and any(ref in SECTIONS for ref in item.needed_for)
    }
    lines += [
        "",
        "CURRENT-STATUS DOCUMENTS (full untruncated Fact Sheets: ECs, mortgages, release deeds, revenue, permits, tax)",
    ]
    for entry in case.documents.values():
        doc_upper = (entry.document_type or "").upper()
        is_encumbrance_deed = any(
            kw in doc_upper for kw in ("MORTGAGE", "RELEASE", "DISCHARGE", "RECONVEYANCE", "DEPOSIT_OF_TITLE")
        )
        if is_deed_type(entry.document_type) and not is_encumbrance_deed and entry.doc_id not in arrived_section_docs:
            continue
        lines.append(_render_document_header(entry))
        lines += _render_document_facts(entry, unused)
    deed_followups = [
        (doc_id, number, fact)
        for doc_id, number, fact in unused_unexpected(case)
        if is_deed_type(case.documents[doc_id].document_type)
    ]
    if deed_followups:
        lines += ["", "REMAINING UNEXPECTED FINDINGS FROM EARLIER DEEDS (cite or set_aside)"]
        for doc_id, number, fact in deed_followups:
            lines.append(f"- {doc_id} {number} p.{fact.page}: {fact.text}")
    lines += _section(
        "EXISTING REQUESTS TO THE BUYER",
        [
            f"{item.id} [{item.status}] {item.document} (for {', '.join(item.needed_for) or '-'})"
            + (f" -> arrived as {item.doc_id}" if item.status == "received" else "")
            for item in case.requests
        ],
    )
    if ctx is not None:
        remaining = closure_problems(ctx)
        lines += _section("STILL TO DO BEFORE CLOSING", remaining or ["Nothing: you may close."])
    return "\n".join(lines)


def _section(title: str, items: list[str]) -> list[str]:
    return ["", title, *(f"- {item}" for item in items or ["none"])]


CLEARED_ARGS = {"note": "arguments cleared to save context; the outcome is in the Case File"}
_LONG_ARGS = 300


def _history_size(messages: list[ModelMessage]) -> int:
    size = 0
    for message in messages:
        for part in message.parts:
            if isinstance(part, ToolReturnPart) and part.content != CLEARED:
                size += len(str(part.content))
            elif isinstance(part, ToolCallPart) and part.args != CLEARED_ARGS:
                size += len(str(part.args))
    return size


def compact_history(ctx: RunContext, messages: list[ModelMessage]) -> list[ModelMessage]:
    """Clear old tool results and long tool-call arguments, but only now and then.

    Below ``VERIFY_COMPACT_AT_CHARS`` the history is returned unchanged, so every
    call re-sends an identical prefix that the provider caches. Above it, all
    tool results except the newest batch (which the model has not read yet) and
    all long tool-call arguments before it are replaced in one go.
    """
    if _history_size(messages) <= VERIFY_COMPACT_AT_CHARS:
        return messages
    latest = max(
        (
            index
            for index, message in enumerate(messages)
            if isinstance(message, ModelRequest)
            and any(isinstance(part, ToolReturnPart) for part in message.parts)
        ),
        default=-1,
    )
    compacted: list[ModelMessage] = []
    for index, message in enumerate(messages):
        if index >= latest - 1:  # the newest call batch and its results stay intact
            compacted.append(message)
            continue
        if isinstance(message, ModelRequest):
            parts = [
                replace(part, content=CLEARED) if isinstance(part, ToolReturnPart) else part
                for part in message.parts
            ]
        elif isinstance(message, ModelResponse):
            parts = [
                replace(part, args=CLEARED_ARGS)
                if isinstance(part, ToolCallPart) and len(str(part.args)) > _LONG_ARGS
                else part
                for part in message.parts
            ]
        else:
            parts = message.parts
        compacted.append(replace(message, parts=parts))
    return compacted
