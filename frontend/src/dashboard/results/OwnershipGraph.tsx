import React from 'react';
import {
  AlertTriangle, ArrowLeft, ArrowLeftRight, BadgeIndianRupee, Building2, Check,
  ChevronDown, ChevronUp, FileSignature, Gavel, Gift, KeyRound, Landmark, ListTree,
  Minus, Plus, RotateCcw, ScrollText, Sparkles, Split, Unlock, UserRound, UsersRound,
} from 'lucide-react';
import type { TimelineLink } from './ChainTimeline';
import { humanizeType, yearOf } from './labels';

const NODE_WIDTH = 220;
const AVATAR_SIZE = 64;
const AVATAR_R = AVATAR_SIZE / 2;
const EDGE_GAP = 212;
const COL_STEP = NODE_WIDTH + EDGE_GAP;
const PAD_X = 90;
const PAD_Y = 52;
const NODE_GAP_Y = 26;
const INTER_ROW_GAP = 108;
const MAX_COLLAPSED_NAMES = 3;

export const partyKey = (name: string) => name.normalize('NFC').toLowerCase()
  .replace(/^\s*(?:shri|sri|smt|sou|mr|mrs|ms|kumari|late|dr|m\s*\/\s*s)\.?\s+/i, '')
  .replace(/(?:^|\s)(?:s|d|w|c|h)\s*\/\s*o\.?\s+/gi, ' ')
  .replace(/\b([a-z])\.([a-z])\./g, '$1. $2.')
  .replace(/[,;]+/g, ' ')
  .trim()
  .replace(/\s+/g, ' ');

function recordedNames(name: string): [string, ...string[]] {
  const alias = name.match(
    /^(.+?)\s*\((?:also (?:signed(?:\/registered)?|registered|known) as|alias)\s+(.+)\)\s*$/i,
  );
  return alias ? [alias[1].trim(), alias[2].trim()] : [name.trim()];
}

function splitParenthetical(name: string): { main: string; note?: string } {
  const base = recordedNames(name)[0];
  const match = base.match(/^(.+?)\s*\(([^()]{4,})\)\s*$/);
  if (!match) return { main: base };
  return { main: match[1].trim(), note: match[2].trim() };
}

/** Deterministic warm editorial tone index (0..5) so each person is visually distinct. */
function toneIndex(name: string): number {
  const key = partyKey(name);
  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    hash = ((hash << 5) - hash + key.charCodeAt(i)) | 0;
  }
  return Math.abs(hash) % 6;
}

function editDistanceAtMostOne(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length < 5) return false;
  if (short.length === long.length) {
    let diffs = 0;
    for (let i = 0; i < short.length; i++) {
      if (short[i] !== long[i] && ++diffs > 1) return false;
    }
    return diffs === 1;
  }
  let i = 0;
  let j = 0;
  let skipped = false;
  while (i < short.length && j < long.length) {
    if (short[i] === long[j]) {
      i++;
      j++;
    } else if (!skipped) {
      skipped = true;
      j++;
    } else {
      return false;
    }
  }
  return true;
}

function initialMatch(left: string, right: string): boolean {
  const a = left.split(' ');
  const b = right.split(' ');
  if (a.length < 2 || a.length !== b.length) return false;
  if (a[0] !== b[0] || a.at(-1) !== b.at(-1)) return false;
  return a.every((word, i) =>
    word === b[i]
    || (/^[a-z]\.?$/.test(word) && word[0] === b[i][0])
    || (/^[a-z]\.?$/.test(b[i]) && b[i][0] === word[0]),
  );
}

function droppedMiddleMatch(left: string, right: string): boolean {
  const a = left.split(' ');
  const b = right.split(' ');
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length !== 2 || long.length < 3) return false;
  if (short[0].length < 2 || short[1].length < 2) return false;
  return short[0] === long[0] && short[1] === long.at(-1);
}

function fuzzyNameMatch(left: string, right: string): boolean {
  const a = left.split(' ');
  const b = right.split(' ');
  if (a.length !== b.length || a.length < 2) return false;
  let fuzzyCount = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue;
    if (editDistanceAtMostOne(a[i], b[i])) {
      fuzzyCount++;
    } else {
      return false;
    }
  }
  return fuzzyCount > 0 && fuzzyCount <= 2;
}

function namesMatch(a: string, b: string, allowFuzzy: boolean): 'exact' | 'variant' | null {
  const keysA = recordedNames(a).map(partyKey);
  const keysB = recordedNames(b).map(partyKey);
  for (const ka of keysA) {
    for (const kb of keysB) {
      if (ka && ka === kb) return 'exact';
    }
  }
  for (const ka of keysA) {
    for (const kb of keysB) {
      if (!ka || !kb) continue;
      if (initialMatch(ka, kb) || droppedMiddleMatch(ka, kb)) return 'variant';
      if (allowFuzzy && fuzzyNameMatch(ka, kb)) return 'variant';
    }
  }
  return null;
}

function preferFullerName(existing: string, incoming: string): string {
  const a = recordedNames(existing)[0];
  const b = recordedNames(incoming)[0];
  const tokensA = partyKey(a).split(' ').filter(Boolean);
  const tokensB = partyKey(b).split(' ').filter(Boolean);
  if (tokensB.length !== tokensA.length) return tokensB.length > tokensA.length ? b : a;
  const initialsA = tokensA.filter(t => /^[a-z]\.?$/.test(t)).length;
  const initialsB = tokensB.filter(t => /^[a-z]\.?$/.test(t)).length;
  if (initialsB !== initialsA) return initialsB < initialsA ? b : a;
  const allCapsA = a === a.toUpperCase() && /[A-Z]/.test(a);
  const allCapsB = b === b.toUpperCase() && /[A-Z]/.test(b);
  if (allCapsA !== allCapsB) return allCapsA ? b : a;
  return b.length > a.length ? b : a;
}

function partitionAllotments(transaction: TimelineLink['transaction']): Map<string, string> {
  const allotments = new Map<string, string>();
  if (!/partition|division/i.test(transaction.transaction_type)) return allotments;
  const parties = [...new Set([...(transaction.transferors || []), ...(transaction.transferees || [])])];
  for (const summary of transaction.summary_points || []) {
    for (const match of summary.matchAll(/\b(northern|southern|eastern|western) half(?: measuring [^.;]+?)? was allotted to ([\p{L}]+)/giu)) {
      const targetFirst = partyKey(match[2]);
      const matches = parties.filter(name => partyKey(name).split(' ')[0] === targetFirst);
      if (matches.length === 1) allotments.set(matches[0], humanizeType(`${match[1]} half`));
    }
  }
  return allotments;
}

function isPartition(type: string): boolean {
  return /partition|division/i.test(type);
}

function isSuccession(type: string): boolean {
  return /succession|inherit|will|probate/i.test(type);
}

function shouldSplitSuccession(names: string[], next?: TimelineLink['transaction']): boolean {
  if (names.length <= 1 || !next) return false;
  if (isPartition(next.transaction_type)) return false;
  const nextFrom = next.transferors?.filter(n => n.trim()) || [];
  if (!nextFrom.length || nextFrom.length >= names.length) return false;
  return nextFrom.every(seller => names.some(heir => namesMatch(heir, seller, true) !== null));
}

