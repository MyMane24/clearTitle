"""Run a named fictional saved-OCR case, with provider calls only on explicit opt-in."""

# ruff: noqa: S101

import argparse
import asyncio
import json
from contextlib import ExitStack
from hashlib import sha256
from pathlib import Path
from unittest.mock import patch

from pydantic_ai import ModelResponse, ToolCallPart, models
from pydantic_ai.messages import UserPromptPart
from pydantic_ai.models.function import FunctionModel

from backend import config, observability
from backend.schemas.analysis import phase_a_hash
from backend.services import chain_builder, cleartitle_agent
from backend.services.verification import runner
from backend.services.verification.case_file import SECTIONS, transfer_result
from backend.services.verification.pages import split_pages
from backend.services.verification.report_pdf import render_pdf
from backend.services.verification.store import MemoryStore
from backend.tests.synthetic_title_cases import DEED, PARCEL, ROOT, SCENARIOS
from backend.tests.verification_fixtures import scripted_model, transaction

CASE = "SYNTHETIC"


def build_phase_a(documents, texts, model):
    """Patch the repository boundary and retain what the real builder saves."""
    saved = {}

    def save(*, case_id, result, chain_doc_ids):
        assert case_id == CASE
        saved.update(result, chain_doc_ids=chain_doc_ids, phase_a_hash=phase_a_hash(result))

    with ExitStack() as stack:
        for name, kwargs in {
            "get_agent_documents": {"return_value": documents},
            "set_agent_status": {},
            "get_agent_result": {"return_value": None},
            "get_document_raw_text": {"side_effect": lambda _case, doc: texts[doc]},
            "get_persisted_title_chain_entries": {"return_value": []},
            "save_phase_a_result": {"side_effect": save},
        }.items():
            stack.enter_context(patch.object(chain_builder.repo, name, **kwargs))
        stack.enter_context(patch.object(chain_builder, "build_agent_model", return_value=model))
        stack.enter_context(patch.object(cleartitle_agent, "PIPELINE_LOCK_ENABLED", False))
        outcome = cleartitle_agent.run_case_analysis(CASE)
    return outcome, saved


def chain_model(scenario, texts, documents):
    history = {"EC"}
    history.update(
        doc["doc_id"]
        for doc in documents
        if doc["document_type"] in {"ENCUMBRANCE_CERTIFICATE", "MUTATION"}
    )
    refs = [{"doc_id": "EC", "filename": "EC.pdf"}]
    sale = transaction(
        "912/2019", "01-08-2019", ["Meera Hegde"], ["Anika Rao"], ["EC"], "register_reported"
    )
    sale["survey_number"] = "901/4"
    sale["summary_points"] = [f"Conveyance of Site 14 at {PARCEL}."]
    events = (
        [{"type": "Conversion", "summary_points": ["Conversion is recorded."], "source_refs": refs}]
        if scenario.conversion
        else []
    )
    links = [
        {
            "chain_position": 1,
            "continues_previous": False,
            "documented_transaction": sale,
            "related_events": events,
        }
    ]
    if scenario.succession:
        succession = transaction(
            None, None, ["Leela Hegde"], ["Meera Hegde"], ["CHECK"], "register_reported"
        )
        succession.update(
            transaction_type="Succession",
            summary_points=["The 2014 mutation records succession to Site 14."],
        )
        links[0].update(chain_position=2, continues_previous=True)
        links.insert(
            0,
            {
                "chain_position": 1,
                "continues_previous": False,
                "documented_transaction": succession,
            },
        )
    if scenario.current_records:
        previous = transaction(
            "221/1994",
            "08-07-1994",
            ["Kavita Shenoy"],
            ["Meera Hegde"],
            ["EC"],
            "register_reported",
        )
        links[0].update(chain_position=2, continues_previous=True)
        links.insert(
            0,
            {
                "chain_position": 1,
                "continues_previous": False,
                "documented_transaction": previous,
            },
        )
    return scripted_model(
        [("read_document", {"doc_id": doc}) for doc in texts if doc in history],
        [
            (
                "result",
                {
                    "property_identity": {
                        "details": [{"label": "Survey", "value": PARCEL, "source_refs": refs}]
                    },
                    "title_chain": links,
                },
            )
        ],
    )


