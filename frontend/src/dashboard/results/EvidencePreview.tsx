import React, { useEffect, useRef, useState } from 'react';
import { Download, X } from 'lucide-react';
import { getToken } from '../../api/backend';

export function EvidencePreview({ caseId, docId, filename, close }: {
  caseId: string; docId: string; filename: string; close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [url, setUrl] = useState('');
  const [failed, setFailed] = useState(false);

  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    const controller = new AbortController();
    let objectUrl = '';
    const token = getToken();
    const path = '/api/case/' + encodeURIComponent(caseId) + '/doc/' + encodeURIComponent(docId) + '/pdf';
    fetch(path, {
      headers: token ? { Authorization: 'Bearer ' + token } : {},
      signal: controller.signal,
    }).then(response => {
      if (!response.ok) throw new Error('PDF unavailable');
      return response.blob();
    }).then(blob => {
      if (controller.signal.aborted) return;
      objectUrl = URL.createObjectURL(blob);
      setUrl(objectUrl);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [caseId, docId]);

  return (
    <dialog ref={dialog} className="cr-evidence-preview" aria-labelledby="cr-pdf-title" onClose={close}>
      <header>
        <h2 id="cr-pdf-title">{filename}</h2>
        <div className="cr-preview-actions">
          {url && <a href={url} download={filename} aria-label="Download original PDF"><Download size={18} /></a>}
          <button type="button" onClick={() => dialog.current?.close()} aria-label="Close PDF preview" autoFocus><X size={20} /></button>
        </div>
      </header>
      {failed ? <p role="alert">This PDF could not be loaded.</p>
        : url ? <iframe title={filename} src={url} />
          : <p role="status">Loading PDF…</p>}
    </dialog>
  );
}