function acquisitionGroups(transaction: TimelineLink['transaction'], next?: TimelineLink['transaction']): string[][] {
  const names = transaction.transferees?.filter(name => name.trim()) || [];
  if (!names.length) return [['Acquirer not recorded']];
  if (isPartition(transaction.transaction_type)) {
    const extra = [...partitionAllotments(transaction).keys()].filter(
      extraName => !names.some(existing => namesMatch(existing, extraName, true) !== null),
    );
    return [...names, ...extra].map(name => [name]);
  }
  if (isSuccession(transaction.transaction_type) && shouldSplitSuccession(names, next)) {
    return names.map(name => [name]);
  }
  return [names];
}

export type PartyNode = {
  id: string;
  col: number;
  x: number;
  y: number;
  width: number;
  height: number;
  name: string;
  names: string[];
  alias: boolean;
  variantNote?: string;
  variants: string[];
  allotment?: string;
  isPlaceholder?: boolean;
  isSideBranch?: boolean;
};

export type ContinuityEdge = {
  sources: PartyNode[];
  targets: PartyNode[];
  x: number;
  y: number;
  label: string;
};

export type TransferEdge = {
  sources: PartyNode[];
  targets: PartyNode[];
  x: number;
  y: number;
  status: string;
  defective: boolean;
  continuity?: ContinuityEdge;
};

type TransferKind = 'sale' | 'partition' | 'succession' | 'gift' | 'grant' | 'other';

function transferKind(type: string): TransferKind {
  if (/partition|division/i.test(type)) return 'partition';
  if (/gift|settlement/i.test(type)) return 'gift';
  if (/inherit|succession|will|probate/i.test(type)) return 'succession';
  if (/grant|allotment/i.test(type)) return 'grant';
  if (/sale|purchase|conveyance/i.test(type)) return 'sale';
  return 'other';
}

function transferIcon(type: string) {
  if (/partition|division/i.test(type)) return Split;
  if (/gift|settlement/i.test(type)) return Gift;
  if (/inherit|succession|will|probate/i.test(type)) return UsersRound;
  if (/release|relinquish/i.test(type)) return Unlock;
  if (/exchange|swap/i.test(type)) return ArrowLeftRight;
  if (/court|decree|auction/i.test(type)) return Gavel;
  if (/grant|allotment/i.test(type)) return Landmark;
  if (/sale|purchase|conveyance/i.test(type)) return BadgeIndianRupee;
  if (/lease/i.test(type)) return KeyRound;
  if (/mortgage/i.test(type)) return FileSignature;
  return ScrollText;
}

function entityKind(name: string): 'authority' | 'company' | 'person' {
  if (/\b(government|granting|authority|board|corporation|municipal|panchayat|bda|kuda|k\.u\.d\.a)\b/i.test(name)) {
    return 'authority';
  }
  if (/\b(ltd|limited|llp|pvt|company|society|trust|associates|builders|developers|bank|firm|enterprises)\b/i.test(name)) {
    return 'company';
  }
  return 'person';
}

function estimateCaptionHeight(party: PartyNode, isCurrent: boolean, expanded: boolean): number {
  const displayNames = party.names.map(v => splitParenthetical(v).main);
  const shown = expanded ? displayNames : displayNames.slice(0, MAX_COLLAPSED_NAMES);
  const hasToggle = displayNames.length > MAX_COLLAPSED_NAMES;
  const hasNote = displayNames.length === 1 && Boolean(splitParenthetical(party.names[0]).note);
  const lineChars = 23;
  const nameLines = shown.reduce((sum, text) => sum + Math.max(1, Math.ceil(text.length / lineChars)), 0);
  const nameGap = Math.max(0, shown.length - 1) * 3;
  const noteH = hasNote ? 18 : 0;
  const toggleH = hasToggle ? 24 : 0;
  const hasMeta = isCurrent || Boolean(party.allotment) || party.alias || party.isSideBranch || party.isPlaceholder;
  const metaH = hasMeta ? 24 : 0;
  return 12 + nameLines * 19 + nameGap + noteH + toggleH + metaH + 8;
}

function estimateNodeHeight(party: PartyNode, isCurrent: boolean, expanded: boolean): number {
  return AVATAR_SIZE + estimateCaptionHeight(party, isCurrent, expanded);
}

function mergeDuplicateLinks(a: TimelineLink, b: TimelineLink): TimelineLink {
  const txA = a.transaction;
  const txB = b.transaction;
  const transferors = (txA.transferors?.filter(n => n.trim()).length || 0) >= (txB.transferors?.filter(n => n.trim()).length || 0)
    ? txA.transferors
    : txB.transferors;
  const transferees = (txA.transferees?.filter(n => n.trim()).length || 0) >= (txB.transferees?.filter(n => n.trim()).length || 0)
    ? txA.transferees
    : txB.transferees;
  const seenDocs = new Set<string>();
  const mergedDocs = [...(a.record?.documents || []), ...(b.record?.documents || [])].filter(doc => {
    const key = `${doc.name.toLowerCase()}::${doc.status}`;
    if (seenDocs.has(key)) return false;
    seenDocs.add(key);
    return true;
  });
  const seenRefs = new Set<string>();
  const mergedRefs = [...(txA.source_refs || []), ...(txB.source_refs || [])].filter(ref => {
    if (seenRefs.has(ref.doc_id)) return false;
    seenRefs.add(ref.doc_id);
    return true;
  });
  const mergedTx = {
    ...txA,
    executed_date: txA.executed_date || txB.executed_date,
    registration_date: txA.registration_date || txB.registration_date,
    transferors,
    transferees,
    summary_points: [...new Set([...(txA.summary_points || []), ...(txB.summary_points || [])])],
    source_refs: mergedRefs,
  };
  const record = a.record || b.record
    ? {
        ...(b.record || a.record)!,
        ...(a.record || {}),
        transaction: mergedTx,
        documents: mergedDocs,
        concerns: [...(a.record?.concerns || []), ...(b.record?.concerns || [])],
        result: a.record?.result || b.record?.result || null,
        connects: a.record?.connects ?? b.record?.connects,
      }
    : undefined;
  return { ...a, transaction: mergedTx, record };
}

function sameInstrumentDuplicate(a: TimelineLink['transaction'], b: TimelineLink['transaction']): boolean {
  const numA = (a.transaction_number || '').trim().toLowerCase();
  const numB = (b.transaction_number || '').trim().toLowerCase();
  if (!numA || numA !== numB) return false;
  const typeA = (a.transaction_type || '').trim().toLowerCase();
  const typeB = (b.transaction_type || '').trim().toLowerCase();
  if (typeA && typeB && typeA !== typeB) return false;
  const toA = a.transferees?.filter(n => n.trim()) || [];
  const toB = b.transferees?.filter(n => n.trim()) || [];
  if (!toA.length || !toB.length) return true;
  return toA.some(na => toB.some(nb => namesMatch(na, nb, true) !== null));
}

