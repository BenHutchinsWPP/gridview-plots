// src/app/browse-scope.ts
//
// What each browse tab is scoped to: one variable's rows, for the given
// cases, under the hour filter. The same arithmetic for every kind, generic
// over the kind's row type so this module never learns what it holds.

import {
  buildCalendar,
  buildMask,
  conditionRefusal,
  DAY_NAMES,
  YEAR_SLOT_HOURS,
  type YearSpan,
} from '../model/calendar';
import { oneLine } from '../lookups/parse';
import { normalize, setLabel } from '../model/date-range';
import type { Filters, HourCondition } from '../model/types';

/** What every kind's row already is, and all this scoping needs. */
export interface BrowseKindRow {
  key: string;
  caseId: string;
  slotKey: string;
  data: {
    quantity?: string;
    metrics?: string[];
    firstYear: number;
    numYears: number;
    tou: Uint8Array;
  };
}
/** What a Case is called, by id, at scope time. */
export interface ScopedCase {
  /** The key a by-Case bucket's group value (and so a pin's row id) uses. */
  readonly name: string;
  /** What every cell and label shows (`caseLabel`). */
  readonly label: string;
}

/** One (case, slot) table a tab lists. */
export interface ScopedTable<D> {
  caseId: string;
  caseName: string;
  caseLabel: string;
  slotKey: string;
  data: D;
  mask: Uint8Array;
}

/** One kind's scope: the quantities it has loaded, the one its tab is showing,
 * and the (case, slot) tables that survive both. */
export interface BrowseScope<D> {
  variables: string[];
  /** Loaded quantities `offers` refused, so the tab can say why they are
   * missing. */
  withheld: string[];
  variable: string;
  tables: ScopedTable<D>[];
  /** Everything a rebuilt tab reads; sorts, filters and tab switches move
   * none of it. */
  signature: string;
}

/**
 * A stable number per OBJECT, for the rebuild signature. A slot key outlives
 * its table (a re-drop replaces the table under the same key), so a
 * signature of keys alone would keep ranking the old file. WeakMap, so
 * replaced tables are still collected.
 */
const identities = new WeakMap<object, number>();
let nextIdentity = 0;
export function identityOf(value: object): number {
  let id = identities.get(value);
  if (id === undefined) {
    id = ++nextIdentity;
    identities.set(value, id);
  }
  return id;
}

/** The hour filters as a stable string, for the rebuild signature. The
 * Condition's term is written only when one is set, and reaches no row id:
 * its result key counts up through a session, so an id holding it would
 * orphan every pin and saved colour. `chosenHoursOf` therefore never writes
 * the Condition and `filtersOfChosen` never returns one. */
export function filtersKey(filters: Filters): string {
  const part = (set: ReadonlySet<number | string> | null): string =>
    set === null ? '*' : [...set].map(String).sort().join('+');
  return [
    part(filters.years),
    // Every run: a key naming only the first would keep the old ranking.
    filters.dates === null ? '*' : filters.dates.map((run) => `${run.start}-${run.end}`).join(','),
    part(filters.hoursOfDay),
    part(filters.daysOfWeek),
    part(filters.seasons),
    part(filters.tou),
    ...(filters.condition ? [filters.condition.id, filters.condition.key] : []),
  ].join('/');
}

/**
 * The hour filters a narrowed pin was frozen under, as a bundle saves them:
 * a key only for a field that was set, each set a sorted, deduped array, the
 * dates as `[start, end]` runs. Absent means every hour. Field names and
 * shapes are wire format.
 */
export interface ChosenHours {
  readonly years?: readonly number[];
  readonly dates?: readonly (readonly [number, number])[];
  readonly hoursOfDay?: readonly number[];
  readonly daysOfWeek?: readonly number[];
  readonly seasons?: readonly string[];
  readonly tou?: readonly string[];
}

const sortedNumbers = (set: ReadonlySet<number>): number[] => [...set].sort((a, b) => a - b);
const sortedWords = (set: ReadonlySet<string>): string[] => [...set].sort();

