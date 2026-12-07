import React from 'react';
import {
  ArrowLeft, ArrowLeftRight, BadgeIndianRupee, Building2, FileSignature, Gavel, Gift,
  KeyRound, Landmark, ListTree, Mars, ScrollText, Split, Unlock, UserRound, UsersRound, Venus,
} from 'lucide-react';
import type { TimelineLink } from './ChainTimeline';
import { humanizeType, yearOf } from './labels';

const COLUMN = 164;
const PARTY_WIDTH = 110;
const ROW = 112;
const partyKey = (name: string) => name.normalize('NFC').toLowerCase()
  .replace(/^\s*(?:shri|sri|smt|mr|mrs|ms|kumari)\.?\s+/, '')
  .replace(/(?:^|\s)(?:s|d|w)\s*\/\s*o\.?\s+/g, ' ')
  .trim().replace(/\s+/g, ' ');

function recordedNames(name: string) {
  const alias = name.match(/^(.+?)\s*\((?:also (?:signed(?:\/registered)?|registered|known) as|alias)\s+(.+)\)\s*$/i);
  return alias ? [alias[1], alias[2]] : [name];
}

function initialMatch(left: string, right: string) {
  const a = left.split(' ');
  const b = right.split(' ');
  return a.length >= 3 && a.length === b.length && a[0] === b[0] && a.at(-1) === b.at(-1)
    && a.every((word, i) => word === b[i] || (/^[a-z]\.$/.test(word) && word[0] === b[i][0]));
}

function oneMiddleNameEdit(left: string, right: string) {
  const a = left.split(' ');
  const b = right.split(' ');
  if (a.length !== 3 || b.length !== 3 || a[0] !== b[0] || a[2] !== b[2]) return false;
  const [short, long] = a[1].length <= b[1].length ? [a[1], b[1]] : [b[1], a[1]];
  if (short.length < 5 || long.length - short.length > 1) return false;
  if (short.length === long.length) return [...short].filter((letter, i) => letter !== long[i]).length === 1;
  return [...long].some((_, i) => long.slice(0, i) + long.slice(i + 1) === short);
}

function partitionAllotments(transaction: TimelineLink['transaction']) {
  const allotments = new Map<string, string>();
  if (!/partition|division/i.test(transaction.transaction_type)) return allotments;
  const parties = [...new Set([...transaction.transferors, ...transaction.transferees])];
  for (const summary of transaction.summary_points || []) {
    for (const match of summary.matchAll(/\b(northern|southern|eastern|western) half(?: measuring [^.;]+?)? was allotted to ([\p{L}]+)/giu)) {
      const matches = parties.filter(name => partyKey(name).split(' ')[0] === partyKey(match[2]));
      if (matches.length === 1) allotments.set(matches[0], humanizeType(`${match[1]} half`));
    }
  }
  return allotments;
}

function acquisitionGroups(transaction: TimelineLink['transaction'], next?: TimelineLink['transaction']) {
  const names = transaction.transferees?.filter(name => name.trim()) || [];
  if (!names.length) return [['Acquirer not recorded']];
  const jointPurchase = /\b(sale|purchase|conveyance)\b/i.test(transaction.transaction_type.replace(/_/g, ' '));
  const partitionFollows = next && /partition|division/i.test(next.transaction_type)
    && names.length === next.transferors.length
    && names.every(name => next.transferors.some(party => partyKey(party) === partyKey(name)));
  return jointPurchase || (/succession/i.test(transaction.transaction_type) && partitionFollows)
    ? [names]
    : [...new Set([...names, ...partitionAllotments(transaction).keys()])].map(name => [name]);
}

type PartyNode = { x: number; y: number; name: string; names: string[]; alias: boolean; allotment?: string };

function partyIcon(name: string) {
  if (/^(mr|shri|sri)\.?\s/i.test(name)) return 'man';
  if (/^(mrs|ms|smt|kumari)\.?\s/i.test(name)) return 'woman';
  return 'person';
}

