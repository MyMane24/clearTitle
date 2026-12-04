import { getToken } from './backend';

export type Provider = 'openai' | 'gemini' | 'anthropic' | 'sarvam';
export type AgentProvider = Exclude<Provider, 'sarvam'>;
export interface ProviderModel {
  id: string;
  label: string;
}

export async function loadModelCatalog(provider: AgentProvider, signal: AbortSignal): Promise<ProviderModel[]> {
  const token = getToken();
  if (!token) throw new ObservationError(401);
  const response = await fetch(`/api/admin/observability/agent-model/catalog/${provider}`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: 'no-store',
    signal,
  });
  if (!response.ok) throw new ObservationError(response.status);
  const data: { models: ProviderModel[] } = await response.json();
  return data.models;
}
export interface AgentModelStatus {
  provider: AgentProvider;
  model: string;
  source: 'dashboard' | 'environment';
  updates_enabled: boolean;
}

export async function loadAgentModel(signal?: AbortSignal): Promise<AgentModelStatus> {
  const token = getToken();
  if (!token) throw new ObservationError(401);
  const response = await fetch('/api/admin/observability/agent-model', {
    headers: { Authorization: `Bearer ${token}` },
    cache: 'no-store',
    signal,
  });
  if (!response.ok) throw new ObservationError(response.status);
  return response.json();
}

export async function changeAgentModel(selection?: {
  provider: AgentProvider;
  model: string;
}): Promise<void> {
  const token = getToken();
  if (!token) throw new ObservationError(401);
  const response = await fetch('/api/admin/observability/agent-model', {
    method: selection ? 'PUT' : 'DELETE',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: selection ? JSON.stringify(selection) : undefined,
    cache: 'no-store',
  });
  if (!response.ok) throw new ObservationError(response.status);
}
export type CredentialSource = 'dashboard' | 'environment' | 'missing';
export interface ProviderKeyStatus {
  updates_enabled: boolean;
  providers: Record<Provider, CredentialSource>;
}

export async function loadProviderKeys(signal: AbortSignal): Promise<ProviderKeyStatus> {
  const token = getToken();
  if (!token) throw new ObservationError(401);
  const response = await fetch('/api/admin/observability/provider-keys', {
    headers: { Authorization: `Bearer ${token}` },
    cache: 'no-store',
    signal,
  });
  if (!response.ok) throw new ObservationError(response.status);
  return response.json();
}

export async function updateProviderKey(provider: Provider, key: string): Promise<void> {
  const token = getToken();
  if (!token) throw new ObservationError(401);
  const response = await fetch(`/api/admin/observability/provider-keys/${provider}`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ key }),
    cache: 'no-store',
  });
  if (!response.ok) throw new ObservationError(response.status);
}

export async function checkDeveloperAccess(signal: AbortSignal): Promise<void> {
  const token = getToken();
  if (!token) throw new ObservationError(401);
  const response = await fetch('/api/admin/observability/access', {
    headers: { Authorization: `Bearer ${token}` },
    cache: 'no-store',
    signal,
  });
  if (!response.ok) throw new ObservationError(response.status);
}

export interface Instruction {
  name: string;
  text: string;
}

export async function loadInstructions(signal: AbortSignal): Promise<{
  reference: Instruction[];
  prompts: Instruction[];
  skills: Instruction[];
}> {
  const token = getToken();
  if (!token) throw new ObservationError(401);
  const response = await fetch('/api/admin/observability/instructions', {
    headers: { Authorization: `Bearer ${token}` },
    cache: 'no-store',
    signal,
  });
  if (!response.ok) throw new ObservationError(response.status);
  return response.json();
}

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
