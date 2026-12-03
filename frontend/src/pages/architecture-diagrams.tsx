import { ArrowDown, ArrowRight, ArrowUpRight, Database, FolderOpen } from 'lucide-react';

type Rows = readonly (readonly string[])[];

const systemNodes = [
  [16, 151, 155, 'Browser', 'ClearTitle workspace'],
  [235, 151, 142, 'FastAPI', 'Cases and reports'],
  [440, 151, 142, 'Redis', 'Celery job queue'],
  [645, 151, 145, 'Celery worker', 'Pipeline and agents'],
  [865, 97, 154, 'Sarvam', 'Document OCR'],
  [865, 218, 154, 'Model provider', 'Classification and agents'],
] as const;

export function SystemArchitectureDiagram() {
  return (
    <figure className="architecture-figure">
      <figcaption>System architecture</figcaption>
      <div className="architecture-table-scroll" tabIndex={0} role="region" aria-label="Scrollable system diagram">
        <svg className="architecture-topology" viewBox="0 0 1040 330" role="img"
          aria-labelledby="clear-title-topology-title clear-title-topology-description">
          <title id="clear-title-topology-title">ClearTitle system architecture</title>
          <desc id="clear-title-topology-description">
            The browser exchanges HTTP requests and results with FastAPI. FastAPI queues
            jobs in Redis for Celery. FastAPI and Celery read and write MySQL and shared files.
            Celery calls Sarvam for OCR and the configured model provider for classification and agents.
          </desc>
          <defs>
            <marker id="clear-title-topology-arrow" viewBox="0 0 10 10" refX="9" refY="5"
              markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M 0 0 L 10 5 L 0 10 Z" />
            </marker>
          </defs>
          <g className="architecture-topology-edges">
            <path d="M 172 182 H 233" markerStart="url(#clear-title-topology-arrow)" />
            <path d="M 378 182 H 438" />
            <path d="M 583 182 H 643" />
            <path d="M 306 149 C 306 95, 386 57, 457 57" markerStart="url(#clear-title-topology-arrow)" />
            <path d="M 717 149 C 717 95, 642 57, 565 57" markerStart="url(#clear-title-topology-arrow)" />
            <path d="M 791 169 C 827 169, 827 128, 863 128" markerStart="url(#clear-title-topology-arrow)" />
            <path d="M 791 196 C 827 196, 827 249, 863 249" markerStart="url(#clear-title-topology-arrow)" />
            <path d="M 306 214 C 306 285, 387 288, 456 288" markerStart="url(#clear-title-topology-arrow)" />
            <path d="M 717 214 C 717 285, 635 288, 566 288" markerStart="url(#clear-title-topology-arrow)" />
          </g>
          <g className="architecture-topology-labels">
            <text x="203" y="170">HTTP</text>
            <text x="408" y="170">Enqueue</text>
            <text x="613" y="170">Dispatch</text>
          </g>
          {systemNodes.map(([x, y, width, name, detail]) => (
            <g key={name} transform={'translate(' + x + ' ' + y + ')'}>
              <rect width={width} height="62" rx="4" />
              <text x={width / 2} y="25">{name}</text>
              <text className="architecture-topology-detail" x={width / 2} y="45">{detail}</text>
            </g>
          ))}
          <g>
            <path className="architecture-topology-database" d="M 458 36 V 75 C 458 92, 564 92, 564 75 V 36 Z" />
            <ellipse cx="511" cy="36" rx="53" ry="12" />
            <text x="511" y="65">MySQL</text>
          </g>
          <g>
            <rect x="457" y="266" width="108" height="44" rx="4" />
            <text x="511" y="294">Shared files</text>
          </g>
        </svg>
      </div>
    </figure>
  );
}

export function ArchitectureTable({ headers, rows, label }: {
  headers: readonly string[];
  rows: Rows;
  label: string;
}) {
  return (
    <div className="architecture-table-scroll" tabIndex={0} role="region" aria-label={label}>
      <table className="architecture-table">
        <thead><tr>{headers.map(header => <th key={header} scope="col">{header}</th>)}</tr></thead>
        <tbody>{rows.map(([name, ...cells]) => (
          <tr key={name}><th scope="row">{name}</th>{cells.map((cell, index) => <td key={headers[index + 1]}>{cell}</td>)}</tr>
        ))}</tbody>
      </table>
    </div>
  );
}

export function SystemDependencies() {
  return (
    <div className="architecture-dependencies">
      <div><Database size={18} aria-hidden="true" /><span><strong>MySQL</strong>API and worker read and write cases</span></div>
      <div><FolderOpen size={18} aria-hidden="true" /><span><strong>Shared files</strong>API and worker access PDFs and artifacts</span></div>
      <div><ArrowUpRight size={18} aria-hidden="true" /><span><strong>External services</strong>Worker calls Sarvam OCR and the configured model provider</span></div>
    </div>
  );
}

