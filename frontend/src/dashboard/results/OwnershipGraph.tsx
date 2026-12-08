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

const STATION_RADIUS = 23;
const NODE_WIDTH = 212;
const BRANCH_GAP = 12;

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

const nodeHeight = (party: PartyNode) => 84 + party.names.reduce((sum, name) =>
  sum + 20 * Math.max(1, Math.ceil(recordedNames(name)[0].length / 12)) + 4, 0);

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
  let previousTargets: PartyNode[] = [];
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
    const newSources = uniqueSources.filter(party => !known.includes(party));
    const continuity = previousTargets.length && newSources.length ? {
      sources: previousTargets, targets: newSources, x: x - COLUMN / 2,
      label: authorityMissing ? 'Authority unverified' : 'Ownership link unverified',
    } : undefined;
    previousTargets = targets;
    const status = missing ? 'Evidence missing' : '';
    return { sources: uniqueSources, targets, x: x + COLUMN / 2, y: height / 2, status, continuity };
  });
  return { parties, transfers, latest, width: column * COLUMN + PARTY_WIDTH + 28 };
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
  const { parties, transfers, latest, width } = React.useMemo(
    () => ownershipLayout(entries.map(entry => entry.link)), [entries],
  );
  const holderNames = new Set(holders.map(partyKey));
  const svg = React.useRef<SVGSVGElement>(null);
  const [available, setAvailable] = React.useState(1080);
  React.useLayoutEffect(() => {
    const canvas = svg.current?.parentElement;
    if (!canvas) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) setAvailable(entry.contentRect.width);
    });
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);

  const [captionHeights, setCaptionHeights] = React.useState(new Map<PartyNode, number>());
  React.useLayoutEffect(() => {
    const captions = svg.current?.querySelectorAll<HTMLElement>('.cr-station-caption');
    if (!captions) return;
    const observer = new ResizeObserver(changes => {
      setCaptionHeights(previous => {
        const next = new Map(previous);
        for (const {target, contentRect} of changes) {
          const party = parties[Number(target.getAttribute('data-party-index'))];
          if (party && contentRect.height > 0) next.set(party, Math.ceil(contentRect.height));
        }
        return [...next].some(([party, value]) => previous.get(party) !== value) ? next : previous;
      });
    });
    captions.forEach(caption => observer.observe(caption));
    return () => observer.disconnect();
  }, [parties]);
  // Fold the chronological columns into alternating rows. Each owner retains
  // one position, including owners shared by transfers on different rows.
  const count = Math.round((width - PARTY_WIDTH - 28) / COLUMN) + 1;
  const across = Math.min(count, available >= 880 ? 3 : available >= 560 ? 2 : 1);
  const mobile = across === 1;
  const inset = NODE_WIDTH / 2 + 22;
  // Size the track to the labels so a wide viewport cannot stretch short transfers.
  const treeWidth = mobile ? available : Math.min(available, 2 * inset + (across - 1) * (NODE_WIDTH + 64));
  const step = across > 1 ? (treeWidth - 2 * inset) / (across - 1) : 0;
  const columnOf = (party: PartyNode) => Math.round((party.x - PARTY_WIDTH / 2 - 14) / COLUMN);
  const coordinates = new Map<PartyNode, { x: number; y: number; height: number; row: number }>();
  const stationHeight = (party: PartyNode) => {
    const caption = captionHeights.get(party);
    if (caption === undefined) return nodeHeight(party);
    return mobile ? Math.max(48, caption + 12) : 2 * STATION_RADIUS + 12 + caption;
  };
  const rows: { center: number; bottom: number }[] = [];
  let treeHeight = 32;
  for (let first = 0; first < count; first += across) {
    const row = rows.length;
    const stacks = Array.from({ length: across }, (_, slot) =>
      parties.filter(p => columnOf(p) === first + slot).sort((a, b) => a.y - b.y));
    const stackHeight = (stack: PartyNode[]) => stack.reduce((sum, p) => sum + stationHeight(p), 0)
      + Math.max(0, stack.length - 1) * BRANCH_GAP;
    const tallest = Math.max(...stacks.map(stackHeight));
    const center = treeHeight + STATION_RADIUS;
    const bottom = treeHeight + tallest;
    rows.push({ center, bottom });
    stacks.forEach((stack, slot) => {
      const x = mobile ? 32 : inset + (row % 2 ? across - 1 - slot : slot) * step;
      let y = treeHeight;
      stack.forEach(party => {
        const h = stationHeight(party);
        coordinates.set(party, { x, y: y + STATION_RADIUS, height: h, row });
        y += h + BRANCH_GAP;
      });
    });
    treeHeight = bottom + (mobile ? 48 : 56);
  }
  treeHeight -= mobile ? 34 : 42;
  const point = (party: PartyNode) => coordinates.get(party)!;
  return (
    <svg ref={svg} viewBox={`0 0 ${treeWidth} ${treeHeight}`}
      width={treeWidth} height={treeHeight} aria-label="Ownership transfers in chronological rows">
      <defs>
        <marker id={arrow} viewBox="0 0 12 12" refX="11" refY="6" markerWidth="11" markerHeight="11" markerUnits="userSpaceOnUse" orient="auto">
          <path d="M1 1 11 6 1 11 3.5 6Z" className="cr-graph-arrowhead" />
        </marker>
        <marker id={`${arrow}-gap`} viewBox="0 0 12 12" refX="11" refY="6" markerWidth="11" markerHeight="11" markerUnits="userSpaceOnUse" orient="auto">
          <path d="M3 2 10 6 3 10" className="cr-graph-arrowhead-gap" />
        </marker>
      </defs>
      {transfers.flatMap((transfer, index) => {
        const edges = [{ ...transfer, label: '' }];
        if (transfer.continuity) edges.unshift({ ...transfer, ...transfer.continuity, status: '' });
        return edges.map(({ sources, targets, x: depth, status, label }) => {
          const { link, indices } = entries[index];
          const t = link.transaction;
          const Icon = transferIcon(t.transaction_type);
          const type = humanizeType(t.transaction_type);
          const year = yearOf(t.executed_date || t.registration_date || '');
          const contributing = label ? sources : sources.filter(party => !targets.includes(party));
          const candidates = contributing.length ? contributing : sources;
          const previous = transfers[index - 1];
          // The succession already connects the earlier joint node to its
          // successor. Keep the sale on that path without drawing a bypass.
          const followsSuccession = !label && previous && /succession/i.test(entries[index - 1].link.transaction.transaction_type)
            && /\bsale\b/i.test(t.transaction_type)
            && candidates.some(party => previous.targets.includes(party));
          const incoming = candidates.filter(party =>
            !followsSuccession || !previous.sources.includes(party) || previous.targets.includes(party),
          ).map(point);
          const outgoing = targets.map(point);
          const col = Math.floor((depth - PARTY_WIDTH / 2 - 14) / COLUMN);
          const row = Math.floor(col / across);
          const direction = row % 2 ? -1 : 1;
          const turn = col % across === across - 1;
          const startX = mobile ? 32 : inset +
            (direction > 0 ? col % across : across - 1 - col % across) * step;
          // A bend has its own track outside the names. Horizontal transfers
          // attach directly to the circular station, independent of label size.
          const outer = direction > 0 ? treeWidth - 16 : 16;
          const hubX = turn ? (mobile ? startX : outer) : startX + direction * step / 2;
          const hubY = turn ? rows[row].bottom + 22 : rows[row].center;
          const hub: Coordinate = [hubX, hubY];
          const route = (p: ReturnType<typeof point>, head: boolean) => {
            let points: Coordinate[];
            if (mobile && p.x === hubX && (p.row === row || p.row === row + 1)) {
              const stack = parties.filter(other => {
                const q = point(other);
                return q.row === p.row && (q.y - p.y) * Math.sign(hubY - p.y) > 0;
              });
              points = stack.length
                ? [[p.x - STATION_RADIUS, p.y], [4, p.y], [4, hubY], hub]
                : [[p.x, p.y + Math.sign(hubY - p.y) * STATION_RADIUS], hub];
            } else if ((turn && p.x === startX && (p.row === row || p.row === row + 1))
              || (!turn && p.row === row && Math.abs(p.x - hubX) <= step / 2 + 1)) {
              points = [[p.x + Math.sign(hubX - p.x) * STATION_RADIUS, p.y], [hubX, p.y], hub];
            } else {
              const side = p.x <= treeWidth / 2 ? -1 : 1;
              const rail = side < 0 ? 5 : treeWidth - 5;
              const approach = rows[row].bottom + 12;
              points = [[p.x + side * STATION_RADIUS, p.y], [rail, p.y],
                [rail, approach], [hubX, approach], hub];
            }
            return { d: roundedRoute(head ? points.reverse() : points), head };
          };
          const paths = [...incoming.map(p => route(p, false)), ...outgoing.map(p => route(p, true))];
          const labelWidth = turn ? Math.min(232, treeWidth - 70) : step - 2 * STATION_RADIUS - 22;
          const labelX = turn ? (hubX > treeWidth / 2 ? hubX - labelWidth : hubX) : hubX - labelWidth / 2;
          const select = () => onTransfer(indices[0], indices.slice(1));
          return (
            <g key={`${link.id}-${label || 'transfer'}`} className={label ? 'cr-graph-edge cr-continuity' : status ? 'cr-graph-edge cr-graph-edge-gap' : 'cr-graph-edge'}>
              {paths.map(({ d, head }, i) => (
                <g key={i} aria-hidden="true">
                  <path d={d} className="cr-graph-arrow" markerEnd={head && !label ? `url(#${arrow}${status ? '-gap' : ''})` : undefined} />
                  <path d={d} className="cr-graph-hit" onClick={select} />
                </g>
              ))}
              <foreignObject x={labelX} y={turn ? hubY - 45 : hubY - 90} width={labelWidth} height={90}>
                <div className={turn ? `cr-graph-tag turn ${labelX < hubX ? 'before' : 'after'}` : 'cr-graph-tag'}>
                <button className="cr-graph-transfer" type="button" onClick={select}
                  aria-label={label ? `${label} before ${year} ${type}` : `${year} ${type}, ${t.transferors?.join(', ') || 'Earlier owner'} to ${targets.flatMap(party => party.names).join(', ')}${status ? `, ${status}` : ''}`}>
                  {label ? <span>{label}</span> : <>
                  <span><Icon size={16} aria-hidden="true" /> {indices.length > 1 ? 'Reported succession' : type}</span>
                  <small>{[indices.length > 1 && year ? `Will dated ${year}` : year, status].filter(Boolean).join(' / ')}</small>
                  {indices.length > 1 && <small>2 timeline entries</small>}
                  </>}
                </button>
                </div>
              </foreignObject>
            </g>
          );
        });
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
        const textWidth = mobile ? Math.max(90, treeWidth - x - 48) : NODE_WIDTH;
        return <g key={index} className={currentCount ? 'cr-station is-current' : 'cr-station'}>
          <circle cx={x} cy={y} r={STATION_RADIUS} className="cr-station-disc" />
          <Avatar x={x - 13} y={y - 13} width={26} height={26} aria-hidden="true" />
          {!joint && gender !== 'person' && <g transform={`translate(${x + 12} ${y - 22})`}>
            <circle cx="5" cy="5" r="8" className="cr-station-disc" />
            {gender === 'man' ? <Mars size={11} aria-label="Male" /> : <Venus size={11} aria-label="Female" />}
          </g>}
          <foreignObject x={mobile ? x + 36 : x - textWidth / 2}
            y={mobile ? y - 16 : y + STATION_RADIUS + 8} width={textWidth} height={boxHeight}>
          <div data-party-index={index} className={mobile ? 'cr-station-caption compact' : 'cr-station-caption'} title={names.join('\n')}>
            <ul className="cr-graph-names">{displayNames.map((value, i) => <li key={i}>{value}</li>)}</ul>
            {party.allotment && <small>{party.allotment}</small>}
            {party.alias && <small>Alias in record</small>}
            {currentCount > 0 && <small>{currentCount === names.length
              ? (joint ? 'Current owners' : 'Current owner')
              : `${currentCount} current ${currentCount === 1 ? 'owner' : 'owners'}`}</small>}
          </div>
        </foreignObject></g>;
      })}
    </svg>
  );
}
