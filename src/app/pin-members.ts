// src/app/pin-members.ts
//
// Which members a narrowed group pin draws. A bucket pinned under a filter
// ("Max ≥ 500" on the Fuel Type tab) is the LIVE bucket narrowed by the
// filters it was pinned under, each tested where it was chosen: its Case,
// variable, "% of range" and hours, never the pin's current ones nor the
// tab's current filters. So a new list or table moves the pin, and moving
// the tab's filter or the hour filter does not.
//
//   * **Members are matched by entity**, never by `browseJoinKey`: a pin
//     switched to another variable or Case sits in another slot, and its
//     filters still name the members of the one they were chosen in.
//   * **A Case-column filter is never tested again.** It chose which Case's
//     rows were kept, and the pin names that Case; testing it would empty
//     the pin after a Case switch or a rename in Contents.
//   * **A broken file never widens a pin.** A filter that cannot be read or
//     tested draws the members the pin was saved with, and says why; only a
//     pin saved by an older build, which kept no filter to test, draws the
//     whole bucket.
//   * **Pure, holding only a cache**, emptied when the host's revision moves:
//     the host builds the tabs, this module only asks them.

import {
  CASE_COLUMN_KEY,
  chosenUnder,
  dependsOnVariable,
  readableEntry,
  readChosenOn,
  readMembers,
  type BrowseRowRef,
  type CaseNames,
  type ColumnFilter,
  type FilterContextEntry,
} from '../ui/browse-model';
import type { Filters } from '../model/types';
import { filtersKey, filtersLabel, filtersOfChosen } from './browse-scope';

/** Where one frozen filter was chosen: what it is tested on. */
export interface ChosenView {
  /** The kind of the pin, whose ungrouped tab the filter was chosen on. */
  readonly kind: string;
  readonly caseName: string;
  readonly variable: string;
  readonly perUnit: boolean;
  readonly hours: Filters;
}

/** Why `passing` cannot answer, as the host names it: the Case, the variable
 * or the column is not loaded, or the chosen hours keep no hour of the
 * Case's tables (a Case re-dropped with another span). Any other string is
 * read as the noun phrase that "is not loaded". */
export const PIN_MISSING = {
  case: 'case',
  variable: 'variable',
  column: 'column',
  hours: 'hours',
} as const;

export interface PinMembersHost {
  /** For each entity (a Bus id as a number), whether its cell in `key`'s
   * column on the chosen view's UNGROUPED tab passes `filter`; built over
   * the LOADED tables (not the drawer's scope), the Case found by exact
   * name, empty rows dropped as the drawer does, over `view.hours`, and for
   * the given entities only. `missing` says why it cannot answer, as
   * `PIN_MISSING` names it. */
  passing(
    view: ChosenView,
    key: string,
    filter: ColumnFilter,
    entities: readonly (string | number)[],
  ): ReadonlySet<string | number> | { readonly missing: string };
  /** The ref's bucket's members NOW in the ref's own table. */
  liveMembers(ref: BrowseRowRef): readonly (string | number)[] | { readonly missing: string };
  /** A loaded Case's name, by id: the Case a filter stamped with none was
   * chosen in is the pin's own. */
  caseName(caseId: string): string | undefined;
  /** Moves with the group maps' revisions (membership columns read them),
   * the Case list, every loaded table's identity and the lookups; never with
   * the hour filter, so never the drawer's signature, which moves with it. */
  revision(): string;
}

export type PinMembers =
  /** Re-derived from the live bucket. */
  | { readonly members: readonly (string | number)[] }
  /** The members the pin was saved with, and why; `entry` is the index in
   * `ref.filterContext` of the filter the sentence is about. */
  | {
      readonly members: readonly (string | number)[];
      readonly fallback: string;
      readonly entry: number;
    }
  /** A pin from an older build: the whole live bucket, and that it is. */
  | { readonly live: true; readonly unsaved: string };

