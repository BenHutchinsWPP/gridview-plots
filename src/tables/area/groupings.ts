// src/tables/area/groupings.ts
//
// The Area axis and the session-wide area <-> group membership map.
//
// NOTHING about a utility's areas ships in the build. The axis is read from
// the first hour of the first CSV loaded (pool.ts `discoverEntities`) or from a
// saved bundle, and membership from a Groupings.csv or a bundle. Before either
// happens this module knows no areas, which is the correct empty state for an
// app that gets handed around.
//
// The axis and the membership are two things: the axis is the cube's own
// index order, while a group may name areas the axis lacks (kept, flagged,
// never plotted). Reverse membership snapshots preserve those authored areas
// for reference-list joins even when no Area table carries them.

import { directionOf, signCell, signOf } from '../../lookups/direction';
import { unguardCell } from '../../lookups/parse';
import { reverseMemberships } from '../../lookups/memberships';
/**
 * Every area, in the order the loaded data lists them. This is the cube's
 * area axis and the order the WASM parser's hash table is filled in, so it is
 * the one definition of "area index N" in the whole app. Empty until a case
 * or a bundle supplies it.
 */
let AXIS: string[] = [];

/** Adopt the axis discovered in a file or restored from a bundle. */
export function setAxis(areas: string[]): void {
  AXIS = areas.slice();
}

export function allAreas(): string[] {
  return AXIS.slice();
}

/** True for a name that is not on the area axis: a group can reference one,
 * nothing can plot one. */
export function isOffAxis(area: string): boolean {
  return !AXIS.includes(area.trim());
}

/** The headers the Area groupings editor writes: `Groupings.csv`, and the same
 * with a `Sign` column once some member is subtracted. The drop classifier
 * matches a first line against them. Append-only: the editor reads `[0]` as
 * its plain header. */
export const EDITOR_CSV_HEADERS: readonly (readonly string[])[] = [
  ['Name', 'Grouping'],
  ['Name', 'Grouping', 'Sign'],
];

/** The header spelling that marks the factor column when the caller names none. */
const SIGN_HEADER = 'sign';

interface PairRow {
  area: string;
  grouping: string;
  subtracted: boolean;
}

/**
 * Ordered (area, group) pairs, exactly as a Groupings.csv carries them, with
 * each pair's factor. `Name` and `Grouping` are the first two cells whatever
 * they are called. The factor column is `direction` when named, none when
 * null, and a header cell spelled `Sign` (past the first two) when undefined.
 * A named column matches a header cell trimmed and case-blind. Throws, naming the line, on anything it cannot read, so a plausible wrong
 * map is never built.
 */
function parsePairs(csv: string, direction: string | null | undefined, unguard = false): PairRow[] {
  if (typeof csv !== 'string') {
    throw new Error('The groupings are not CSV text — the mapping was left unchanged.');
  }
  const lines: { text: string; number: number }[] = [];
  csv.split(/\r?\n/).forEach((text, i) => {
    if (text.trim().length > 0) lines.push({ text, number: i + 1 });
  });
  const header = (lines[0]?.text ?? '').split(',').map((cell) => cell.trim());
  let column = -1;
  let columnName = '';
  if (typeof direction === 'string') {
    const wanted = direction.trim().toLowerCase();
    column = header.findIndex((cell) => cell.toLowerCase() === wanted);
    columnName = direction.trim();
    if (column < 0) {
      throw new Error(
        `The mapping names a "${columnName}" column this file does not carry. Its columns read: ` +
          `${header.length === 0 ? '(none)' : header.join(', ')}. The mapping was left unchanged.`,
      );
    }
  } else if (direction === undefined) {
    column = header.findIndex((cell, i) => i >= 2 && cell.toLowerCase() === SIGN_HEADER);
    columnName = header[column] ?? '';
  }
  const pairs: PairRow[] = [];
  const seen = new Map<string, boolean>();
  // lines[0] is the "Name,Grouping" header -- skip it.
  for (let i = 1; i < lines.length; i++) {
    const cells = lines[i].text.split(',');
    const read = (cell: string | undefined): string =>
      unguard ? unguardCell((cell ?? '').trim()) : (cell ?? '').trim();
    const area = read(cells[0]);
    const grouping = read(cells[1]);
    if (!area || !grouping) continue;
    let subtracted = false;
    if (column >= 0) {
      const cell = cells[column] ?? '';
      const read = directionOf(cell);
      if (read === undefined) {
        throw new Error(
          `Line ${lines[i].number}: the ${columnName} cell "${cell.trim()}" is neither added ` +
            'nor subtracted — the mapping was left unchanged.',
        );
      }
      subtracted = signOf(read) === -1;
    }
    if (subtracted && grouping === ALL_AREAS) {
      throw new Error(
        `Line ${lines[i].number}: "${ALL_AREAS}" is the whole axis and has nothing to ` +
          'subtract from — the mapping was left unchanged.',
      );
    }
    const key = `${grouping}\u0000${area}`;
    const earlier = seen.get(key);
    if (earlier !== undefined && earlier !== subtracted) {
      throw new Error(
        `Line ${lines[i].number}: "${area}" is both added and subtracted in group ` +
          `"${grouping}" — the mapping was left unchanged.`,
      );
    }
    seen.set(key, subtracted);
    pairs.push({ area, grouping, subtracted });
  }
  return pairs;
}

