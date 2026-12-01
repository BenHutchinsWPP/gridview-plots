// src/tables/bus/groups.ts
//
// The session-wide bus group map: group -> bus NUMBER keys. What it shares
// with `src/tables/generator/groups.ts` is stated there; this states what the
// key changes.
//
// THE KEY IS A NUMBER, and must not be "tidied" into a name. Two buses may
// share a name, so the stored key is the `BusID` the cube axis uses, and a
// name-keyed file is resolved to ids at load. A name two BusList rows carry
// resolves to NEITHER and is kept beside the map with both ids in its reason.
//
// The key type is why this is a separate map from the area and generator
// ones: merging them would make every reader dispatch on the key's type. It
// also decides the unresolved cases: an id this study lacks stays IN the map
// (it is already the stored form), while an unresolved name is kept BESIDE it.
// There is no `resolve.ts` here: one integer parse against a unique column
// does not need a module.

import { directionOf, directionSpellings, signCell } from '../../lookups/direction';
import type { Direction } from '../../lookups/direction';
import { cellValue } from '../../lookups/merge';
import { reverseMemberships } from '../../lookups/memberships';
import { csvField, guardCell, splitCsvLine, unguardCell } from '../../lookups/parse';
import { BUS_LIST } from '../../lookups/schema';
import type { LookupTable } from '../../lookups/types';

/** The `groupBy` marker of a bus-GROUP subject. Spelled with a space and a
 * capital so it can never be mistaken for a BusList column. */
export const BUS_GROUP_BY = 'Bus Group';

/** The BusList column a name-keyed membership file resolves through. */
const NAME_COLUMN = 'Name';

/** What the editor's "Save CSV…" writes: reloading it reproduces the map, and
 * it is the provenance of a hand-built one. */
export const EDITOR_MAPPING: BusGroupMapping = {
  key: { by: 'id', idColumn: BUS_LIST.keyColumn },
  groupColumn: 'Grouping',
};

/** The header of the column that carries a member's factor in a file the
 * editor writes. Never `Direction`, which is Interface's header. */
export const SIGN_COLUMN = 'Sign';

const EDITOR_COLUMNS = [
  EDITOR_MAPPING.key.by === 'id' ? EDITOR_MAPPING.key.idColumn : '',
  EDITOR_MAPPING.groupColumn,
];

/** Every header the editor may write, spelled from `EDITOR_MAPPING`, for the
 * drop classifier. Append only: the editor reads `[0]` as its plain header. */
export const EDITOR_CSV_HEADERS: readonly (readonly string[])[] = [
  EDITOR_COLUMNS,
  [...EDITOR_COLUMNS, SIGN_COLUMN],
  [EDITOR_COLUMNS[0], NAME_COLUMN, EDITOR_COLUMNS[1]],
  [EDITOR_COLUMNS[0], NAME_COLUMN, EDITOR_COLUMNS[1], SIGN_COLUMN],
];

/** The editor file's cells, one place for every cell the Save CSV composes. */
export interface BusEditorShape {
  columns: readonly string[];
  /** A member row. Its Name cell, when the shape has one, is blank: the id
   * is the key and a name would only need quoting. */
  row(id: string, group: string, direction?: Direction): string[];
  /** A kept name row: blank id, the name and group guarded, then the name
   * through `csvField` (guard before quote). */
  keptRow(name: string, group: string, direction?: Direction): string[];
}

/** Whether a kept row subtracts, which alone makes the file signed when no
 * member does. */
export function keptSigned(kept: readonly UnresolvedNameRow[]): boolean {
  return kept.some((row) => row.direction === 'reversed');
}

/** The saved file's shape: `BusID,Grouping` (plus `Sign`) exactly as before
 * unless a kept name row must be written, which adds a `Name` column. */
