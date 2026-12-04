import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Activity, ChevronDown, RefreshCw } from 'lucide-react';
import {
  loadObservationCases, loadObservations, ObservationError, type Observation, type ObservationWindow,
} from '../api/observability';
import './observability.css';
import { groupSpans, toolRetried, traceInsights } from './observationModel';
import { ObservationPayloadView } from './ObservationPayloadView';

const number = new Intl.NumberFormat();
const time = new Intl.DateTimeFormat(undefined, {
  month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit',
});
const attention = new Set(['error', 'failed', 'incomplete', 'paused', 'busy']);
const operations: Record<string, string> = {
  'pipeline.stage': 'Document pipeline',
  'title_chain.run': 'Title chain',
  'verification.run': 'Title verification',
  'model.request': 'Model request',
  'tool.execute': 'Tool execution',
};

type History = { key: string; data?: ObservationWindow; error?: number };

const labels: Record<string, string> = {
  ownership_history: 'Check ownership history',
  parcel_identity: 'Verify parcel identity',
  continuity: 'Check transfer continuity',
  transfer_evidence: 'Verify transfer evidence',
  current_property_status: 'Check current property status',
  read_history_document: 'Read ownership history document',
  read_title_deed: 'Read title deed',
  examine_evidence: 'Examine document evidence',
  read_targeted_pages: 'Read specific evidence pages',
  record_transfer_evidence: 'Record the evidence for this transfer',
  document_not_in_scope: 'Document outside the allowed case evidence',
  transfer_not_in_scope: 'Transfer outside the case file',
  pages_unavailable: 'Requested pages unavailable',
  transfer_order: 'Transfer checked out of order',
  evidence_validation: 'Evidence did not pass verification checks',
  transfer_validation: 'Transfer did not pass verification checks',
  tool_validation: 'Tool input did not pass validation',
  new_examination: 'New examination',
  examination_reused: 'Reused examination',
  examination_failed: 'Examination failed',
  examination_unavailable: 'Examination unavailable',
  ocr_unavailable: 'OCR unavailable',
  document_started: 'Started reading',
  document_continued: 'Continued reading',
  document_finished: 'Finished reading',
  transfer_recorded: 'Recorded transfer',
};

const words = (value: string) => value.replaceAll('_', ' ').toLowerCase();
const labelFor = (value: string) => labels[value] ?? words(value);

function explicitStatus(span: Observation) {
  if (toolRetried(span)) return 'Retry requested';
  if (span.tool_outcome === 'pages_read' && span.pages?.length) {
    return `Read pages ${span.pages.join(', ')}`;
  }
  if (span.tool_outcome) return labelFor(span.tool_outcome);
  if (span.event === 'start') return 'Started';
  if (span.outcome === 'ok' || span.outcome === 'done' || span.outcome === 'success') {
    return 'Completed';
  }
  return span.outcome || 'Ended';
}

function details(span: Observation): [string, string | number | undefined][] {
  return [
    ['Purpose', span.purpose], ['Case ID', span.case_id], ['Document ID', span.doc_id],
    ['Document type', span.document_type && words(span.document_type)], ['Transfer', span.transfer_id],
    ['Purpose source', span.purpose_source === 'agent' ? 'Agent-supplied check' : span.purpose_source],
    ['Pages read', span.pages?.join(', ')], ['Pages examined', span.page_count],
    ['Trace ID', span.trace_id], ['Span ID', span.span_id], ['Parent span', span.parent_span_id],
    ['Agent run', span.agent_run_id], ['Verification run', span.verification_run_id],
    ['Provider', span.provider], ['Step', span.step],
    ['Provider response', span.provider_response_id], ['Tool call', span.tool_call_id],
    ['Requested tools', span.requested_tools?.join(', ')],
    ['Input tokens', span.input_tokens], ['Output tokens', span.output_tokens],
    ['Cached input tokens', span.cache_read_tokens],
    ['Retry prompt', span.retry ? 'Present' : undefined], ['Error type', span.error_type],
    ['Retry reason', toolRetried(span) ? span.retry_reason ? labelFor(span.retry_reason) : 'Unavailable' : undefined],
  ];
}