function transferIcon(type: string) {
  if (/partition|division/i.test(type)) return Split;
  if (/gift|settlement/i.test(type)) return Gift;
  if (/inherit|succession|will|probate/i.test(type)) return UsersRound;
  if (/release|relinquish/i.test(type)) return Unlock;
  if (/exchange|swap/i.test(type)) return ArrowLeftRight;
  if (/court|decree|auction/i.test(type)) return Gavel;
  if (/grant|allotment/i.test(type)) return Landmark;
  if (/sale|purchase/i.test(type)) return BadgeIndianRupee;
  if (/lease/i.test(type)) return KeyRound;
  if (/mortgage/i.test(type)) return FileSignature;
  return ScrollText;
}

const NODE_WIDTH = 134;
const RAIL_GUTTER = 106;
const BRANCH_GAP = 16;

type Coordinate = [number, number];

function roundedRoute(points: Coordinate[]) {
  const distance = ([ax, ay]: Coordinate, [bx, by]: Coordinate) => Math.hypot(bx - ax, by - ay);
  const toward = ([ax, ay]: Coordinate, [bx, by]: Coordinate, fraction: number) =>
    `${ax + (bx - ax) * fraction},${ay + (by - ay) * fraction}`;
  const vertices = points.filter((point, i) => i === 0 || distance(point, points[i - 1]) > 0);
  return `M${vertices[0]}` + vertices.slice(1).map((point, i) => {
    const previous = vertices[i];
    const next = vertices[i + 2];
    if (!next) return ` L${point}`;
    const before = distance(point, previous);
    const after = distance(point, next);
    const radius = Math.min(12, before / 2, after / 2);
    return ` L${toward(point, previous, radius / before)} Q${point} ${toward(point, next, radius / after)}`;
  }).join('');
}

const nodeHeight = (party: PartyNode) => 104 + party.names.reduce((sum, name) =>
  sum + 18 * Math.max(1, Math.ceil(recordedNames(name)[0].length / 12)) + 4, 0);

export function graphEntries(links: TimelineLink[]) {
  const entries: { link: TimelineLink; indices: number[] }[] = [];
  const names = (parties: string[]) => parties.map(partyKey).sort().join('\u0000');
  const sources = (link: TimelineLink) =>
    (link.transaction.source_refs || []).map(ref => ref.doc_id).sort().join('\u0000');
  links.forEach((link, index) => {
    const previous = entries.at(-1);
    const a = previous?.link.transaction;
    const b = link.transaction;
    const date = a?.executed_date || b.executed_date;
    const reportsWill = (t: typeof b) => t.summary_points?.some(text =>
      /\bwill\b/i.test(text) && date && text.includes(date));
    if (previous && a && previous.indices.length === 1
      && /succession/i.test(a.transaction_type) && /succession/i.test(b.transaction_type)
      && !a.transaction_number && !b.transaction_number && Boolean(a.executed_date) !== Boolean(b.executed_date)
      && reportsWill(a) && reportsWill(b) && sources(link) && sources(link) === sources(previous.link)
      && names(a.transferors) === names(b.transferors) && names(a.transferees) === names(b.transferees)) {
      previous.indices.push(index);
    } else {
      entries.push({ link, indices: [index] });
    }
  });
  return entries;
}