export function busEditorShape(
  kept: readonly UnresolvedNameRow[],
  signed: boolean,
): BusEditorShape {
  const withNames = kept.length > 0;
  const tail = (direction: Direction | undefined): string[] => {
    if (signed) return [signCell(direction ?? 'forward')];
    if (direction === 'reversed') {
      throw new Error('A subtracted member cannot be written to a file with no Sign column.');
    }
    return [];
  };
  const columns = EDITOR_CSV_HEADERS[(withNames ? 2 : 0) + (signed ? 1 : 0)];
  return {
    columns,
    row: (id, group, direction) =>
      withNames ? [id, '', group, ...tail(direction)] : [id, group, ...tail(direction)],
    keptRow: (name, group, direction) => {
      if (!withNames)
        throw new Error('A kept bus name cannot be written to a file with no Name column.');
      return ['', csvField(guardCell(name)), guardCell(group), ...tail(direction)];
    },
  };
}

/** Which column names a bus. Cells stay the file's own text; parsing is this
 * module's job. */
export type BusMembershipColumns =
  /** A `BusID` column: the app's key, resolvable with no list. */
  | { by: 'id'; idColumn: string }
  /** A bus `Name` column: needs a loaded BusList, and a unique name in it. */
  | { by: 'name'; nameColumn: string };

/** Which column is the group and which names a bus, saved with the map (see
 * `GeneratorGroupMapping`). */
export interface BusGroupMapping {
  key: BusMembershipColumns;
  groupColumn: string;
  /** The column whose cells say added or subtracted. Absent: every member is
   * added. */
  directionColumn?: string;
}

/** A name row that resolved to no single id, kept with its cell so the group
 * does not silently shrink. */
export interface UnresolvedNameRow {
  group: string;
  name: string;
  reason: string;
  /** Present only when the row subtracts. */
  direction?: 'reversed';
}

// ------------------------------------------------------------- the map

/** group -> member bus ids, insertion order. Members need not be in any list.
 * Empty until a file or bundle fills it; a utility's grouping is never built
 * in. */
let groupToBuses = new Map<string, number[]>();
/** Rows kept beside the map, in file order. */
let unresolvedNameRows: readonly UnresolvedNameRow[] = [];
/** group -> the member ids that subtract. An id absent here is added. */
let groupToReversed = new Map<string, Set<number>>();
let chosenMapping: BusGroupMapping | undefined;

export function hasBusGroups(): boolean {
  return groupToBuses.size > 0;
}

export function busGroupNames(): string[] {
  return Array.from(groupToBuses.keys());
}

export function busesInGroup(group: string): number[] {
  return (groupToBuses.get(group.trim()) ?? []).slice();
}

/**
 * The group's members with their factors, keyed by bus id. With `frozen` (a
 * pin's member ids) exactly those keys, each with the map's factor: a frozen
 * set freezes membership, never the sign, and an id the map no longer holds
 * counts +1.
 */
export function coefficientsOfGroup(
  group: string,
  frozen?: readonly number[],
): Map<number, 1 | -1> {
  const name = group.trim();
  const subtracted = groupToReversed.get(name);
  const keys = frozen ?? groupToBuses.get(name) ?? [];
  const held = new Set(groupToBuses.get(name) ?? []);
  const out = new Map<number, 1 | -1>();
  for (const key of keys) {
    out.set(key, held.has(key) && subtracted?.has(key) ? -1 : 1);
  }
  return out;
}

export function unresolvedBusMembershipRows(): readonly UnresolvedNameRow[] {
  return unresolvedNameRows;
}

export function chosenBusGroupMapping(): BusGroupMapping | undefined {
  return chosenMapping;
}

// ------------------------------------------------------------- resolve

/**
 * The BusList as this module joins against it: id -> row for off-list flags,
 * and name -> ALL ids carrying it, so an ambiguous name is visible rather than
 * silently resolved to the first row.
 */
export interface BusKeyIndex {
  list: LookupTable;
  ids: ReadonlySet<number>;
  byName: ReadonlyMap<string, number[]>;
}