def examiner_model(texts):
    def respond(messages, info):
        brief = next(
            part.content
            for message in messages
            for part in message.parts
            if isinstance(part, UserPromptPart)
        )
        doc_id = brief.split("Document: ", 1)[1].split(" |", 1)[0]
        facts = [
            {"topic": "record", "text": quote, "quote": quote, "page": page}
            for page, quote in split_pages(texts[doc_id]).items()
        ]
        result = {"doc_id": doc_id, "summary": "Fictional document extract.", "instrument": facts}
        return ModelResponse(parts=[ToolCallPart(info.output_tools[0].name, result)])

    return FunctionModel(respond)


def mock_verification(scenario, docs, texts, *, incremental=False):
    proof = {"name": "Registered sale deed of 2019", "proves": "The conveyance of Site 14."}
    if "SALE" in texts:
        proof.update(status="found", citations=[{"doc_id": "SALE", "page": 1, "quote": DEED}])
    else:
        proof["status"] = "missing"
    outstanding = []
    if scenario.request and scenario.deed:
        outstanding.append(
            {
                "name": scenario.request,
                "proves": "The precise interest or scope affecting Site 14.",
                "status": "missing",
            }
        )
    concerns = (
        [
            {
                "severity": "medium",
                "text": scenario.finding,
                "citations": [{"doc_id": "CHECK", "page": 1, "quote": "F2"}],
            }
        ]
        if scenario.finding
        else []
    )
    if scenario.finding.startswith(("Two conveyances", "The certified authority")):
        concerns[0]["citations"].append({"doc_id": "SALE", "page": 1, "quote": DEED})
    examined = [doc["doc_id"] for doc in docs if texts[doc["doc_id"]]]
    transfer_actions = [
        (
            "record_transfer",
            {
                "transfer_id": "PA-TC-0001",
                "property": {"survey": "901/4", "extent": scenario.extent, "type": "layout_site"},
                "connects": {"ok": True},
                "summary": "The sale concerns Site 14."
                if scenario.deed
                else "The sale deed is missing.",
                "documents": [proof, *(outstanding if not scenario.section else [])],
                "concerns": concerns if not scenario.section else [],
            },
        ),
    ]
    if scenario.succession:
        sale = transfer_actions[0][1]
        sale.update(transfer_id="PA-TC-0002", connects={"ok": True})
        transfer_actions.insert(
            0,
            (
                "record_transfer",
                {
                    "transfer_id": "PA-TC-0001",
                    "property": sale["property"],
                    "connects": {"ok": True},
                    "summary": "Meera Hegde inherited Site 14 from Leela Hegde.",
                    "documents": [
                        {
                            "name": "Heirship certificate",
                            "proves": "Meera Hegde succeeded Leela Hegde.",
                            "status": "found",
                            "citations": [{"doc_id": "HEIRS", "page": 2, "quote": "F2"}],
                        }
                    ],
                },
            ),
        )
    if scenario.current_records:
        sale = transfer_actions[0][1]
        sale.update(transfer_id="PA-TC-0002", connects={"ok": True})
        if not incremental:
            transfer_actions.insert(
                0,
                (
                    "record_transfer",
                    {
                        "transfer_id": "PA-TC-0001",
                        "property": sale["property"],
                        "connects": {"ok": True},
                        "summary": "Meera Hegde acquired Site 14 by registered conveyance in 1994.",
                        "documents": [
                            {
                                "name": "Registered conveyance of 1994",
                                "proves": "Meera Hegde acquired Site 14.",
                                "status": "found",
                                "citations": [{"doc_id": "ROOT", "page": 1, "quote": ROOT}],
                            }
                        ],
                    },
                ),
            )
    today_actions = []
    if not incremental:
        current_records = {
            "encumbrances": [("EC", "Encumbrance certificate", "Registered search coverage.")],
            "revenue_records": [("KHATA", "Current khata", "Anika Rao is the recorded holder.")],
            "tax_and_approvals": [
                ("TAX", "Tax receipt", "Tax was paid for Site 14."),
                ("LAYOUT", "Layout approval", "Site 14 is in the approved layout."),
                ("NA", "Conversion order", "The parent parcel permits residential use."),
            ],
        }
        today_actions.extend(
            (
                "record_property_today",
                {
                    "section": section,
                    "note": "Reviewed against the supplied records.",
                    "documents": [
                        *(
                            {
                                "name": name,
                                "proves": proves,
                                "status": "found",
                                "citations": [{"doc_id": doc, "page": 2, "quote": "F2"}],
                            }
                            for doc, name, proves in current_records[section]
                            if scenario.current_records
                        ),
                        *(outstanding if scenario.section == section else []),
                    ],
                    "concerns": concerns if scenario.section == section else [],
                },
            )
            for section in SECTIONS
        )
    steps: list[list[tuple[str, dict]]] = []
    if not incremental:
        # Stage 2: chain structure check
        steps.append([("result", {"summary": "Chain structure checked."})])
    needs_authority = scenario.finding.startswith(
        ("The inquiry was pending", "The February 2019 forfeiture")
    )
    # Stage 3: isolated per-transfer verification
    for idx, action in enumerate(transfer_actions):
        if needs_authority and idx == len(transfer_actions) - 1:
            steps.append(
                [("lookup_authority", {"topic": "land_reforms", "event_date": "2020-07-13"})]
            )
        steps.append([action])
        steps.append([("result", {"summary": "Transfer recorded."})])
    # Stage 4: property today and closure
    if today_actions:
        steps.extend([action] for action in today_actions)
        steps.append([("result", {"summary": "Review complete."})])
    certificate = (
        "The title is clear."
        if scenario.opinion == "CLEAR"
        else "The title remains subject to the evidence and limitations recorded."
    )
    history = ["Meera Hegde conveyed the property to Anika Rao."]
    if scenario.succession:
        history.insert(0, "Meera Hegde inherited Site 14 from Leela Hegde.")
    elif scenario.current_records:
        history.insert(0, "Meera Hegde acquired Site 14 by registered conveyance in 1994.")
    report = {
        "opinion": scenario.opinion,
        "reasons": [scenario.finding or certificate],
        "title_holders": ["Anika Rao"],
        "property_description": f"Site 14, {PARCEL}, {scenario.extent}.",
        "documents": [
            {"doc_id": doc, "date": "", "nature": "Supplied property record"} for doc in examined
        ],
        "document_details": [
            {"doc_id": doc, "text": "The document concerns the property under review."}
            for doc in examined
        ],
        "history": history,
        "certificate": certificate,
    }
    return runner.Models(
        lead=scripted_model(*steps),
        examiner=examiner_model(texts),
        report=scripted_model([("result", report)]),
    )


