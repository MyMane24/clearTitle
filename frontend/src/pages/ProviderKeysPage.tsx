import { useEffect, useState, type FormEvent, type KeyboardEvent } from 'react';
import { KeyRound } from 'lucide-react';
import { Link } from 'react-router-dom';
import {
  changeAgentModel, loadAgentModel, loadModelCatalog, loadProviderKeys, ObservationError, updateProviderKey,
  type AgentModelStatus, type AgentProvider, type CredentialSource, type Provider, type ProviderKeyStatus,
  type ProviderModel,
} from '../api/observability';
import './observability.css';
import './provider-keys.css';

const providers = [
  { id: 'openai', title: 'OpenAI', usage: 'Document classification and OpenAI or Luna agent runs.' },
  { id: 'gemini', title: 'Gemini', usage: 'Agent runs when Gemini is selected.' },
  { id: 'sarvam', title: 'Sarvam', usage: 'Document OCR.' },
] as const;

const sourceLabels = {
  dashboard: 'Saved in dashboard',
  environment: 'Set by environment',
  missing: 'Key needed',
};

const modelOptions: Record<AgentProvider, readonly (readonly [string, string])[]> = {
  openai: [
    ['gpt-6-luna', 'GPT-6 Luna'],
    ['gpt-6.1-terra', 'GPT-6.1 Terra'],
    ['gpt-5.4', 'GPT-5.4'],
    ['gpt-5.4-mini', 'GPT-5.4 mini'],
  ],
  gemini: [
    ['gemini-3.8-flash', 'Gemini 3.8 Flash'],
    ['gemini-3.6-flash', 'Gemini 3.6 Flash'],
    ['gemini-3.5-flash-lite', 'Gemini 3.5 Flash-Lite'],
    ['gemini-3.1-pro-preview', 'Gemini 3.1 Pro (preview)'],
  ],
};

function AgentModelForm({ keyRevision }: { keyRevision: number }) {
  const [current, setCurrent] = useState<AgentModelStatus>();
  const [provider, setProvider] = useState<AgentProvider>('openai');
  const [choice, setChoice] = useState('');
  const [input, setInput] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState(false);
  const [catalog, setCatalog] = useState<{ provider: AgentProvider; models: ProviderModel[] }>();
  const model = input === choice ? choice : '';
  const liveModels = catalog?.provider === provider ? catalog.models : undefined;
  const options = new Map<string, string>(
    liveModels?.length ? liveModels.map(({ id, label }) => [id, label]) : modelOptions[provider],
  );
  if (current?.provider === provider && !options.has(current.model)) {
    options.set(current.model, current.model + ' (current)');
  }
  const query = input === choice ? '' : input.trim();
  const terms = query.toLowerCase().split(/[\s_-]+/).filter(Boolean);
  const matches = [...options].filter(([id, name]) => {
    const text = (id + ' ' + name).toLowerCase();
    return terms.every(term => text.includes(term));
  });
  if (!matches.length && /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(query)) {
    matches.push([query, 'Use custom ID: ' + query]);
  }

  function pick(id: string) {
    setChoice(id);
    setInput(id);
    setOpen(false);
    setActive(-1);
  }

  function navigate(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Escape') {
      setOpen(false);
      setActive(-1);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setOpen(true);
      const next = Math.max(0, Math.min(matches.length - 1, active + (event.key === 'ArrowDown' ? 1 : -1)));
      setActive(next);
      document.getElementById('agent-model-option-' + next)?.scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'Enter' && open) {
      event.preventDefault();
      const match = matches[active] ?? (matches.length === 1 ? matches[0] : undefined);
      if (match) pick(match[0]);
    }
  }

  function show(selection: AgentModelStatus) {
    setCurrent(selection);
    setProvider(selection.provider);
    pick(selection.model);
  }

  useEffect(() => {
    const controller = new AbortController();
    loadAgentModel(controller.signal).then(show).catch(() => {
      if (!controller.signal.aborted) setMessage('Agent model settings are unavailable.');
    });
    return () => controller.abort();
  }, []);

  const updatesEnabled = current?.updates_enabled;
  useEffect(() => {
    if (!updatesEnabled) return;
    const controller = new AbortController();
    loadModelCatalog(provider, controller.signal).then(models => {
      if (!controller.signal.aborted) setCatalog({ provider, models });
    }).catch(() => {
      if (!controller.signal.aborted) setCatalog({ provider, models: [] });
    });
    return () => controller.abort();
  }, [provider, updatesEnabled, keyRevision]);

  async function save(reset = false) {
    setPending(true);
    setMessage('');
    try {
      await changeAgentModel(reset ? undefined : { provider, model: model.trim() });
      show(await loadAgentModel());
      setMessage(reset ? 'Environment model settings restored.' : 'Model saved for new agent runs.');
    } catch (failure) {
      setMessage(failure instanceof ObservationError && failure.status === 422
        ? 'Enter a valid model ID.'
        : 'Could not update the agent model.');
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="provider-key-row" aria-labelledby="agent-model-title">
      <div>
        <h2 id="agent-model-title">Agent model</h2>
        <p>Choose the provider and model for new title-chain and verification runs.</p>
        {current && <p className="provider-key-source">
          Current model: {current.model} ({sourceLabels[current.source]})
        </p>}
      </div>
      <form onSubmit={event => { event.preventDefault(); void save(); }}>
        {current?.updates_enabled && <>
          <label htmlFor="agent-provider">Provider</label>
          <select id="agent-provider" value={provider} disabled={pending}
            onChange={event => {
              setProvider(event.target.value as AgentProvider);
              setCatalog(undefined);
              pick('');
              setMessage('');
            }}>
            <option value="openai">OpenAI (includes Luna)</option>
            <option value="gemini">Gemini</option>
          </select>
          <label htmlFor="agent-model">Model</label>
          <div className="provider-model-picker">
            <input id="agent-model" role="combobox" aria-autocomplete="list"
              aria-expanded={open} aria-controls="agent-model-options"
              aria-activedescendant={open && matches[active] ? 'agent-model-option-' + active : undefined}
              placeholder="Search or enter a model ID" value={input} disabled={pending}
              autoComplete="off" maxLength={200} spellCheck={false}
              onFocus={() => setOpen(true)} onClick={() => setOpen(true)}
              onBlur={() => { setOpen(false); setActive(-1); }}
              onKeyDown={navigate}
              onChange={event => { setInput(event.target.value); setOpen(true); setActive(-1); }} />
            {open && <ul id="agent-model-options" role="listbox" aria-label="Matching models">
              {matches.map(([id, name], index) => (
                <li key={id} id={'agent-model-option-' + index} role="option"
                  aria-selected={index === active || (active === -1 && id === choice)}
                  onMouseDown={event => event.preventDefault()} onClick={() => pick(id)}>
                  {name}
                </li>
              ))}
              {!matches.length && <li role="presentation">No matching models.</li>}
            </ul>}
          </div>
          <p role="status">{open && query
            ? matches.length + (matches.length === 1 ? ' option' : ' options')
            : liveModels === undefined
              ? 'Loading the provider catalog…'
              : liveModels.length
                ? 'ClearTitle agents require tool calling and structured outputs.'
                : 'Provider catalog unavailable. Check the provider key or enter a custom model ID.'}</p>
          <div className="provider-key-controls">
            <button className="obs-button" disabled={pending || !model.trim()}>Save model</button>
            {current.source === 'dashboard' && <button type="button" className="obs-button"
              disabled={pending} onClick={() => void save(true)}>Use environment defaults</button>}
          </div>
        </>}
        {message && <p role="status">{message}</p>}
      </form>
    </section>
  );
}