/** The hour filters as a pin saves them; undefined when none is set. */
export function chosenHoursOf(filters: Filters): ChosenHours | undefined {
  const hours = {
    ...(filters.years !== null ? { years: sortedNumbers(filters.years) } : {}),
    ...(filters.dates !== null
      ? { dates: filters.dates.map((run) => [run.start, run.end] as [number, number]) }
      : {}),
    ...(filters.hoursOfDay !== null ? { hoursOfDay: sortedNumbers(filters.hoursOfDay) } : {}),
    ...(filters.daysOfWeek !== null ? { daysOfWeek: sortedNumbers(filters.daysOfWeek) } : {}),
    ...(filters.seasons !== null ? { seasons: sortedWords(filters.seasons) } : {}),
    ...(filters.tou !== null ? { tou: sortedWords(filters.tou) } : {}),
  };
  return Object.keys(hours).length === 0 ? undefined : hours;
}

/** The hour filters a saved pin names, every hour when it names none. The
 * input is trusted: a restore reads it strictly first. */
export function filtersOfChosen(hours: ChosenHours | undefined): Filters {
  return {
    years: hours?.years ? new Set(hours.years) : null,
    dates: hours?.dates ? normalize(hours.dates.map(([start, end]) => ({ start, end }))) : null,
    hoursOfDay: hours?.hoursOfDay ? new Set(hours.hoursOfDay) : null,
    daysOfWeek: hours?.daysOfWeek ? new Set(hours.daysOfWeek) : null,
    seasons: hours?.seasons ? new Set(hours.seasons) : null,
    tou: hours?.tou ? new Set(hours.tou) : null,
    condition: null,
  };
}

/**
 * The hour filters as a sentence for the CSV descriptor, in the rail's
 * vocabulary, hours hour-ending. No constraint reads "all hours": that is a
 * fact about every number in the file.
 */
export function filtersLabel(filters: Filters): string {
  const numbers = (set: ReadonlySet<number> | null): string =>
    set === null ? '' : [...set].sort((a, b) => a - b).join(', ');
  const words = (set: ReadonlySet<string> | null): string =>
    set === null ? '' : [...set].sort().join(', ');
  const parts: string[] = [];
  const years = numbers(filters.years);
  if (years) parts.push(`Years: ${years}`);
  if (filters.dates) parts.push(`Dates: ${setLabel(filters.dates)}`);
  const hours = numbers(filters.hoursOfDay);
  if (hours) parts.push(`Hour (HE): ${hours}`);
  const days = filters.daysOfWeek && [...filters.daysOfWeek].sort((a, b) => a - b);
  if (days) parts.push(`Day: ${days.map((d) => DAY_NAMES[d] ?? d).join(', ')}`);
  const seasons = words(filters.seasons);
  if (seasons) parts.push(`Season: ${seasons}`);
  const tou = words(filters.tou);
  if (tou) parts.push(`TOU: ${tou}`);
  if (filters.condition) {
    const { name, testedOn } = filters.condition;
    const tested = testedOn === '' ? '' : ` (tested on ${testedOn})`;
    // One line, whatever a bundle named it: this is a `#` line of a CSV.
    parts.push(oneLine(`Condition: ${name}${tested}`));
  }
  return parts.length === 0 ? 'all hours' : parts.join(' · ');
}

/** Why the Condition empties some of a tab's tables, each reason once: their
 * rows drop out of the tab, so its notes line is where this is said. */
export function conditionNotes(
  condition: HourCondition | null | undefined,
  spans: readonly (YearSpan | null)[],
): string[] {
  if (!condition) return [];
  const notes = new Set<string>();
  for (const span of spans) {
    const why = conditionRefusal(condition, span);
    if (why !== undefined) notes.add(why);
  }
  return [...notes];
}

