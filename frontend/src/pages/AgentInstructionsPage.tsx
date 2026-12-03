import { useEffect, useState } from 'react';
import { BookOpen } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { loadInstructions, ObservationError } from '../api/observability';
import './observability.css';
import './agent-instructions.css';

const groups = [
  { key: 'reference', title: 'Reference' },
  { key: 'prompts', title: 'System prompts' },
  { key: 'skills', title: 'Agent skills' },
] as const;

function label(name: string) {
  const names: Record<string, string> = {
    case_file: 'Case File format',
    verify_lead_system: 'Lead examiner',
    verify_examiner: 'Document examiner',
    verify_report: 'Report writer',
  };
  return names[name] ?? (name.split('/').at(-1) ?? name)
    .replaceAll('_', ' ').replace(/^./, first => first.toUpperCase());
}

const caseFileSections = [
  ['TRANSFERS', 'Transfers', 'Shows the transfer ID, type, date, instrument number, parties, source IDs and verification status. [ROOT] marks where verification begins.'],
  ['PROPERTY TODAY', 'Property today', 'Shows whether encumbrances, revenue records, and tax and approvals have been recorded.'],
  ['DOCUMENTS', 'Documents', 'Shows each document ID, type, filename, examination status and summary. The initial snapshot omits the individual recitals and unexpected findings.'],
  ['REQUESTS TO THE BUYER', 'Document requests', 'Shows the request ID, status, document needed and the transfer or check it belongs to.'],
  ['STILL TO DO', 'Before closing', 'Lists the checks that still need attention before the Lead can finish.'],
] as const;

function CaseFileSnapshot({ text }: { text: string }) {
  return (
    <div className="instruction-snapshot">
      <p>The first Lead Examiner request includes this Case File snapshot. It stays in context on subsequent turns. This example uses synthetic data and the same formatter as the live agent.</p>
      {text.split('\n\n').map(block => {
        const section = caseFileSections.find(([prefix]) => block.startsWith(prefix));
        if (!section) return null;
        const [prefix, title, purpose] = section;
        return (
          <section key={prefix}>
            <h3>{title}</h3>
            <p>{purpose}</p>
            <pre>{block.slice(block.indexOf('\n') + 1)}</pre>
          </section>
        );
      })}
      <details>
        <summary>View exact snapshot text</summary>
        <pre>{text}</pre>
      </details>
    </div>
  );
}

export function AgentInstructionsPage() {
  const [library, setLibrary] = useState<Awaited<ReturnType<typeof loadInstructions>>>();
  const [error, setError] = useState<number>();
  const [params] = useSearchParams();
  useEffect(() => {
    const controller = new AbortController();
    loadInstructions(controller.signal).then(setLibrary).catch((failure: unknown) => {
      if (!controller.signal.aborted) {
        setError(failure instanceof ObservationError ? failure.status : 500);
      }
    });
    return () => controller.abort();
  }, []);

  const entries = groups.flatMap(group => (library?.[group.key] ?? []).map(entry => ({
    ...entry,
    id: `${group.key}/${entry.name}`,
  })));
  const selected = entries.find(entry => entry.id === params.get('document'))
    ?? entries.find(entry => entry.name === 'verify_lead_system') ?? entries[0];

  return (
    <div className="observability">
      <header className="obs-header">
        <div className="obs-shell obs-header-inner">
          <div className="obs-brand"><BookOpen size={18} aria-hidden="true" /> ClearTitle Developer</div>
          <nav className="obs-header-links" aria-label="Developer tools">
            <Link to="/admin/observability">Worker traces</Link>
            <Link to="/admin/architecture">Architecture</Link>
            <Link to="/admin/ocr">OCR viewer</Link>
            <Link to="/app">Back to ClearTitle</Link>
          </nav>
        </div>
      </header>
      <main className="obs-shell instruction-main">
        <h1>Prompts and skills</h1>
        <p>Read the prompts, playbooks and Case File format used by this ClearTitle instance.</p>
        {error === 401 && <p role="status"><Link to="/login">Sign in</Link> with your developer account to read the library.</p>}
        {error === 403 && <p role="status">Developer access required.</p>}
        {error && error !== 401 && error !== 403 && <p role="alert">The instruction library could not be loaded.</p>}
        {!library && !error && <p role="status">Loading instructions…</p>}
        {library && !selected && <p role="status">No prompts or skills are available.</p>}
        {library && selected && (
          <div className="instruction-layout">
            <nav aria-label="Instruction library" className="instruction-index">
              {groups.map(group => (
                <section key={group.key}>
                  <h2>{group.title}</h2>
                  <ul>{library[group.key].map(entry => {
                    const id = `${group.key}/${entry.name}`;
                    return (
                      <li key={id}>
                        <Link to={{ search: new URLSearchParams({ document: id }).toString() }}
                          aria-current={id === selected.id ? 'page' : undefined}>{label(entry.name)}</Link>
                      </li>
                    );
                  })}</ul>
                </section>
              ))}
            </nav>
            <article className="instruction-reader" aria-labelledby="instruction-title">
              <h2 id="instruction-title">{label(selected.name)}</h2>
              {selected.id === 'reference/case_file'
                ? <CaseFileSnapshot text={selected.text} />
                : <pre>{selected.text}</pre>}
            </article>
          </div>
        )}
      </main>
    </div>
  );
}