const EVERY_HOUR: Filters = {
  years: null,
  dates: null,
  hoursOfDay: null,
  daysOfWeek: null,
  seasons: null,
  tou: null,
  condition: null,
};

const DRAWN_AS_PINNED = 'drawn with the members it was pinned with.';

/** `passing` answers and whole results per host, until its revision moves. */
const caches = new WeakMap<
  PinMembersHost,
  {
    revision: string;
    answers: Map<string, ReturnType<PinMembersHost['passing']>>;
    results: Map<string, PinMembers | undefined>;
  }
>();

function canonicalFilter(filter: ColumnFilter): unknown {
  if (filter.kind === 'text') return ['text', filter.text.trim()];
  if (filter.kind === 'values') return ['values', [...new Set(filter.values)].sort()];
  return ['range', filter.min, filter.max];
}

function passingOf(
  host: PinMembersHost,
  answers: Map<string, ReturnType<PinMembersHost['passing']>>,
  view: ChosenView,
  key: string,
  filter: ColumnFilter,
  entities: readonly (string | number)[],
): ReturnType<PinMembersHost['passing']> {
  const cacheKey = JSON.stringify([
    view.kind,
    view.caseName,
    view.variable,
    view.perUnit,
    filtersKey(view.hours),
    key,
    canonicalFilter(filter),
    entities,
  ]);
  let answer = answers.get(cacheKey);
  if (answer === undefined) {
    answer = host.passing(view, key, filter, entities);
    answers.set(cacheKey, answer);
  }
  return answer;
}

/** An entry as its row states it, for the sentence that follows it. */
function said(entry: Partial<FilterContextEntry> | undefined): string {
  const text = entry
    ? [entry.label, entry.constraint]
        .filter((part) => typeof part === 'string')
        .join(' ')
        .trim()
    : '';
  return text || 'A filter';
}

function missingSentence(
  entry: Partial<FilterContextEntry>,
  view: ChosenView,
  missing: string,
  cases?: Pick<CaseNames, 'labelOfName'>,
): string {
  // The Case as the row's "(chosen in …)" reads it: by its label now.
  const shownCase = cases ? cases.labelOfName(view.caseName) : view.caseName;
  if (missing === PIN_MISSING.hours) {
    return (
      `${said(entry)} was chosen in ${shownCase} over ${filtersLabel(view.hours)}, ` +
      `and ${shownCase} has none of those hours: ${DRAWN_AS_PINNED}`
    );
  }
  const gone =
    missing === PIN_MISSING.case
      ? 'the Case'
      : missing === PIN_MISSING.variable
        ? 'the variable'
        : missing === PIN_MISSING.column
          ? `the ${entry.label ?? entry.key} column`
          : missing;
  const on = dependsOnVariable(String(entry.key)) ? ` on ${view.variable}` : '';
  return (
    `${said(entry)} was chosen in ${shownCase}${on}, ` +
    `and ${gone} is not loaded: ${DRAWN_AS_PINNED}`
  );
}

/**
 * The members a narrowed group pin draws; undefined for a pin that is not
 * narrowed (no group, or no frozen filter). Never written back into the ref:
 * the stored `members` stay as the pin was saved, the fallback. `cases`
 * names a Case in a sentence by its label.
 */
export function pinMembers(
  ref: BrowseRowRef,
  host: PinMembersHost,
  cases?: Pick<CaseNames, 'labelOfName'>,
): PinMembers | undefined {
  const context: unknown = ref.filterContext;
  if (ref.groupBy === undefined || !Array.isArray(context) || context.length === 0) {
    return undefined;
  }
  // The whole answer, live members included, is held until the revision
  // moves: a draw, a switch candidate and a cell all ask.
  let cache = caches.get(host);
  const revision = host.revision();
  if (!cache || cache.revision !== revision) {
    cache = { revision, answers: new Map(), results: new Map() };
    caches.set(host, cache);
  }
  const resultKey = JSON.stringify([
    ref.kind,
    ref.id,
    ref.caseId,
    ref.slotKey,
    ref.variable,
    ref.perUnit === true,
    ref.groupBy,
    ref.groupValue,
    ref.filterContext,
    ref.members ?? null,
  ]);
  if (cache.results.has(resultKey)) return cache.results.get(resultKey);
  const result = derive(ref, host, cases, context, cache.answers);
  cache.results.set(resultKey, result);
  return result;
}