export function ownershipLayout(links: TimelineLink[]) {
  const lanes = Math.max(1, ...links.flatMap(({ transaction }, index) => [
    transaction.transferors?.length || 0, acquisitionGroups(transaction, links[index + 1]?.transaction).length,
  ]));
  const height = Math.max(210, (lanes - 1) * ROW + 164);
  const latest = new Map<string, PartyNode>();
  const parties: PartyNode[] = [];
  const usedAsSource = new Set<(typeof parties)[number]>();
  const place = (names: string[], x: number, y: number): PartyNode => {
    const party = { x, y, name: names[0], names, alias: false };
    parties.push(party);
    return party;
  };
  function matchParty(name: string, canExpandInitial = false, priorBuyers: string[] = []) {
    const [primary, alias] = recordedNames(name).map(partyKey);
    const exact = latest.get(primary);
    if (!alias && (exact || !canExpandInitial)) return exact;
    const matches = new Set<PartyNode>();
    if (exact) matches.add(exact);
    for (const [known, node] of latest) {
      if (alias ? (known === alias || initialMatch(alias, known))
        : initialMatch(known, primary) || initialMatch(primary, known)) matches.add(node);
    }
    if (!alias && matches.size === 0) {
      // Only reconcile small spelling changes against the immediately preceding,
      // explicitly connected transfer. Never use them to bridge a recorded gap.
      const variants = priorBuyers.map(partyKey).filter(known => oneMiddleNameEdit(known, primary));
      return variants.length === 1 ? latest.get(variants[0]) : undefined;
    }
    if (matches.size !== 1) return undefined;
    const node = [...matches][0];
    if (alias && !exact) node.alias = true;
    return node;
  }
  function remember(name: string, party: PartyNode) {
    for (const spelling of recordedNames(name)) latest.set(partyKey(spelling), party);
  }
  let column = 0;
  const transfers = links.map((link, index) => {
    const { transaction, record } = link;
    const from = transaction.transferors?.filter(name => name.trim()) || [];
    const to = acquisitionGroups(transaction, links[index + 1]?.transaction);
    const allotments = partitionAllotments(transaction);
    const known = from.map(name => record?.connects?.ok === false
      ? undefined : matchParty(name, record?.connects?.ok === true,
        record?.connects?.ok === true ? links[index - 1]?.transaction.transferees : undefined));
    if (index > 0 && (!known.length || known.some(party => !party))) column++;
    const x = PARTY_WIDTH / 2 + 14 + column * COLUMN;
    column++;
    const row = (count: number, i: number) => height / 2 + (i - (count - 1) / 2) * ROW;
    const unmatched = from.filter((_, i) => !known[i]);
    const groupedSource = unmatched.length > 1 && /\b(sale|purchase|conveyance)\b/i
      .test(transaction.transaction_type.replace(/_/g, ' '))
      ? place(unmatched, x, height / 2) : undefined;
    const sources = (from.length ? from : ['Earlier owner']).map((name, i) =>
      known[i] || groupedSource || place([name], x, row(from.length || 1, i)),
    );
    from.forEach((name, i) => remember(name, sources[i]));
    const uniqueSources = [...new Set(sources)];
    const targets = to.map((names, i) => {
      const prior = matchParty(names[0]);
      const keys = new Set(names.map(partyKey));
      const existing = prior && prior.names.length === names.length
        && prior.names.every(name => keys.has(partyKey(name))) ? prior : undefined;
      const party = existing || place(names, x + COLUMN, row(to.length, i));
      if (allotments.has(names[0])) party.allotment = allotments.get(names[0]);
      // A joint holder who receives the allotment stays one node. Move that
      // node to the receiving side if it has no earlier outgoing transfer.
      if (existing && uniqueSources.includes(existing) && uniqueSources.length > 1 && !usedAsSource.has(existing)) {
        existing.x = x + COLUMN;
        existing.y = row(to.length, i);
      }
      names.forEach(name => remember(name, party));
      return party;
    });
    uniqueSources.forEach(party => usedAsSource.add(party));
    const missing = record?.result === 'documents_missing' || record?.documents.some(doc => doc.status === 'missing');
    const authorityMissing = known.some(party => !party) && record?.documents.some(doc =>
      doc.status === 'missing' && /authority|power of attorney|joint development/i.test(doc.name));
    const status = record?.connects?.ok === false ? 'Chain gap'
      : authorityMissing ? 'Authority evidence missing' : missing ? 'Evidence missing' : '';
    return { sources: uniqueSources, targets, x: x + COLUMN / 2, y: height / 2, status };
  });
  return { parties, transfers, latest, height, width: column * COLUMN + PARTY_WIDTH + 28 };
}

export function OwnershipGraph({ links, holders = [], onTransfer }: {
  links: TimelineLink[];
  holders?: string[];
  onTransfer: (index: number, related?: number[]) => void;
}) {
  const dialog = React.useRef<HTMLDialogElement>(null);

  function select(index: number, related: number[]) {
    dialog.current?.close();
    onTransfer(index, related);
  }
  return (
    <>
      <button className="cr-graph-open" type="button" onClick={() => dialog.current?.showModal()}>
        <ListTree size={16} /> Visual overview
      </button>
      <dialog className="cr-graph-dialog" ref={dialog} aria-label="Ownership graph">
        <header className="cr-graph-header">
          <button className="cr-graph-open" type="button" onClick={() => dialog.current?.close()}>
            <ArrowLeft size={16} /> Back
          </button>
        </header>
        <div className="cr-graph-canvas" role="region" aria-label="Ownership tree">
          <OwnershipTree links={links} holders={holders} onTransfer={select} />
        </div>
      </dialog>
    </>
  );
}