def run_scenario(name, *, live=False):
    scenario = SCENARIOS[name]
    docs, texts = scenario.inputs()
    if scenario.conversion:
        texts["EC"] += "\nConversion of Hissa 2 is recorded."
    if live:
        from backend.integrations.llm.agent_models import build_agent_model

        phase_model = build_agent_model()
    else:
        phase_model = chain_model(scenario, texts, docs)
    with ExitStack() as stack:
        stack.enter_context(patch.object(models, "ALLOW_MODEL_REQUESTS", live))
        if not live:
            stack.enter_context(patch.object(config, "PROVIDER_KEYS_ENCRYPTION_KEY", ""))
            stack.enter_context(patch.object(config, "OBSERVABILITY_DASHBOARD_ENABLED", False))
        phase, chain = build_phase_a(docs, texts, phase_model)
        assert phase["status"] == ("paused" if scenario.paused else "done"), phase
        if scenario.paused:
            assert phase["missing_documents"][0]["document_type"] == "Encumbrance Certificate"
            assert not chain
            return phase, None
        store = MemoryStore(chain, docs, texts)
        agents = runner.default_models() if live else mock_verification(scenario, docs, texts)
        outcome = asyncio.run(runner.run(CASE, store=store, models=agents))
    return outcome, store


def check_scenario(name, outcome, store):
    expected = SCENARIOS[name]
    if expected.paused:
        assert store is None
        return
    assert outcome["status"] == "done", outcome
    case, _ = store.load_case_file(CASE)
    report = store.reports[-1]
    assert case.transfers[-1].transaction.transferees == ["Anika Rao"]
    assert "Anika Rao" in " ".join(report.title_holders)
    assert report.opinion == expected.opinion, report.model_dump()
    assert render_pdf(report).startswith(b"%PDF")
    if expected.request:
        requests = [item.document.casefold() for item in report.documents_required]
        if expected.request_terms:
            assert any(
                all(term in request for term in expected.request_terms) for request in requests
            ), f"Expected one request containing {expected.request_terms}; got {requests}."
        else:
            assert expected.request.casefold() in requests, (
                f"Expected {expected.request!r}; got {requests}."
            )
    if expected.finding:
        assert any("CHECK.pdf, p. 2" in item.evidence for item in report.evidence_findings)
    else:
        assert not report.evidence_findings, [item.finding for item in report.evidence_findings]
    if not expected.deed:
        assert transfer_result(case.transfers[-1]) == "documents_missing"
    if name == "unreadable":
        assert case.documents["CHECK"].examination_error
    if expected.conversion:
        links = store.phase_a(CASE)["title_chain"]
        assert len(links) == 1
        assert links[0]["related_events"][0]["type"].casefold() == "conversion"


