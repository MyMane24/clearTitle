"""Exercise tracing through the real agent hooks with a local test model."""

# ruff: noqa: S101

import json

from pydantic import BaseModel
from pydantic_ai import Agent
from pydantic_ai.models.test import TestModel as FakeModel

from backend import config, observability
from backend.integrations.llm.observability import AgentObservation
from backend.services.verification.deps import VerifyDeps
from backend.services.verification.examiner import examiner_tools
from backend.services.verification.tools import case_file_tools, evidence_tools
from backend.tests.verification_fixtures import TEXTS, new_case_file, scripted_model


class Done(BaseModel):
    finished: bool


def test_agent_observations_correlate_calls_without_recording_payloads(monkeypatch):
    events = []
    monkeypatch.setattr(
        observability.logger, "info", lambda _, payload: events.append(json.loads(payload))
    )
    monkeypatch.setattr(observability, "retain", lambda _: None)
    monkeypatch.setattr(config, "OBSERVABILITY_PAYLOAD_CASE_IDS", frozenset())
    agent = Agent(
        FakeModel(custom_output_text="private final response"),
        capabilities=[AgentObservation("test_examiner", "check synthetic evidence")],
    )

    @agent.tool_plain
    def inspect() -> str:
        """Read the evidence."""
        return "private tool output"

    with observability.observe("test.run", case_id="case-test"):
        assert agent.run_sync("private prompt").output == "private final response"
    assert {event["case_id"] for event in events} == {"case-test"}
    assert len({event["trace_id"] for event in events}) == 1
    assert len({event["agent_run_id"] for event in events if "agent_run_id" in event}) == 1
    ends = [event for event in events if event["event"] == "end"]
    model_calls = [event for event in ends if event["operation"] == "model.request"]
    assert len(model_calls) == 2
    assert model_calls[0]["requested_tools"] == ["inspect"]
    assert all(event["elapsed_ms"] >= 0 and "input_tokens" in event for event in model_calls)
    tool_call = next(event for event in ends if event["operation"] == "tool.execute")
    assert tool_call["purpose"] == "Read the evidence."
    assert "private" not in json.dumps(events)


def test_opted_in_payloads_capture_messages_and_tool_data_outside_logs(monkeypatch):
    events = []
    payloads = {}
    monkeypatch.setattr(config, "OBSERVABILITY_DASHBOARD_ENABLED", True)
    monkeypatch.setattr(config, "OBSERVABILITY_PAYLOAD_CASE_IDS", frozenset({"CASE-PAYLOAD"}))
    monkeypatch.setattr(observability, "retain", lambda _: None)
    monkeypatch.setattr(
        observability,
        "retain_payload",
        lambda span, case, direction, data: payloads.update({(span, direction): json.loads(data)}),
    )
    monkeypatch.setattr(
        observability.logger, "info", lambda _, payload: events.append(json.loads(payload))
    )
    agent = Agent(
        FakeModel(custom_output_text="private completion"),
        instructions="private system instructions",
        capabilities=[AgentObservation("test_examiner", "check evidence")],
    )

    @agent.tool_plain
    def inspect(doc_id: str) -> str:
        return f"private tool result for {doc_id}"

    with observability.observe("test.run", case_id="CASE-PAYLOAD"):
        assert agent.run_sync("private user prompt").output == "private completion"
    ends = [event for event in events if event["event"] == "end"]
    calls = [event for event in ends if event["operation"] == "model.request"]
    tool = next(event for event in ends if event["operation"] == "tool.execute")
    first_model_input = payloads[(calls[0]["span_id"], "input")]
    assert first_model_input["instructions"] == ["private system instructions"]
    assert "private user prompt" in json.dumps(first_model_input)
    assert payloads[(tool["span_id"], "input")]["arguments"]["doc_id"]
    assert "private tool result" in payloads[(tool["span_id"], "output")]["result"]
    assert "private tool result" in json.dumps(payloads[(calls[1]["span_id"], "input")])
    assert "private completion" in json.dumps(payloads[(calls[1]["span_id"], "output")])
    assert "private" not in json.dumps(events)
    saved = len(payloads)
    with observability.observe("test.run", case_id="OTHER-CASE"):
        agent.run_sync("private excluded prompt")
    assert len(payloads) == saved


def test_evidence_traces_link_parallel_calls_delegation_and_retry(monkeypatch):
    events = []
    monkeypatch.setattr(
        observability.logger, "info", lambda _, payload: events.append(json.loads(payload))
    )
    monkeypatch.setattr(observability, "retain", lambda _: None)
    examination = {
        "doc_id": "D2010",
        "focus_questions": ["private focus question"],
        "purpose": "parcel_identity",
        "transfer_id": "PA-TC-0002",
    }
    model = scripted_model(
        [
            ("examine_document", examination),
            (
                "read_pages",
                {
                    "doc_id": "D2010",
                    "first_page": 2,
                    "last_page": 2,
                    "purpose": "private unrecognized purpose",
                    "transfer_id": "private transfer",
                },
            ),
        ],
        [("examine_document", examination)],
        [
            (
                "record_transfer",
                {
                    "transfer_id": "private invalid transfer",
                    "property": {"survey": "private property", "type": "agricultural_land"},
                    "connects": {"ok": True},
                    "documents": [],
                    "summary": "private summary",
                },
            )
        ],
        [("result", {"finished": True})],
    )
    deps = VerifyDeps(
        case=new_case_file(),
        text_of=TEXTS.__getitem__,
        emit=lambda *_: None,
        examiner_model=scripted_model(
            [("result", {"doc_id": "D2010", "summary": "private facts"})]
        ),
    )
    agent = Agent(
        model,
        deps_type=VerifyDeps,
        output_type=Done,
        capabilities=[AgentObservation("lead_examiner", "verify evidence")],
        toolsets=[examiner_tools, evidence_tools, case_file_tools],
    )
    assert agent.run_sync("private request", deps=deps).output.finished
    ends = [event for event in events if event["event"] == "end"]
    new = next(event for event in ends if event.get("tool_outcome") == "new_examination")
    reused = next(event for event in ends if event.get("tool_outcome") == "examination_reused")
    read = next(event for event in ends if event.get("tool_outcome") == "pages_read")
    retry = next(event for event in ends if event.get("retry_requested"))
    assert new["doc_id"] == reused["doc_id"] == read["doc_id"] == "D2010"
    assert new["transfer_id"] == "PA-TC-0002"
    assert (new["check_purpose"], new["purpose_source"]) == ("parcel_identity", "agent")
    assert read["pages"] == [2] and "transfer_id" not in read
    assert (read["check_purpose"], read["purpose_source"]) == ("read_targeted_pages", "application")
    first_model = next(
        event
        for event in ends
        if event.get("requested_call_ids") and event["agent"] == "lead_examiner"
    )
    assert set(first_model["requested_call_ids"]) == {new["tool_call_id"], read["tool_call_id"]}
    child = next(
        event
        for event in ends
        if event["operation"] == "model.request" and event["agent"] == "document_examiner"
    )
    assert child["parent_span_id"] == new["span_id"]
    assert retry["retry_reason"] == "transfer_not_in_scope" and "transfer_id" not in retry
    next_turn = next(
        event for event in ends if retry["tool_call_id"] in event.get("retry_call_ids", [])
    )
    assert next_turn["context_chars"]["retry_feedback"] > 0
    assert "private" not in json.dumps(events)