/**
 * group -> its members, in insertion order. Members need not be on the axis.
 *
 * Empty until someone loads a mapping: how a utility rolls its areas up is
 * the user's own analysis and does not belong baked into a build that gets
 * handed around. Load a Groupings.csv, or a saved bundle that carries one.
 */
let groupToAreas = new Map<string, string[]>();

/** group -> the members it subtracts, a subset of `groupToAreas`' lists. */
let subtractedIn = new Map<string, Set<string>>();

function membershipFrom(pairs: PairRow[]): {
  members: Map<string, string[]>;
  subtracted: Map<string, Set<string>>;
} {
  const members = new Map<string, string[]>();
  const subtracted = new Map<string, Set<string>>();
  for (const { area, grouping, subtracted: minus } of pairs) {
    const list = members.get(grouping);
    if (!list) members.set(grouping, [area]);
    else if (!list.includes(area)) list.push(area);
    if (minus) {
      const set = subtracted.get(grouping);
      if (set) set.add(area);
      else subtracted.set(grouping, new Set([area]));
    }
  }
  return { members, subtracted };
}

/**
 * The everything grouping. Computed from the area axis rather than listed in
 * a mapping, so it stays right when a new one is loaded and cannot
 * drift out of date the way a hand-maintained "All" row would. A mapping that
 * defines this name itself wins -- an explicit list is a decision.
 */
export const ALL_AREAS = 'All areas';

export function groupingNames(): string[] {
  const named = Array.from(groupToAreas.keys());
  return named.includes(ALL_AREAS) ? named : [ALL_AREAS, ...named];
}

export function areasIn(grouping: string): string[] {
  const name = grouping.trim();
  return groupToAreas.get(name) ?? (name === ALL_AREAS ? allAreas() : []);
}

/**
 * Each member's factor in a group: its areas with their signs, or with
 * `frozen` exactly those keys, +1 for one the map no longer holds. The sign
 * is always the map's, never a pin's.
 */
export function coefficientsOfGroup(
  group: string,
  frozen?: readonly string[],
): Map<string, 1 | -1> {
  const minus = subtractedIn.get(group.trim());
  const sign = (area: string): 1 | -1 => (minus?.has(area) ? -1 : 1);
  return new Map((frozen ?? areasIn(group)).map((area) => [area, sign(area)]));
}

/** Whether any group subtracts a member. */
export function anyGroupSubtracts(): boolean {
  return subtractedIn.size > 0;
}

/** Whether saved groupings text subtracts a member: what a bundle's version
 * turns on (`SUBTRACTING_VERSION`). Text that does not read subtracts
 * nothing, since the restore refuses it anyway. */
export function groupingsTextSubtracts(csv: string): boolean {
  try {
    return parsePairs(csv, undefined).some((pair) => pair.subtracted);
  } catch {
    return false;
  }
}

export interface GroupingSummary {
  groups: number;
  /** Distinct areas named by any group and present on the axis. */
  mapped: number;
  /** Names a group claims that the axis does not have -- kept, not dropped. */
  offAxis: string[];
  /** Axis areas that no group names. They are still plottable on their own. */
  unmapped: string[];
}

function summarizeGroupings(axis: readonly string[]): GroupingSummary {
  const named = new Set<string>();
  for (const members of groupToAreas.values()) for (const area of members) named.add(area);
  const axisSet = new Set(axis);
  return {
    groups: groupingNames().length,
    mapped: axis.filter((area) => named.has(area)).length,
    offAxis: Array.from(named).filter((area) => !axisSet.has(area.trim())),
    unmapped: axis.filter((area) => !named.has(area)),
  };
}

/**
 * Replace group membership from a Groupings.csv the user supplied at runtime,
 * or from the editor.
 */
export function setGroupings(
  csv: string,
  direction?: string | null,
  options?: { unguard?: boolean },
): GroupingSummary {
  const parsed = membershipFrom(parsePairs(csv, direction, options?.unguard === true));
  if (parsed.members.size === 0) {
    throw new Error('That file has no Name,Grouping rows — the mapping was left unchanged.');
  }
  groupToAreas = parsed.members;
  subtractedIn = parsed.subtracted;
  return summarizeGroupings(AXIS);
}

/** A Groupings.csv with the one guard `guardCell` put on each Name and
 * Grouping cell removed, for a file read from disk (a drop, the editor's Load
 * CSV). Apply and bundles never take this: a real `'=x` name stays verbatim. */
export function unguardPairs(text: string): string {
  return text
    .split('\n')
    .map((line, i) =>
      i === 0
        ? line
        : line
            .split(',')
            .map((cell) => unguardCell(cell.trim()))
            .join(','),
    )
    .join('\n');
}

/** The current mapping back as a Groupings.csv: one row per (area, group)
 * pair, so a many-to-many mapping round-trips through the file, the editor
 * and a saved bundle unchanged; a `Sign` column appears only when some member
 * is subtracted. ALL_AREAS is not in it -- it is computed. */
export function exportGroupings(): string {
  const signed = anyGroupSubtracts();
  const lines = [signed ? 'Name,Grouping,Sign' : 'Name,Grouping'];
  for (const [grouping, members] of groupToAreas) {
    for (const area of members) {
      const base = `${area},${grouping}`;
      lines.push(
        signed
          ? `${base},${signCell(subtractedIn.get(grouping)?.has(area) ? 'reversed' : 'forward')}`
          : base,
      );
    }
  }
  return lines.join('\n') + '\n';
}

export function areaMemberships() {
  return reverseMemberships(groupToAreas);
}