function derive(
  ref: BrowseRowRef,
  host: PinMembersHost,
  cases: Pick<CaseNames, 'labelOfName'> | undefined,
  context: unknown[],
  answers: Map<string, ReturnType<PinMembersHost['passing']>>,
): PinMembers {
  const entries = context.map((entry: unknown) =>
    typeof entry === 'object' && entry !== null
      ? (entry as Partial<FilterContextEntry>)
      : undefined,
  );
  // Older = every entry an object with no filter; anything else that cannot
  // be tested falls back, so a broken file never widens a pin.
  if (entries.every((entry) => entry !== undefined && entry.filter === undefined)) {
    return {
      live: true,
      unsaved: entries
        .map(
          (entry) =>
            `${said(entry)}: this pin was saved without its filter, so it draws the whole group.`,
        )
        .join(' '),
    };
  }
  const stored = readMembers(ref.members) ?? [];
  const fallback = (sentence: string, entry: number): PinMembers => ({
    members: stored,
    fallback: sentence,
    entry,
  });

  const tests: { entry: Partial<FilterContextEntry>; filter: ColumnFilter; at: number }[] = [];
  for (const [at, entry] of entries.entries()) {
    if (!readableEntry(entry)) {
      const condition = chosenUnder(entry);
      if (condition !== undefined) {
        return fallback(
          `${said(entry)} was chosen under Condition ${condition}: ${DRAWN_AS_PINNED}`,
          at,
        );
      }
      return fallback(
        `${said(entry)}: this pin's saved filter could not be read: ${DRAWN_AS_PINNED}`,
        at,
      );
    }
    if (entry.key === CASE_COLUMN_KEY) continue;
    tests.push({ entry, filter: entry.filter as ColumnFilter, at });
  }

  const viewOf = (entry: Partial<FilterContextEntry>): ChosenView => {
    const chosen = readChosenOn(entry.chosenOn);
    const caseName = chosen?.case ?? host.caseName(ref.caseId) ?? '';
    return chosen
      ? {
          kind: ref.kind,
          caseName,
          variable: chosen.variable,
          perUnit: chosen.perUnit === true,
          hours: filtersOfChosen(chosen.hours),
        }
      : // Unstamped: its cells depend on neither the variable nor the hours.
        {
          kind: ref.kind,
          caseName,
          variable: ref.variable,
          perUnit: ref.perUnit === true,
          hours: EVERY_HOUR,
        };
  };

  const live = host.liveMembers(ref);
  if ('missing' in live) {
    // The bucket's own column (a list, its attribute) or table is gone: that
    // is not an empty bucket. The sentence is about the first filter that
    // narrows it, else the first entry.
    const first = tests[0] ?? { entry: entries[0] ?? {}, at: 0 };
    return fallback(
      missingSentence(first.entry, viewOf(first.entry), live.missing, cases),
      first.at,
    );
  }
  let members = live;
  for (const { entry, filter, at } of tests) {
    // Nothing left to test: an emptied bucket stays empty, and its saved
    // members are not a better answer.
    if (members.length === 0) break;
    const view = viewOf(entry);
    if (
      host.caseName(ref.caseId) === undefined &&
      readChosenOn(entry.chosenOn)?.case === undefined
    ) {
      return fallback(missingSentence(entry, view, PIN_MISSING.case, cases), at);
    }
    const answer = passingOf(host, answers, view, String(entry.key), filter, members);
    if ('missing' in answer) {
      return fallback(missingSentence(entry, view, answer.missing, cases), at);
    }
    const kept = answer as ReadonlySet<string | number>;
    members = members.filter((member) => kept.has(member));
  }
  return { members };
}
