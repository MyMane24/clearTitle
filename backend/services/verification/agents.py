"""The model inference layer: the Lead Examiner agent.

The Document Examiner lives in ``examiner.py`` and the report writer in
``report.py``. This module wires the Lead's toolsets, context trimming and
closure gate. To give the Lead a new capability, add its toolset to
``LEAD_TOOLSETS``.
"""

from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field
from pydantic_ai import Agent, ModelRetry, RunContext
from pydantic_ai.capabilities import ProcessHistory

from backend.integrations.llm.observability import AgentObservation
from backend.prompts.loader import load_prompt
from backend.services.verification import skills
from backend.services.verification.context import compact_history
from backend.services.verification.deps import VerifyDeps
from backend.services.verification.examiner import examiner_tools
from backend.services.verification.gates import closure_problems
from backend.services.verification.tools import case_file_tools, evidence_tools

LEAD_TOOLSETS = [case_file_tools, evidence_tools, examiner_tools]


class LeadClosure(BaseModel):
    """The Lead's closing summary, accepted only when the closure gate passes."""

    model_config = ConfigDict(extra="forbid")

    summary: str = Field(
        min_length=1, description="What was verified, what was found, and what remains open."
    )


def _only(toolset, allowed: frozenset[str]):
    return toolset.filtered(lambda _ctx, tool_def: tool_def.name in allowed)


def _core_playbooks(_ctx: RunContext[VerifyDeps]) -> str:
    """Core lawyer playbooks plus the specialist playbook menu (never document text).

    The text is the same on every call, so it forms a stable, cacheable prefix.
    """
    return "CORE PLAYBOOKS\n\n" + skills.core_playbooks()


def check_closure(ctx: RunContext[VerifyDeps], closure: LeadClosure) -> LeadClosure:
    """Refuse to close while anything required is left undone."""
    problems = closure_problems(ctx.deps.gate_context)
    if problems:
        raise ModelRetry(
            "The case cannot close yet. Still to do:\n- "
            + "\n- ".join(problems[:20])
            + "\nDo these, then close again."
        )
    return closure


def _check_transfer_recorded(ctx: RunContext[VerifyDeps], closure: LeadClosure) -> LeadClosure:
    """Refuse to finish a Stage 3 step until the target transfer is recorded (or an
    earlier transfer was just inserted before it for the loop to verify first), and
    any newly uploaded document targeting this transfer has been processed."""
    tid = ctx.deps.current_transfer_id
    if not tid:
        return closure
    case = ctx.deps.case
    target = case.transfer(tid)
    pending_arrived = [
        item for item in case.requests if item.status == "received" and tid in item.needed_for
    ]
    if pending_arrived:
        names = ", ".join(f"{item.id} ({item.doc_id})" for item in pending_arrived)
        raise ModelRetry(
            f"Newly uploaded document(s) {names} arrived for {tid}. "
            f"Call record_transfer for {tid} to mark them found or keep them missing, then close."
        )
    if target is None or target.recorded:
        return closure
    window = case.window()
    if target in window:
        earlier_unrecorded = [t.id for t in window[: window.index(target)] if not t.recorded]
        if earlier_unrecorded:
            return closure  # let the runner's Stage 3 loop verify the newly inserted transfer first
    raise ModelRetry(
        f"Transfer {tid} has not been recorded yet. Call record_transfer for {tid}, then close."
    )


lead_agent = Agent(
    deps_type=VerifyDeps,
    output_type=LeadClosure,
    instructions=load_prompt("verify_lead_system"),
    toolsets=LEAD_TOOLSETS,
    capabilities=[
        ProcessHistory(compact_history),
        AgentObservation("lead_examiner", "verify transfers and resolve missing evidence"),
    ],
    retries={"tools": 3, "output": 10},
    name="lead_examiner",
)
lead_agent.instructions(_core_playbooks)
lead_agent.output_validator(check_closure)

# Stage 2: Chain reconciliation (runs once per case before Stage 3).
chain_check_agent = Agent(
    deps_type=VerifyDeps,
    output_type=LeadClosure,
    instructions=load_prompt("verify_chain_check"),
    toolsets=[
        _only(case_file_tools, frozenset({"insert_transfer", "remove_transfer"})),
        _only(evidence_tools, frozenset({"read_pages"})),
        examiner_tools,
    ],
    capabilities=[
        ProcessHistory(compact_history),
        AgentObservation("lead_examiner", "reconcile 30-year title chain structure"),
    ],
    retries={"tools": 3, "output": 4},
    name="lead_chain_check",
)

# Stage 3: Per-transfer focused verification (loops once per transfer on a fresh desk).
transfer_agent = Agent(
    deps_type=VerifyDeps,
    output_type=LeadClosure,
    instructions=load_prompt("verify_lead_system") + "\n\n" + load_prompt("verify_transfer_stage"),
    toolsets=[
        _only(case_file_tools, frozenset({"record_transfer", "insert_transfer"})),
        evidence_tools,
        examiner_tools,
    ],
    capabilities=[
        ProcessHistory(compact_history),
        AgentObservation("lead_examiner", "verify one transfer on an isolated desk"),
    ],
    retries={"tools": 3, "output": 6},
    name="lead_transfer",
)
transfer_agent.instructions(_core_playbooks)
transfer_agent.output_validator(_check_transfer_recorded)

# Stage 4: Property Today & Closure (runs once after all transfers are verified).
property_today_agent = Agent(
    deps_type=VerifyDeps,
    output_type=LeadClosure,
    instructions=load_prompt("verify_lead_system"),
    toolsets=[
        _only(
            case_file_tools,
            frozenset({"record_property_today", "set_aside", "view_case_file"}),
        ),
        evidence_tools,
        examiner_tools,
    ],
    capabilities=[
        ProcessHistory(compact_history),
        AgentObservation("lead_examiner", "verify property today and close case file"),
    ],
    retries={"tools": 3, "output": 10},
    name="lead_property_today",
)
property_today_agent.instructions(_core_playbooks)
property_today_agent.output_validator(check_closure)
