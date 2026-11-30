# ruff: noqa: S101

import asyncio

import fitz
import pytest

from backend.services.verification import runner
from backend.services.verification.report_pdf import render_pdf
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
