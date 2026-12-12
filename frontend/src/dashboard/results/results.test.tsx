import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CaseResults, VerificationState } from '../../api/backend';
import { LiveFeed, groupVerificationStages } from '../verification/LiveFeed';
import { CaseResultsView } from './CaseResults';
import { ChainTimeline, timelineLinks } from './ChainTimeline';
import { documentErrorMessage, humanizeType, dayMonth, pipelineErrors, refLabeller } from './labels';
import { graphEntries, ownershipLayout } from './OwnershipGraph';
import { shouldPoll } from './useVerification';

test('connected joint sellers reuse the prior purchase despite one-letter middle-name variants', () => {
  const buyers = ['Kiran Basavant Yallurkar', 'Shatavaji Bharma Ghugretkar'];
  const sale = { transaction_type: 'Sale',
    transferors: ['Shri. KIRAN S/O BASAWANT YALLURKAR', 'Shri. SHATAVAJI S/O BHARAMA GHUGRETKAR'],
    transferees: ['C', 'D'] };
  const links = [
    { id: '1', transaction: { transaction_type: 'Sale', transferors: ['A'], transferees: buyers } },
    { id: '2', transaction: sale,
      record: { id: '2', origin: 'phase_a' as const, connects: { ok: true, note: '' },
        transaction: sale, documents: [], concerns: [], result: null, before_root: false },
    },
  ];
  const { transfers } = ownershipLayout(links);
  assert.deepEqual(transfers[1].sources, transfers[0].targets);
  links[1].record!.connects.ok = false;
  assert.notEqual(ownershipLayout(links).transfers[1].sources[0].names[0], buyers[0]);
});

test('ownership graph preserves both partition branches and follows the correct seller', () => {
  const links = [
    { transaction_type: 'sale', transferors: ['A'], transferees: ['B'] },
    { transaction_type: 'partition', transferors: ['B'], transferees: ['C', 'D'] },
    { transaction_type: 'sale', transferors: ['D'], transferees: ['E'] },
    { transaction_type: 'gift', transferors: ['E'], transferees: ['F'] },
  ].map((transaction, index) => ({ id: String(index), transaction }));
  const { transfers } = ownershipLayout(links);
  assert.equal(transfers[1].sources[0], transfers[0].targets[0]);
  assert.deepEqual(transfers[1].targets.map(party => party.name), ['C', 'D']);
  assert.equal(transfers[2].sources[0], transfers[1].targets[1]);
  assert.equal(transfers[3].sources[0], transfers[2].targets[0]);
});

test('the partition recital shows both sisters’ allotments and the sale follows the southern half', () => {
  const meena = 'Smt. Meena w/o Prakash Kulkarni';
  const sharmila = 'Smt. Sharmila w/o Vinod Dixit';
  const links = [
    { transaction_type: 'Succession', transferors: ['Vijayabai'], transferees: [meena, sharmila] },
    { transaction_type: 'Partition', transferors: [meena, sharmila], transferees: [meena],
      summary_points: ['The southern half measuring 4 Gunthas 02 Anas was allotted to Meena, while the northern half was allotted to Sharmila.'] },
    { transaction_type: 'Sale', transferors: [meena], transferees: ['Buyer'] },
  ].map((transaction, index) => ({ id: String(index), transaction }));
  const { transfers } = ownershipLayout(links);
  assert.deepEqual(transfers[0].targets[0].names, [meena, sharmila]);
  assert.deepEqual(transfers[1].targets.map(node => [node.name, node.allotment]), [
    [meena, 'Southern half'], [sharmila, 'Northern half'],
  ]);
  assert.equal(transfers[2].sources[0], transfers[1].targets[0]);
});

test('one ownership graph preserves nine transfers and all eight joint buyers', () => {
  const parties: string[] = Array.from({ length: 8 }, (_, i) => `Buyer ${i + 1}`);
  const links = Array.from({ length: 9 }, (_, i) => ({
    id: String(i),
    transaction: {
      transaction_type: 'Sale',
      transferors: [i === 7 ? parties[0] : `Party ${i}`],
      transferees: i === 6 ? parties : [`Party ${i + 1}`],
    },
  }));
  const { transfers } = ownershipLayout(links);
  assert.equal(transfers.length, 9);
  assert.equal(transfers[6].targets.length, 1);
  assert.deepEqual(transfers[6].targets[0].names, parties);
  assert.equal(transfers[7].sources[0], transfers[6].targets[0]);
});

test('a partition allottee and later seller with a relationship-marker spelling share one node', () => {
  const name = 'Shri. Person S/o. Parent Family';
  const links = [
    { transaction_type: 'Sale', transferors: ['A'], transferees: ['B', name, 'C'] },
    { transaction_type: 'Partition', transferors: ['B', name, 'C'], transferees: [name] },
    { transaction_type: 'Sale', transferors: ['Shri. Person Parent Family'], transferees: ['D'] },
  ].map((transaction, index) => ({ id: String(index), transaction }));
  const { parties, transfers } = ownershipLayout(links);
  const allottee = transfers[1].targets[0];
  assert.ok(transfers[0].targets[0].names.includes(name));
  assert.equal(transfers[1].sources[0], transfers[0].targets[0]);
  assert.equal(allottee, transfers[2].sources[0]);
  assert.equal(parties.filter(party => party.name.includes('Person')).length, 1);
  assert.ok(allottee.x > transfers[1].sources[0].x);
});