export interface BrowseScopes {
  /**
   * One kind's scope; narrows only, touches no plane. `pairedWith` names the
   * tab whose variable this one FOLLOWS when its own no longer applies (an
   * entity tab and its groups tab show one variable). `offers` restricts what
   * the tab lists and its dropdown shows, given the scoped tables carrying
   * the quantity (Area's weighted mean needs its weight). Both are the
   * caller's, since only the kind knows what a quantity means.
   */
  scope<T extends BrowseKindRow>(
    rows: readonly T[],
    kind: string,
    cases: readonly string[],
    filters: Filters,
    caseNames: ReadonlyMap<string, ScopedCase>,
    pairedWith?: string,
    offers?: (variable: string, holders: readonly T['data'][]) => boolean,
  ): BrowseScope<T['data']>;
  set(kind: string, variable: string): void;
  /** The variable this kind's tab last settled on, if it has been scoped. */
  variable(kind: string): string | undefined;
  /** Whether this kind's last scope offered `variable`, without re-running the
   * predicate. An unscoped kind refuses nothing. */
  offered(kind: string, variable: string): boolean;
}

/**
 * Per-kind variable memory and the scoping over it. The variable is
 * remembered PER KIND, so switching tabs never re-points another kind's
 * quantity. Masks are memoised per table OBJECT (WeakMap): restores and
 * re-drops replace tables, and a key-string memo would leak every mask.
 */
export function createBrowseScopes(): BrowseScopes {
  const variables = new Map<string, string>();
  const offeredByKind = new Map<string, readonly string[]>();
  const masks = new WeakMap<object, Uint8Array>();

  return {
    set: (kind, variable) => {
      variables.set(kind, variable);
    },

    variable: (kind) => variables.get(kind),

    offered: (kind, variable) => offeredByKind.get(kind)?.includes(variable) ?? true,

    scope(rows, kind, cases, filters, caseNames, pairedWith, offers) {
      const varsOf = (row: (typeof rows)[number]) =>
        row.data.metrics ? row.data.metrics : row.data.quantity ? [row.data.quantity] : [];

      // Variables come from the rows HANDED in: a remembered variable they no
      // longer carry must drop out, or the scope comes back empty silently.
      const enabled = new Set(cases);
      const enabledRows = rows.filter((row) => enabled.has(row.key) || enabled.has(row.caseId));
      const all = [...new Set(enabledRows.flatMap(varsOf))].sort();
      const holdersOf = (variable: string) =>
        enabledRows.filter((row) => varsOf(row).includes(variable)).map((row) => row.data);
      const offered = offers
        ? all.filter((variable) => offers(variable, holdersOf(variable)))
        : all;
      const withheld = all.filter((variable) => !offered.includes(variable));
      offeredByKind.set(kind, offered);

      let variable = variables.get(kind) ?? '';
      if (!offered.includes(variable)) {
        const paired = pairedWith === undefined ? undefined : variables.get(pairedWith);
        variable = paired !== undefined && offered.includes(paired) ? paired : (offered[0] ?? '');
        variables.set(kind, variable);
      }

      // One variable at a time, so a stat column means one unit.
      const scoped = enabledRows.filter((row) =>
        row.data.metrics ? row.data.metrics.includes(variable) : row.data.quantity === variable,
      );

      const tables = scoped.map((row) => {
        // One plane long, every year of the row's span; a held mask of
        // another length is replaced, never partly rewritten.
        const hours = row.data.numYears * YEAR_SLOT_HOURS;
        let mask = masks.get(row.data);
        if (mask?.length !== hours) {
          mask = new Uint8Array(hours);
          masks.set(row.data, mask);
        }
        buildMask(
          filters,
          buildCalendar(row.data.firstYear, row.data.numYears),
          row.data.tou,
          mask,
        );
        const named = caseNames.get(row.caseId);
        return {
          caseId: row.caseId,
          caseName: named?.name ?? row.caseId,
          caseLabel: named?.label ?? row.caseId,
          slotKey: row.slotKey,
          data: row.data,
          mask,
        };
      });

      return {
        variables: offered,
        withheld,
        variable,
        tables,
        // Each table's key, object and Case name and label: a build reads all.
        signature: [
          variable,
          tables
            .map(
              (table, i) =>
                `${scoped[i].key}#${identityOf(table.data)}#${table.caseName}#${table.caseLabel}`,
            )
            .join('\u0001'),
          filtersKey(filters),
          withheld.join('\u0001'),
        ].join(' / '),
      };
    },
  };
}
