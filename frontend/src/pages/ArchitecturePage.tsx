import { useEffect, useState } from 'react';
import { ArrowRight, Workflow } from 'lucide-react';
import { Link } from 'react-router-dom';
import { checkDeveloperAccess, ObservationError } from '../api/observability';
import { ArchitectureTable, CaseSequence, DatabaseDiagram, PipelineDiagram, RuntimeFlow, SystemArchitectureDiagram, SystemDependencies } from './architecture-diagrams';
import './observability.css';
import './architecture.css';

const chapters = [
  { id: 'overview', title: 'System overview', intro: 'React sends requests to FastAPI and polls for updates. FastAPI checks access and schedules work. Celery workers process documents and run the agents. The API and worker share MySQL and the local file mounts.' },
  { id: 'stack', title: 'Tech stack' },
  { id: 'pipeline', title: 'Document pipeline' },
  { id: 'sequence', title: 'Case sequence' },
  { id: 'phases', title: 'Phase A and Phase B' },
  { id: 'runtime', title: 'From PDF to report', rows: [
    ['Upload and queue', 'The API creates case and document records. Each PDF gets its own pipeline, so documents can process in parallel.'],
    ['Process each PDF', 'Preprocess prepares the PDF. Sarvam OCR reads the chunks, then merge assembles page text. Classify identifies the document type and writes a short summary. Persist saves the document for analysis.'],
    ['Finalize the batch', 'The worker recomputes case status when the documents finish. Ready documents trigger Phase A. When Phase B already owns the working chain, processing a requested upload can trigger incremental verification.'],
    ['Build the chain', 'Phase A reads the history documents end to end and follows relevant deed recitals. Code checks full-read coverage before accepting the chain. If there are no history documents, the case pauses and asks for an encumbrance certificate.'],
    ['Verify the evidence', 'The user starts Phase B from the workspace. The Lead Examiner reviews transfers from the marked root to the present holder, checks current conditions, and records evidence in the Case File. The application creates upload requests from missing proof.'],
    ['Publish the report', 'After closure checks pass, the report writer uses the saved findings and the computed opinion. The API serves the report and renders its downloadable PDF.'],
  ] },
  { id: 'agents', title: 'Agent responsibilities', rows: [
    ['Title Chain', 'Reconstructs reported ownership transfers. An EC can support a reported link in Phase A.'],
    ['Lead Examiner', 'Checks each transfer and the property today. An EC can guide the search and show registered encumbrances. It cannot prove a conveyance.'],
    ['Document Examiner', 'Reads one complete document and returns structured facts with page quotes. The Lead uses those facts as citations.'],
    ['Report writer', 'Explains the verified results and carries through material defects, conditions and limitations.'],
  ] },
  { id: 'storage', title: 'Storage and state', rows: [
    ['MySQL', 'Stores users, cases, documents and merged OCR, title chains, verification Case Files, runs, events and report versions.'],
    ['Redis', 'Carries Celery jobs and transient progress, locks and bounded worker traces.'],
    ['File mounts', 'uploads/ holds uploaded files. outputs/ holds processing artifacts. The API and worker share both mounts.'],
    ['Case File', 'The saved verification state survives between runs. The Lead starts with a compact text snapshot and can retrieve numbered document facts or refresh the view through its tools.'],
  ] },
  { id: 'diagnose', title: 'Trace a case', intro: 'The API checks case access. Developer tools require a signed-in account on the developer allowlist.', rows: [
    ['Find the run', 'Filter Worker traces by case, then open the document stage, Phase A build or Phase B run.'],
    ['Follow the calls', 'Inspect the requesting model, targeted document, purpose, outcome and retries. For cases with payload capture enabled, inspect the retained inputs and outputs.'],
    ['Compare the evidence', 'Use the OCR viewer to check the cited page if a reported finding is unclear. A trace shows what ran. The cited document shows what the system relied on.'],
  ] },
  { id: 'code', title: 'Code map', rows: [
    ['frontend/src/dashboard/', 'Upload, progress, results and report screens.'],
    ['backend/routers/', 'HTTP routes, validation and access checks.'],
    ['backend/workers/', 'Celery entry points, document stages and batch finalization.'],
    ['backend/services/chain_builder.py', 'Phase A tools, validation and chain assembly.'],
    ['backend/services/verification/', 'Phase B agents, Case File, evidence tools, gates and reports.'],
    ['backend/database/repositories/', 'Database reads and writes.'],
    ['backend/prompts/ and backend/skills/', 'Versioned prompts and runtime playbooks.'],
  ] },
  { id: 'local', title: 'Local runtime', intro: 'Docker Compose runs the API, worker, MySQL and Redis. The app listens on port 8000. The React bundle is built into the API image.' },
] as const;