def dashboard_result(name, live):
    from backend.services.agent_model_settings import agent_model_status, pin_model_override

    expected = SCENARIOS[name]
    events = []
    with ExitStack() as stack:
        if not live:
            stack.enter_context(patch.object(config, "PROVIDER_KEYS_ENCRYPTION_KEY", ""))
        stack.enter_context(pin_model_override())
        stack.enter_context(patch.object(observability, "_emit", events.append))
        selection = agent_model_status() if live else {"provider": "scripted", "model": "Fixture"}
        outcome, store = run_scenario(name, live=live)
    report = store.latest_report(CASE) if store else None
    usage = next(iter(store.runs.values())).get("usage", {}) if store and store.runs else {}
    model_calls = [
        event for event in events
        if event["operation"] == "model.request" and event["event"] == "end"
    ]
    try:
        check_scenario(name, outcome, store)
        passed = True
    except AssertionError:
        passed = False
    findings = report.evidence_findings if report else []
    flags = [item.finding for item in findings]
    backend = Path(__file__).resolve().parents[1]
    instructions = sorted([
        *backend.joinpath("prompts").glob("*.txt"), *backend.joinpath("skills").rglob("skill.md"),
    ])
    revision = sha256(b"\0".join(path.read_bytes() for path in instructions)).hexdigest()[:12]
    needles = {
        "grant-permission-wrong-hissa": ("hissa 2", "hissa 3"),
        "release-wrong-parcel": ("site 14",),
        "access-over-adjacent-site": ("site 14", "site 16"),
    }.get(name)
    # Live models must state the IDs, in addition to citing the correct page.
    if live and needles:
        passed = passed and any(
            all(term in item.finding.casefold() for term in needles)
            and "CHECK.pdf, p. 2" in item.evidence for item in findings
        )
    return {
        "scenario": name, "provider": selection["provider"], "model": selection["model"],
        "instruction_revision": revision,
        "passed": passed, "expected_opinion": "paused" if expected.paused else expected.opinion,
        "actual_opinion": report.opinion if report else outcome["status"],
        "expected_finding": expected.finding, "findings": flags,
        "citations": [citation for item in findings for citation in item.evidence],
        "expected_request": expected.request,
        "requests": [item.document for item in report.documents_required] if report else [],
        "usage": usage,
        "model_requests": len(model_calls),
        "retries": sum(bool(event.get("retry")) for event in model_calls),
        "input_tokens": sum(event.get("input_tokens") or 0 for event in model_calls),
        "output_tokens": sum(event.get("output_tokens") or 0 for event in model_calls),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("scenario", choices=SCENARIOS)
    parser.add_argument("--live", action="store_true", help="Use configured, billable LLMs.")
    parser.add_argument("--output-dir", type=Path, help="Save the produced PDF and JSON report.")
    parser.add_argument("--dashboard", action="store_true", help="Print a developer result.")
    args = parser.parse_args()
    if args.dashboard:
        result = dashboard_result(args.scenario, args.live)
        print("REGRESSION_RESULT " + json.dumps(result), flush=True)
        return
    outcome, store = run_scenario(args.scenario, live=args.live)
    result = {"outcome": outcome, "verification_runs": store.runs if store else {}}
    report = store.latest_report(CASE) if store else None
    if report:
        result["actual_opinion"] = report.opinion
        result["expected_opinion"] = SCENARIOS[args.scenario].opinion
        result["requests"] = [item.document for item in report.documents_required]
        if args.output_dir:
            directory = args.output_dir / outcome["run_id"]
            directory.mkdir(parents=True)
            pdf = directory / f"{args.scenario}.pdf"
            pdf.write_bytes(render_pdf(report))
            pdf.with_suffix(".json").write_text(report.model_dump_json(indent=2), encoding="utf-8")
            result["report_pdf"] = str(pdf.resolve())
    print(json.dumps(result, indent=2), flush=True)
    check_scenario(args.scenario, outcome, store)


if __name__ == "__main__":
    main()
