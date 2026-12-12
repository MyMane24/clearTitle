import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle, BookOpen, Check, CheckCircle2, ChevronRight, FileSearch,
  FileText, GitBranch, Lightbulb, ListChecks, Loader2, PlayCircle, Scale, Search,
  Sparkles, type LucideIcon,
} from 'lucide-react';
import type { VerificationEvent } from '../../api/backend';

// Diagnostics for us (refused steps, per-turn tool calls, reopened reports), not steps a buyer follows.
const HIDDEN = new Set(['rejected', 'calls', 'reopen']);

export type StageKey = 'documents' | 'chain' | 'transfers' | 'today' | 'report';

export interface StageMeta {
  key: StageKey;
  label: string;
}

export const STAGES: StageMeta[] = [
  { key: 'documents', label: 'Documents' },
  { key: 'chain', label: 'Title chain' },
  { key: 'transfers', label: 'Transfers' },
  { key: 'today', label: 'Property today' },
  { key: 'report', label: 'Report' },
];

export interface FeedEntry {
  id: number;
  kind: string;
  text: string;
  ref?: string | null;
  active?: boolean;
  done?: boolean;
}

export interface StageGroup {
  key: StageKey;
  label: string;
  status: 'pending' | 'active' | 'done';
  summary: string;
  badge?: string;
  items: FeedEntry[];
}

const ICONS: Record<string, LucideIcon> = {
  run: PlayCircle,
  plan: ListChecks,
  examine: FileSearch,
  read: Search,
  skill: BookOpen,
  authority: Scale,
  transfer: GitBranch,
  lead: Lightbulb,
  chain: GitBranch,
  verdict: CheckCircle2,
  issue: AlertTriangle,
  requisition: FileText,
  report: FileText,
  thinking: Sparkles,
};

function detectStageTransition(event: VerificationEvent, current: StageKey): StageKey {
  const lower = event.text.toLowerCase();
  if (event.kind === 'report' || lower.includes('writing the due diligence report')) return 'report';
  if (lower.includes('property today') || (event.kind === 'verdict' && /^(encumbrances|revenue records|tax and approvals)/i.test(event.text))) {
    return 'today';
  }
  if (event.kind === 'transfer' || lower.startsWith('verifying transfer')) return 'transfers';
  if (lower.includes('30-year title chain') || lower.includes('title chain structure')) return 'chain';
  if (event.kind === 'examine' || lower.includes('examining ')) return 'documents';
  if (current === 'documents' && (event.kind === 'verdict' || event.kind === 'requisition' || event.kind === 'skill' || event.kind === 'authority' || event.kind === 'read')) {
    return 'transfers';
  }
  return current;
}