export function busKeyIndex(list: LookupTable): BusKeyIndex {
  const keyIndex = list.byName.get(BUS_LIST.keyColumn);
  if (keyIndex === undefined) {
    throw new Error(
      `${BUS_LIST.banner} carries no "${BUS_LIST.keyColumn}" column, so a bus membership file ` +
        'has nothing to resolve against.',
    );
  }
  const keyColumn = list.columns[keyIndex];
  const nameIndex = list.byName.get(NAME_COLUMN);
  const nameColumn = nameIndex === undefined ? undefined : list.columns[nameIndex];

  const ids = new Set<number>();
  const byName = new Map<string, number[]>();
  for (let row = 0; row < list.rowCount; row++) {
    const id = cellValue(keyColumn, row);
    if (typeof id !== 'number') continue;
    ids.add(id);
    if (!nameColumn) continue;
    const name = cellValue(nameColumn, row);
    if (typeof name !== 'string') continue;
    const key = name.trim().toUpperCase();
    if (key === '') continue;
    const held = byName.get(key);
    if (held) {
      if (!held.includes(id)) held.push(id);
    } else byName.set(key, [id]);
  }
  return { list, ids, byName };
}

/** A membership file's key cell, as the file wrote it. */
export type BusMembershipKey = { by: 'id'; id: string } | { by: 'name'; name: string };

export type BusResolution =
  /** A bus id the map can be keyed on. */
  | { status: 'resolved'; id: number }
  /** No id: the caller keeps the row beside the map and flags it. */
  | { status: 'unresolved'; reason: string }
  /** The cell is not a key at all; the row is counted and dropped. */
  | { status: 'refused'; reason: string };

/**
 * One membership key as a bus id. A non-integer id cell is REFUSED (a NaN key
 * would read as a missing bus). A name with no list, or on two rows, comes
 * back unresolved: worth keeping, not worth guessing.
 */
export function resolveBusMembershipKey(
  index: BusKeyIndex | undefined,
  key: BusMembershipKey,
): BusResolution {
  if (key.by === 'id') {
    const text = key.id.trim();
    if (text === '') return { status: 'refused', reason: 'A row has a blank bus number cell.' };
    const id = Number(text);
    if (!Number.isInteger(id)) {
      return { status: 'refused', reason: `"${text}" is not a bus number.` };
    }
    return { status: 'resolved', id };
  }

  const name = key.name.trim();
  if (name === '') return { status: 'refused', reason: 'A row has a blank bus name cell.' };
  if (index === undefined) {
    return {
      status: 'refused',
      reason:
        `A name-keyed bus membership file needs ${BUS_LIST.banner} loaded: a bus name is a ` +
        'label and only the list can say which bus number it is.',
    };
  }
  const ids = index.byName.get(name.toUpperCase());
  if (ids === undefined || ids.length === 0) {
    return { status: 'unresolved', reason: `${BUS_LIST.banner} carries no bus named "${name}".` };
  }
  if (ids.length > 1) {
    return {
      status: 'unresolved',
      reason:
        `"${name}" names ${ids.length} buses in ${BUS_LIST.banner} (${ids.join(', ')}), so the ` +
        'row names no single bus. Key the file on bus number instead.',
    };
  }
  return { status: 'resolved', id: ids[0] };
}

/** How many kept rows the given list resolves to one bus. A kept row is never
 * re-resolved on its own: membership moves only with a file or an edit, or a
 * list loaded later would redraw groups under the user's pins. */
export function keptRowsNowResolved(
  kept: readonly UnresolvedNameRow[],
  index: BusKeyIndex | undefined,
): number {
  if (index === undefined) return 0;
  return kept.filter(
    (row) => resolveBusMembershipKey(index, { by: 'name', name: row.name }).status === 'resolved',
  ).length;
}

// ------------------------------------------------------------- summary

export interface BusGroupsSummary {
  groups: number;
  /** Distinct member ids the given bus set carries. */
  mapped: number;
  /** Member ids the given set lacks: kept and flagged. */
  offList: number[];
  /** Buses no group names. They are still plottable on their own. */
  unmapped: number[];
}

/**
 * Coverage against a bus set the CALLER supplies (never cached; a new
 * BusList replaces it). `undefined` reports no coverage rather than flagging
 * every id against an empty set.
 */
export function summarizeBusGroups(buses: readonly number[] | undefined): BusGroupsSummary {
  const named = new Set<number>();
  for (const ids of groupToBuses.values()) for (const id of ids) named.add(id);
  if (buses === undefined) {
    return { groups: groupToBuses.size, mapped: 0, offList: [], unmapped: [] };
  }
  const carried = new Set(buses);
  return {
    groups: groupToBuses.size,
    mapped: [...named].filter((id) => carried.has(id)).length,
    offList: [...named].filter((id) => !carried.has(id)),
    unmapped: buses.filter((id) => !named.has(id)),
  };
}