const services = [
  ['Browser', 'React workspace'],
  ['FastAPI', 'HTTP and access'],
  ['Redis', 'Celery queue'],
  ['Celery worker', 'OCR and agents'],
] as const;

const stack = [
  ['Web app', 'React, TypeScript, Vite, Tailwind CSS', 'Case workspace and developer dashboard'],
  ['HTTP API', 'Python 3.11, FastAPI', 'Authentication, case APIs, queueing and PDF download'],
  ['Background work', 'Celery, Redis', 'Per-document pipelines, agent jobs and locks'],
  ['OCR', 'Sarvam', 'Scanned pages to text'],
  ['Language models', 'Pydantic AI, OpenAI or Gemini via configuration', 'Structured output, evidence tools and agent delegation'],
  ['Persistent data', 'MySQL', 'Cases, evidence state, runs and reports'],
  ['Local runtime', 'Docker Compose', 'API, worker, database and queue services'],
] as const;

const schema = [
  ['users', 'id; unique email', 'Account identity'],
  ['cases', 'id; indexed user_id', 'Owner, processing state and counters'],
  ['documents', 'id; unique (case_id, doc_id)', 'Type, OCR text, file paths and processing status'],
  ['title_chains', 'id; unique case_id', 'Phase A identity, chain, sources and status'],
  ['verification_case_files', 'case_id', 'Current Case File JSON and revision'],
  ['verification_runs', 'id; indexed (case_id, started_at)', 'Run kind, status, usage and errors'],
  ['verification_events', 'id; indexed (case_id, id)', 'Progress event, run_id, kind and optional reference'],
  ['due_diligence_reports', 'id; unique (case_id, version)', 'Versioned opinion and report JSON'],
] as const;

const phaseA = [
  ['Select history records', 'Read every uploaded history record. Pause for an EC if no history record is available.'],
  ['Identify the property', 'Use the latest reported sale or a supported fallback to fix the target parcel.'],
  ['Trace ownership backward', 'Follow earlier history and open relevant deeds for recitals or ambiguities.'],
  ['Validate and save', 'Enforce full reads for selected documents, then save ordered transfers, citations and identity.'],
] as const;

const phaseB = [
  ['Prepare the Case File', 'Seed from Phase A or resume the saved record. Give the Lead a compact snapshot.'],
  ['Examine and record', 'The Lead delegates full-document examinations and records transfer and current-property findings.'],
  ['Check completion', 'Citations, unresolved findings and missing proof feed the closure checks. Missing documents become requests.'],
  ['Save the report', 'Compute the required opinion, write the report and store the version. Requested uploads can reopen linked checks.'],
] as const;