export function graphEntries(links: TimelineLink[]) {
  const entries: { link: TimelineLink; indices: number[] }[] = [];
  const names = (parties: string[] | undefined) => (parties || []).map(partyKey).sort().join('\u0000');
  const sources = (link: TimelineLink) =>
    (link.transaction.source_refs || []).map(ref => ref.doc_id).sort().join('\u0000');

  links.forEach((link, index) => {
    const previous = entries.at(-1);
    const a = previous?.link.transaction;
    const b = link.transaction;
    if (previous && a && sameInstrumentDuplicate(a, b)) {
      previous.link = mergeDuplicateLinks(previous.link, link);
      previous.indices.push(index);
      return;
    }
    const date = a?.executed_date || b.executed_date;
    const reportsWill = (t: typeof b) => t.summary_points?.some(text =>
      /\bwill\b/i.test(text) && date && text.includes(date));
    if (previous && a && previous.indices.length === 1
      && isSuccession(a.transaction_type) && isSuccession(b.transaction_type)
      && !a.transaction_number && !b.transaction_number && Boolean(a.executed_date) !== Boolean(b.executed_date)
      && reportsWill(a) && reportsWill(b) && sources(link) && sources(link) === sources(previous.link)
      && names(a.transferors) === names(b.transferors) && names(a.transferees) === names(b.transferees)) {
      previous.link = mergeDuplicateLinks(previous.link, link);
      previous.indices.push(index);
    } else {
      entries.push({ link, indices: [index] });
    }
  });
  return entries;
}