// ------------------------------------------------------------- ingest

/** One refusal reason and how many rows it refused. */
export interface RefusalCount {
  reason: string;
  rows: number;
}

/** A file resolved into membership, kept rows and refusal counts, before any
 * state moves (see `GeneratorGroupsPlan`). */
export interface BusGroupsPlan {
  /** group -> member bus ids, insertion order. */
  members: Map<string, number[]>;
  /** group -> the members of `members` that subtract. */
  reversed: Map<string, Set<number>>;
  /** Subtracting members once per bus, plus subtracting kept rows once per row. */
  reversedCount: number;
  /** Name rows kept beside the map, in file order. */
  kept: UnresolvedNameRow[];
  /** Distinct (bus, group) pairs: never a bus count. */
  memberships: number;
  /** Rows kept unresolved beside the map. */
  unresolved: number;
  /** Refused rows by reason: counted so a group never shrinks silently. */
  refusals: RefusalCount[];
}

/** How many reasons a refused file's message names. */
const REFUSALS_SHOWN = 5;

function countRefusal(refusals: RefusalCount[], reason: string): void {
  const held = refusals.find((entry) => entry.reason === reason);
  if (held) held.rows++;
  else refusals.push({ reason, rows: 1 });
}

function addMember(map: Map<string, number[]>, id: number, group: string): void {
  const members = map.get(group);
  if (!members) map.set(group, [id]);
  else if (!members.includes(id)) members.push(id);
}

/**
 * Record a member's direction, FIRST row wins. False when the pair is already
 * held with the other direction: two rows disagreeing is a file that is
 * wrong, never a tie broken by order.
 */
function noteDirection(
  held: Map<string, Map<number, Direction>>,
  group: string,
  id: number,
  direction: Direction,
): boolean {
  let inGroup = held.get(group);
  if (!inGroup) held.set(group, (inGroup = new Map()));
  const earlier = inGroup.get(id);
  if (earlier === undefined) {
    inGroup.set(id, direction);
    return true;
  }
  return earlier === direction;
}

/** The list index a mapping needs. A list without `Name` still resolves ids;
 * a name mapping with no list is undefined, which `planBusGroups` refuses
 * once for the file. */
export function indexForBusMapping(list: LookupTable | undefined): BusKeyIndex | undefined {
  if (list === undefined) return undefined;
  return busKeyIndex(list);
}

/** Resolve a membership CSV WITHOUT touching the loaded map: the editor's
 * "Load CSV…" path. */