function collapseExaminePairs(items: VerificationEvent[]): FeedEntry[] {
  const result: FeedEntry[] = [];
  const pendingByKey = new Map<string, number>();

  for (const ev of items) {
    if (ev.kind === 'examine') {
      const key = ev.ref || ev.text.replace(/^Examin(?:ing|ed)\s+/i, '').split(/[:(]/)[0].trim();
      if (/^Examining\s+/i.test(ev.text)) {
        pendingByKey.set(key, result.length);
        result.push({ id: ev.id, kind: ev.kind, text: ev.text, ref: ev.ref, active: true, done: false });
        continue;
      }
      if (/^(?:Examined|Could not examine)\s+/i.test(ev.text)) {
        const idx = pendingByKey.get(key);
        const entry: FeedEntry = {
          id: ev.id,
          kind: ev.kind,
          text: ev.text,
          ref: ev.ref,
          active: false,
          done: /^Examined\s+/i.test(ev.text),
        };
        if (idx !== undefined) {
          result[idx] = entry;
          pendingByKey.delete(key);
        } else {
          result.push(entry);
        }
        continue;
      }
    }
    result.push({ id: ev.id, kind: ev.kind, text: ev.text, ref: ev.ref });
  }
  return result;
}

function stageProgressBadge(key: StageKey, raw: VerificationEvent[], entries: FeedEntry[]): string | undefined {
  if (key === 'documents') {
    const startEvt = raw.find(e => /Examining\s+(\d+)\s+document/i.test(e.text));
    const total = startEvt ? Number(startEvt.text.match(/Examining\s+(\d+)\s+document/i)?.[1]) : 0;
    const doneCount = entries.filter(e => e.kind === 'examine' && e.done).length;
    if (total > 0) return `${Math.min(doneCount, total)}/${total}`;
    if (doneCount > 0) return `${doneCount}`;
  }
  if (key === 'transfers') {
    let latestCurrent = 0;
    let total = 0;
    for (const ev of raw) {
      const m = ev.text.match(/Verifying transfer\s+(\d+)\s+of\s+(\d+)/i);
      if (m) {
        latestCurrent = Number(m[1]);
        total = Number(m[2]);
      }
    }
    if (total > 0) return `${latestCurrent}/${total}`;
  }
  return undefined;
}

function stageSummaryText(key: StageKey, status: 'pending' | 'active' | 'done', entries: FeedEntry[], badge?: string): string {
  if (status === 'pending') return 'Waiting';
  if (key === 'documents') {
    const count = entries.filter(e => e.kind === 'examine').length;
    if (status === 'done') return count ? `${count} examined` : 'Done';
    return badge || 'Examining…';
  }
  if (key === 'chain') return status === 'done' ? 'Checked' : 'Checking…';
  if (key === 'transfers') {
    const verdicts = entries.filter(e => e.kind === 'verdict').length;
    if (status === 'done') return verdicts ? `${verdicts} checked` : 'Done';
    return badge || 'Verifying…';
  }
  if (key === 'today') return status === 'done' ? 'Checked' : 'Checking…';
  if (key === 'report') return status === 'done' ? 'Ready' : 'Writing…';
  return '';
}

/** Group flat verification events into the 5 structured pipeline stages. */
export function groupVerificationStages(events: VerificationEvent[], running: boolean): {
  groups: StageGroup[];
  activeStage: StageKey;
} {
  const visible = events.filter(ev => !HIDDEN.has(ev.kind));
  const buckets: Record<StageKey, VerificationEvent[]> = {
    documents: [],
    chain: [],
    transfers: [],
    today: [],
    report: [],
  };
  let current: StageKey = 'documents';
  let highestIndex = 0;

  for (const ev of visible) {
    if (ev.kind === 'run' && /^Verification started/i.test(ev.text)) continue;
    current = detectStageTransition(ev, current);
    const idx = STAGES.findIndex(s => s.key === current);
    if (idx > highestIndex) highestIndex = idx;
    buckets[current].push(ev);
  }

  const groups: StageGroup[] = STAGES.map((stage, idx) => {
    const raw = buckets[stage.key];
    const detailRaw = raw.filter(e => e.kind !== 'run');
    const items = collapseExaminePairs(detailRaw.length ? detailRaw : raw);
    const status: 'pending' | 'active' | 'done' =
      !visible.length
        ? idx === 0 && running ? 'active' : 'pending'
        : idx < highestIndex
          ? 'done'
          : idx === highestIndex
            ? running ? 'active' : 'done'
            : 'pending';
    const badge = stageProgressBadge(stage.key, raw, items);
    const summary = stageSummaryText(stage.key, status, items, badge);
    return { key: stage.key, label: stage.label, status, summary, badge, items };
  });

  return {
    groups,
    activeStage: STAGES[highestIndex]?.key ?? 'documents',
  };
}

function formatElapsed(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/** Clean, minimal 5-stage live verification stream with collapsible completed phases and no inner scrollbars. */
export function LiveFeed({ events, running, label, startedAt }: {
  events: VerificationEvent[];
  running: boolean;
  label: (text: string) => string;
  startedAt?: string | null;
}) {
  const endRef = useRef<HTMLDivElement | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const mountStartRef = useRef(Date.now());

  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [running]);

  const visibleEvents = useMemo(
    () => events.filter(event => !HIDDEN.has(event.kind)),
    [events],
  );

  const { groups } = useMemo(
    () => groupVerificationStages(visibleEvents, running),
    [visibleEvents, running],
  );

  useEffect(() => {
    if (running) endRef.current?.scrollIntoView({ block: 'nearest' });
  }, [visibleEvents.length, running]);

  const parsedStart = startedAt ? Date.parse(startedAt) : Number.NaN;
  const startMs = Number.isNaN(parsedStart) ? mountStartRef.current : parsedStart;
  const elapsedSeconds = Math.max(0, Math.floor((now - startMs) / 1000));

  if (!visibleEvents.length && !running) {
    return <p className="vf-empty">No verification steps yet.</p>;
  }

  return (
    <div className="vf-agent" aria-live="polite">
      {/* Slim 5-stage progress strip */}
      <div className="vf-bar">
        <ol className="vf-stepper" aria-label="Verification stages">
          {groups.map(stage => (
            <li key={stage.key} className={`vf-step vf-step-${stage.status}`}>
              <span className="vf-step-dot" aria-hidden="true">
                {stage.status === 'done' ? (
                  <Check size={10} strokeWidth={2.8} />
                ) : stage.status === 'active' ? (
                  <span className="vf-pulse" />
                ) : null}
              </span>
              <span className="vf-step-label">{stage.label}</span>
              {stage.badge && stage.status === 'active' && (
                <span className="vf-step-count">{stage.badge}</span>
              )}
            </li>
          ))}
        </ol>
        {running && <span className="vf-timer">{formatElapsed(elapsedSeconds)}</span>}
      </div>

      {/* Simple collapsible stage list — flows naturally, no inner scrollbars */}
      <div className="vf-stages">
        {groups
          .filter(stage => stage.status === 'active' || stage.items.length > 0)
          .map(stage => {
            const isOpen = stage.status === 'active' || !running;
            return (
              <details key={stage.key} className={`vf-stage vf-stage-${stage.status}`} open={isOpen}>
                <summary className="vf-stage-head">
                  <ChevronRight size={13} className="vf-stage-chev" />
                  <span className="vf-stage-indicator">
                    {stage.status === 'done' ? (
                      <CheckCircle2 size={14} />
                    ) : (
                      <Loader2 size={14} className="vf-spin" />
                    )}
                  </span>
                  <span className="vf-stage-title">{stage.label}</span>
                  <span className="vf-stage-summary">{stage.summary}</span>
                </summary>

                {stage.items.length > 0 && (
                  <ol className="vf-feed">
                    {stage.items.map(entry => {
                      const Icon = entry.active ? Loader2 : (entry.done ? CheckCircle2 : (ICONS[entry.kind] || Sparkles));
                      return (
                        <li
                          key={entry.id}
                          className={`vf-feed-item vf-feed-${entry.kind}${entry.active ? ' vf-feed-active' : ''}${entry.done ? ' vf-feed-done' : ''}`}
                        >
                          <span className="vf-feed-icon">
                            <Icon size={13} className={entry.active ? 'vf-spin' : undefined} />
                          </span>
                          <span className="vf-feed-text">{label(entry.text)}</span>
                        </li>
                      );
                    })}
                  </ol>
                )}
              </details>
            );
          })}
        {running && <div ref={endRef} />}
      </div>
    </div>
  );
}