function KeyForm({ provider, source, onSaved }: {
  provider: typeof providers[number];
  source: CredentialSource;
  onSaved: (id: Provider) => void;
}) {
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const key = String(new FormData(form).get('key') ?? '').trim();
    if (!key) return;
    setPending(true);
    setMessage('');
    try {
      await updateProviderKey(provider.id, key);
      onSaved(provider.id);
      setMessage('Key saved. New jobs can use it.');
    } catch (error) {
      setMessage(error instanceof ObservationError && error.status === 400
        ? 'Enter a valid API key.'
        : 'The key could not be saved.');
    } finally {
      form.reset();
      setPending(false);
    }
  }

  return (
    <section className="provider-key-row" aria-labelledby={provider.id + '-title'}>
      <div>
        <h2 id={provider.id + '-title'}>{provider.title}</h2>
        <p>{provider.usage}</p>
        <p className="provider-key-source">{sourceLabels[source]}</p>
      </div>
      <form onSubmit={save} autoComplete="off">
        <label htmlFor={provider.id + '-key'}>New {provider.title} API key</label>
        <div className="provider-key-controls">
          <input id={provider.id + '-key'} name="key" type="password" maxLength={2048}
            required autoComplete="new-password" spellCheck={false} disabled={pending} />
          <button className="obs-button" disabled={pending}>{pending ? 'Saving…' : 'Save key'}</button>
        </div>
        {message && <p role="status">{message}</p>}
      </form>
    </section>
  );
}

export function ProviderKeysPage() {
  const [status, setStatus] = useState<ProviderKeyStatus>();
  const [error, setError] = useState<number>();
  const [keyRevision, setKeyRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    loadProviderKeys(controller.signal).then(setStatus).catch((failure: unknown) => {
      if (!controller.signal.aborted) setError(failure instanceof ObservationError ? failure.status : 500);
    });
    return () => controller.abort();
  }, []);

  function markSaved(id: Provider) {
    setStatus(current => current && ({ ...current, providers: { ...current.providers, [id]: 'dashboard' } }));
    if (id !== 'sarvam') setKeyRevision(current => current + 1);
  }

  return (
    <div className="observability provider-keys">
      <header className="obs-header">
        <div className="obs-shell obs-header-inner">
          <div className="obs-brand"><KeyRound size={18} aria-hidden="true" /> ClearTitle Developer</div>
          <nav className="obs-header-links" aria-label="Developer tools">
            <Link to="/admin/observability">Worker traces</Link>
            <Link to="/admin/instructions">Prompts and skills</Link>
            <Link to="/app">Back to ClearTitle</Link>
          </nav>
        </div>
      </header>
      <main className="obs-shell provider-key-main">
        <h1>Provider keys</h1>
        <p>Choose the agent model and replace the keys used by providers.</p>
        {error === 401 && <p><Link to="/login">Sign in</Link> with your developer account.</p>}
        {error === 403 && <p>Developer access required.</p>}
        {error !== undefined && error !== 401 && error !== 403 && <p role="alert">Provider settings are unavailable.</p>}
        {!status && error === undefined && <p role="status">Loading provider settings…</p>}
        {status && !status.updates_enabled && <p role="status">Set PROVIDER_KEYS_ENCRYPTION_KEY for the API and worker to enable key updates.</p>}
        {status && <AgentModelForm keyRevision={keyRevision} />}
        {status?.updates_enabled && providers.map(provider =>
          <KeyForm key={provider.id} provider={provider} source={status.providers[provider.id]} onSaved={markSaved} />)}
      </main>
    </div>
  );
}