export function planBusGroups(
  csv: string,
  mapping: BusGroupMapping,
  index: BusKeyIndex | undefined,
): BusGroupsPlan {
  if (mapping.key.by === 'name' && index === undefined) {
    // One file-level refusal, in the resolver's words.
    const refusal = resolveBusMembershipKey(undefined, { by: 'name', name: 'x' });
    if (refusal.status === 'refused') throw new Error(refusal.reason);
  }

  const lines = csv.split(/\r?\n/).filter((line) => line.trim() !== '');
  const header = splitCsvLine(lines[0] ?? '').map((cell) => cell.trim());
  const columnOf = (name: string): number => {
    const at = header.indexOf(name);
    if (at < 0) {
      throw new Error(
        `The mapping names a "${name}" column this file does not carry. Its columns read: ` +
          `${header.length === 0 ? '(none)' : header.join(', ')}.`,
      );
    }
    return at;
  };

  const groupAt = columnOf(mapping.groupColumn);
  const directionAt =
    mapping.directionColumn === undefined ? -1 : columnOf(mapping.directionColumn);
  const keyAt =
    mapping.key.by === 'id'
      ? { by: 'id' as const, at: columnOf(mapping.key.idColumn) }
      : { by: 'name' as const, at: columnOf(mapping.key.nameColumn) };

  // Only a file the editor writes (its Name-bearing headers) reads a blank id
  // by name; any other file's blank id stays a refused row.
  const editorNamed = EDITOR_CSV_HEADERS.some(
    (columns) =>
      columns.includes(NAME_COLUMN) &&
      columns.length === header.length &&
      columns.every((column, at) => column === header[at]),
  );
  const nameAt = keyAt.by === 'id' && editorNamed ? header.indexOf(NAME_COLUMN) : -1;

  const members = new Map<string, number[]>();
  const kept: UnresolvedNameRow[] = [];
  const refusals: RefusalCount[] = [];
  const directions = new Map<string, Map<number, Direction>>();
  let unresolved = 0;
  let reversedCount = 0;

  for (let i = 1; i < lines.length; i++) {
    // One guard a writer added to a text cell comes off here, on file paths only.
    const cells = splitCsvLine(lines[i]).map(unguardCell);
    const group = (cells[groupAt] ?? '').trim();
    if (group === '') {
      countRefusal(refusals, 'A row has a blank group cell, so it names no group.');
      continue;
    }
    const directionCell = directionAt < 0 ? '' : (cells[directionAt] ?? '');
    const direction = directionOf(directionCell);
    if (direction === undefined) {
      const spellings = directionSpellings();
      countRefusal(
        refusals,
        `"${directionCell.trim()}" is not a direction. Write ` +
          `${spellings.forward.slice(0, 3).join(', ')} or ` +
          `${spellings.reversed.slice(0, 3).join(', ')}; a blank cell is added.`,
      );
      continue;
    }
    let cell = cells[keyAt.at] ?? '';
    let key: BusMembershipKey =
      keyAt.by === 'id' ? { by: 'id', id: cell } : { by: 'name', name: cell };
    // The editor's kept rows have no id: with a Name column, a blank id
    // reads by name. A row with an id ignores its Name cell.
    if (keyAt.by === 'id' && nameAt >= 0 && cell.trim() === '') {
      const name = cells[nameAt] ?? '';
      if (name.trim() !== '') {
        cell = name;
        key = { by: 'name', name };
      }
    }
    // With no BusList a name row is refused and counted, as in any name-keyed
    // file; a name the list cannot resolve is kept, and is not re-resolved
    // when a list loads later.
    const resolution = resolveBusMembershipKey(index, key);
    if (resolution.status === 'refused') {
      countRefusal(refusals, resolution.reason);
      continue;
    }
    if (resolution.status === 'unresolved') {
      unresolved++;
      const row: UnresolvedNameRow = { group, name: cell.trim(), reason: resolution.reason };
      if (direction === 'reversed') {
        row.direction = 'reversed';
        reversedCount++;
      }
      kept.push(row);
      continue;
    }
    const first = !directions.get(group)?.has(resolution.id);
    if (!noteDirection(directions, group, resolution.id, direction)) {
      countRefusal(
        refusals,
        `A row gives bus ${resolution.id} both signs in group "${group}"; the first row is ` +
          'kept and the later one is refused.',
      );
      continue;
    }
    if (first && direction === 'reversed') reversedCount++;
    addMember(members, resolution.id, group);
  }

  // Kept rows alone are no map: the editor refuses an empty map the same way.
  // Their reasons say why, or a file of only unresolved names would give none.
  // Each reason names its bus, so a file read against the wrong list has one
  // per row: the message names the first few.
  if (members.size === 0) {
    for (const row of kept) countRefusal(refusals, row.reason);
    const shown = refusals.slice(0, REFUSALS_SHOWN);
    const rest = refusals.length - shown.length;
    const why =
      shown.map((entry) => `${entry.reason} (${entry.rows} row(s))`).join(' ') +
      (rest > 0 ? ` And ${rest} more reason(s).` : '');
    throw new Error(
      'That file produced no group membership — the mapping was left unchanged.' +
        (why === '' ? '' : ` ${why}`),
    );
  }

  let memberships = 0;
  for (const ids of members.values()) memberships += ids.length;

  const reversed = new Map<string, Set<number>>();
  for (const [group, ids] of members) {
    const subtracted = ids.filter((id) => directions.get(group)?.get(id) === 'reversed');
    if (subtracted.length > 0) reversed.set(group, new Set(subtracted));
  }

  return { members, reversed, reversedCount, kept, memberships, unresolved, refusals };
}

