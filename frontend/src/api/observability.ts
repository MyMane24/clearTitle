import { getToken } from './backend';

export interface Observation {
  timestamp_ms: number;
  event: 'start' | 'end';
  operation: string;
  trace_id: string;
  span_id: string;
  parent_span_id?: string;
  case_id?: string;
  doc_id?: string;
  document_type?: string;
  transfer_id?: string;
  check_purpose?: string;
  purpose_source?: 'agent' | 'application';
  tool_outcome?: string;
  pages?: number[];
  page_count?: number;
  evidence_refs?: { doc_id: string; document_type?: string; page: number }[];
  agent?: string;
  agent_run_id?: string;
  verification_run_id?: string;
  stage?: string;
  provider?: string;
  model?: string;
  tool?: string;
  purpose?: string;
  outcome?: string;
  elapsed_ms?: number;
  error_type?: string;
  retry?: boolean;
  retry_requested?: boolean;
  retry_reason?: string;
  tool_call_id?: string;
  requested_call_ids?: string[];
  retry_call_ids?: string[];
  step?: number;
  input_tokens?: number;
  output_tokens?: number;
  cache_read_tokens?: number;
  requested_tools?: string[];
  context_chars?: Record<string, number>;
  provider_response_id?: string;
}

export interface ObservationWindow {
  events: Observation[];
  truncated: boolean;
}

export type ObservationPayload = Partial<Record<'input' | 'output', {
  text: string;
  truncated: boolean;
}>>;

export class ObservationError extends Error {
  constructor(readonly status: number) {
    super('Unable to load trace history');
  }
}

export async function loadObservations(
  caseId: string, traceId: string, signal: AbortSignal,
): Promise<ObservationWindow> {
  const token = getToken();
  if (!token) throw new ObservationError(401);
  const query = new URLSearchParams();
  if (caseId) query.set('case_id', caseId);
  if (traceId) query.set('trace_id', traceId);
  const response = await fetch(`/api/admin/observability?${query}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal,
    cache: 'no-store',
  });
  if (!response.ok) throw new ObservationError(response.status);
  return response.json();
}

export async function loadObservationCases(signal: AbortSignal): Promise<{ case_ids: string[] }> {
  const token = getToken();
  if (!token) throw new ObservationError(401);
  const response = await fetch('/api/admin/observability/cases', {
    headers: { Authorization: `Bearer ${token}` },
    cache: 'no-store',
    signal,
  });
  if (!response.ok) throw new ObservationError(response.status);
  return response.json();
}

export async function loadObservationPayload(spanId: string, signal: AbortSignal): Promise<ObservationPayload> {
  const token = getToken();
  if (!token) throw new ObservationError(401);
  const response = await fetch(`/api/admin/observability/payloads/${encodeURIComponent(spanId)}`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: 'no-store',
    signal,
  });
  if (!response.ok) throw new ObservationError(response.status);
  return response.json();
}
