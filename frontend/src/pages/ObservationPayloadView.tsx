import { useEffect, useState } from 'react';
import { loadObservationPayload, type ObservationPayload } from '../api/observability';
import { ChevronDown } from 'lucide-react';
import { payloadSections, type PayloadSection } from './observationPayload';

function PayloadDisclosure({ section }: { section: PayloadSection }) {
  const [expanded, setExpanded] = useState(false);
  return <details className="obs-payload-section" onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary><ChevronDown size={14} aria-hidden="true" /><span>{section.label}</span></summary>
    {expanded && (section.children ? <PayloadSections sections={section.children} />
      : <pre tabIndex={0} aria-label={section.label}>{section.text}</pre>)}
  </details>;
}

function PayloadSections({ sections }: { sections: PayloadSection[] }) {
  return <div className="obs-payload-sections">
    {sections.map((section, index) => <PayloadDisclosure key={`${section.label}-${index}`} section={section} />)}
  </div>;
}

function PayloadContent({ spanId }: { spanId: string }) {
  const [result, setResult] = useState<ObservationPayload | 'error'>();

  useEffect(() => {
    const controller = new AbortController();
    loadObservationPayload(spanId, controller.signal)
      .then(payload => { if (!controller.signal.aborted) setResult(payload); })
      .catch(() => { if (!controller.signal.aborted) setResult('error'); });
    return () => controller.abort();
  }, [spanId]);

  if (!result) return <p role="status">Loading captured payload…</p>;
  if (result === 'error') return <p role="alert">Couldn’t load the payload. Close and reopen it to retry.</p>;
  if (!result.input && !result.output) {
    return <p>No retained payload. Capture applies only to selected cases and expires after 24 hours.</p>;
  }
  return <div className="obs-payload-content">
    {(['input', 'output'] as const).map(section => {
      const part = result[section];
      const sections = part ? payloadSections(part.text, section) : [];
      return <section key={section}>
        <h4>{section === 'input' ? 'Input' : 'Output'}</h4>
        {part ? <>
          {part.truncated && <p>Truncated to the first 256 KiB.</p>}
          <PayloadSections sections={sections} />
        </> : <p>This section was not captured.</p>}
      </section>;
    })}
  </div>;
}

export function ObservationPayloadView({ spanId }: { spanId: string }) {
  const [open, setOpen] = useState(false);
  return <div className="obs-payload">
    <button className="obs-button" aria-expanded={open} onClick={() => setOpen(value => !value)}>
      {open ? 'Hide payload' : 'Inspect input and output'}
    </button>
    {open && <PayloadContent key={spanId} spanId={spanId} />}
  </div>;
}