test('a uniquely matching recorded alias continues from the existing node', () => {
  const links = [
    { transaction_type: 'Partition', transferors: ['Earlier owner'], transferees: ['Smt. Example w/o Parent Family'] },
    { transaction_type: 'Sale', transferors: ['Mrs. Example Parent Other (also signed/registered as Mrs. Example P. Family)'], transferees: ['Buyer'] },
  ].map((transaction, index) => ({ id: String(index), transaction }));
  const { transfers } = ownershipLayout(links);
  assert.equal(transfers[0].targets[0], transfers[1].sources[0]);
  assert.equal(transfers[1].sources[0].alias, true);
});

test('two reports of the same will share an arrow and keep both timeline targets', () => {
  const transaction = {
    transaction_type: 'Succession', transferors: ['A'], transferees: ['B'],
    source_refs: [{ doc_id: 'deed', filename: 'deed.pdf' }],
    summary_points: ['The deed recites the Will dated 26-11-1996.'],
  };
  const dated = { id: 'dated', transaction: { ...transaction, executed_date: '26-11-1996' } };
  const undated = { id: 'undated', transaction };
  const independent = { id: 'other', transaction: { ...transaction, executed_date: '01-01-2000' } };
  assert.deepEqual(graphEntries([dated, undated, independent]).map(entry => entry.indices), [[0, 1], [2]]);
});

const RESULTS: CaseResults = {
  case: { case_id: 'C1', status: 'complete', total_docs: 2, completed_docs: 2, failed_docs: 0 },
  documents: [
    { doc_id: 'DOC_018', filename: 'SaleDeed 2007.pdf', document_type: 'SALE_DEED', status: 'structured' },
    { doc_id: 'DOC_002', filename: 'EC 2010 to 2026.pdf', document_type: 'ENCUMBRANCE_CERTIFICATE', status: 'structured' },
  ],
  agent: {
    status: 'done',
    property_identity: { details: [{ label: 'CTS', value: '1360B/9' }] },
    title_chain: [{
      tx_id: 'PA-TC-0001', continues_previous: false,
      documented_transaction: { transaction_type: 'Sale', executed_date: '06-12-2007', transferors: ['Manohar'], transferees: ['Dinanath'] },
    }],
  },
};

const STATE: VerificationState = {
  case_id: 'C1',
  run: { id: 'r1', kind: 'full', status: 'done', started_at: '' },
  case_file: {
    transfers: [{
      id: 'PA-TC-0001', origin: 'phase_a',
      transaction: { transaction_type: 'Sale', executed_date: '06-12-2007', transferors: ['Manohar'], transferees: ['Dinanath'], source_refs: [{ doc_id: 'DOC_018', filename: 'SaleDeed 2007.pdf' }] },
      property: { type: 'agricultural_land', extent: '2 acres' },
      documents: [
        { name: 'Sale deed of 2007', proves: 'The sale itself.', status: 'found' },
        { name: 'GPA to Girish', proves: 'Authority to sell.', status: 'missing', request_id: 'R1' },
      ],
      concerns: [{ severity: 'high', text: 'GPA authority not shown.' }],
      summary: 'Registered sale by a GPA holder whose authority is not shown.',
      result: 'defective',
      before_root: false,
    }],
    property_today: {
      encumbrances: { note: 'The EC to date shows no charge.', documents: [], concerns: [], ok: true },
      revenue_records: null,
      tax_and_approvals: null,
    },
    requests: [
      { id: 'R1', document: 'Registered GPA to Girish', reason: 'Authority to sell.', needed_for: ['PA-TC-0001'], status: 'open' },
      { id: 'R2', document: 'Release deed', reason: 'Mortgage.', needed_for: [], status: 'settled' },
    ],
    documents: {
      DOC_018: { doc_id: 'DOC_018', filename: 'SaleDeed 2007.pdf', document_type: 'SALE_DEED', examined: true },
      DOC_002: { doc_id: 'DOC_002', filename: 'EC 2010 to 2026.pdf', document_type: 'ENCUMBRANCE_CERTIFICATE', examined: true },
    },
  },
  report: {
    version: 1,
    opinion: 'NOT_CLEAR',
    reasons: ['The 2007 sale lacks GPA authority.'],
    title_holders: ['Shri. Dinanath S/o. Purushottam Revankar'],
    property_description: 'All that piece and parcel of land bearing R.S. No. 699-A/14, Angol Village.',
    boundaries: { east: 'R.S. No. 700', south: '30 ft Road' },
    documents: [{ doc_id: 'DOC_018', date: '06.12.2007', nature: 'Registered Sale Deed in respect of R.S. No. 699-A/14' }],
    document_details: [{ doc_id: 'DOC_018', text: 'The document at Sl. No. 1 is the Registered Sale Deed dated 06-12-2007.' }],
    history: ['Originally Smt. Parvati purchased the land.', 'Thereafter the land was sold to the Revankars.'],
    certificate: 'The title cannot be certified as clear: the GPA authority is not shown.',
    documents_required: [{ document: 'Registered GPA to Girish', reason: 'Authority to sell.' }],
    prepared_on: '2026-11-24',
    changes: [],
  },
};