export function ownershipLayout(links: TimelineLink[], holders: string[] = []) {
  const parties: PartyNode[] = [];
  const latest = new Map<string, PartyNode>();
  const holderKeys = new Set(holders.map(partyKey));

  const place = (names: string[], col: number, isPlaceholder = false): PartyNode => {
    const clean = names.map(n => n.trim()).filter(Boolean);
    const party: PartyNode = {
      id: `n-${parties.length}`,
      col,
      x: 0,
      y: 0,
      width: NODE_WIDTH,
      height: 116,
      name: clean[0] || 'Earlier owner',
      names: clean.length ? clean : ['Earlier owner'],
      alias: false,
      variants: [],
      isPlaceholder,
    };
    parties.push(party);
    return party;
  };

  function remember(name: string, party: PartyNode) {
    const spellings = recordedNames(name);
    for (const spelling of spellings) {
      const key = partyKey(spelling);
      if (!key) continue;
      for (const [existingKey, existingNode] of latest) {
        if (existingNode.col < party.col && (
          existingKey === key
          || initialMatch(existingKey, key)
          || droppedMiddleMatch(existingKey, key)
        )) {
          latest.set(existingKey, party);
        }
      }
      latest.set(key, party);
    }
  }

  function reconcileNodeName(node: PartyNode, incomingName: string) {
    const [incomingPrimary, incomingAlias] = recordedNames(incomingName);
    const hasExplicitAlias = Boolean(incomingAlias);
    const matchedIdx = node.names.findIndex(existing => namesMatch(existing, incomingName, true) !== null);
    if (matchedIdx < 0) return;
    const current = node.names[matchedIdx];
    const currentKey = partyKey(recordedNames(current)[0]);
    const incomingKey = partyKey(incomingPrimary);

    if (hasExplicitAlias) {
      node.alias = true;
      node.variantNote = node.variantNote || 'Alias in record';
      if (!node.variants.includes(incomingPrimary)) node.variants.push(incomingPrimary);
    } else if (currentKey !== incomingKey) {
      const fuller = preferFullerName(current, incomingPrimary);
      const shorter = fuller === recordedNames(current)[0] ? incomingPrimary : recordedNames(current)[0];
      node.names[matchedIdx] = fuller;
      if (matchedIdx === 0) node.name = fuller;
      node.alias = true;
      node.variantNote = node.variantNote || 'Name variant';
      if (!node.variants.includes(shorter)) node.variants.push(shorter);
    }
  }

  function matchParty(
    name: string,
    allowFuzzy: boolean,
    priorBuyers: string[] = [],
  ): { node: PartyNode; isVariant: boolean } | undefined {
    const [primary, explicitAlias] = recordedNames(name).map(partyKey);
    const exact = latest.get(primary);
    if (exact && !explicitAlias) return { node: exact, isVariant: false };

    const candidates = new Set<PartyNode>();
    if (exact) candidates.add(exact);

    for (const [known, node] of latest) {
      if (explicitAlias) {
        if (known === explicitAlias || initialMatch(explicitAlias, known) || droppedMiddleMatch(explicitAlias, known)) {
          candidates.add(node);
        }
      } else if (initialMatch(known, primary) || droppedMiddleMatch(known, primary)) {
        candidates.add(node);
      }
    }

    if (candidates.size === 1) {
      const node = [...candidates][0];
      return { node, isVariant: !exact };
    }
    if (candidates.size > 1) {
      const maxCol = Math.max(...[...candidates].map(n => n.col));
      const rightmost = [...candidates].filter(n => n.col === maxCol);
      if (rightmost.length === 1) return { node: rightmost[0], isVariant: !exact };
      return undefined;
    }

    if (allowFuzzy && priorBuyers.length > 0) {
      const fuzzyNodes = new Set<PartyNode>();
      for (const priorName of priorBuyers) {
        const priorKey = partyKey(recordedNames(priorName)[0]);
        if (fuzzyNameMatch(priorKey, primary)) {
          const node = latest.get(priorKey);
          if (node) fuzzyNodes.add(node);
        }
      }
      if (fuzzyNodes.size === 1) {
        return { node: [...fuzzyNodes][0], isVariant: true };
      }
    }
    return undefined;
  }

  let previousTargets: PartyNode[] = [];
  let maxColUsed = 0;

  const transfers: TransferEdge[] = links.map((link, index) => {
    const { transaction, record } = link;
    const from = transaction.transferors?.filter(name => name.trim()) || [];
    const to = acquisitionGroups(transaction, links[index + 1]?.transaction);
    const allotments = partitionAllotments(transaction);
    const explicitlyBroken = record?.connects?.ok === false || link.continues_previous === false;
    const explicitlyConnected = record?.connects?.ok === true || link.continues_previous === true;
    const priorBuyers = index > 0 ? links[index - 1]?.transaction.transferees || [] : [];

    let sources: PartyNode[] = [];
    let matchedCount = 0;
    let newSources: PartyNode[] = [];

    if (from.length === 0) {
      if (index > 0 && previousTargets.length > 0 && explicitlyConnected) {
        sources = [...previousTargets];
        matchedCount = sources.length;
      } else {
        const sourceCol = index === 0 ? 0 : maxColUsed + 1;
        const placeholder = place(['Earlier owner'], sourceCol, true);
        sources = [placeholder];
        newSources = [placeholder];
        maxColUsed = Math.max(maxColUsed, sourceCol);
      }
    } else {
      const matches = from.map(name =>
        explicitlyBroken ? undefined : matchParty(name, !explicitlyBroken, priorBuyers),
      );
      const matchedNodes = matches.map(m => m?.node);
      matchedCount = matchedNodes.filter(Boolean).length;

      from.forEach((name, i) => {
        const match = matches[i];
        if (match) {
          reconcileNodeName(match.node, name);
          if (match.isVariant) match.node.alias = true;
        }
      });

      const unmatchedNames = from.filter((_, i) => !matchedNodes[i]);

      if (matchedCount === 0) {
        const sourceCol = index === 0 ? 0 : maxColUsed + 1;
        if (unmatchedNames.length > 1) {
          const grouped = place(unmatchedNames, sourceCol);
          sources = [grouped];
          newSources = [grouped];
          unmatchedNames.forEach(name => remember(name, grouped));
        } else {
          sources = unmatchedNames.map(name => {
            const node = place([name], sourceCol);
            remember(name, node);
            return node;
          });
          newSources = [...sources];
        }
        maxColUsed = Math.max(maxColUsed, sourceCol);
      } else {
        const sourceCol = Math.max(...matchedNodes.filter((n): n is PartyNode => Boolean(n)).map(n => n.col));
        const placedUnmatched: PartyNode[] = [];
        if (unmatchedNames.length > 0) {
          const coNode = unmatchedNames.length > 1
            ? place(unmatchedNames, sourceCol)
            : place([unmatchedNames[0]], sourceCol);
          unmatchedNames.forEach(name => remember(name, coNode));
          placedUnmatched.push(coNode);
        }
        const uniqueMatched: PartyNode[] = [];
        for (const node of matchedNodes) {
          if (node && !uniqueMatched.includes(node)) uniqueMatched.push(node);
        }
        sources = [...uniqueMatched, ...placedUnmatched];
        if (explicitlyBroken) newSources = [...sources];
      }
    }

    const sourceMaxCol = Math.max(...sources.map(s => s.col));
    const targetCol = sourceMaxCol + 1;
    maxColUsed = Math.max(maxColUsed, targetCol);

    const targets = to.map(groupNames => {
      const displayGroup = groupNames.map(name => {
        if (isPartition(transaction.transaction_type)) {
          const fullerFrom = from.find(f => namesMatch(f, name, true) !== null);
          if (fullerFrom) return preferFullerName(name, fullerFrom);
        }
        return name;
      });
      const isPlaceholder = displayGroup.length === 1 && displayGroup[0] === 'Acquirer not recorded';
      const party = place(displayGroup, targetCol, isPlaceholder);
      for (const orig of groupNames) {
        if (allotments.has(orig)) {
          party.allotment = allotments.get(orig);
          break;
        }
        for (const [allotName, label] of allotments) {
          if (namesMatch(allotName, orig, true) !== null) {
            party.allotment = label;
            break;
          }
        }
      }
      groupNames.forEach(name => remember(name, party));
      displayGroup.forEach(name => remember(name, party));
      return party;
    });

    const missing = record?.result === 'documents_missing'
      || Boolean(record?.documents.some(doc => doc.status === 'missing'));
    const defective = record?.result === 'defective';
    const authorityMissing = matchedCount === 0 && Boolean(record?.documents.some(doc =>
      doc.status === 'missing' && /authority|power of attorney|joint development/i.test(doc.name),
    ));
    const continuity = index > 0 && previousTargets.length > 0 && newSources.length > 0
      ? {
          sources: previousTargets,
          targets: newSources,
          x: 0,
          y: 0,
          label: authorityMissing ? 'Authority unverified' : 'Ownership link unverified',
        }
      : undefined;

    previousTargets = targets;
    const status = missing ? 'Evidence missing' : defective ? 'Defective' : '';
    return { sources, targets, x: 0, y: 0, status, defective, continuity };
  });

  const outgoingCount = new Map<PartyNode, number>();
  const registerEdge = (src: PartyNode[], dst: PartyNode[]) => {
    for (const s of src) outgoingCount.set(s, (outgoingCount.get(s) || 0) + dst.length);
  };
  for (const t of transfers) {
    if (t.continuity) registerEdge(t.continuity.sources, t.continuity.targets);
    registerEdge(t.sources, t.targets);
  }

  const totalCols = maxColUsed + 1;
  const columns: PartyNode[][] = Array.from({ length: totalCols }, () => []);
  for (const party of parties) {
    const isCurrent = party.names.some(value => recordedNames(value).some(spelling => {
      const key = partyKey(spelling);
      return holderKeys.has(key) && latest.get(key) === party;
    }));
    const hasOutgoing = (outgoingCount.get(party) || 0) > 0;
    party.isSideBranch = !hasOutgoing && !isCurrent && party.col < maxColUsed;
    party.height = estimateNodeHeight(party, isCurrent, false);
    columns[party.col].push(party);
  }

  for (let c = 0; c < totalCols; c++) {
    const colNodes = columns[c];
    if (colNodes.length >= 3) {
      const active = colNodes.filter(n => (outgoingCount.get(n) || 0) > 0);
      const terminal = colNodes.filter(n => (outgoingCount.get(n) || 0) === 0);
      if (active.length >= 1 && terminal.length >= 1) {
        const half = Math.floor(terminal.length / 2);
        columns[c] = [...terminal.slice(0, half), ...active, ...terminal.slice(half)];
      }
    }
  }

  const colHeights = columns.map(col =>
    col.reduce((sum, n) => sum + n.height, 0) + Math.max(0, col.length - 1) * NODE_GAP_Y,
  );
  const maxColHeight = Math.max(180, ...colHeights);
  const canvasHeight = maxColHeight + 2 * PAD_Y;
  const centerY = canvasHeight / 2;

  for (let c = 0; c < totalCols; c++) {
    const colNodes = columns[c];
    const x = PAD_X + c * COL_STEP + NODE_WIDTH / 2;
    const totalH = colHeights[c];
    let top = centerY - totalH / 2;
    for (const node of colNodes) {
      node.x = x;
      node.y = top + AVATAR_R;
      top += node.height + NODE_GAP_Y;
    }
  }

  const positionHub = (src: PartyNode[], dst: PartyNode[]) => {
    const maxSrcX = Math.max(...src.map(n => n.x + AVATAR_R));
    const minDstX = Math.min(...dst.map(n => n.x - AVATAR_R));
    const avgSrcY = src.reduce((sum, n) => sum + n.y, 0) / src.length;
    const avgDstY = dst.reduce((sum, n) => sum + n.y, 0) / dst.length;
    return { x: (maxSrcX + minDstX) / 2, y: (avgSrcY + avgDstY) / 2 };
  };

  for (const t of transfers) {
    const hub = positionHub(t.sources, t.targets);
    t.x = hub.x;
    t.y = hub.y;
    if (t.continuity) {
      const cHub = positionHub(t.continuity.sources, t.continuity.targets);
      t.continuity.x = cHub.x;
      t.continuity.y = cHub.y;
    }
  }

  const width = PAD_X * 2 + Math.max(0, totalCols - 1) * COL_STEP + NODE_WIDTH;
  return { parties, transfers, latest, columns, totalCols, width, height: canvasHeight };
}

type PlacedNode = {
  x: number;
  avatarY: number;
  top: number;
  width: number;
  height: number;
  row: number;
  slot: number;
  isTopInSlot: boolean;
  isBottomInSlot: boolean;
};