export function RuntimeFlow({ label, steps }: { label: string; steps: Rows }) {
  return (
    <ol className="architecture-runtime-flow" aria-label={label}>
      {steps.map(([title, description], index) => (
        <li key={title}><span className="architecture-step-no">{index + 1}</span><div><strong>{title}</strong><p>{description}</p></div></li>
      ))}
    </ol>
  );
}

export function PipelineDiagram() {
  return (
    <figure className="architecture-figure">
      <figcaption>Document pipeline and batch completion</figcaption>
      <p>Each PDF runs the same five stages. Finalize is the sixth step at the batch level and runs once after all document chains finish.</p>
      <RuntimeFlow label="Five stages per PDF" steps={[
        ['Preprocess', 'Prepare the uploaded PDF for OCR.'],
        ['OCR', 'Send chunks to Sarvam and collect recognized pages.'],
        ['Merge', 'Assemble page text in document order.'],
        ['Classify', 'Identify the document type and produce a short summary.'],
        ['Persist', 'Save the structured document state and merged OCR.'],
      ]} />
      <div className="architecture-join"><ArrowDown size={18} aria-hidden="true" /><span>Wait for all document chains</span></div>
      <div className="architecture-branch">
        <strong>6. Finalize the case</strong>
        <p>Recompute status and release the pipeline lock.</p>
        <div className="architecture-dependencies">
          <div><ArrowRight size={18} aria-hidden="true" /><span><strong>Phase A</strong>Queue a chain build when ready documents are available.</span></div>
          <div><ArrowRight size={18} aria-hidden="true" /><span><strong>Incremental Phase B</strong>When verification owns the chain, check new evidence instead of automatically rebuilding it.</span></div>
        </div>
      </div>
    </figure>
  );
}

const sequenceActors = ['Browser', 'FastAPI', 'Redis', 'Worker', 'MySQL'] as const;
const sequence = [
  [0, 1, 'Upload PDFs and start processing'],
  [1, 4, 'Save case and document records'],
  [1, 2, 'Queue the document chains'],
  [2, 3, 'Dispatch stages and finalize'],
  [3, 4, 'Save OCR, document status and Phase A chain'],
  [0, 1, 'Poll status and load the chain'],
  [0, 1, 'Start Phase B verification'],
  [1, 2, 'Queue the verification job'],
  [2, 3, 'Dispatch verification and report writing'],
  [3, 4, 'Save the Case File, run events and report'],
  [0, 1, 'Load the report or download the PDF'],
] as const;

export function CaseSequence() {
  return (
    <figure className="architecture-figure">
      <figcaption>Sequence of a new case</figcaption>
      <div className="architecture-table-scroll" tabIndex={0} role="region" aria-label="Case sequence diagram">
        <div className="architecture-sequence">
          <div className="architecture-sequence-head">{sequenceActors.map(actor => <strong key={actor}>{actor}</strong>)}</div>
          <ol>{sequence.map(([from, to, message], index) => (
            <li key={message} aria-label={sequenceActors[from] + ' to ' + sequenceActors[to] + ': ' + message}>
              <span className={'architecture-message' + (index === 6 ? ' architecture-message-phase' : '')}
                style={{ gridColumn: (from * 2 + 2) + ' / ' + (to * 2 + 2) }}>
                {message}
              </span>
            </li>
          ))}</ol>
        </div>
      </div>
      <ol className="architecture-sequence-mobile" aria-label="Case sequence diagram">
        {sequence.map(([from, to, message]) => (
          <li key={message}>
            <strong>{sequenceActors[from]} <ArrowRight size={14} aria-label="to" /> {sequenceActors[to]}</strong>
            <span>{message}</span>
          </li>
        ))}
      </ol>
      <p>The browser can continue polling while the worker runs. The case sequence resumes from saved records if the user returns later.</p>
    </figure>
  );
}

export function DatabaseDiagram() {
  return (
    <figure className="architecture-figure">
      <figcaption>MySQL case relationships</figcaption>
      <div className="architecture-branch">
        <strong>users → cases</strong>
        <p>One account can own many cases. The case owner is nullable.</p>
      </div>
      <div className="architecture-join"><ArrowDown size={18} aria-hidden="true" /><span>Connected by case ID</span></div>
      <div className="architecture-entities">
        {[
          ['Documents', 'Many per case'],
          ['Title chain', 'Up to one per case'],
          ['Case File', 'Up to one per case'],
          ['Verification runs', 'Many per case'],
          ['Report versions', 'Many per case'],
          ['Verification events', 'Many per run'],
        ].map(([name, cardinality]) => <div key={name}><strong>{name}</strong><span>{cardinality}</span></div>)}
      </div>
      <p>These are logical relationships in the application. The event rows carry both a case ID and a run ID.</p>
    </figure>
  );
}