function render(state: VerificationState | null, running = false, page: 'chain' | 'report' = 'report', results: CaseResults = RESULTS) {
  return renderToStaticMarkup(
    <CaseResultsView
      caseId="C1" results={results} chainBusy={false} onRebuildChain={() => {}} onOpenPdf={() => {}}
      state={state} events={[]} error={null} running={running} uploadingId={null}
      queuedUploads={{}} start={() => {}} upload={() => {}} cancelUpload={() => {}} submitUploads={() => {}}
      page={page} onPageChange={() => {}}
    />,
  );
}

function order(html: string, texts: string[]) {
  const positions = texts.map(text => html.indexOf(text));
  positions.forEach((position, i) => assert.ok(position >= 0, `Missing ${texts[i]}`));
  assert.deepEqual([...positions].sort((a, b) => a - b), positions);
}

test('report page: opinion, the advocate-style report, then documents needed; no findings list', () => {
  const html = render(STATE);
  order(html, [
    'Attention needed',
    'Report of Investigation of Title in respect of Immovable Property',
    'I. Particulars of the title holder',
    'Shri. Dinanath S/o. Purushottam Revankar',
    'II. Particulars of the documents scrutinised',
    'Registered Sale Deed in respect of R.S. No. 699-A/14',
    'III. Details of documents scrutinised',
    'IV. History of title',
    'Originally Smt. Parvati purchased the land.',
    'V. Certificate',
    'Annexure: documents still required',
    'To be reviewed and signed by an advocate.',
    'id="cr-needed-title"',
  ]);
  assert.match(html, /<b>East<\/b> : R\.S\. No\. 700/);
  assert.match(html, /Download PDF/);
  assert.doesNotMatch(html, /cr-findings-title|cr-chip|cr-card|Limitations/);
  assert.doesNotMatch(html, /cr-timeline|cr-docs|Manohar sold to Dinanath/);
  assert.match(html, /<h1>CTS 1360B\/9<\/h1>/);  // no schedule in the report: Phase A identity
  assert.match(html, /cr-tab cr-tab-active"[^>]*>.*Verification report/s);
});

test('chain page: property identity, timeline, property today and documents; no report', () => {
  const html = render(STATE, false, 'chain');
  order(html, ['id="cr-identity-title"', 'id="cr-chain-title"', 'id="cr-today-title"', 'id="cr-docs-title"']);
  order(html, ['Encumbrances', 'In order', 'Revenue records', 'Not checked yet']);
  assert.doesNotMatch(html, /cr-issues-title|Documents needed/);
  assert.match(html, /Defective/);  // verdicts show on the timeline
});

test('a case whose documents all failed says so instead of building the chain', () => {
  const failed: CaseResults = {
    ...RESULTS,
    case: { ...RESULTS.case, status: 'failed', completed_docs: 0, failed_docs: 2 },
    documents: [{ doc_id: 'DOC_001', filename: 'EC.pdf', document_type: '', status: 'failed', error: 'OpenAI: Error code: 401 - expired' }],
    agent: { status: 'idle' },
  };
  const html = render(null, false, 'chain', failed);
  assert.match(html, /Documents failed/);
  assert.doesNotMatch(html, /Building title chain/);
});

test('a refreshed failed case keeps its pipeline error, but classify failures stay in needs-action', () => {
  const failed = {
    ...RESULTS,
    documents: [
      { doc_id: 'DOC_001', filename: 'EC.pdf', status: 'failed', error: 'OpenAI: Error code: 401 - expired' },
      { doc_id: 'DOC_002', filename: 'Menu.pdf', status: 'classification_failed', error: 'not a property document' },
    ],
  };
  assert.deepEqual(pipelineErrors(null, failed), [
    { doc_id: 'DOC_001', step: 'pipeline', error: 'OpenAI: Error code: 401 - expired' },
  ]);
  assert.deepEqual(
    pipelineErrors({ errors: [{ doc_id: 'DOC_003', step: 'pipeline', error: 'live' }] }, failed),
    [{ doc_id: 'DOC_003', step: 'pipeline', error: 'live' }],
  );
  assert.deepEqual(pipelineErrors({ errors: [{ doc_id: 'DOC_002', step: 'classify', error: 'x' }] }, null), []);
});

test('a provider key failure is explained in words, not the raw SDK error', () => {
  assert.equal(
    documentErrorMessage('Error code: 401 - Your API key has expired. Create a new API key to continue.'),
    'OpenAI API key has expired. Replace OPENAI_API_KEY, restart the server, then retry this document.',
  );
  assert.match(
    documentErrorMessage('All Sarvam OCR chunks failed. Error code: 401'),
    /Sarvam OCR chunks failed/,
  );
  assert.match(documentErrorMessage('Anthropic: Error code: 401'), /^Anthropic rejected/);
  assert.match(documentErrorMessage('Gemini: Error code: 403'), /^Gemini rejected/);
  assert.equal(documentErrorMessage('Disk full'), 'Disk full');
});

test('report page before verification explains it and offers to start', () => {
  const html = render(null);
  assert.match(html, /No verification report yet/);
  assert.equal((html.match(/Verify title/g) || []).length, 2);  // header and empty state
});

test('each document needed names the transfer it is for, in words, not raw ids', () => {
  const html = render(STATE);
  assert.match(html, /cr-needed-for">For: Sale of 2007</);
  assert.doesNotMatch(html, /PA-TC-\d+|DOC_\d+/);
});

test('requests appear once, with upload only for open ones', () => {
  const html = render(STATE);
  assert.equal((html.match(/type="file"/g) || []).length, 1);
  assert.match(html, /1 already settled/);
});

test('queued documents are submitted together in one batch', () => {
  const html = renderToStaticMarkup(
    <CaseResultsView
      caseId="C1" results={RESULTS} chainBusy={false} onRebuildChain={() => {}} onOpenPdf={() => {}}
      state={STATE} events={[]} error={null} running={false} uploadingId={null}
      queuedUploads={{ R1: new File(['x'], 'gpa.pdf') }}
      start={() => {}} upload={() => {}} cancelUpload={() => {}} submitUploads={() => {}}
      page="report" onPageChange={() => {}}
    />,
  );
  assert.match(html, /gpa\.pdf/);
  assert.match(html, /aria-label="Cancel upload"/);
  assert.match(html, /Process 1 document/);
  assert.doesNotMatch(html, /Queued|>Open</);
});

test('the opinion shows its reasons and what changed above the report', () => {
  const state: VerificationState = {
    ...STATE,
    report: { ...STATE.report!, version: 2, changes: ['The sale of 2019: now defective.'] },
  };
  const html = render(state);
  order(html, ['Attention needed', 'The 2007 sale lacks GPA authority.', 'What changed since version 1', 'Report of Investigation of Title']);
});

test('a clear opinion names the report parcel before the holder and reasons', () => {
  const html = render({
    ...STATE,
    report: {
      ...STATE.report!,
      opinion: 'CLEAR',
      title_holders: ['Anjali Shenoy'],
      property_label: 'Site No. 27, Survey No. 812/5, Hissa 1, Kadalavana',
      reasons: ['The 1996 and 2019 sales are verified.', 'No documents remain outstanding.'],
    },
  });
  order(html, [
    'Title to Site No. 27, Survey No. 812/5, Hissa 1, Kadalavana, is clear and marketable.',
    'Current title holder: Anjali Shenoy',
    'The 1996 and 2019 sales are verified.',
    'No documents remain outstanding.',
    'Report of Investigation of Title',
  ]);
});

test('an older conditional opinion retains its qualification without a parcel label', () => {
  const html = render({
    ...STATE,
    report: { ...STATE.report!, opinion: 'CLEAR_SUBJECT_TO', property_label: null },
  });
  assert.match(
    html,
    /Title to the property described in this report is clear and marketable, subject to conditions\./,
  );
});

test('the report shows recorded findings with their document page references', () => {
  const html = render({
    ...STATE,
    report: {
      ...STATE.report!,
      evidence_findings: [{
        subject: 'Sale of Site 14',
        finding: 'The release covers Site 15 only.',
        evidence: ['release.pdf, p. 2'],
        authorities: [{
          id: 'tpa-mortgage-v1',
          title: 'Transfer of Property Act, 1882',
          provision: 'sections 58–60',
          url: 'https://www.indiacode.nic.in/bitstream/123456789/2338/1/A1882-04.pdf',
        }],
      }],
    },
  });
  order(html, [
    'Annexure: findings and evidence',
    'Sale of Site 14',
    'The release covers Site 15 only.',
    'release.pdf, p. 2',
    'Transfer of Property Act, 1882, sections 58–60',
  ]);
  assert.match(html, /href="https:\/\/www\.indiacode\.nic\.in\//);
});

test('a report saved in the old format says so instead of an empty report', () => {
  const old: VerificationState = {
    ...STATE,
    report: { version: 4, opinion: 'NOT_CLEAR', reasons: ['A bank charge is open.'], changes: [] },
  };
  const html = render(old);
  assert.match(html, /A bank charge is open\./);
  assert.match(html, /written in an older format/);
  assert.doesNotMatch(html, /II\. Particulars of the documents/);
});

test('no download button before there is a report', () => {
  assert.doesNotMatch(render({ ...STATE, report: null }), /Download PDF/);
});

test('no clutter: no task list, no metric tiles, no structured data viewer', () => {
  const html = render(STATE);
  assert.doesNotMatch(html, /transfers verified|View Structured Data|documents examined</);
});

test('main action depends on the state', () => {
  assert.match(render(null), /Verify title/);
  const unfinished = { ...STATE, report: null, run: { ...STATE.run!, status: 'incomplete' as const } };
  assert.match(render(unfinished), /Continue verification/);
  assert.doesNotMatch(render(STATE), /btn btn-primary/);  // done: no accidental re-run button
  assert.match(render(null, true), /Verifying…/);
});

test('a failed run shows the provider error, not just the notice', () => {
  const failed = {
    ...STATE,
    run: { ...STATE.run!, status: 'error' as const, error: 'ModelTimeoutError: Request timed out.' },
  };
  const html = render(failed);
  assert.match(html, /The last verification failed/);
  assert.match(html, /ModelTimeoutError: Request timed out\./);
});

test('while a run is in progress only this run\u2019s steps show, not the previous report', () => {
  const running: VerificationState = {
    ...STATE,
    run: { ...STATE.run!, id: 'r2', status: 'running' },
  };
  const events = [
    { id: 1, run_id: 'r1', kind: 'verdict', text: 'Old step from the last run', created_at: '' },
    { id: 2, run_id: 'r2', kind: 'read', text: 'Reading SaleDeed 2007.pdf', created_at: '' },
  ];
  const html = renderToStaticMarkup(
    <CaseResultsView
      caseId="C1" results={RESULTS} chainBusy={false} onRebuildChain={() => {}} onOpenPdf={() => {}}
      state={running} events={events} error={null} running uploadingId={null}
      queuedUploads={{}} start={() => {}} upload={() => {}} cancelUpload={() => {}} submitUploads={() => {}}
      page="report" onPageChange={() => {}}
    />,
  );
  assert.match(html, /id="cr-live-title"/);
  assert.match(html, /Reading SaleDeed 2007\.pdf/);
  assert.doesNotMatch(html, /Old step from the last run/);
  assert.doesNotMatch(html, /cr-issues-title|Attention needed|Documents needed/);
});

test('timeline uses the transfer records with coloured results, else the draft chain', () => {
  const verified = renderToStaticMarkup(<ChainTimeline links={timelineLinks(STATE.case_file!.transfers, [])} />);
  assert.match(verified, /cr-tone-bad">Defective/);
  assert.match(verified, /cr-badge cr-tone-bad">Critical<\/span><span>GPA authority not shown/);
  const draft = renderToStaticMarkup(<ChainTimeline links={timelineLinks(undefined, RESULTS.agent.title_chain)} />);
  assert.match(draft, /Manohar → Dinanath/);
});

test('a draft link saved before transferor fields existed renders instead of crashing', () => {
  const draft = [{
    tx_id: 'PA-TC-0001',
    documented_transaction: { transaction_type: 'Sale', executed_date: '06-12-2007' },
  }];
  const html = renderToStaticMarkup(<ChainTimeline links={timelineLinks(undefined, draft)} />);
  assert.match(html, /Sale/);
  assert.match(html, /Earlier owner/);
  assert.match(html, /Acquirer not recorded/);
});

test('labels and polling helpers', () => {
  assert.equal(humanizeType('PROPERTY_REGISTER_CARD'), 'Property register card');
  assert.equal(dayMonth('06-12-2007'), '06 Dec');
  assert.equal(dayMonth('2007-12-06'), '06 Dec');
  assert.equal(dayMonth('06.12.2007'), '06 Dec');
  assert.equal(dayMonth('2007'), '');
  assert.equal(refLabeller(STATE.case_file)('DOC_002'), 'EC 2010 to 2026.pdf');
  assert.equal(refLabeller(null)('see PA-TC-0009 and DOC_099'), 'see a transfer and the document');
  assert.equal(refLabeller(STATE.case_file)('Follow up on R1.'), 'Follow up on Registered GPA to Girish.');
  assert.equal(refLabeller(STATE.case_file)('encumbrances'), 'Encumbrances');
  const run = { id: 'r', kind: 'full' as const, started_at: '' };
  assert.equal(shouldPoll(null, null, 0), false);
  assert.equal(shouldPoll({ ...STATE, run: { ...run, status: 'running' } }, null, 0), true);
  assert.equal(shouldPoll(null, 1000, 2000), true);
  assert.equal(shouldPoll(null, 0, 10 * 60 * 1000), false);
});

test('live feed reads in words, even for saved steps that mention ids', () => {
  const label = refLabeller(STATE.case_file);
  const html = renderToStaticMarkup(<LiveFeed running label={label} events={[
    { id: 1, run_id: 'r', kind: 'lead', text: 'Discovered (L1): check PA-TC-0001', created_at: '' },
    { id: 2, run_id: 'r', kind: 'read', text: 'Reading DOC_018 pages 1-2', created_at: '' },
    { id: 3, run_id: 'r', kind: 'chain', text: 'Break before PA-TC-0001: R1 covers it', created_at: '' },
  ]} />);
  assert.match(html, /Reading SaleDeed 2007\.pdf pages 1-2/);
  assert.match(html, /Break before Sale of 2007: Registered GPA to Girish covers it/);
  assert.doesNotMatch(html, /PA-TC-0001|DOC_018|>R1</);
});

test('saved report text written with ids renders in words', () => {
  const state: VerificationState = {
    ...STATE,
    report: {
      ...STATE.report!,
      reasons: ['See PA-TC-0001 and DOC_018; request R1.'],
      changes: ['PA-TC-0001 is now verified; see I1.'],
    },
  };
  const html = render(state);
  assert.match(html, /See Sale of 2007 and SaleDeed 2007\.pdf; request Registered GPA to Girish/);
  assert.doesNotMatch(html, /PA-TC-0001|DOC_018|\bI1\b|\bL1\b|\bR1\b/);
});

test('header names the property from the Phase A identity', async () => {
  const { propertyLine } = await import('./CaseResults');
  assert.equal(propertyLine(RESULTS, STATE), 'CTS 1360B/9');
  assert.equal(propertyLine(RESULTS, null), 'CTS 1360B/9');
});

test('header shortens a long property description to its identifier and village', async () => {
  const { propertyLine } = await import('./CaseResults');
  const long: CaseResults = {
    ...RESULTS,
    agent: {
      ...RESULTS.agent,
      property_identity: {
        details: [
          {
            label: 'Property',
            value: "All that land measuring 6070 square metres (1 Acre 20 Guntas), being Survey No. 45/2B (Old Survey No. 45/2, Block 'B'), situated at Honaga Village, Belagavi Taluk and District, Karnataka; bounded North by land of Sidagouda Patil.",
          },
          {
            label: 'Current recorded owner',
            value: 'Ravi Gangadhar Kulkarni, purchaser under the sale deed dated 22-01-2024; the 2024-25 RTC also names him as owner/possessor.',
          },
        ],
      },
    },
  };
  assert.equal(propertyLine(long, null), 'Survey No. 45/2B · Honaga Village');

  const unnumbered: CaseResults = {
    ...RESULTS,
    agent: {
      ...RESULTS.agent,
      property_identity: {
        details: [
          { label: 'Property', value: 'A long description with no identifier that keeps going for well over sixty characters in total.' },
          { label: 'Current recorded owner', value: 'Ravi Gangadhar Kulkarni' },
        ],
      },
    },
  };
  assert.match(propertyLine(unnumbered, null), /^Property A long description/);
  assert.ok(propertyLine(unnumbered, null).length <= 100);
});

test('after verification, a document left unread is shown as not examined', () => {
  const state: VerificationState = {
    ...STATE,
    case_file: {
      ...STATE.case_file!,
      documents: { ...STATE.case_file!.documents, DOC_002: { ...STATE.case_file!.documents.DOC_002, examined: false } },
    },
  };
  const html = render(state, false, 'chain');
  assert.match(html, /EC 2010 to 2026\.pdf.*?Not examined/s);
});

test('chain page shows what each transfer conveyed, the documents that prove it and its concerns', () => {
  const html = render(STATE, false, 'chain');
  assert.match(html, /cr-type">Agricultural land</);
  assert.match(html, /Sale deed of 2007.*?Found.*?GPA to Girish.*?Needed/s);
  assert.match(html, /Registered sale by a GPA holder whose authority is not shown\./);
});

test('a transfer added during verification is shown with why it was added', () => {
  const inserted = {
    ...STATE.case_file!.transfers[0],
    id: 'VL-1', origin: 'verification' as const, added_because: { note: 'The 2010 deed recites it.' },
  };
  const html = renderToStaticMarkup(<ChainTimeline links={timelineLinks([inserted], RESULTS.agent.title_chain)} />);
  assert.match(html, /Added during verification/);
  assert.match(html, /Why it was added: The 2010 deed recites it\./);
});

test('a break shows above the transfer it comes before', () => {
  const broken = { ...STATE.case_file!.transfers[0], connects: { ok: false, note: 'No deed from Manohar.' } };
  const html = renderToStaticMarkup(<ChainTimeline links={timelineLinks([broken], [])} />);
  assert.match(html, /cr-break.*?Break in the chain: No deed from Manohar\./s);
});

test('after a run, the report page shows no agent steps', () => {
  const html = render(STATE);
  assert.doesNotMatch(html, /Agent steps|vf-feed/);
});
test('unverified seller authority connects the previous buyers to the firm as a separate relationship', () => {
  const sale = { transaction_type: 'Sale', transferors: ['Developer LLP'], transferees: ['Buyer'] };
  const links = [
    { id: '1', transaction: { ...sale, transferors: ['Root'], transferees: ['Owner A', 'Owner B'] } },
    { id: '2', transaction: sale, record: { id: '2', origin: 'phase_a' as const, transaction: sale,
      connects: { ok: true, note: '' }, result: null, before_root: false, concerns: [],
      documents: [{ name: 'landowner power of attorney', status: 'missing' as const, proves: 'Authority to sell' }] } },
  ];
  const [purchase, resale] = ownershipLayout(links).transfers;
  assert.deepEqual(resale.continuity?.sources, purchase.targets);
  assert.deepEqual(resale.continuity?.targets, resale.sources);
  assert.equal(resale.continuity?.label, 'Authority unverified');
  assert.equal(resale.status, 'Evidence missing');
  assert.equal(purchase.continuity, undefined);
});

test('duplicate instrument entries collapse into one edge with no backward loop or fake gap', () => {
  const links = [
    {
      id: 'VL-1',
      transaction: {
        transaction_type: 'Grant',
        transaction_number: 'GR-17/1988',
        transferors: ['Government/Granting authority (not identified in supplied records)'],
        transferees: ['Kavita Shenoy'],
      },
    },
    {
      id: 'PA-TC-0001',
      transaction: {
        transaction_type: 'Grant',
        transaction_number: 'GR-17/1988',
        transferors: [],
        transferees: ['Kavita Shenoy'],
      },
    },
    {
      id: 'PA-TC-0002',
      transaction: {
        transaction_type: 'Sale',
        executed_date: '08-07-1994',
        transaction_number: '221/1994',
        transferors: ['Kavita Shenoy'],
        transferees: ['Meera Hegde'],
      },
    },
    {
      id: 'PA-TC-0003',
      transaction: {
        transaction_type: 'Sale',
        executed_date: '01-08-2019',
        transaction_number: '912/2019',
        transferors: ['Meera Hegde'],
        transferees: ['Anika Rao'],
      },
    },
  ];
  const entries = graphEntries(links);
  assert.deepEqual(entries.map(e => e.indices), [[0, 1], [2], [3]]);
  const { parties, transfers } = ownershipLayout(entries.map(e => e.link), ['Anika Rao']);
  assert.equal(transfers.length, 3);
  assert.equal(parties.length, 4);
  assert.ok(transfers.every(t => t.continuity === undefined));
  assert.ok(transfers.every(t => t.sources.every(s => t.targets.every(d => d.col > s.col))));
  assert.equal(parties[0].name, 'Government/Granting authority (not identified in supplied records)');
  assert.equal(parties[3].name, 'Anika Rao');
});

test('partition groups co-owners, reconciles dropped middle names, and connects empty-transferor succession when connects.ok is true', () => {
  const links = [
    {
      id: '1',
      transaction: {
        transaction_type: 'Partition',
        executed_date: '2008-06-09',
        transferors: ['Dinanath S/o Purushottam Revankar', 'Prashant S/o Dinanath Revankar', 'Santosh S/o Dinanath Revankar'],
        transferees: ['Dinanath Revankar', 'Prashant Revankar', 'Santosh Revankar'],
      },
    },
    {
      id: '2',
      transaction: {
        transaction_type: 'Sale',
        executed_date: '2010-06-21',
        transferors: ['Prashant Dinanath Revankar'],
        transferees: ['I.A. Gundappa'],
      },
      record: {
        id: '2', origin: 'phase_a' as const, connects: { ok: true, note: '' },
        transaction: { transaction_type: 'Sale', transferors: ['Prashant Dinanath Revankar'], transferees: ['I.A. Gundappa'] },
        documents: [], concerns: [], result: null, before_root: false,
      },
    },
    {
      id: '3',
      transaction: {
        transaction_type: 'Succession',
        transferors: [],
        transferees: ['Bharati G.R.', 'Puneet G. Kousik', 'Ramalakshmi I.C.'],
      },
      record: {
        id: '3', origin: 'verification' as const, connects: { ok: true, note: '' },
        transaction: { transaction_type: 'Succession', transferors: [], transferees: ['Bharati G.R.', 'Puneet G. Kousik', 'Ramalakshmi I.C.'] },
        documents: [], concerns: [], result: null, before_root: false,
      },
    },
    {
      id: '4',
      transaction: {
        transaction_type: 'Sale',
        executed_date: '2019-07-17',
        transferors: ['Bharati G.R.', 'Puneet G. Kousik', 'Ramalakshmi I.C.'],
        transferees: ['Arjun Baburao Patil'],
      },
    },
  ];
  const { parties, transfers } = ownershipLayout(links, ['Arjun Baburao Patil']);
  // Partition starts from 1 grouped joint-owner card and splits into 3 share cards
  assert.equal(transfers[0].sources.length, 1);
  assert.equal(transfers[0].sources[0].names.length, 3);
  assert.equal(transfers[0].targets.length, 3);
  // 2010 Sale attaches to the col-1 Prashant share card, not col-0
  assert.equal(transfers[1].sources.length, 1);
  assert.equal(transfers[1].sources[0].col, 1);
  assert.ok(transfers[0].targets.includes(transfers[1].sources[0]));
  // Connected empty-transferor succession continues directly from I.A. Gundappa with no fake break
  assert.equal(transfers[2].continuity, undefined);
  assert.deepEqual(transfers[2].sources, transfers[1].targets);
  // 3 heirs who next sell together are grouped into 1 joint card
  assert.equal(transfers[2].targets.length, 1);
  assert.equal(transfers[2].targets[0].names.length, 3);
  assert.deepEqual(transfers[3].sources, transfers[2].targets);
  assert.ok(parties.every(p => p.name !== 'Earlier owner'));
});

test('co-seller joining an existing owner sits in the same column without a false continuity break', () => {
  const links = [
    {
      id: '1',
      transaction: {
        transaction_type: 'Gift',
        executed_date: '30 November 2010',
        transferors: [],
        transferees: ['Mr. Ismail Sayyadali Rajapuri'],
      },
    },
    {
      id: '2',
      transaction: {
        transaction_type: 'Sale',
        executed_date: '25 August 2021',
        transferors: ['Mr. Ismail Sayyadali Rajapuri', 'M/s. Urban Builders & Developers'],
        transferees: ['Mr. Abdulgani Hasan Tamboli'],
      },
      record: {
        id: '2', origin: 'phase_a' as const, connects: { ok: true, note: '' },
        transaction: {
          transaction_type: 'Sale',
          transferors: ['Mr. Ismail Sayyadali Rajapuri', 'M/s. Urban Builders & Developers'],
          transferees: ['Mr. Abdulgani Hasan Tamboli'],
        },
        documents: [], concerns: [], result: null, before_root: false,
      },
    },
  ];
  const { transfers } = ownershipLayout(links, ['Mr. Abdulgani Hasan Tamboli']);
  assert.equal(transfers[1].continuity, undefined);
  assert.equal(transfers[1].sources.length, 2);
  assert.equal(transfers[1].sources[0], transfers[0].targets[0]);
  assert.equal(transfers[1].sources[1].col, transfers[1].sources[0].col);
  assert.equal(transfers[1].targets[0].col, transfers[1].sources[0].col + 1);
});

test('succession splits into separate nodes when only one heir transfers next', () => {
  const links = [
    { id: '1', transaction: { transaction_type: 'Succession', transferors: ['Father'], transferees: ['Heir A', 'Heir B'] } },
    { id: '2', transaction: { transaction_type: 'Sale', transferors: ['Heir A'], transferees: ['Buyer'] } },
  ];
  const { transfers } = ownershipLayout(links);
  assert.equal(transfers[0].targets.length, 2);
  assert.equal(transfers[1].sources[0], transfers[0].targets[0]);
});

test('live feed groups events into 5 stages, pairs examine events, and shows playbook/law tags', () => {
  const events = [
    { id: 1, run_id: 'r1', kind: 'run', text: 'Verification started (full)', created_at: '' },
    { id: 2, run_id: 'r1', kind: 'run', text: 'Examining 2 document(s) in parallel', created_at: '' },
    { id: 3, run_id: 'r1', kind: 'examine', text: 'Examining SaleDeed_2014.pdf (3 pages)', ref: 'DOC_1', created_at: '' },
    { id: 4, run_id: 'r1', kind: 'examine', text: 'Examined SaleDeed_2014.pdf: 1 recitals, 0 unexpected findings', ref: 'DOC_1', created_at: '' },
    { id: 5, run_id: 'r1', kind: 'run', text: 'Checking 30-year title chain structure', created_at: '' },
    { id: 6, run_id: 'r1', kind: 'transfer', text: 'Verifying transfer 1 of 2: 2014 Sale (A to B)', ref: 'PA-TC-0001', created_at: '' },
    { id: 7, run_id: 'r1', kind: 'skill', text: 'Loaded legal playbook: land use approvals', created_at: '' },
    { id: 8, run_id: 'r1', kind: 'authority', text: 'Checked Karnataka legal authority: conversion (2012)', created_at: '' },
  ];
  const { groups, activeStage } = groupVerificationStages(events, true);
  assert.equal(activeStage, 'transfers');
  assert.equal(groups[0].status, 'done');
  assert.equal(groups[0].items.length, 1); // Examining + Examined paired into 1 row
  assert.equal(groups[0].items[0].done, true);
  assert.equal(groups[1].status, 'done');
  assert.equal(groups[2].status, 'active');
  assert.equal(groups[2].badge, '1/2');
  assert.equal(groups[3].status, 'pending');

  const html = renderToStaticMarkup(<LiveFeed running events={events} label={t => t} />);
  assert.match(html, /vf-stepper/);
  assert.match(html, /vf-timer/);
  assert.match(html, /Loaded legal playbook: land use approvals/);
  assert.match(html, /Checked Karnataka legal authority: conversion \(2012\)/);
});