/** What a successful load says, beside the plan it committed. */
export interface BusGroupsLoad extends BusGroupsPlan {
  summary: BusGroupsSummary;
}

/** Replace the map from a membership CSV through the caller's mapping; key
 * and group files look alike, so shape cannot decide. */
export function loadBusGroups(
  csv: string,
  mapping: BusGroupMapping,
  index: BusKeyIndex | undefined,
): BusGroupsLoad {
  const plan = planBusGroups(csv, mapping, index);
  groupToBuses = plan.members;
  groupToReversed = plan.reversed;
  unresolvedNameRows = plan.kept;
  chosenMapping = mapping;
  return { ...plan, summary: summarizeBusGroups(index && [...index.ids]) };
}

/** The subtracting pairs that name a member of the map, copied. */
function heldReversed(
  members: ReadonlyMap<string, readonly number[]>,
  reversed: ReadonlyMap<string, ReadonlySet<number>>,
): Map<string, Set<number>> {
  const out = new Map<string, Set<number>>();
  for (const [group, ids] of reversed) {
    const held = new Set(members.get(group) ?? []);
    const kept = [...ids].filter((id) => held.has(id));
    if (kept.length > 0) out.set(group, new Set(kept));
  }
  return out;
}

/** Replace the map from the editor; kept name rows ride along and the
 * provenance is kept (see `setGeneratorMembership`). */
export function setBusMembership(
  members: ReadonlyMap<string, readonly number[]>,
  unresolved: readonly UnresolvedNameRow[] = [],
  reversed: ReadonlyMap<string, ReadonlySet<number>> = new Map(),
): void {
  if (members.size === 0) {
    throw new Error('That leaves no groups — the mapping was left unchanged.');
  }
  groupToBuses = new Map([...members].map(([group, ids]) => [group, [...ids]]));
  groupToReversed = heldReversed(groupToBuses, reversed);
  unresolvedNameRows = unresolved.map((row) => ({ ...row }));
  if (chosenMapping === undefined) chosenMapping = EDITOR_MAPPING;
}

// ---------------------------------------------------------- persistence

/** The bundle shape: as `SavedGeneratorGroups`, but with ids and name rows. */
export interface SavedBusGroups {
  mapping: BusGroupMapping;
  /** group -> member bus ids, as pair arrays so order survives JSON. */
  members: [string, number[]][];
  /** group -> the members that subtract. Written only when some do. */
  reversed?: [string, number[]][];
  unresolved: UnresolvedNameRow[];
}

export function exportBusGroups(): SavedBusGroups | null {
  if (groupToBuses.size === 0) return null;
  if (chosenMapping === undefined) {
    // A wiring bug, not a user state.
    throw new Error('Bus groups are loaded with no column mapping recorded for them.');
  }
  const reversed: [string, number[]][] = [];
  for (const [group, ids] of groupToBuses) {
    const subtracted = ids.filter((id) => groupToReversed.get(group)?.has(id));
    if (subtracted.length > 0) reversed.push([group, subtracted]);
  }
  return {
    mapping: chosenMapping,
    members: Array.from(groupToBuses, ([group, ids]) => [group, ids.slice()]),
    ...(reversed.length > 0 ? { reversed } : {}),
    unresolved: unresolvedNameRows.map((row) => ({ ...row })),
  };
}

function readString(value: unknown, what: string): string {
  if (typeof value !== 'string') throw new Error(`the saved ${what} is not text.`);
  return value;
}

function readId(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new Error(`the saved ${what} is not a bus number.`);
  }
  return value;
}