type InspectorInfo =
  | { type: 'party'; title: string; subtitle: string; detail?: string; badge?: string }
  | { type: 'transfer'; title: string; subtitle: string; detail?: string; isWarn?: boolean };

function roundedPolyline(points: [number, number][], radius = 18): string {
  const clean = points.filter((p, i) => i === 0 || Math.hypot(p[0] - points[i - 1][0], p[1] - points[i - 1][1]) > 0.5);
  if (clean.length < 2) return '';
  let d = `M ${clean[0][0]} ${clean[0][1]}`;
  for (let i = 1; i < clean.length - 1; i++) {
    const prev = clean[i - 1];
    const curr = clean[i];
    const next = clean[i + 1];
    const d1 = Math.hypot(curr[0] - prev[0], curr[1] - prev[1]);
    const d2 = Math.hypot(next[0] - curr[0], next[1] - curr[1]);
    const r = Math.min(radius, d1 / 2, d2 / 2);
    const p1x = curr[0] + ((prev[0] - curr[0]) * r) / d1;
    const p1y = curr[1] + ((prev[1] - curr[1]) * r) / d1;
    const p2x = curr[0] + ((next[0] - curr[0]) * r) / d2;
    const p2y = curr[1] + ((next[1] - curr[1]) * r) / d2;
    d += ` L ${p1x} ${p1y} Q ${curr[0]} ${curr[1]} ${p2x} ${p2y}`;
  }
  const last = clean[clean.length - 1];
  d += ` L ${last[0]} ${last[1]}`;
  return d;
}

function cubicPath(x1: number, y1: number, x2: number, y2: number): string {
  const dx = Math.max(44, (x2 - x1) * 0.46);
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
}

export function OwnershipGraph({ links, holders = [], onTransfer }: {
  links: TimelineLink[];
  holders?: string[];
  onTransfer: (index: number, related?: number[]) => void;
}) {
  const dialog = React.useRef<HTMLDialogElement>(null);
  const [openKey, setOpenKey] = React.useState(0);

  function open() {
    setOpenKey(k => k + 1);
    dialog.current?.showModal();
  }

  function select(index: number, related: number[]) {
    dialog.current?.close();
    onTransfer(index, related);
  }

  return (
    <>
      <button className="cr-graph-open" type="button" onClick={open}>
        <ListTree size={16} /> Visual overview
      </button>
      <dialog className="cr-graph-dialog" ref={dialog} aria-label="Ownership graph">
        <OwnershipTree
          key={openKey}
          links={links}
          holders={holders}
          onTransfer={select}
          onClose={() => dialog.current?.close()}
        />
      </dialog>
    </>
  );
}