function ArchitectureGuide() {
  return (
    <div className="architecture-grid">
      <nav aria-label="Guide chapters" className="architecture-index">
        <h2>On this page</h2>
        <ol>{chapters.map(({ id, title }) => <li key={id}><a href={'#' + id}>{title}</a></li>)}</ol>
      </nav>
      <article className="architecture-guide">
        {chapters.map(chapter => (
          <section key={chapter.id} id={chapter.id} aria-labelledby={chapter.id + '-title'}>
            <h2 id={chapter.id + '-title'}>{chapter.title}</h2>
            {'intro' in chapter && <p>{chapter.intro}</p>}
            {chapter.id === 'overview' && <>
              <ol className="architecture-flow" aria-label="Request path">
                {services.map(([name, detail], index) => (
                  <li key={name}>
                    <strong>{name}</strong><span>{detail}</span>
                    {index < services.length - 1 && <ArrowRight size={16} aria-hidden="true" />}
                  </li>
                ))}
              </ol>
              <SystemDependencies />
              <SystemArchitectureDiagram />
            </>}
            {chapter.id === 'stack' && <ArchitectureTable label="Technology stack" headers={['Layer', 'Technology', 'Responsibility']} rows={stack} />}
            {chapter.id === 'pipeline' && <PipelineDiagram />}
            {chapter.id === 'sequence' && <CaseSequence />}
            {chapter.id === 'phases' && <div className="architecture-phase-grid">
              <figure className="architecture-figure"><figcaption>Phase A — Reconstruct title</figcaption><RuntimeFlow label="Phase A runtime" steps={phaseA} /></figure>
              <figure className="architecture-figure"><figcaption>Phase B — Verify and report</figcaption><RuntimeFlow label="Phase B runtime" steps={phaseB} /></figure>
            </div>}
            {chapter.id === 'storage' && <>
              <DatabaseDiagram />
              <ArchitectureTable label="MySQL schema" headers={['Table', 'Primary and lookup keys', 'What it stores']} rows={schema} />
            </>}
            {'rows' in chapter && (chapter.id === 'runtime' || chapter.id === 'diagnose'
              ? <ol className="architecture-steps">{chapter.rows.map(([label, description]) =>
                <li key={label}><h3>{label}</h3><p>{description}</p></li>)}</ol>
              : <dl className="architecture-rows">{chapter.rows.map(([label, description]) =>
                <div key={label}><dt>{chapter.id === 'code' ? <code>{label}</code> : label}</dt><dd>{description}</dd></div>)}</dl>
            )}
            {chapter.id === 'agents' && <div className="architecture-links">
              <Link to="/admin/instructions">Read prompts and skills</Link>
              <Link to="/admin/instructions?document=reference%2Fcase_file">See the Case File format</Link>
            </div>}
            {chapter.id === 'diagnose' && <div className="architecture-links">
              <Link to="/admin/observability">Open Worker traces</Link>
              <Link to="/admin/ocr">Open OCR viewer</Link>
            </div>}
            {chapter.id === 'local' && <pre><code>{[
              'docker compose up --build',
              'docker compose ps',
              'docker compose logs -f worker',
            ].join('\n')}</code></pre>}
          </section>
        ))}
      </article>
    </div>
  );
}

export function ArchitecturePage() {
  const [access, setAccess] = useState<number>();
  useEffect(() => {
    const controller = new AbortController();
    checkDeveloperAccess(controller.signal).then(() => setAccess(204)).catch((error: unknown) => {
      if (!controller.signal.aborted) setAccess(error instanceof ObservationError ? error.status : 500);
    });
    return () => controller.abort();
  }, []);

  return (
    <div className="observability architecture">
      <header className="obs-header">
        <div className="obs-shell obs-header-inner">
          <div className="obs-brand"><Workflow size={18} aria-hidden="true" /> ClearTitle Developer</div>
          <nav className="obs-header-links" aria-label="Developer tools">
            <Link to="/admin/observability">Worker traces</Link>
            <Link to="/admin/instructions">Prompts and skills</Link>
            <Link to="/app">Back to ClearTitle</Link>
          </nav>
        </div>
      </header>
      <main className="obs-shell architecture-main">
        <header className="architecture-heading">
          <h1>How ClearTitle works</h1>
          <p>From uploaded property documents to the title investigation report.</p>
        </header>
        {access === 204 && <ArchitectureGuide />}
        {access === undefined && <p role="status">Checking developer access…</p>}
        {access === 401 && <p><Link to="/login">Sign in</Link> with your developer account to open the guide.</p>}
        {access === 403 && <p>Developer access required.</p>}
        {access !== undefined && ![204, 401, 403].includes(access) && <p role="alert">Developer access could not be checked.</p>}
      </main>
    </div>
  );
}
