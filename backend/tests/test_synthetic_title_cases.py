# ruff: noqa: S101

import asyncio

import fitz
import pytest
from pydantic_ai.messages import ModelRequest, ToolReturnPart

from backend.prompts.loader import load_prompt
from backend.services.verification import runner, skills
from backend.services.verification.report_pdf import render_pdf
from backend.tests import synthetic_title_run
from backend.tests.synthetic_title_cases import SCENARIOS
from backend.tests.synthetic_title_run import CASE, check_scenario, mock_verification, run_scenario


@pytest.mark.parametrize("name", SCENARIOS)
def test_synthetic_title_case(name):
    outcome, store = run_scenario(name)
    check_scenario(name, outcome, store)
    if store:
        scenario = SCENARIOS[name]
        links = store.phase_a(CASE)["title_chain"]
        assert len(links) == (2 if scenario.succession or scenario.current_records else 1)
        if scenario.succession:
            assert links[0]["documented_transaction"]["transaction_type"] == "Succession"
        case, _ = store.load_case_file(CASE)
        assert case.transfers[-1].property.extent == scenario.extent
        if scenario.finding:
            assert store.reports[-1].evidence_findings[0].finding == scenario.finding
            with fitz.open(stream=render_pdf(store.reports[-1]), filetype="pdf") as pdf:
                assert any("CHECK.pdf, p. 2" in page.get_text() for page in pdf)


def test_arrived_deed_resolves_request_and_updates_the_opinion():
    outcome, store = run_scenario("missing-deed")
    check_scenario("missing-deed", outcome, store)
    case, version = store.load_case_file(CASE)
    request = case.requests[0]
    request.status, request.doc_id = "received", "SALE"
    store.save_case_file(case, version)
    complete = SCENARIOS["complete-sale"]
    documents, texts = complete.inputs()
    store.documents(CASE).append(next(doc for doc in documents if doc["doc_id"] == "SALE"))
    store.texts.update(texts)
    models = mock_verification(complete, documents, texts, incremental=True)
    outcome = asyncio.run(runner.run(CASE, store=store, models=models, kind="incremental"))
    check_scenario("complete-sale", outcome, store)
    report = store.reports[-1]
    assert report.version == 2
    assert any("Received and accepted" in change for change in report.changes)
    assert not report.documents_required
    case, _ = store.load_case_file(CASE)
    assert case.request(request.id).status == "settled"


def test_runtime_prompts_and_legal_authority_reach_the_report(monkeypatch):
    """Exercise the actual prompt assembly and lookup through the mocked Phase B run."""
    prompt_names = {
        "lead": ("verify_chain_check", "verify_transfer_stage", "verify_lead_system"),
        "examiner": ("verify_examiner",),
        "report": ("verify_report",),
    }
    observed_roles = set()
    observed_lead_prompts = set()
    playbooks = sorted(skills.SKILLS_DIR.glob("*/skill.md"))
    assert len(playbooks) == 17
    core_paths = [skills.SKILLS_DIR / name / "skill.md" for name in skills.CORE_PLAYBOOKS]
    specialist_names = [
        p.parent.name for p in playbooks if p.parent.name not in skills.CORE_PLAYBOOKS
    ]

    def monitor(role, respond):
        def checked_response(messages, info):
            instructions = info.instructions or ""
            matched = [
                name for name in prompt_names[role] if load_prompt(name).strip() in instructions
            ]
            assert matched, f"No expected prompt for role {role} found in instructions"
            observed_roles.add(role)
            if role == "lead":
                observed_lead_prompts.update(matched)
                if matched[0] in {"verify_transfer_stage", "verify_lead_system"}:
                    for path in core_paths:
                        assert instructions.count(path.read_text(encoding="utf-8").strip()) == 1
                    assert "SPECIALIST PLAYBOOKS" in instructions
                    for name in specialist_names:
                        assert f"`{name}`:" in instructions
            response = respond(messages, info)
            if role == "lead":
                for part in response.parts:
                    if part.tool_name != "record_transfer":
                        continue
                    lookup_result = next(
                        item.content
                        for message in messages
                        if isinstance(message, ModelRequest)
                        for item in message.parts
                        if isinstance(item, ToolReturnPart)
                        and item.tool_name == "lookup_authority"
                        and isinstance(item.content, dict)
                    )
                    assert lookup_result["status"] == "references_found"
                    reference_id = lookup_result["references"][0]["id"]
                    assert reference_id == "land-reforms-savings-2020-v1"
                    part.args["concerns"][0]["authority_ids"] = [reference_id]
            return response

        return checked_response

    def checked_models(*args, **kwargs):
        models = mock_verification(*args, **kwargs)
        for role in prompt_names:
            model = getattr(models, role)
            model.function = monitor(role, model.function)
        return models

    monkeypatch.setattr(synthetic_title_run, "mock_verification", checked_models)
    outcome, store = run_scenario("land-reforms-pending")
    check_scenario("land-reforms-pending", outcome, store)
    assert observed_roles == set(prompt_names)
    assert observed_lead_prompts == set(prompt_names["lead"])
    report = store.reports[-1]
    finding = report.evidence_findings[0]
    assert finding.evidence == ["CHECK.pdf, p. 2"]
    assert finding.authorities[0].id == "land-reforms-savings-2020-v1"
    with fitz.open(stream=render_pdf(report), filetype="pdf") as pdf:
        assert "Karnataka Land Reforms (Second Amendment) Act, 2020" in " ".join(
            page.get_text() for page in pdf
        )