export function ObservabilityPage() {
  const [params, setParams] = useSearchParams();
  const caseId = params.get('case') || '';
  const traceId = params.get('trace') || '';
  const historyKey = JSON.stringify([caseId, traceId]);
  const onlyAttention = params.get('status') === 'attention';
  const [cases, setCases] = useState<string[] | 'error'>();
  const [history, setHistory] = useState<History>();
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    loadObservationCases(controller.signal)
      .then(result => { if (!controller.signal.aborted) setCases(result.case_ids); })
      .catch(() => { if (!controller.signal.aborted) setCases('error'); });
    return () => controller.abort();
  }, [refresh]);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const data = await loadObservations(caseId, traceId, controller.signal);
        if (!controller.signal.aborted) setHistory({ key: historyKey, data });
      } catch (error) {
        if (controller.signal.aborted) return;
        const status = error instanceof ObservationError ? error.status : 503;
        setHistory({ key: historyKey, error: status });
        if (status === 401 || status === 403 || status === 422) return;
      }
      if (!controller.signal.aborted) timer = setTimeout(poll, 5000);
    }
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [caseId, traceId, historyKey, refresh]);

  const current = history?.key === historyKey ? history : undefined;
  const spans = useMemo(() => groupSpans(current?.data?.events ?? []), [current?.data]);
  const selectedCase = caseId || (traceId ? spans.find(span => span.case_id)?.case_id ?? '' : '');
  const caseOptions = [...new Set([
    ...(Array.isArray(cases) ? cases : []),
    ...spans.flatMap(span => span.case_id ? [span.case_id] : []),
    ...(selectedCase ? [selectedCase] : []),
  ])];
  const traceSpans = traceId ? [...spans].reverse() : spans;
  const insights = useMemo(() => traceInsights(spans), [spans]);
  const needsAttention = (span: Observation) => span.retry || toolRetried(span)
    || attention.has(span.outcome ?? '')
    || ['examination_failed', 'examination_unavailable', 'ocr_unavailable'].includes(span.tool_outcome ?? '');
  const visible = onlyAttention ? traceSpans.filter(needsAttention) : traceSpans;
  const delegatedIds = new Set([...insights.delegated.values()].flat().map(span => span.span_id));
  const visibleIds = new Set(visible.map(span => span.span_id));
  const ordered = traceId ? visible.flatMap(span => {
    if (delegatedIds.has(span.span_id) && visibleIds.has(span.parent_span_id ?? '')) return [];
    return [span, ...[...(insights.delegated.get(span.span_id) ?? [])].reverse()
      .filter(child => visibleIds.has(child.span_id))];
  }) : visible;
  const modelCalls = traceSpans.filter(span => span.operation === 'model.request').length;
  const issues = traceSpans.filter(needsAttention).length;
  const available = !!current?.data;
  const usageRows = [...insights.usage];
  const usageTotal = usageRows.reduce((sum, [, row]) => ({
    requests: sum.requests + row.requests, input: sum.input + row.input,
    cached: sum.cached + row.cached, output: sum.output + row.output,
    measured: sum.measured + row.measured,
  }), { requests: 0, input: 0, cached: 0, output: 0, measured: 0 });

  function filter(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    if (key === 'case') next.delete('trace');
    setParams(next);
  }

  function spanLink(spanId: string, text: string) {
    return <a href={`#obs-${spanId}`} onClick={event => {
      event.preventDefault();
      const target = document.getElementById(`obs-${spanId}`) as HTMLDetailsElement | null;
      if (!target) return;
      target.open = true;
      target.scrollIntoView({ block: 'center' });
      target.querySelector('summary')?.focus({ preventScroll: true });
    }}>{text}</a>;
  }

  return (
    <div className="observability">
      <meta name="robots" content="noindex, nofollow" />
      <header className="obs-header">
        <div className="obs-shell obs-header-inner">
          <div className="obs-brand"><Activity size={18} aria-hidden="true" /> ClearTitle Developer</div>
          <nav className="obs-header-links" aria-label="Developer tools">
            <Link to="/admin/instructions">Prompts and skills</Link>
            <Link to="/admin/regressions">Regression checks</Link>
            <Link to="/admin/architecture">Architecture</Link>
            <Link to="/admin/provider-keys">Provider keys</Link>
            {available && <Link to={selectedCase ? `/admin/ocr/${encodeURIComponent(selectedCase)}` : '/admin/ocr'}>OCR viewer</Link>}
            <Link to="/app">Back to ClearTitle</Link>
          </nav>
        </div>
      </header>
      <main className="obs-shell obs-main">
        <div className="obs-heading">
          <div>
            <h1>Worker traces</h1>
            <p>Inspect document processing, agent decisions, and model calls by case.</p>
          </div>
          {available && <button className="obs-button" onClick={() => setRefresh(n => n + 1)}>
            <RefreshCw size={15} aria-hidden="true" /> Refresh
          </button>}
        </div>

        {current?.error === 401 ? (
          <div className="obs-message" role="status">
            <h2>Sign in required</h2>
            <p>Sign in with your developer account, then reopen this page.</p>
            <Link to="/login">Go to sign in</Link>
          </div>
        ) : current?.error === 403 ? (
          <div className="obs-message" role="status">
            <h2>Developer access required</h2>
            <p>This account does not have access to worker traces.</p>
          </div>
        ) : (
          <>
            <div className="obs-toolbar">
              <div className="obs-form">
                <label htmlFor="obs-case">Case</label>
                <select id="obs-case" value={selectedCase}
                  onChange={event => filter('case', event.target.value)}>
                  <option value="">All cases</option>
                  {caseOptions.map(id => <option key={id} value={id}>{id}</option>)}
                </select>
                {cases === 'error' && <span role="status">Full case list unavailable. Refresh to retry.</span>}
              </div>
              {available && <label className="obs-check">
                <input type="checkbox" checked={onlyAttention}
                  onChange={event => filter('status', event.target.checked ? 'attention' : '')} />
                Needs attention
              </label>}
            </div>

            <section className="obs-ledger" aria-label="Trace activity">
              {current?.error === 422 ? (
                <div className="obs-message" role="alert">
                  <h2>Invalid trace filter</h2>
                  <button className="obs-button" onClick={() => setParams(new URLSearchParams())}>Reset filters</button>
                </div>
              ) : current?.error ? (
                <div className="obs-message" role="alert">
                  <h2>Trace history unavailable</h2>
                  <p>The dashboard will try again automatically.</p>
                  <button className="obs-button" onClick={() => setRefresh(n => n + 1)}>Retry now</button>
                </div>
              ) : !available ? (
                <p className="obs-message" role="status">Loading trace history…</p>
              ) : (
                <>
                  <div className="obs-ledger-header">
                    <div>
                      <h2>{traceId ? 'Trace detail' : 'Recent activity'}</h2>
                      <p className="obs-totals">
                        <span>{number.format(traceSpans.length)} operations</span>
                        <span>{number.format(modelCalls)} model requests</span>
                        <span>{number.format(issues)} need attention</span>
                      </p>
                    </div>
                    {traceId && (
                      <button className="obs-button" onClick={() => selectedCase
                        ? filter('case', selectedCase) : filter('trace', '')}>
                        {selectedCase ? 'Case activity' : 'All traces'}
                      </button>
                    )}
                  </div>
                  {current.data?.truncated && <p className="obs-notice">Showing the most recent events for this view.</p>}
                  {traceId && insights.usage.size > 0 && (
                    <section className="obs-breakdown" aria-label="Model usage by role">
                      <h3>Model usage by role</h3>
                      <div className="obs-usage-scroll">
                        <table>
                          <thead><tr><th scope="col">Agent</th><th scope="col">Ended requests</th><th scope="col">Input</th><th scope="col">Cached</th><th scope="col">Uncached</th><th scope="col">Output</th></tr></thead>
                          <tbody>{[...usageRows, ['Total', usageTotal] as const].map(([agent, row]) => (
                            <tr key={agent}>
                              <th scope="row">{agent === 'Total' ? agent : words(agent)}</th>
                              <td>{number.format(row.requests)}</td>
                              {[row.input, row.cached, Math.max(0, row.input - row.cached), row.output]
                                .map((value, index) => <td key={index}>{row.measured ? number.format(value) : '—'}</td>)}
                            </tr>
                          ))}</tbody>
                        </table>
                      </div>
                      {[...insights.usage.values()].some(row => row.measured < row.requests)
                        && <p>Token counts cover requests with reported usage.</p>}
                      {insights.retries.size > 0 && <p>Tool retries: {[...insights.retries].map(([tool, count]) => `${words(tool)} (${count})`).join(', ')}</p>}
                    </section>
                  )}
                  {visible.length === 0 ? (
                    <p className="obs-message">
                      {onlyAttention ? 'No operations need attention in this view.' : 'No recent activity matches this view.'}
                    </p>
                  ) : (
                    <div className="obs-list">
                      {ordered.map(span => {
                        const isTool = span.operation === 'tool.execute';
                        const key = `${span.agent_run_id}:${span.tool_call_id}`;
                        const requester = isTool ? insights.requestedBy.get(key) : undefined;
                        const nextTurn = isTool ? insights.retriedBy.get(key) : undefined;
                        const doc = [span.document_type && words(span.document_type), span.doc_id].filter(Boolean).join(' ');
                        const check = span.check_purpose ? labelFor(span.check_purpose) : span.purpose;
                        const child = traceId && delegatedIds.has(span.span_id);
                        return (
                        <details id={`obs-${span.span_id}`} key={span.span_id} className={child ? 'obs-row obs-child' : 'obs-row'}>
                          <summary>
                            <time dateTime={new Date(span.started_at).toISOString()}>{time.format(span.started_at)}</time>
                            <span className="obs-operation">
                              <strong>{span.tool ? words(span.tool) : span.stage || operations[span.operation] || span.operation}{doc ? ` — ${doc}` : ''}</strong>
                              {check && <span className="obs-purpose">{check}{span.transfer_id ? ` / Transfer ${span.transfer_id}` : ''}</span>}
                              <span>{[child && 'Delegated request', span.agent && words(span.agent), span.model ?? requester?.model, span.case_id].filter(Boolean).join(' / ')}</span>
                              {traceId && span.doc_id && (insights.reads.get(span.doc_id) ?? 0) > 1
                                && <span>{insights.reads.get(span.doc_id)} reads of this document in this trace window</span>}
                            </span>
                            <span className="obs-duration">{span.elapsed_ms == null ? '—' : `${number.format(span.elapsed_ms)} ms`}</span>
                            <span className={needsAttention(span) ? 'obs-status obs-attention' : 'obs-status'}>{explicitStatus(span)}</span>
                            <ChevronDown className="obs-chevron" size={16} aria-hidden="true" />
                          </summary>
                          <div className="obs-details">
                            <dl>
                              {details(span).filter(([, value]) => value !== undefined && value !== '')
                                .map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
                            </dl>
                            {isTool && !span.check_purpose && <p>Call-specific purpose unavailable in this trace.</p>}
                            {span.evidence_refs?.length ? (
                              <p>Accepted evidence: {span.evidence_refs.map(ref => `${ref.doc_id} p. ${ref.page}`).join(', ')}</p>
                            ) : null}
                            {span.context_chars && (
                              <section className="obs-context">
                                <h3>Request context size (characters)</h3>
                                <dl>{Object.entries(span.context_chars).map(([part, count]) => (
                                  <div key={part}><dt>{words(part)}</dt><dd>{number.format(count)}</dd></div>
                                ))}</dl>
                              </section>
                            )}
                            {isTool && traceId && (
                              <div className="obs-span-links">
                                {requester && visibleIds.has(requester.span_id) && spanLink(requester.span_id, 'Requesting model turn')}
                                {nextTurn && visibleIds.has(nextTurn.span_id) && spanLink(nextTurn.span_id, 'Model turn after retry')}
                              </div>
                            )}
                            {(isTool || span.operation === 'model.request') && traceId && (
                              <ObservationPayloadView spanId={span.span_id} />
                            )}
                            {!traceId && <button className="obs-button" onClick={() => filter('trace', span.trace_id)}>View trace</button>}
                          </div>
                        </details>
                        );
                      })}
                    </div>
                  )}
                </>
              )}
            </section>
          </>
        )}
      </main>
    </div>
  );
}
