import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Observation } from '../api/observability';
import { groupSpans, traceInsights } from './observationModel';
import { payloadSections } from './observationPayload';

const base: Observation = {
  timestamp_ms: 1, event: 'end', operation: 'model.request', trace_id: 'trace', span_id: 'request',
  agent: 'lead_examiner', agent_run_id: 'lead',
};

test('labels the payload sections without mixing the case file and earlier turns', () => {
  const sections = payloadSections(JSON.stringify({
    instructions: ['Verify title.', 'PLAYBOOKS\n\nCheck the parcel.'],
    messages: [
      { parts: [{ kind: 'user-prompt', content: 'Verify this case.\n\nCASE FILE (case SYN-1)\nTransfers' }] },
      { parts: [{ kind: 'tool-call', tool: 'read_pages', arguments: { doc_id: 'DOC-1' } }] },
      { parts: [{ kind: 'tool-return', tool: 'read_pages', content: 'Earlier excerpt' }] },
    ],
    tools: [{ name: 'read_pages', parameters: {} }],
  }), 'input');
  assert.deepEqual(sections.map(section => section.label), [
    'System instructions', 'Verification playbooks', 'Task instructions', 'Case file',
    'Conversation history (2)', 'Available tools (1)',
  ]);
  assert.equal(sections[3].text, 'CASE FILE (case SYN-1)\nTransfers');
  assert.deepEqual(sections[4].children?.map(section => section.label), [
    'Tool call: read pages', 'Tool result: read pages',
  ]);
});

test('preserves output fields and truncated captures as inspectable content', () => {
  assert.deepEqual(payloadSections('{"result":"Page read","retry_feedback":"Retry"}', 'output')
    .map(section => section.label), ['Tool result', 'Retry feedback']);
  assert.deepEqual(payloadSections('{"instructions":[', 'input'), [
    { label: 'Raw captured payload', text: '{"instructions":[' },
  ]);
});

test('shows structured response schemas once and lists only executable tools', () => {
  const schema = { type: 'object' };
  const input = { tools: [{ name: 'final_result', parameters: schema }], output_schema: schema };
  assert.deepEqual(payloadSections(JSON.stringify(input), 'input').map(section => section.label), [
    'Output schema',
  ]);
  const output = { parts: [{ kind: 'tool-call', tool: 'final_result', arguments: { result: 'clear' } }] };
  assert.deepEqual(payloadSections(JSON.stringify(output), 'output').map(section => section.label), [
    'Structured model output',
  ]);
});

test('joins parallel calls and retries by agent run while preserving legacy counts', () => {
  const events: Observation[] = [
    { ...base, span_id: 'retry', timestamp_ms: 7, retry_call_ids: ['call-b'] },
    { ...base, span_id: 'legacy', operation: 'tool.execute', tool: 'record_transfer', error_type: 'ToolRetryError' },
    { ...base, span_id: 'tool-b', operation: 'tool.execute', tool_call_id: 'call-b', retry_requested: true, tool: 'record_transfer' },
    { ...base, span_id: 'tool-a', operation: 'tool.execute', tool_call_id: 'call-a', tool_outcome: 'new_examination', doc_id: 'DOC-1' },
    { ...base, span_id: 'nested', parent_span_id: 'tool-a', requested_call_ids: ['call-b'], agent: 'document_examiner', agent_run_id: 'examiner' },
    { ...base, requested_call_ids: ['call-a', 'call-b'], input_tokens: 100, cache_read_tokens: 60, output_tokens: 20 },
    { ...base, event: 'start' },
  ];
  const spans = groupSpans(events);
  const insight = traceInsights(spans);
  assert.equal(spans.length, 6);
  assert.equal(insight.requestedBy.get('lead:call-b')?.span_id, 'request');
  assert.equal(insight.retriedBy.get('lead:call-b')?.span_id, 'retry');
  assert.equal(insight.delegated.get('tool-a')?.[0].span_id, 'nested');
  assert.equal(insight.retries.get('record_transfer'), 2);
  assert.deepEqual(insight.usage.get('lead_examiner'), {
    requests: 2, input: 100, cached: 60, output: 20, measured: 1,
  });
});