function OwnershipTree({ links, holders, onTransfer, onClose }: {
  links: TimelineLink[];
  holders: string[];
  onTransfer: (index: number, related: number[]) => void;
  onClose: () => void;
}) {
  const arrowId = React.useId();
  const entries = React.useMemo(() => graphEntries(links), [links]);
  const base = React.useMemo(
    () => ownershipLayout(entries.map(entry => entry.link), holders),
    [entries, holders],
  );
  const holderNames = React.useMemo(() => new Set(holders.map(partyKey)), [holders]);

  const canvasRef = React.useRef<HTMLDivElement>(null);
  const [viewportWidth, setViewportWidth] = React.useState(1280);
  const [zoom, setZoom] = React.useState(1);
  const [expandedCards, setExpandedCards] = React.useState<Set<string>>(() => new Set());
  const [hoveredNodeId, setHoveredNodeId] = React.useState<string | null>(null);
  const [hoveredEdgeKey, setHoveredEdgeKey] = React.useState<string | null>(null);
  const [inspector, setInspector] = React.useState<InspectorInfo | null>(null);
  const [dragging, setDragging] = React.useState(false);
  const dragOrigin = React.useRef<{ x: number; y: number; scrollLeft: number; scrollTop: number } | null>(null);

  React.useLayoutEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const update = () => {
      if (el.clientWidth > 0) setViewportWidth(el.clientWidth);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const toggleExpand = (id: string) => {
    setExpandedCards(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const focus = React.useMemo(() => {
    if (!hoveredNodeId && !hoveredEdgeKey) return null;
    const activeNodes = new Set<string>();
    const activeEdges = new Set<string>();
    if (hoveredNodeId) activeNodes.add(hoveredNodeId);

    base.transfers.forEach((transfer, index) => {
      const { link } = entries[index];
      const gapKey = `${link.id}-gap`;
      const txKey = `${link.id}-tx`;

      if (transfer.continuity) {
        const srcIds = transfer.continuity.sources.map(n => n.id);
        const dstIds = transfer.continuity.targets.map(n => n.id);
        if (hoveredEdgeKey === gapKey || (hoveredNodeId && (srcIds.includes(hoveredNodeId) || dstIds.includes(hoveredNodeId)))) {
          activeEdges.add(gapKey);
          srcIds.forEach(id => activeNodes.add(id));
          dstIds.forEach(id => activeNodes.add(id));
        }
      }

      const srcIds = transfer.sources.map(n => n.id);
      const dstIds = transfer.targets.map(n => n.id);
      if (hoveredEdgeKey === txKey || (hoveredNodeId && (srcIds.includes(hoveredNodeId) || dstIds.includes(hoveredNodeId)))) {
        activeEdges.add(txKey);
        srcIds.forEach(id => activeNodes.add(id));
        dstIds.forEach(id => activeNodes.add(id));
      }
    });

    return { activeNodes, activeEdges };
  }, [hoveredNodeId, hoveredEdgeKey, base.transfers, entries]);

  const colsPerRow = React.useMemo(() => {
    const maxFitting = Math.max(1, Math.floor((viewportWidth - PAD_X * 2 + EDGE_GAP) / COL_STEP));
    if (base.totalCols <= 4 && maxFitting >= base.totalCols) return base.totalCols;
    return Math.min(base.totalCols, Math.max(1, Math.min(3, maxFitting)));
  }, [viewportWidth, base.totalCols]);

  const wrapped = React.useMemo(() => {
    const placed = new Map<PartyNode, PlacedNode>();
    const rowBounds: { top: number; bottom: number; railY: number }[] = [];
    const numRows = Math.ceil(base.totalCols / colsPerRow);
    let cursorY = PAD_Y;

    for (let r = 0; r < numRows; r++) {
      const startCol = r * colsPerRow;
      const endCol = Math.min(base.totalCols, startCol + colsPerRow);

      const colData = Array.from({ length: endCol - startCol }, (_, slot) => {
        const colNodes = base.columns[startCol + slot] || [];
        const heights = colNodes.map(node => {
          const isCurrent = node.names.some(v => recordedNames(v).some(sp => {
            const key = partyKey(sp);
            return holderNames.has(key) && base.latest.get(key) === node;
          }));
          return estimateNodeHeight(node, isCurrent, expandedCards.has(node.id));
        });
        const totalH = heights.reduce((s, h) => s + h, 0) + Math.max(0, heights.length - 1) * NODE_GAP_Y;
        const midIdx = Math.floor((colNodes.length - 1) / 2);
        let offsetToMidAvatar = AVATAR_R;
        for (let i = 0; i < midIdx; i++) offsetToMidAvatar += heights[i] + NODE_GAP_Y;
        const aboveRail = offsetToMidAvatar;
        const belowRail = totalH - offsetToMidAvatar;
        return { colNodes, heights, aboveRail, belowRail };
      });

      const maxAbove = Math.max(AVATAR_R, ...colData.map(d => d.aboveRail));
      const maxBelow = Math.max(92, ...colData.map(d => d.belowRail));
      const railY = cursorY + maxAbove;
      const rowBottom = railY + maxBelow;
      rowBounds.push({ top: cursorY, bottom: rowBottom, railY });

      colData.forEach((d, slot) => {
        const x = PAD_X + slot * COL_STEP + NODE_WIDTH / 2;
        let top = railY - d.aboveRail;
        d.colNodes.forEach((node, idx) => {
          const h = d.heights[idx];
          placed.set(node, {
            x,
            avatarY: top + AVATAR_R,
            top,
            width: NODE_WIDTH,
            height: h,
            row: r,
            slot,
            isTopInSlot: idx === 0,
            isBottomInSlot: idx === d.colNodes.length - 1,
          });
          top += h + NODE_GAP_Y;
        });
      });

      cursorY = rowBottom + (r < numRows - 1 ? INTER_ROW_GAP : PAD_Y + 48);
    }

    const activeCols = Math.min(base.totalCols, colsPerRow);
    const width = PAD_X * 2 + Math.max(0, activeCols - 1) * COL_STEP + NODE_WIDTH;
    return { placed, rowBounds, width, height: cursorY };
  }, [base, colsPerRow, expandedCards, holderNames]);

  const summary = React.useMemo(() => {
    const years = entries
      .map(e => yearOf(e.link.transaction.executed_date || e.link.transaction.registration_date || ''))
      .filter(Boolean);
    const span = years.length >= 2 && years[0] !== years.at(-1)
      ? `${years[0]} → ${years.at(-1)}`
      : years[0] || '';
    const gapCount = base.transfers.filter(t => Boolean(t.continuity)).length;
    const missingCount = base.transfers.filter(t => Boolean(t.status)).length;
    return { span, count: entries.length, gapCount, missingCount };
  }, [entries, base.transfers]);

  const adjustZoom = (delta: number) => {
    setZoom(prev => Math.round(Math.min(1.4, Math.max(0.65, prev + delta)) * 100) / 100);
  };

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest('button')) return;
    const el = canvasRef.current;
    if (!el) return;
    setDragging(true);
    dragOrigin.current = {
      x: event.clientX,
      y: event.clientY,
      scrollLeft: el.scrollLeft,
      scrollTop: el.scrollTop,
    };
    el.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragOrigin.current || !canvasRef.current) return;
    const dx = event.clientX - dragOrigin.current.x;
    const dy = event.clientY - dragOrigin.current.y;
    canvasRef.current.scrollLeft = dragOrigin.current.scrollLeft - dx;
    canvasRef.current.scrollTop = dragOrigin.current.scrollTop - dy;
  };

  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragOrigin.current) return;
    dragOrigin.current = null;
    setDragging(false);
    try {
      canvasRef.current?.releasePointerCapture(event.pointerId);
    } catch {
      // pointer already released
    }
  };

  const onWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      adjustZoom(event.deltaY < 0 ? 0.1 : -0.1);
    }
  };

  const scaledW = Math.round(wrapped.width * zoom);
  const scaledH = Math.round(wrapped.height * zoom);

  const renderEdgeGroup = (
    key: string,
    srcNodes: PartyNode[],
    dstNodes: PartyNode[],
    options: {
      kind: TransferKind | 'continuity' | 'warn';
      isDashed?: boolean;
      isDotted?: boolean;
      pillContent: React.ReactNode;
      ariaLabel: string;
      inspectorInfo: InspectorInfo;
      onSelect: () => void;
    },
  ) => {
    const srcPlaced = srcNodes.map(n => wrapped.placed.get(n)!);
    const dstPlaced = dstNodes.map(n => wrapped.placed.get(n)!);
    const srcRow = Math.max(...srcPlaced.map(p => p.row));
    const dstRow = Math.min(...dstPlaced.map(p => p.row));
    const sameRow = srcRow === dstRow;
    const markerSuffix = options.kind === 'continuity' || options.kind === 'warn' ? 'warn' : options.kind;
    const isDimmed = Boolean(focus && !focus.activeEdges.has(key));
    const isSpotlight = Boolean(focus && focus.activeEdges.has(key));
    const portOffset = AVATAR_R + 10;

    let paths: { d: string; head: boolean }[] = [];
    let pillX = 0;
    let pillY = 0;
    let pillW = EDGE_GAP + 68;

    if (sameRow) {
      const avgSrcX = srcPlaced.reduce((s, p) => s + p.x, 0) / srcPlaced.length;
      const avgDstX = dstPlaced.reduce((s, p) => s + p.x, 0) / dstPlaced.length;
      const avgSrcY = srcPlaced.reduce((s, p) => s + p.avatarY, 0) / srcPlaced.length;
      const avgDstY = dstPlaced.reduce((s, p) => s + p.avatarY, 0) / dstPlaced.length;
      pillX = (avgSrcX + avgDstX) / 2;
      pillY = (avgSrcY + avgDstY) / 2;

      if (srcPlaced.length === 1 && dstPlaced.length === 1) {
        const s = srcPlaced[0];
        const d = dstPlaced[0];
        paths = [{
          d: cubicPath(s.x + portOffset, s.avatarY, d.x - portOffset - 2, d.avatarY),
          head: true,
        }];
      } else {
        for (const s of srcPlaced) {
          paths.push({ d: cubicPath(s.x + portOffset, s.avatarY, pillX, pillY), head: false });
        }
        for (const d of dstPlaced) {
          paths.push({ d: cubicPath(pillX, pillY, d.x - portOffset - 2, d.avatarY), head: true });
        }
      }
    } else {
      const channelY = (wrapped.rowBounds[srcRow].bottom + wrapped.rowBounds[dstRow].top) / 2;
      const dropX = Math.max(...srcPlaced.map(p => p.x + NODE_WIDTH / 2)) + 28;
      const avgDstX = dstPlaced.reduce((s, p) => s + p.x, 0) / dstPlaced.length;
      pillX = (dropX + avgDstX) / 2;
      pillY = channelY;
      pillW = 264;

      for (const s of srcPlaced) {
        paths.push({
          d: roundedPolyline([
            [s.x + portOffset, s.avatarY],
            [dropX, s.avatarY],
            [dropX, channelY],
            [pillX, channelY],
          ]),
          head: false,
        });
      }
      for (const d of dstPlaced) {
        const pts: [number, number][] = d.isTopInSlot
          ? [[pillX, channelY], [d.x, channelY], [d.x, d.avatarY - portOffset - 2]]
          : [[pillX, channelY], [d.x - NODE_WIDTH / 2 - 22, channelY], [d.x - NODE_WIDTH / 2 - 22, d.avatarY], [d.x - portOffset - 2, d.avatarY]];
        paths.push({ d: roundedPolyline(pts), head: true });
      }
    }

    const edgeClass = [
      'cr-graph-edge',
      `is-kind-${options.kind}`,
      options.isDashed ? 'is-dashed' : '',
      options.isDotted ? 'is-dotted' : '',
      isDimmed ? 'is-dimmed' : '',
      isSpotlight ? 'is-spotlight' : '',
    ].filter(Boolean).join(' ');

    return (
      <g
        key={key}
        className={edgeClass}
        onMouseEnter={() => {
          setHoveredEdgeKey(key);
          setInspector(options.inspectorInfo);
        }}
        onMouseLeave={() => {
          setHoveredEdgeKey(prev => (prev === key ? null : prev));
          setInspector(null);
        }}
      >
        {paths.map(({ d, head }, i) => (
          <g key={i} aria-hidden="true">
            <path
              d={d}
              className="cr-graph-arrow"
              markerEnd={head ? `url(#${arrowId}-${markerSuffix})` : undefined}
            />
            <path d={d} className="cr-graph-hit" onClick={options.onSelect} />
          </g>
        ))}
        <foreignObject x={pillX - pillW / 2} y={pillY - 40} width={pillW} height={80}>
          <div className="cr-graph-pill-wrap">
            <button
              className={`cr-graph-pill is-kind-${options.kind}`}
              type="button"
              onClick={options.onSelect}
              aria-label={options.ariaLabel}
            >
              {options.pillContent}
            </button>
          </div>
        </foreignObject>
      </g>
    );
  };

  return (
    <>
      <header className="cr-graph-header">
        <div className="cr-graph-header-left">
          <button className="cr-graph-open" type="button" onClick={onClose}>
            <ArrowLeft size={16} /> Back
          </button>
          <div className="cr-graph-story">
            <div className="cr-graph-story-top">
              <strong>Ownership timeline</strong>
              {summary.span && <span className="cr-story-span">{summary.span}</span>}
            </div>
            <span className="cr-graph-story-sub">
              {[
                `${summary.count} ${summary.count === 1 ? 'transfer' : 'transfers'}`,
                summary.gapCount > 0 ? `${summary.gapCount} unverified ${summary.gapCount === 1 ? 'link' : 'links'}` : 'Continuous chain',
                summary.missingCount > 0 ? `${summary.missingCount} missing proof` : '',
              ].filter(Boolean).join(' · ')}
            </span>
          </div>
        </div>
        <div className="cr-graph-legend" aria-label="Diagram legend">
          <span className="cr-legend-item"><i className="cr-legend-swatch is-sale" /> Sale</span>
          <span className="cr-legend-item"><i className="cr-legend-swatch is-partition" /> Partition</span>
          <span className="cr-legend-item"><i className="cr-legend-swatch is-succession" /> Succession</span>
          <span className="cr-legend-item"><i className="cr-legend-swatch is-warn" /> Gap / Missing proof</span>
        </div>
        <div className="cr-graph-zoom" role="group" aria-label="Zoom controls">
          <button type="button" onClick={() => adjustZoom(-0.15)} aria-label="Zoom out" title="Zoom out">
            <Minus size={15} />
          </button>
          <span className="cr-graph-zoom-pct">{Math.round(zoom * 100)}%</span>
          <button type="button" onClick={() => adjustZoom(0.15)} aria-label="Zoom in" title="Zoom in">
            <Plus size={15} />
          </button>
          <button type="button" onClick={() => setZoom(1)} aria-label="Reset zoom" title="Reset to 100%">
            <RotateCcw size={13} /> 100%
          </button>
        </div>
      </header>
      <div
        ref={canvasRef}
        className={`cr-graph-canvas${dragging ? ' is-dragging' : ''}`}
        role="region"
        aria-label="Ownership tree"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onWheel={onWheel}
      >
        <div className="cr-graph-stage" style={{ width: scaledW, height: scaledH }}>
          <svg
            viewBox={`0 0 ${wrapped.width} ${wrapped.height}`}
            width={scaledW}
            height={scaledH}
            aria-label="Ownership transfers from earliest to current owner"
          >
            <defs>
              {(['sale', 'partition', 'succession', 'gift', 'grant', 'other', 'warn'] as const).map(kind => (
                <marker
                  key={kind}
                  id={`${arrowId}-${kind}`}
                  viewBox="0 0 12 12"
                  refX="10"
                  refY="6"
                  markerWidth="9"
                  markerHeight="9"
                  markerUnits="userSpaceOnUse"
                  orient="auto"
                >
                  <path
                    d={kind === 'warn' ? 'M2.5 2.5 9.5 6 2.5 9.5' : 'M1.5 2 10 6 1.5 10 3.6 6Z'}
                    className={`cr-arrowhead is-kind-${kind}`}
                  />
                </marker>
              ))}
            </defs>

            {base.transfers.map((transfer, index) => {
              const { link, indices } = entries[index];
              const t = link.transaction;
              const Icon = transferIcon(t.transaction_type);
              const kind = transferKind(t.transaction_type);
              const type = humanizeType(t.transaction_type);
              const dateStr = t.executed_date || t.registration_date || '';
              const year = yearOf(dateStr);
              const select = () => onTransfer(indices[0], indices.slice(1));
              const isWarn = Boolean(transfer.status);

              return (
                <React.Fragment key={link.id}>
                  {transfer.continuity && renderEdgeGroup(
                    `${link.id}-gap`,
                    transfer.continuity.sources,
                    transfer.continuity.targets,
                    {
                      kind: 'continuity',
                      isDotted: true,
                      ariaLabel: `${transfer.continuity.label} before ${year} ${type}`,
                      onSelect: select,
                      inspectorInfo: {
                        type: 'transfer',
                        title: transfer.continuity.label,
                        subtitle: link.record?.connects?.note || 'No linking instrument was supplied between these owners.',
                        detail: 'Click to inspect this transfer in the timeline',
                        isWarn: true,
                      },
                      pillContent: (
                        <span className="cr-graph-pill-title">
                          <span className="cr-pill-icon is-warn"><AlertTriangle size={12} aria-hidden="true" /></span>
                          <span>{transfer.continuity.label}</span>
                        </span>
                      ),
                    },
                  )}

                  {renderEdgeGroup(
                    `${link.id}-tx`,
                    transfer.sources,
                    transfer.targets,
                    {
                      kind: isWarn ? 'warn' : kind,
                      isDashed: isWarn,
                      ariaLabel: `${year} ${type}, ${t.transferors?.join(', ') || 'Earlier owner'} to ${transfer.targets.flatMap(party => party.names).join(', ')}${transfer.status ? `, ${transfer.status}` : ''}`,
                      onSelect: select,
                      inspectorInfo: {
                        type: 'transfer',
                        title: [type, dateStr || year, t.transaction_number ? `Reg. ${t.transaction_number}` : ''].filter(Boolean).join(' · '),
                        subtitle: t.summary_points?.[0] || `${t.transferors?.join(', ') || 'Earlier owner'} → ${t.transferees?.join(', ') || ''}`,
                        detail: transfer.status ? `${transfer.status} · Click to open in timeline` : 'Click to open full record in timeline',
                        isWarn,
                      },
                      pillContent: (
                        <>
                          <span className="cr-graph-pill-title">
                            <span className={`cr-pill-icon is-kind-${isWarn ? 'warn' : kind}`}>
                              <Icon size={13} aria-hidden="true" />
                            </span>
                            <span>{indices.length > 1 && isSuccession(t.transaction_type) ? 'Reported succession' : type}</span>
                            {year && <em className="cr-pill-year">{year}</em>}
                          </span>
                          {transfer.status && (
                            <small className="cr-pill-warn-text">
                              <AlertTriangle size={11} aria-hidden="true" /> {transfer.status}
                            </small>
                          )}
                          {indices.length > 1 && !transfer.status && (
                            <small className="cr-graph-pill-sub">{indices.length} timeline entries</small>
                          )}
                        </>
                      ),
                    },
                  )}
                </React.Fragment>
              );
            })}

            {base.parties.map(party => {
              const box = wrapped.placed.get(party)!;
              const parsed = party.names.map(splitParenthetical);
              const joint = parsed.length > 1;
              const kind = joint ? 'joint' : entityKind(party.name);
              const tone = toneIndex(party.name);
              const currentCount = party.names.filter(value =>
                recordedNames(value).some(spelling => {
                  const key = partyKey(spelling);
                  return holderNames.has(key) && base.latest.get(key) === party;
                }),
              ).length;
              const isCurrent = currentCount > 0;
              const expanded = expandedCards.has(party.id);
              const shown = expanded ? parsed : parsed.slice(0, MAX_COLLAPSED_NAMES);
              const hiddenCount = parsed.length - shown.length;
              const isDimmed = Boolean(focus && !focus.activeNodes.has(party.id));
              const isSpotlight = Boolean(focus && focus.activeNodes.has(party.id));

              const partyInspector: InspectorInfo = {
                type: 'party',
                title: party.names.map(n => splitParenthetical(n).main).join(', '),
                subtitle: [
                  isCurrent ? (joint ? 'Current title holders' : 'Current title holder') : '',
                  party.allotment ? `Allotment: ${party.allotment}` : '',
                  party.isSideBranch ? 'Non-continuing partition share' : '',
                  party.variants.length ? `Also recorded as: ${party.variants.join(', ')}` : '',
                  !isCurrent && !party.allotment && !party.isSideBranch && !party.variants.length
                    ? (joint ? `${party.names.length} joint owners` : kind === 'authority' ? 'Granting authority' : kind === 'company' ? 'Company / Developer' : 'Recorded owner')
                    : '',
                ].filter(Boolean).join(' · '),
                badge: isCurrent ? 'Current' : undefined,
              };

              return (
                <foreignObject
                  key={party.id}
                  x={box.x - box.width / 2}
                  y={box.top}
                  width={box.width}
                  height={box.height + 20}
                  className="cr-node-fo"
                >
                  <div
                    className={[
                      'cr-party-node',
                      `is-entity-${kind}`,
                      `is-tone-${tone}`,
                      isCurrent ? 'is-current' : '',
                      party.isPlaceholder ? 'is-placeholder' : '',
                      party.isSideBranch ? 'is-side-branch' : '',
                      isDimmed ? 'is-dimmed' : '',
                      isSpotlight ? 'is-spotlight' : '',
                    ].filter(Boolean).join(' ')}
                    onMouseEnter={() => {
                      setHoveredNodeId(party.id);
                      setInspector(partyInspector);
                    }}
                    onMouseLeave={() => {
                      setHoveredNodeId(prev => (prev === party.id ? null : prev));
                      setInspector(null);
                    }}
                  >
                    <div className="cr-party-avatar-wrap">
                      <span className="cr-party-avatar" aria-hidden="true">
                        {party.isPlaceholder ? (
                          <UserRound size={27} strokeWidth={1.75} />
                        ) : joint ? (
                          <UsersRound size={27} strokeWidth={1.85} />
                        ) : kind === 'authority' ? (
                          <Landmark size={27} strokeWidth={1.85} />
                        ) : kind === 'company' ? (
                          <Building2 size={27} strokeWidth={1.85} />
                        ) : (
                          <UserRound size={27} strokeWidth={1.85} />
                        )}
                      </span>

                      {joint && (
                        <span className="cr-avatar-badge is-count" title={`${party.names.length} co-owners`}>
                          {party.names.length}
                        </span>
                      )}
                      {isCurrent && (
                        <span className="cr-avatar-badge is-verified" title="Current title holder">
                          <Check size={12} strokeWidth={3} aria-hidden="true" />
                        </span>
                      )}
                    </div>

                    <div className="cr-party-caption">
                      <ul className="cr-party-names">
                        {shown.map((item, i) => (
                          <li key={i}>
                            <span>{item.main}</span>
                            {!joint && item.note && (
                              <small className="cr-party-note">{item.note}</small>
                            )}
                          </li>
                        ))}
                      </ul>

                      {(hiddenCount > 0 || (expanded && parsed.length > MAX_COLLAPSED_NAMES)) && (
                        <button
                          type="button"
                          className="cr-owner-expand"
                          onClick={e => {
                            e.stopPropagation();
                            toggleExpand(party.id);
                          }}
                        >
                          {expanded ? (
                            <><ChevronUp size={12} /> Show fewer</>
                          ) : (
                            <><ChevronDown size={12} /> +{hiddenCount} more</>
                          )}
                        </button>
                      )}

                      {(isCurrent || party.allotment || party.alias || party.isSideBranch || party.isPlaceholder) && (
                        <div className="cr-party-meta">
                          {isCurrent && (
                            <span className="cr-meta-pill is-current">
                              {currentCount === party.names.length
                                ? (joint ? 'Current owners' : 'Current owner')
                                : `${currentCount} current`}
                            </span>
                          )}
                          {party.allotment && (
                            <span className="cr-meta-pill is-allotment">{party.allotment}</span>
                          )}
                          {party.isSideBranch && !party.allotment && (
                            <span className="cr-meta-pill is-side">Other share</span>
                          )}
                          {party.alias && (
                            <span className="cr-meta-pill is-variant">
                              {party.variantNote || 'Alias'}
                            </span>
                          )}
                          {party.isPlaceholder && (
                            <span className="cr-meta-pill is-side">Not recorded</span>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </foreignObject>
              );
            })}
          </svg>
        </div>

        {/* Live floating inspector bar at the bottom of the canvas */}
        <div className={`cr-graph-inspector${inspector ? ' is-active' : ''}`} aria-live="polite">
          {inspector ? (
            <>
              <div className="cr-inspector-main">
                <strong className={inspector.type === 'transfer' && inspector.isWarn ? 'is-warn' : ''}>
                  {inspector.title}
                </strong>
                <span>{inspector.subtitle}</span>
              </div>
              {inspector.type === 'transfer' && inspector.detail && (
                <span className="cr-inspector-hint">{inspector.detail}</span>
              )}
            </>
          ) : (
            <span className="cr-inspector-idle">
              <Sparkles size={13} aria-hidden="true" />
              Hover any owner or transfer to spotlight connections · Click a transfer to jump to its record
            </span>
          )}
        </div>
      </div>
    </>
  );
}