function OwnershipTree({ links, holders, onTransfer }: {
  links: TimelineLink[];
  holders: string[];
  onTransfer: (index: number, related: number[]) => void;
}) {
  const arrow = React.useId();
  const entries = React.useMemo(() => graphEntries(links), [links]);
  const { parties, transfers, latest, height, width } = React.useMemo(
    () => ownershipLayout(entries.map(entry => entry.link)), [entries],
  );
  const holderNames = new Set(holders.map(partyKey));
  const treeWidth = width + NODE_WIDTH - PARTY_WIDTH + 24;
  const columns = new Map<number, PartyNode[]>();
  for (const party of parties) {
    const column = columns.get(party.x) || [];
    column.push(party);
    columns.set(party.x, column);
  }
  const offsets = new Map<PartyNode, number>();
  let top = 0;
  let lowest = 0;
  for (const column of columns.values()) {
    column.sort((a, b) => a.y - b.y);
    // Keep the first allotment on the main line and pack its siblings locally.
    // A tall group in a different column must not push these branches apart.
    const main = Math.max(0, column.findIndex(party => party.y === height / 2));
    const primary = column[main];
    offsets.set(primary, 0);
    let above = -nodeHeight(primary) / 2;
    let below = nodeHeight(primary) / 2;
    for (const party of column.slice(0, main).reverse()) {
      offsets.set(party, above - BRANCH_GAP - nodeHeight(party) / 2);
      above -= BRANCH_GAP + nodeHeight(party);
    }
    for (const party of column.slice(main + 1)) {
      offsets.set(party, below + BRANCH_GAP + nodeHeight(party) / 2);
      below += BRANCH_GAP + nodeHeight(party);
    }
    top = Math.min(top, above);
    lowest = Math.max(lowest, below);
  }
  const hubY = RAIL_GUTTER - top;
  const bottom = hubY + lowest;
  const treeHeight = bottom + 52;
  const point = (party: PartyNode) => ({
    x: party.x + (NODE_WIDTH - PARTY_WIDTH) / 2 + 12,
    y: hubY + (offsets.get(party) || 0),
    height: nodeHeight(party),
  });
  return (
    <svg viewBox={`0 0 ${treeWidth} ${treeHeight}`}
      width={treeWidth} height={treeHeight} aria-label="Ownership transfers from left to right">
      <defs>
        <marker id={arrow} viewBox="0 0 12 12" refX="11" refY="6" markerWidth="11" markerHeight="11" markerUnits="userSpaceOnUse" orient="auto">
          <path d="M1 1 11 6 1 11 3.5 6Z" className="cr-graph-arrowhead" />
        </marker>
        <marker id={`${arrow}-gap`} viewBox="0 0 12 12" refX="11" refY="6" markerWidth="11" markerHeight="11" markerUnits="userSpaceOnUse" orient="auto">
          <path d="M3 2 10 6 3 10" className="cr-graph-arrowhead-gap" />
        </marker>
      </defs>
      {transfers.map(({ sources, targets, x: depth, status }, index) => {
        const { link, indices } = entries[index];
        const t = link.transaction;
        const Icon = transferIcon(t.transaction_type);
        const type = humanizeType(t.transaction_type);
        const year = yearOf(t.executed_date || t.registration_date || '');
        const contributing = sources.filter(party => !targets.includes(party));
        const candidates = contributing.length ? contributing : sources;
        const previous = transfers[index - 1];
        // The succession already connects the earlier joint node to its
        // successor. Keep the sale on that path without drawing a bypass.
        const followsSuccession = previous && /succession/i.test(entries[index - 1].link.transaction.transaction_type)
          && /\bsale\b/i.test(t.transaction_type)
          && candidates.some(party => previous.targets.includes(party));
        const incoming = candidates.filter(party =>
          !followsSuccession || !previous.sources.includes(party) || previous.targets.includes(party),
        ).map(point);
        const outgoing = targets.map(point);
        const hubX = depth + (NODE_WIDTH - PARTY_WIDTH) / 2 + 12;
        const rail = 76 + (index % 3) * 8;
        const hub: Coordinate = [hubX, hubY];
        const paths = [
          ...incoming.map(({ x, y }) => {
            const start = x + NODE_WIDTH / 2;
            const d = hubX - start >= 0 && hubX - start < COLUMN
              ? roundedRoute([[start, y], [hubX, y], hub])
              : roundedRoute([[start, y], [start + 8, y], [start + 8, rail], [hubX, rail], hub]);
            return { d, head: false };
          }),
          ...outgoing.map(({ x, y }) => {
            const end = x - NODE_WIDTH / 2;
            const lowerRail = bottom + 12 + (index % 3) * 8;
            const d = end > hubX && end - hubX < COLUMN
              ? roundedRoute([hub, [hubX, y], [end, y]])
              : roundedRoute([hub, [hubX, lowerRail], [end - 8, lowerRail], [end - 8, y], [end, y]]);
            return { d, head: true };
          }),
        ];
        const select = () => onTransfer(indices[0], indices.slice(1));
        return (
          <g key={link.id} className={status ? 'cr-graph-edge cr-graph-edge-gap' : 'cr-graph-edge'}>
            {paths.map(({ d, head }, i) => (
              <g key={i} aria-hidden="true">
                <path d={d} className="cr-graph-arrow" markerEnd={head ? `url(#${arrow}${status ? '-gap' : ''})` : undefined} />
                <path d={d} className="cr-graph-hit" onClick={select} />
              </g>
            ))}
            <path className="cr-graph-label-leader" d={`M${hubX},92 V${hubY}`} aria-hidden="true" />
            <foreignObject x={hubX - 76} y={4} width={152} height={88}>
              <button className="cr-graph-transfer" type="button" onClick={select}
                aria-label={`${year} ${type}, ${t.transferors?.join(', ') || 'Earlier owner'} to ${targets.flatMap(party => party.names).join(', ')}${status ? `, ${status}` : ''}`}>
                <span><Icon size={16} aria-hidden="true" /> {indices.length > 1 ? 'Reported succession' : type}</span>
                <small>{[indices.length > 1 && year ? `Will dated ${year}` : year, status].filter(Boolean).join(' / ')}</small>
                {indices.length > 1 && <small>2 timeline entries</small>}
              </button>
            </foreignObject>
          </g>
        );
      })}
      {parties.map((party, index) => {
        const { name, names } = party;
        const { x, y, height: boxHeight } = point(party);
        const gender = partyIcon(name);
        const joint = names.length > 1;
        const Avatar = joint ? UsersRound
          : /\b(ltd|limited|llp|pvt|company|society|government|trust)\b/i.test(name) ? Building2 : UserRound;
        const displayNames = names.map(value => recordedNames(value)[0]);
        const currentCount = names.filter(value => recordedNames(value).some(spelling => {
          const key = partyKey(spelling);
          return holderNames.has(key) && latest.get(key) === party;
        })).length;
        return <foreignObject key={index} x={x - NODE_WIDTH / 2} y={y - boxHeight / 2} width={NODE_WIDTH} height={boxHeight}>
          <div className={currentCount ? 'cr-graph-party cr-graph-party-current' : 'cr-graph-party'} title={names.join('\n')}>
            <span className="cr-graph-avatar">
              <Avatar size={23} aria-hidden="true" />
              {!joint && gender === 'man' && <Mars size={12} aria-label="Male" />}
              {!joint && gender === 'woman' && <Venus size={12} aria-label="Female" />}
            </span>
            <ul className="cr-graph-names">{displayNames.map((value, i) => <li key={i}>{value}</li>)}</ul>
            {party.allotment && <small>{party.allotment}</small>}
            {party.alias && <small>Alias in record</small>}
            {currentCount > 0 && <small>{currentCount === names.length
              ? (joint ? 'Current owners' : 'Current owner')
              : `${currentCount} current ${currentCount === 1 ? 'owner' : 'owners'}`}</small>}
          </div>
        </foreignObject>;
      })}
    </svg>
  );
}