/** Validate and copy a saved map, strictly. */
export function readSavedBusGroups(raw: unknown): SavedBusGroups {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('the saved bus group membership is not an object.');
  }
  const record = raw as Record<string, unknown>;

  const rawMapping = record.mapping;
  if (rawMapping === null || typeof rawMapping !== 'object' || Array.isArray(rawMapping)) {
    throw new Error('the saved column mapping is not an object.');
  }
  const mappingRecord = rawMapping as Record<string, unknown>;
  const rawKey = mappingRecord.key;
  if (rawKey === null || typeof rawKey !== 'object' || Array.isArray(rawKey)) {
    throw new Error('the saved column mapping has no key column.');
  }
  const keyRecord = rawKey as Record<string, unknown>;
  const by = readString(keyRecord.by, 'key form');
  let mapping: BusGroupMapping;
  const directionColumn =
    mappingRecord.directionColumn === undefined
      ? {}
      : { directionColumn: readString(mappingRecord.directionColumn, 'direction column') };
  if (by === 'id') {
    mapping = {
      key: { by: 'id', idColumn: readString(keyRecord.idColumn, 'bus number column') },
      groupColumn: readString(mappingRecord.groupColumn, 'group column'),
      ...directionColumn,
    };
  } else if (by === 'name') {
    mapping = {
      key: { by: 'name', nameColumn: readString(keyRecord.nameColumn, 'bus name column') },
      groupColumn: readString(mappingRecord.groupColumn, 'group column'),
      ...directionColumn,
    };
  } else {
    throw new Error(`the saved key form "${by}" is neither "id" nor "name".`);
  }

  if (!Array.isArray(record.members)) {
    throw new Error('the saved membership list is not a list.');
  }
  const members: [string, number[]][] = record.members.map((entry) => {
    if (!Array.isArray(entry) || entry.length !== 2 || !Array.isArray(entry[1])) {
      throw new Error('a saved membership entry is not a group with its member list.');
    }
    return [readString(entry[0], 'group name'), entry[1].map((id) => readId(id, 'member bus'))];
  });

  let reversed: [string, number[]][] | undefined;
  if (record.reversed !== undefined) {
    if (!Array.isArray(record.reversed)) {
      throw new Error('the saved reversed member list is not a list.');
    }
    const listed = new Set<string>();
    reversed = record.reversed.map((entry) => {
      if (!Array.isArray(entry) || entry.length !== 2 || !Array.isArray(entry[1])) {
        throw new Error('a saved reversed entry is not a group with its member list.');
      }
      const group = readString(entry[0], 'reversed group name');
      if (listed.has(group)) {
        throw new Error(`the saved reversed group "${group}" is listed twice.`);
      }
      listed.add(group);
      const held = new Set(members.find(([name]) => name === group)?.[1] ?? []);
      const ids = entry[1].map((id) => readId(id, 'reversed member bus'));
      for (const id of ids) {
        if (!held.has(id)) {
          throw new Error(`the saved reversed member "${id}" is not in group "${group}".`);
        }
      }
      return [group, ids];
    });
  }

  if (!Array.isArray(record.unresolved)) {
    throw new Error('the saved kept-unresolved row list is not a list.');
  }
  const unresolved: UnresolvedNameRow[] = record.unresolved.map((row) => {
    if (row === null || typeof row !== 'object' || Array.isArray(row)) {
      throw new Error('a saved kept-unresolved row is not an object.');
    }
    const fields = row as Record<string, unknown>;
    if (fields.direction !== undefined && fields.direction !== 'reversed') {
      throw new Error('a saved kept-unresolved row has a direction other than "reversed".');
    }
    const result: UnresolvedNameRow = {
      group: readString(fields.group, 'kept row group'),
      name: readString(fields.name, 'kept row bus name cell'),
      reason: readString(fields.reason, 'kept row reason'),
    };
    if (fields.direction === 'reversed') result.direction = 'reversed';
    return result;
  });

  return { mapping, members, ...(reversed ? { reversed } : {}), unresolved };
}

/** Restore the map from a bundle, replacing (not merging) the session's. */
export function adoptBusGroups(raw: unknown): void {
  const saved = readSavedBusGroups(raw);
  groupToBuses = new Map(saved.members.map(([group, ids]) => [group, ids.slice()]));
  groupToReversed = heldReversed(
    groupToBuses,
    new Map((saved.reversed ?? []).map(([group, ids]) => [group, new Set(ids)])),
  );
  unresolvedNameRows = saved.unresolved.map((row) => ({ ...row }));
  chosenMapping = saved.mapping;
}

/** Tests only. */
export function clearBusGroups(): void {
  groupToBuses = new Map();
  groupToReversed = new Map();
  unresolvedNameRows = [];
  chosenMapping = undefined;
}

export function busMemberships() {
  return reverseMemberships(groupToBuses);
}
