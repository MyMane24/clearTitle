import type { Observation } from '../api/observability';

export type Span = Observation & { started_at: number };

export function groupSpans(events: Observation[]): Span[] {
  const spans = new Map<string, Span>();
  for (const event of [...events].reverse()) {
    const previous = spans.get(event.span_id);
    spans.set(event.span_id, { ...event, started_at: previous?.started_at ?? event.timestamp_ms });
  }
  return [...spans.values()].reverse();
}

export function toolRetried(span: Observation) {
  return span.operation === 'tool.execute'
    && (span.retry_requested || span.error_type === 'ToolRetryError');
}

export function traceInsights(spans: Span[]) {
  const requestedBy = new Map<string, Span>();
  const retriedBy = new Map<string, Span>();
  const delegated = new Map<string, Span[]>();
  const byId = new Map(spans.map(span => [span.span_id, span]));
  const usage = new Map<string, {
    requests: number; input: number; cached: number; output: number; measured: number;
  }>();
  const retries = new Map<string, number>();
  const reads = new Map<string, number>();
  for (const span of spans) {
    if (span.operation === 'model.request') {
      const key = span.agent ?? 'Unassigned';
      const totals = usage.get(key) ?? { requests: 0, input: 0, cached: 0, output: 0, measured: 0 };
      if (span.event === 'end') {
        totals.requests += 1;
        totals.input += span.input_tokens ?? 0;
        totals.cached += span.cache_read_tokens ?? 0;
        totals.output += span.output_tokens ?? 0;
        totals.measured += Number(span.input_tokens != null && span.output_tokens != null);
      }
      usage.set(key, totals);
      for (const id of span.requested_call_ids ?? []) requestedBy.set(`${span.agent_run_id}:${id}`, span);
      for (const id of span.retry_call_ids ?? []) {
        const key = `${span.agent_run_id}:${id}`;
        const previous = retriedBy.get(key);
        if (!previous || previous.started_at > span.started_at) retriedBy.set(key, span);
      }
      const parent = span.parent_span_id && byId.get(span.parent_span_id);
      if (parent && parent.operation === 'tool.execute') {
        const children = delegated.get(parent.span_id) ?? [];
        children.push(span);
        delegated.set(parent.span_id, children);
      }
    }
    if (toolRetried(span)) {
      const key = span.tool ?? 'Tool';
      retries.set(key, (retries.get(key) ?? 0) + 1);
    }
    if (span.doc_id && ['pages_read', 'document_started', 'document_continued', 'document_finished', 'new_examination'].includes(span.tool_outcome ?? '')) {
      reads.set(span.doc_id, (reads.get(span.doc_id) ?? 0) + 1);
    }
  }
  return { requestedBy, retriedBy, delegated, usage, retries, reads };
}
