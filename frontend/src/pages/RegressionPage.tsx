import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { getToken } from '../api/backend';
import './observability.css';

interface Result {
  scenario: string; provider: string; model: string; passed: boolean;
  instruction_revision: string;
  expected_opinion: string; actual_opinion: string;
  expected_finding: string; findings: string[]; citations: string[];
  expected_request: string; requests: string[];
  model_requests: number; retries: number; input_tokens: number; output_tokens: number;
}

const historyKey = 'cleartitle-synthetic-regressions-v1';

async function request<T>(options: RequestInit = {}): Promise<T> {
  const token = getToken();
  if (!token) throw new Error('Sign in with a developer account.');
  const response = await fetch('/api/admin/observability/regressions', {
    ...options,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    cache: 'no-store',
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(typeof error.detail === 'string' ? error.detail : 'The evaluation could not be loaded.');
  }
  return response.json();
}

export function RegressionPage() {
  const [scenarios, setScenarios] = useState<string[]>([]);
  const [selected, setSelected] = useState('');
  const [live, setLive] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const [results, setResults] = useState<Result[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    request<{ scenarios: string[] }>({ signal: controller.signal }).then(data => {
      setScenarios(data.scenarios);
      setSelected(data.scenarios.includes('grant-permission-wrong-hissa')
        ? 'grant-permission-wrong-hissa' : data.scenarios[0] || '');
      try { setResults(JSON.parse(sessionStorage.getItem(historyKey) || '[]')); } catch { /* optional history */ }
    }).catch(error => { if (!controller.signal.aborted) setMessage(error.message); });
    return () => controller.abort();
  }, []);
  useEffect(() => {
    if (results.length) {
      try { sessionStorage.setItem(historyKey, JSON.stringify(results)); } catch { /* optional history */ }
    }
  }, [results]);

  async function run(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setMessage('');
    try {
      const result = await request<Result>({ method: 'POST', body: JSON.stringify({ scenario: selected, live }) });
      setResults(previous => [result, ...previous].slice(0, 20));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The evaluation failed.');
    } finally {
      setPending(false);
    }
  }

  return <div className="observability">
    <header className="obs-header"><div className="obs-shell obs-header-inner">
      <div className="obs-brand">ClearTitle Developer</div>
      <nav className="obs-header-links" aria-label="Developer tools">
        <Link to="/admin/observability">Worker traces</Link><Link to="/admin/provider-keys">Provider keys</Link>
      </nav>
    </div></header>
    <main className="obs-shell obs-main">
      <h1>Regression checks</h1>
      <p>Run the same synthetic case against different agent configurations and compare results during this session.</p>
      {scenarios.length > 0 && <form className="obs-toolbar" onSubmit={run}>
        <label> Synthetic case <select value={selected} disabled={pending}
          onChange={event => setSelected(event.target.value)}>
          {scenarios.map(name => <option key={name} value={name}>{name.replaceAll('-', ' ')}</option>)}
        </select></label>
        <label><input type="checkbox" checked={live} disabled={pending}
          onChange={event => setLive(event.target.checked)} /> Use current live model (billable)</label>
        <button className="obs-button" disabled={pending || !selected}>
          {pending ? 'Running…' : live ? 'Run live evaluation' : 'Run scripted check'}
        </button>
      </form>}
      {message && <p role="alert">{message} {!getToken() && <Link to="/login">Go to sign in</Link>}</p>}
      {results.map((result, index) => <section className="obs-ledger" key={results.length - index}>
        <div className="obs-ledger-header">
          <h2>{result.scenario.replaceAll('-', ' ')}</h2>
          <span>{result.provider} / {result.model} · {result.passed ? 'Passed' : 'Needs review'}</span>
        </div>
        <div className="obs-ledger-header">
          <span>Expected {result.expected_opinion} · Actual {result.actual_opinion}</span>
          <span>{result.model_requests} requests · {result.retries} retries</span>
          <span>{result.input_tokens.toLocaleString()} input · {result.output_tokens.toLocaleString()} output tokens</span>
          <span>Instructions {result.instruction_revision}</span>
        </div>
        <details className="obs-ledger-header">
          <summary>Findings, citations and document requests</summary>
          <dl>
            <dt>Expected finding</dt><dd>{result.expected_finding || 'None'}</dd>
            <dt>Recorded findings</dt><dd>{result.findings.join(' / ') || 'None'}</dd>
            <dt>Evidence</dt><dd>{result.citations.join(' / ') || 'None'}</dd>
            <dt>Expected request</dt><dd>{result.expected_request || 'None'}</dd>
            <dt>Recorded requests</dt><dd>{result.requests.join(' / ') || 'None'}</dd>
          </dl>
        </details>
      </section>)}
    </main>
  </div>;
}
