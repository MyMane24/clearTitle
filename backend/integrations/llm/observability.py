"""Capture agent metadata and opted-in model and tool payloads."""

import json
from contextvars import ContextVar
from hashlib import sha256

from pydantic_ai import ModelRetry
from pydantic_ai.capabilities import AbstractCapability
from pydantic_ai.exceptions import ToolRetryError
from pydantic_ai.messages import (
    RetryFeedbackPart,
    RetryPromptPart,
    SystemPromptPart,
    TextPart,
    ToolCallPart,
    ToolReturn,
    ToolReturnPart,
    UserPromptPart,
)

from backend.observability import capture_payload, observe

_tool_event: ContextVar[dict | None] = ContextVar("tool_observation", default=None)
_PURPOSES = {
    "ownership_history",
    "parcel_identity",
    "continuity",
    "transfer_evidence",
    "current_property_status",
}


def tool_details(**metadata) -> None:
    """Attach resolved case metadata to the currently executing tool span."""
    event = _tool_event.get()
    if event is not None:
        event.update(metadata)


def tool_purpose(requested: str | None, fallback: str) -> None:
    recognized = requested in _PURPOSES
    tool_details(
        check_purpose=requested if recognized else fallback,
        purpose_source="agent" if recognized else "application",
    )


def _call_id(value: str) -> str:
    return sha256(value.encode()).hexdigest()[:24]


def _is_retry(part) -> bool:
    return isinstance(part, (RetryFeedbackPart, RetryPromptPart)) or (
        isinstance(part, ToolReturnPart) and part.outcome in {"retried", "failed"}
    )


def _size(content) -> int:
    return len(content) if isinstance(content, str) else len(json.dumps(content, default=str))


def _context_sizes(request) -> dict[str, int]:
    params = request.model_request_parameters
    sizes = {
        "instructions": sum(len(part.content) for part in params.instruction_parts or []),
        "task_and_case": 0,
        "tool_schemas": sum(
            _size(tool.parameters_json_schema) + len(tool.name) + len(tool.description or "")
            for tool in (*params.function_tools, *params.output_tools)
        ),
        "model_history": 0,
        "tool_results": 0,
        "retry_feedback": 0,
    }
    if params.output_object is not None:
        sizes["tool_schemas"] += _size(params.output_object.json_schema)
    for message in request.messages:
        for part in message.parts:
            if _is_retry(part):
                sizes["retry_feedback"] += _size(part.content)
            elif isinstance(part, ToolReturnPart):
                sizes["tool_results"] += _size(part.content)
            elif isinstance(part, ToolCallPart):
                sizes["model_history"] += len(part.tool_name) + _size(part.args)
            elif isinstance(part, TextPart):
                sizes["model_history"] += len(part.content)
            elif isinstance(part, UserPromptPart):
                sizes["task_and_case"] += _size(part.content)
            elif isinstance(part, SystemPromptPart):
                sizes["instructions"] += len(part.content)
    return sizes


def _message_parts(message) -> list[dict]:
    parts = []
    for part in message.parts:
        if isinstance(part, (SystemPromptPart, UserPromptPart, TextPart)):
            content = part.content
            if isinstance(part, UserPromptPart) and not isinstance(content, str):
                content = [
                    item if isinstance(item, str) else "[Non-text content]" for item in content
                ]
            parts.append({"kind": part.part_kind, "content": content})
        elif isinstance(part, ToolCallPart):
            parts.append(
                {
                    "kind": part.part_kind,
                    "tool": part.tool_name,
                    "call_id": _call_id(part.tool_call_id),
                    "arguments": part.args,
                }
            )
        elif isinstance(part, ToolReturnPart):
            parts.append(
                {
                    "kind": part.part_kind,
                    "tool": part.tool_name,
                    "call_id": _call_id(part.tool_call_id),
                    "outcome": part.outcome,
                    "content": part.content,
                }
            )
        elif isinstance(part, (RetryFeedbackPart, RetryPromptPart)):
            parts.append({"kind": part.part_kind, "content": part.content})
    return parts


def _model_input(request) -> dict:
    params = request.model_request_parameters
    return {
        "instructions": [part.content for part in params.instruction_parts or []],
        "messages": [
            {
                "role": "assistant" if message.kind == "response" else "request",
                "parts": _message_parts(message),
            }
            for message in request.messages
        ],
        "tools": [
            {
                "name": tool.name,
                "description": tool.description,
                "parameters": tool.parameters_json_schema,
            }
            for tool in (*params.function_tools, *params.output_tools)
        ],
        "output_schema": params.output_object.json_schema
        if params.output_object is not None
        else None,
    }


def _tool_output(result):
    if isinstance(result, ToolReturn):
        return {"result": result.return_value, "additional_content": result.content}
    return {"result": result}


class AgentObservation(AbstractCapability):
    """Log model requests and tool executions for one configured agent role."""

    def __init__(self, role: str, purpose: str):
        self.role = role
        self.purpose = purpose

    async def prepare_model_request(self, ctx, request_context):
        capture_payload("input", lambda: _model_input(request_context))
        return request_context

    async def wrap_model_request(self, ctx, *, request_context, handler):
        latest = request_context.messages[-1].parts if request_context.messages else ()
        retry_parts = [part for part in latest if _is_retry(part)]
        with observe(
            "model.request",
            agent=self.role,
            purpose=self.purpose,
            agent_run_id=ctx.run_id,
            step=ctx.run_step,
            provider=request_context.model.system,
            model=request_context.model.model_name,
            retry=bool(retry_parts),
            retry_call_ids=[
                _call_id(part.tool_call_id)
                for part in retry_parts
                if getattr(part, "tool_call_id", None)
            ],
            context_chars=_context_sizes(request_context),
        ) as event:
            response = await handler(request_context)
            capture_payload("output", lambda: {"parts": _message_parts(response)})
            event.update(
                input_tokens=response.usage.input_tokens,
                output_tokens=response.usage.output_tokens,
                cache_read_tokens=response.usage.cache_read_tokens,
                provider_response_id=response.provider_response_id,
                requested_tools=[
                    part.tool_name for part in response.parts if isinstance(part, ToolCallPart)
                ],
                requested_call_ids=[
                    _call_id(part.tool_call_id)
                    for part in response.parts
                    if isinstance(part, ToolCallPart)
                ],
            )
        return response

    async def wrap_tool_execute(self, ctx, *, call, tool_def, args, handler):
        with observe(
            "tool.execute",
            agent=self.role,
            agent_run_id=ctx.run_id,
            step=ctx.run_step,
            tool=tool_def.name,
            tool_call_id=_call_id(call.tool_call_id),
            model=ctx.model.model_name,
            purpose=tool_def.description.splitlines()[0] if tool_def.description else tool_def.name,
        ) as event:
            token = _tool_event.set(event)
            try:
                capture_payload("input", lambda: {"tool": tool_def.name, "arguments": args})
                result = await handler(args)
                capture_payload("output", lambda: _tool_output(result))
                return result
            except (ModelRetry, ToolRetryError) as exc:
                event["retry_requested"] = True
                event.setdefault("retry_reason", "tool_validation")
                feedback = exc.message if isinstance(exc, ModelRetry) else exc.tool_retry.content
                capture_payload("output", lambda: {"retry_feedback": feedback})
                raise
            finally:
                _tool_event.reset(token)
