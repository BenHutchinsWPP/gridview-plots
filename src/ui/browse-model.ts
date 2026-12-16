// src/ui/browse-model.ts
//
// FIND, without a DOM: what a browse tab is, how sorting and column filters
// reorder it, and what a ticked row means. Pure data, tested under Node, so it
// imports nothing that touches the document (hence `ui/palette.ts`).
//
//   * **The rows are the lookup table**, not a synthetic stats grid. Sorting
//     and filtering are table interactions over column accessors. There is no
//     query language, and adding one is a design change, not a feature.
//   * **A computed column is marked as computed** and painted differently. A
//     derived number that looks stored misleads the analyst who trusts it.
//   * **A filter a grouped build consumes is a keep-set.** It is evaluated once
//     over the ungrouped rows (the only place its columns exist); the grouped
//     tab restates it as a context column and does not re-ask it of the
//     aggregate.
//   * **Default columns are the adapter's, visibility and order the view's.**
//     Hiding a column clears its filter, so nothing constrains rows from behind
//     a column nobody can see. Order is one list over hidden and shown columns,
//     reconciled (not reset) when the tab's columns change.

import { RANKED, RANKED_COUNTS, RANKED_FIELDS, type RankedRow, type Stats } from '../kernels';
import { CASE_GROUP_BY, memberSignature } from '../series/model';
import { subjectLabel } from '../series/label';
import { CASE_COLORS } from './palette';
import { CALC_KIND, calcIdOf, isCalculationRef, isCalculationRowId } from '../calc/ids';
import { SEASON_NAMES, TOU_LABELS, YEAR_SLOT_DAYS } from '../model/calendar';
import type { Filters } from '../model/types';
import {
  chosenHoursOf,
  filtersKey,
  filtersLabel,
  filtersOfChosen,
  type ChosenHours,
} from '../app/browse-scope';

/** A cell's value. `null` is blank, whatever the file spelled it. */
export type CellValue = string | number | null;

/**
 * One row of a browse tab: a series that could be drawn, identified as
 * `SeriesSpec` identifies it (case, slot, subject). `axisIndex` is -1 for a
 * row the table does not carry, such as a GeneratorList unit the export never
 * mentioned. It is listed blank rather than dropped, so the import does not
 * look like it lost units.
 */
export interface BrowseRowRef {
  /** Unique across every tab: what a pin stores and what a swatch is keyed on. */
  readonly id: string;
  readonly kind: string;
  /** The Case, by id only: its label is resolved when the row is drawn
   * (`caseLabel`), so a renamed Case relabels rows already built and pinned. */
  readonly caseId: string;
  /** The Case's slot-map key, e.g. `generator Generation (MWh)`. */
  readonly slotKey: string;
  /** The subject on the table's own axis: a generator NAME, a bus NUMBER. A
   * bus id stays a number because bus names can repeat and the id is the
   * identity. */
  readonly entity: string | number;
  /** What a human reads, e.g. `WILLOWBEND (10002)`. Defaults to the entity. */
  readonly label?: string;
  /** The quantity this row would draw, from the table's title line. */
  readonly variable: string;
  readonly unit: string;
  /** Where this row sits on the table's axis, or -1 when it is not on it. */
  readonly axisIndex: number;
  readonly groupBy?: string;
  readonly groupValue?: string;
  /** For a group narrowed by a filter: the member keys at build time. A
   * narrowed pin is the live bucket narrowed by its frozen filters
   * (`pinMembers` in src/app/pin-members.ts), so this list is drawn only
   * when a filter cannot be tested again, and it is never in the row id of a
   * ref whose filters are saved as data. Absent means the whole (live)
   * bucket. */
  readonly members?: readonly (string | number)[];
  /** For a group built under column filters: the filters that chose its
   * members, frozen at build time, each with its text (so a pin's label does
   * not change when the tab's filter moves), the filter itself and what it
   * was chosen on. */
  readonly filterContext?: readonly FilterContextEntry[];
  /** Whether this row is drawn as "% of range" (`src/series/range.ts`). The
   * field name is bundle wire format: renaming it breaks restoring saved pins. */
  readonly perUnit?: boolean;
}

/** What a row's id is made of: everything two rows can differ in while
 * drawing different lines. */
export type RowIdParts = Pick<
  BrowseRowRef,
  | 'kind'
  | 'caseId'
  | 'slotKey'
  | 'entity'
  | 'variable'
  | 'groupBy'
  | 'groupValue'
  | 'members'
  | 'filterContext'
  | 'perUnit'
>;

/**
 * A row's id, built from its parts by every tab and by a restore alike: a tick,
 * a swatch and the Selected tab all match on it, so a restore must produce the
 * same string the live tab builds. The quantity is in every id; the
 * narrowing term (`narrowingTerm`) separates one group narrowed two ways;
 * `p.u.` separates a "% of range" line from the same line in MW. Restored
 * pins match on that token, so its spelling is wire format.
 */
export function rowIdOf(parts: RowIdParts): string {
  // A Calculation's id carries neither name nor unit, so a rename keeps its pins.
  if (isCalculationRef(parts)) {
    return [parts.slotKey, parts.perUnit ? 'p.u.' : ''].filter(Boolean).join(' | ');
  }
  return [
    parts.caseId,
    parts.slotKey,
    parts.groupBy !== undefined ? `${parts.groupBy}=${parts.groupValue}` : String(parts.entity),
    parts.variable,
    narrowingTerm(parts),
    parts.perUnit ? 'p.u.' : '',
  ]
    .filter(Boolean)
    .join(' | ');
}

/**
 * What tells one narrowed group from another in a row id and a buffer key.
 * A group whose filters are all saved as data is keyed on them (`f=`), never
 * on its members: it draws its bucket's members now, so the same filters
 * pinned twice are one line and different filters never merge. A group
 * narrowed under filters saved only as text, by an older build, takes no
 * term: it draws the whole live bucket, so it is that bucket's row. Any other
 * frozen member list is keyed on its members (`m=`).
 */
export function narrowingTerm(
  ref: Pick<BrowseRowRef, 'groupBy' | 'members' | 'filterContext'>,
): string {
  const context = ref.filterContext;
  if (ref.groupBy !== undefined && Array.isArray(context) && context.length > 0) {
    if (context.every(readableEntry)) return `f=${filterSignature(context)}`;
    if (!context.some((entry) => entryOf(entry)?.filter !== undefined)) return '';
  }
  return ref.members ? `m=${memberSignature(ref.members)}` : '';
}

/** A saved entry as an object, or undefined: a bundle may hold anything. */
function entryOf(entry: unknown): Partial<FilterContextEntry> | undefined {
  return typeof entry === 'object' && entry !== null ? (entry as FilterContextEntry) : undefined;
}

/** Whether a frozen entry can be tested again: its filter reads and its
 * stamp, when it has one, reads. One rule for the row id (`f=`) and for
 * which members the pin draws, so a pin keyed on its filters is never drawn
 * from its stored members. */
export function readableEntry(entry: unknown): entry is FilterContextEntry {
  const object = entryOf(entry);
  return (
    object !== undefined &&
    readColumnFilter(object.filter) !== undefined &&
    (object.chosenOn === undefined || readChosenOn(object.chosenOn) !== undefined)
  );
}

/** The Condition an entry was chosen under, when that is why it cannot be
 * tested again. Read, not trusted: a bundle's `condition` may be anything. */
export function chosenUnder(entry: unknown): string | undefined {
  const name = entryOf(entry)?.condition as unknown;
  return typeof name === 'string' && !readableEntry(entry) ? name : undefined;
}

/** A saved member list: entities only, else undefined. */
export function readMembers(value: unknown): (string | number)[] | undefined {
  return Array.isArray(value) &&
    value.every((entry) => typeof entry === 'string' || typeof entry === 'number')
    ? (value as (string | number)[])
    : undefined;
}

/**
 * The frozen filters as one string: entries in key order, each filter in a
 * canonical form (ticks as a sorted set, text trimmed as `filterConstraint`
 * reads it) and what it was chosen on in a fixed order, its hours as
 * `filtersKey` writes them. So an unsorted saved list keys as the live row.
 */
export function filterSignature(context: readonly FilterContextEntry[]): string {
  const canonical = [...context]
    .map((entry) => {
      const filter = readColumnFilter(entry.filter);
      const chosen = readChosenOn(entry.chosenOn);
      return [
        String(entry.key),
        filter === undefined
          ? null
          : filter.kind === 'text'
            ? ['text', filter.text.trim()]
            : filter.kind === 'values'
              ? ['values', [...new Set(filter.values)].sort()]
              : ['range', filter.min, filter.max],
        chosen === undefined
          ? null
          : [
              chosen.variable,
              chosen.unit,
              chosen.case ?? null,
              chosen.perUnit === true,
              filtersKey(filtersOfChosen(chosen.hours)),
            ],
      ] as const;
    })
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return memberSignature([JSON.stringify(canonical)]);
}

/** A row with its id filled in from its own parts -- what a tab builder pushes. */
export function withRowId<T extends RowIdParts>(ref: T): T & { readonly id: string } {
  return { ...ref, id: rowIdOf(ref) };
}

/**
 * What a row's subject reads as now. A by-Case bucket keeps the Case's
 * original name as its group value (it is in the row id, and saved pins match
 * on it), so its label is swapped for the Case's label here, at draw time.
 */
export function rowSubject(
  ref: Pick<BrowseRowRef, 'caseId' | 'entity' | 'label' | 'groupBy' | 'groupValue'>,
  caseLabelOf: (caseId: string) => string,
): string {
  const label = ref.label ?? String(ref.entity);
  const value = ref.groupValue;
  if (ref.groupBy !== CASE_GROUP_BY || value === undefined || !label.startsWith(value))
    return label;
  return caseLabelOf(ref.caseId) + label.slice(value.length);
}

/** The Selected tab's Case cell. A Calculation has no Case, and the Case
 * labels answer "a Case no longer loaded" for the empty id, so it is never
 * asked. */
export function selectedCaseCell(ref: BrowseRowRef, caseLabel: (caseId: string) => string): string {
  return isCalculationRef(ref) ? 'Calculation' : caseLabel(ref.caseId);
}

/** The Selected tab's Entity cell: a Calculation's name, else the series'
 * subject as a line's label reads it. */
export function selectedEntityCell(
  ref: BrowseRowRef,
  caseLabel: (caseId: string) => string,
): string {
  if (isCalculationRef(ref)) return ref.label ?? String(ref.entity);
  return subjectLabel({
    caseLabel: caseLabel(ref.caseId),
    kind: ref.kind,
    variable: ref.variable,
    unit: ref.unit,
    subject: rowSubject(ref, caseLabel),
    ...(ref.groupBy ? { groupBy: ref.groupBy } : {}),
  });
}

/** A tab's Case labels by Case id, from the scoped tables that carry them. */
export function caseLabelsOf(
  tables: readonly { readonly caseId: string; readonly caseLabel: string }[],
): (caseId: string) => string {
  const labels = new Map(tables.map((table) => [table.caseId, table.caseLabel] as const));
  return (caseId) => labels.get(caseId) ?? caseId;
}

/**
 * A group row's label: its name, plus a member count only when the row
 * FREEZES the members counted. An unnarrowed group redraws from live
 * membership under the same row id, so a count in a pinned label would go
 * stale after the next edit. The tab's count column carries the live count.
 */
export function groupRowLabel(
  name: string,
  frozenCount: number | undefined,
  noun: { readonly one: string; readonly many: string },
): string {
  if (frozenCount === undefined) return name;
  return `${name} (${frozenCount} ${frozenCount === 1 ? noun.one : noun.many})`;
}

/**
 * How a number cell is rounded for display: quantity (whole, separated),
 * ratio (whole percent), count (bare, as an id is), hours (whole,
 * separated, never rounded to '<1'). The class belongs to the COLUMN: the
 * same 0.43 is 43% in one column and 43 MW in another. Default: quantity.
 */
export type CellClass = 'quantity' | 'ratio' | 'count' | 'hours';

export interface BrowseColumn {
  /** Stable across a re-scope: sort and filter state is keyed on it. */
  readonly key: string;
  readonly label: string;
  readonly kind: 'text' | 'number';
  /** True when this app computed the number, false when a file carried it. */
  readonly computed: boolean;
  /** The tab opens without this column; the chooser brings it back. Which
   * columns an analyst reads first is domain knowledge, so the adapter names
   * the default. */
  readonly defaultHidden?: boolean;
  /** A column that restates a constraint (a filter the grouped build consumed)
   * rather than carrying data. Painted as plain text, with no sort, group or
   * filter controls. */
  readonly context?: boolean;
  /** Whether this column supports grouping into collapsed aggregate rows:
   * a category AND a quantity that may be summed across it. */
  readonly groupable?: boolean;
  /** A category: a column whose values name buckets (an enum lookup column,
   * the Case), so it can be shown as a Slicer. Not `groupable`: filtering
   * interfaces by a category sums nothing, so Interface columns are
   * categories that never group. */
  readonly category?: boolean;
  /** Shown as a Slicer when a tab first opens. The Case column is one on
   * every tab without saying so. */
  readonly defaultSlicer?: boolean;
  /** When grouping is not defensible for this column/tab, why it is refused. */
  readonly groupDisabledReason?: string;
  /** The group-by key this column's toggle sets, when the grouped form lists
   * its buckets under another key. A grouped column that reused this
   * column's key would give one filter two meanings: consumed over this
   * column's values, and ticked from the buckets' names. */
  readonly groupsAs?: string;
  /** How a number column's cells are rounded; missing means quantity. May vary
   * per row where one column mixes kinds (the Selected tab's per-unit
   * generator ratio beside a bus's MW). */
  readonly cellClass?: CellClass | ((row: number) => CellClass);
  /** Individual categorical identities, independent of the scalar display. */
  readonly filterValues?: (row: number) => readonly string[];
  /** A cell's hover text, where a row's cell needs a reason the column
   * does not (a Calculation's Case that cannot be switched). */
  readonly cellTitle?: (row: number) => string | undefined;
  /** The cell is set apart as not applicable to this row. */
  readonly cellMuted?: (row: number) => boolean;
  value(row: number): CellValue;
}

/** The class a column's cell in `row` renders as: the one place the hint is
 * read. */
export function cellClassOf(column: BrowseColumn, row: number): CellClass {
  const hint = column.cellClass;
  if (hint === undefined) return 'quantity';
  return typeof hint === 'function' ? hint(row) : hint;
}

/** One button in a row's actions cell. */
export interface RowAction {
  readonly id: string;
  readonly label: string;
  readonly title?: string;
}

const NO_SWITCHES: readonly undefined[] = Object.freeze([]);

/** What a row's cells say beyond their values, read from the tab that owns
 * the row: its action buttons, and per column a hover title, a muted flag
 * and a switch control. The table carries this on the row's data, so a
 * repaint of the old rows under a new tab never asks the new tab about an
 * old row's index. */
export function rowExtras(
  tab: BrowseTab,
  columns: readonly BrowseColumn[],
  row: number,
): {
  readonly actions: readonly RowAction[];
  readonly titles: readonly (string | undefined)[];
  readonly muted: readonly boolean[];
  readonly switches: readonly (SwitchControl | undefined)[];
} {
  const switchAt = tab.rowSwitches;
  return {
    actions: tab.rowActions?.(row) ?? [],
    titles: columns.map((column) => column.cellTitle?.(row)),
    muted: columns.map((column) => column.cellMuted?.(row) === true),
    // Kind tabs have thousands of rows and no switches: share one array.
    switches: switchAt ? columns.map((column) => switchAt.get(column.key)?.(row)) : NO_SWITCHES,
  };
}

/** The notice to paint on the active tab: only one raised for that tab. */
export function noticeShown(
  notice: { readonly tabId: string; readonly text: string } | null,
  activeId: string,
): { readonly tabId: string; readonly text: string } | null {
  return notice !== null && notice.tabId === activeId ? notice : null;
}

/** One kind's tab, built by that kind's own adapter
 * (`src/tables/generator/ui/browse.ts`). The drawer holds these and knows
 * nothing about what is in them. */
export interface BrowseTab {
  readonly id: string;
  readonly label: string;
  /**
   * Emitted in a DETERMINISTIC order the adapter documents: the drawer sorts
   * on top of it, and identical inputs must produce identical row ids so a
   * re-scope keeps a surviving row's pin and colour.
   */
  readonly rows: readonly BrowseRowRef[];
  readonly columns: readonly BrowseColumn[];
  /** What the tab says about itself (a scope it could not apply, a list it
   * needs). A refusal belongs on the tab that could not do the thing. */
  readonly notes: readonly string[];
  /** e.g. opening editors. */
  readonly actions?: readonly { id: string; label: string }[];
  /** Buttons painted in the row's own last cell; a click reaches the host
   * with the action's id and that row's ref. Row-indexed like a column's
   * `value`, so a transform that drops rows remaps it. */
  readonly rowActions?: (row: number) => readonly RowAction[];
  /** The tab lists a row that has no hours in the hours shown (it has
   * something else to say), so `withoutEmptyRows` leaves it whole. */
  readonly keepsEmptyRows?: true;
  /** Filter keys the grouped build already applied before aggregating, which
   * `visibleRows` skips: a max bound on units is not a max bound on their
   * sum. Absent on an ungrouped tab. */
  readonly consumedFilters?: ReadonlySet<string>;
  /** Controls that rewrite every row, painted on a header's second line and
   * keyed by the column they sit above (the Selected tab's "Switch all"). */
  readonly switches?: ReadonlyMap<string, SwitchControl>;
  /** Controls that rewrite one row, painted in its cell in place of the
   * text, by column key. */
  readonly rowSwitches?: ReadonlyMap<string, (row: number) => SwitchControl | undefined>;
  /** Every row is a pin, so the tick column's header unpins the rows shown. */
  readonly unpinsAll?: true;
}

/** One switch: a native `<select>`, so a focused, closed one steps its
 * options with the arrow keys and skips the disabled ones by itself. */
export interface SwitchControl {
  readonly options: readonly {
    readonly value: string;
    readonly label: string;
    /** Why this option is off, or undefined when it can be chosen. */
    readonly disabled?: string;
  }[];
  readonly value: string;
  /** Why the whole control is off, or undefined when it answers. */
  readonly refusal?: string;
  /** A short phrase painted after the control, for what the switch leaves
   * out ("leaves out 1 Calculation"). */
  readonly note?: string;
  readonly title: string;
  onChange(value: string): void;
}

/** One fixed stat column. `field` is also its slot in a ranked-stats row. */
export interface StatColumn {
  readonly key: string;
  readonly label: string;
  readonly field: keyof StatFields;
  /** `tabs`: hidden on kind and grouped tabs, shown on Selected. `all`:
   * hidden everywhere. The hours count is a whole year on nearly every row,
   * and the signed counts and means are a question asked of some variables,
   * not all; shown, they push the stats that differ off screen. */
  readonly hidden?: 'tabs' | 'all';
  /** The column means the same whichever variable is shown. */
  readonly variableFree?: true;
}

/**
 * The fixed stat columns, in display order. Kind-neutral because the Selected
 * tab finds them by key for every kind. No user-defined threshold columns: a
 * threshold needs a value, unit and comparison, which is a query language.
 */
export const STAT_COLUMNS: readonly StatColumn[] = [
  { key: 'stat.min', label: 'Min', field: 'min' },
  { key: 'stat.max', label: 'Max', field: 'max' },
  { key: 'stat.mean', label: 'Average', field: 'mean' },
  { key: 'stat.sd', label: 'StdDev', field: 'sd' },
  { key: 'stat.p25', label: 'p25', field: 'p25' },
  { key: 'stat.p75', label: 'p75', field: 'p75' },
  { key: 'stat.n', label: 'Hours', field: 'n', hidden: 'tabs', variableFree: true },
  { key: 'stat.nPos', label: 'Count(>0)', field: 'nPos', hidden: 'all' },
  { key: 'stat.nNeg', label: 'Count(<0)', field: 'nNeg', hidden: 'all' },
  { key: 'stat.nZero', label: 'Count(Zeros)', field: 'nZero', hidden: 'all' },
  { key: 'stat.meanPos', label: 'Avg(>0)', field: 'meanPos', hidden: 'all' },
  { key: 'stat.meanNeg', label: 'Avg(<0)', field: 'meanNeg', hidden: 'all' },
];

const STAT_BY_KEY: ReadonlyMap<string, StatColumn> = new Map(
  STAT_COLUMNS.map((stat) => [stat.key, stat]),
);

const COUNT_FIELDS: ReadonlySet<keyof StatFields> = new Set(RANKED_COUNTS);

/**
 * The fields of a stats object the stat columns show, for grouped tabs,
 * which rank a group per row. `StatFields` is exactly the fields shown.
 */
export type StatFields = Omit<RankedRow, 'sum'>;

/** The shown fields of one line's stats and quartiles. */
export function statFields(
  stats: Omit<Stats, 'sum'>,
  quartiles: { p25: number; p75: number },
): StatFields {
  return {
    n: stats.n,
    mean: stats.mean,
    min: stats.min,
    max: stats.max,
    sd: stats.sd,
    p25: quartiles.p25,
    p75: quartiles.p75,
    nPos: stats.nPos,
    nNeg: stats.nNeg,
    nZero: stats.nZero,
    meanPos: stats.meanPos,
    meanNeg: stats.meanNeg,
  };
}

/** Whether a stat column counts hours, so it is a count whatever the tab
 * shows: never a ratio, never rescaled by a "% of range". */
export function isCountStat(key: string): boolean {
  const stat = STAT_BY_KEY.get(key);
  return stat !== undefined && COUNT_FIELDS.has(stat.field);
}

/**
 * What a pin's line is on the charts: drawn, with the stats of exactly what
 * is drawn under the hour filter, or not drawn and why. The Selected tab
 * greys a row only for the second; a pin its kind's tab does not list under
 * the current view (another variable, a group-by undone, a filter moved) is
 * still drawn and still has numbers.
 */
export type PinLine =
  | { readonly drawn: true; readonly stats: StatFields }
  | { readonly drawn: false; readonly reason: string };

/** A resolved line, as much of it as a pin's answer reads. */
export interface ResolvedLine {
  readonly rowId?: string;
  readonly dashed?: boolean;
  readonly values: Float32Array | null;
  readonly refusal?: string;
  readonly stats: Omit<Stats, 'sum'>;
  readonly quantiles: { p25: number; p75: number };
}

/**
 * Each pin's line after a render. `capped` is the series cap's refusal when
 * the render drew nothing; a pin with no line at all had its table removed.
 */
export function pinLines(
  pinIds: readonly string[],
  lines: readonly ResolvedLine[],
  capped?: string,
  /** The click preview took the drawn set past the cap: the pins alone fit,
   * so they are not what to unpin. */
  cappedByPreview = false,
): Map<string, PinLine> {
  const byId = new Map<string, ResolvedLine>();
  for (const line of lines)
    if (!line.dashed && line.rowId !== undefined) byId.set(line.rowId, line);
  const out = new Map<string, PinLine>();
  for (const id of pinIds) {
    const line = byId.get(id);
    if (capped !== undefined) {
      out.set(id, {
        drawn: false,
        reason: cappedByPreview
          ? 'the previewed row takes the charts past the most lines they draw'
          : 'more series are pinned than the charts draw',
      });
    } else if (!line) {
      out.set(id, {
        drawn: false,
        reason: isCalculationRowId(id)
          ? 'its Calculation was deleted'
          : 'its table is no longer loaded',
      });
    } else if (line.values === null) {
      out.set(id, { drawn: false, reason: line.refusal ?? 'refused' });
    } else {
      out.set(id, { drawn: true, stats: statFields(line.stats, line.quantiles) });
    }
  }
  return out;
}

/** One stat column's value in a stats object; NaN is blank. */
export function statValue(stats: StatFields, key: string): number | null {
  const stat = STAT_BY_KEY.get(key);
  if (!stat) return null;
  const value = stats[stat.field];
  return Number.isNaN(value) ? null : value;
}

/** An hours count is an hours cell, whatever the tab's class. */
function statCellClass(stat: StatColumn, cellClass: CellClass): CellClass {
  return isCountStat(stat.key) ? 'hours' : cellClass;
}

function statHidden(stat: StatColumn): true | undefined {
  return stat.hidden ? true : undefined;
}

/** Whether a stat column starts hidden on the Selected tab too. */
export function hiddenOnSelected(key: string): boolean {
  return STAT_BY_KEY.get(key)?.hidden === 'all';
}

/** A ratio's label says it is a percent, so 43 in a Max column is not misread. */
function statLabel(stat: StatColumn, cellClass: CellClass): string {
  return cellClass === 'ratio' && !isCountStat(stat.key) ? `${stat.label} (%)` : stat.label;
}

/**
 * The fixed stat columns over one stats object per row, for GROUPED tabs.
 * `statsOf` returning nothing is a blank row, not a zero: a group with no data
 * has no average.
 */
export function statColumnsFrom(
  statsOf: (row: number) => StatFields | null | undefined,
  cellClass: CellClass = 'quantity',
): BrowseColumn[] {
  return STAT_COLUMNS.map((stat) => ({
    key: stat.key,
    label: statLabel(stat, cellClass),
    kind: 'number' as const,
    computed: true,
    cellClass: statCellClass(stat, cellClass),
    defaultHidden: statHidden(stat),
    value: (row: number) => {
      const stats = statsOf(row);
      return stats ? statValue(stats, stat.key) : null;
    },
  }));
}

/**
 * The fixed stat columns over one `rankedStats` result. NaN becomes `null`
 * here: an absent hour and a zero are different answers.
 */
export function statColumns(
  ranked: Float64Array,
  cellClass: CellClass = 'quantity',
): BrowseColumn[] {
  return STAT_COLUMNS.map((stat) => {
    const slot = RANKED[stat.field];
    return {
      key: stat.key,
      label: statLabel(stat, cellClass),
      kind: 'number' as const,
      computed: true,
      cellClass: statCellClass(stat, cellClass),
      defaultHidden: statHidden(stat),
      value: (row: number) => {
        const value = ranked[row * RANKED_FIELDS + slot];
        return Number.isNaN(value) ? null : value;
      },
    };
  });
}

/**
 * The tab without its rows that have no value in the hours shown, as the Bus
 * and Generator tabs leave out what a table has no hours for: an hour filter
 * that empties a series takes its row with it, and the note counts them. A
 * transform of the built tab, so every kind and its groups follow one rule;
 * the Selected tab is never passed through it, so a pin cannot vanish.
 */
export function withoutEmptyRows(tab: BrowseTab): BrowseTab {
  if (tab.keepsEmptyRows) return tab;
  const hours = tab.columns.find((column) => column.key === 'stat.n');
  if (!hours) return tab;
  const kept: number[] = [];
  for (let row = 0; row < tab.rows.length; row++) {
    if (Number(hours.value(row) ?? 0) > 0) kept.push(row);
  }
  const hidden = tab.rows.length - kept.length;
  if (hidden === 0) return tab;
  const from = (row: number): number => kept[row];
  return {
    ...tab,
    rows: kept.map((row) => tab.rows[row]),
    columns: tab.columns.map((column) => {
      const hint = column.cellClass;
      return {
        ...column,
        value: (row: number) => column.value(from(row)),
        ...(column.filterValues
          ? { filterValues: (row: number) => column.filterValues!(from(row)) }
          : {}),
        ...(typeof hint === 'function' ? { cellClass: (row: number) => hint(from(row)) } : {}),
        ...(column.cellTitle ? { cellTitle: (row: number) => column.cellTitle!(from(row)) } : {}),
        ...(column.cellMuted ? { cellMuted: (row: number) => column.cellMuted!(from(row)) } : {}),
      };
    }),
    notes: [
      ...tab.notes,
      `${hidden} row${hidden === 1 ? '' : 's'} hidden: no values in the hours shown.`,
    ],
    ...(tab.rowSwitches
      ? {
          rowSwitches: new Map(
            [...tab.rowSwitches].map(([key, at]) => [key, (row: number) => at(from(row))] as const),
          ),
        }
      : {}),
    ...(tab.rowActions ? { rowActions: (row: number) => tab.rowActions!(from(row)) } : {}),
  };
}

export type ColumnFilter =
  /** Case-insensitive substring, over the cell as it is displayed. */
  | { readonly kind: 'text'; readonly text: string }
  /** Exact, case-sensitive, over the trimmed displayed cell: what a tick in
   * the checklist means. Not folded into `text`, where "SAMPLE_HYDRO" would
   * also keep "SAMPLE_HYDRO: Pump 1" and a name holding a comma would split. */
  | { readonly kind: 'values'; readonly values: readonly string[] }
  /** Inclusive bounds; `null` means unbounded. */
  | { readonly kind: 'range'; readonly min: number | null; readonly max: number | null };

export interface SortState {
  readonly key: string;
  readonly direction: 'asc' | 'desc';
}

export interface ViewState {
  readonly sort: SortState | null;
  readonly filters: ReadonlyMap<string, ColumnFilter>;
  /** Columns the user explicitly showed or hid, overriding each default. */
  readonly columnOverrides?: ReadonlyMap<string, boolean>;
  /** Column order over hidden and shown columns; visibility filters it. Keys
   * the tab lost are skipped and new keys append, so a changed tab never
   * resets the arrangement. Absent means the adapter's order. */
  readonly columnOrder?: readonly string[];
  /** The column key currently grouped by, or null/undefined when listing individual entities. */
  readonly groupBy?: string | null;
  /** Columns shown as Slicers. Absent means the tab's defaults
   * (`defaultSlicers`). Not saved in a bundle, like the rest of the view. */
  readonly slicers?: ReadonlySet<string>;
}

// ------------------------------------------------------ column visibility
//
// A context column and the group-by column cannot be hidden: each explains
// what the rows are.

/** Whether one column is on screen under this view: the user's override when
 * there is one, otherwise the column's own default. */
export function columnVisible(column: BrowseColumn, view: ViewState): boolean {
  if (column.context || column.key === view.groupBy) return true;
  const override = view.columnOverrides?.get(column.key);
  return override === undefined ? !column.defaultHidden : override;
}

/** Show or hide one column. Hiding clears its filter, so no hidden column
 * silently constrains the rows, and takes its Slicer with it: a default one
 * too, so showing the column again does not bring it back unasked. */
export function setColumnVisible(
  tab: BrowseTab,
  view: ViewState,
  key: string,
  visible: boolean,
): ViewState {
  const overrides = new Map(view.columnOverrides ?? []);
  overrides.set(key, visible);
  let filters = view.filters;
  if (!visible && filters.has(key)) {
    const next = new Map(filters);
    next.delete(key);
    filters = next;
  }
  const sliced = !visible && isSliced(tab, view, key);
  const unsliced = sliced ? setSliced(tab, view, key, false) : view;
  return { ...unsliced, columnOverrides: overrides, filters };
}

// ---------------------------------------------------------------- slicers
//
// A Slicer IS its column's filter, shown as a standing checklist: there is
// one value per column, written by the slicer and the dropdown alike, so
// there is no precedence to explain. A hidden column shows no slicer, since
// its filter is gone.

/** The keys a tab shows as Slicers when the view has chosen none. */
export function defaultSlicers(tab: BrowseTab): ReadonlySet<string> {
  return new Set(
    tab.columns
      .filter(
        (column) => column.category && (column.key === CASE_COLUMN_KEY || column.defaultSlicer),
      )
      .map((column) => column.key),
  );
}

/** Whether `key` is a Slicer under this view, on screen or not. */
export function isSliced(tab: BrowseTab, view: ViewState, key: string): boolean {
  return (view.slicers ?? defaultSlicers(tab)).has(key);
}

/** The columns shown as Slicers, in column order: categories on screen. */
export function slicerColumns(tab: BrowseTab, view: ViewState): BrowseColumn[] {
  const keys = view.slicers ?? defaultSlicers(tab);
  return orderedColumns(tab, view).filter(
    (column) => column.category && keys.has(column.key) && columnVisible(column, view),
  );
}

/** Show or hide one column as a Slicer. The first choice turns the defaults
 * into an explicit set, so dropping the Case slicer keeps it dropped. */
export function setSliced(tab: BrowseTab, view: ViewState, key: string, on: boolean): ViewState {
  const next = new Set(view.slicers ?? defaultSlicers(tab));
  if (on) next.add(key);
  else next.delete(key);
  return { ...view, slicers: next };
}

/** Empty the filter map. Sort, group-by and the column arrangement stay. */
export function clearFilters(view: ViewState): ViewState {
  return { ...view, filters: new Map() };
}

/**
 * Drop the bounds on the columns "% of range" rescales, which are the ones
 * that depend on the variable shown (`dependsOnVariable`). A bound typed as
 * 500 MW means nothing against 85%, and would silently empty the table. The
 * hours count keeps its bound: it is a count either way. Returns `view` when
 * nothing is dropped.
 */
export function dropRescaledBounds(view: ViewState): ViewState {
  const filters = new Map(
    [...view.filters].filter(([key, filter]) => filter.kind !== 'range' || !dependsOnVariable(key)),
  );
  return filters.size === view.filters.size ? view : { ...view, filters };
}

/**
 * What the stat cells of `rows` are in: each row's variable, unit and "% of
 * range", sorted so an order change reads the same. A stat bound is typed
 * against this, so a view shown as something else drops it
 * (`dropRescaledBounds`): a Variable change or a "% of range" toggle.
 * Undefined with no rows, which shows nothing to type a bound against.
 */
export function statsShownAs(
  rows: readonly Pick<BrowseRowRef, 'variable' | 'unit' | 'perUnit'>[],
): string | undefined {
  if (rows.length === 0) return undefined;
  return rows
    .map((row) => `${row.variable}\u0000${row.unit}\u0000${row.perUnit ? '%' : ''}`)
    .sort()
    .join('\u0001');
}

/** `view` with its stat bounds kept when they were typed against what the
 * rows now show, and dropped when not. `typedOn` undefined keeps them. */
export function boundsFollow(
  view: ViewState,
  typedOn: string | undefined,
  shownOn: string | undefined,
): ViewState {
  if (typedOn === undefined || shownOn === undefined || typedOn === shownOn) return view;
  return dropRescaledBounds(view);
}

/** Group by `key`, or by nothing. Sort resets, since a grouped sort key may
 * not exist on the other form; filters and the column arrangement stay. The
 * header's toggle and the notes-row chip both go through here. */
export function setGroupBy(view: ViewState, key: string | null): ViewState {
  return { ...view, groupBy: key, sort: null };
}

/** One notes-row chip: a view state shaping the rows, and the transform that
 * clears it. */
export interface ViewChip {
  readonly key: 'filters' | 'group';
  readonly label: string;
  readonly clear: (view: ViewState) => ViewState;
}

/**
 * The chips for a BUILT tab under its view: one for the filters that shape
 * the rows, one for a group-by the build honoured (a declined one claims
 * nothing). A filter counts when its column is on screen, or when the grouped
 * build consumed it; a hidden column's does not.
 */
export function viewChips(tab: BrowseTab, view: ViewState): ViewChip[] {
  const chips: ViewChip[] = [];
  const byKey = new Map(tab.columns.map((column) => [column.key, column]));
  let filters = 0;
  for (const key of view.filters.keys()) {
    if (shapesRows(tab, view, key, byKey.get(key))) filters++;
  }
  if (filters > 0) {
    const label = `${filters} filter${filters === 1 ? '' : 's'}`;
    chips.push({ key: 'filters', label, clear: clearFilters });
  }
  const groupBy = builtView(tab, view).groupBy;
  if (groupBy) {
    // As the rows name it (Area's `entity` column is its Grouping).
    const named = byKey.get(groupBy)?.label ?? tab.rows[0]?.groupBy ?? groupBy;
    chips.push({
      key: 'group',
      label: `Grouped by ${named}`,
      clear: (view) => setGroupBy(view, null),
    });
  }
  return chips;
}

/** Whether the filter on `key` shapes the rows: its column is on screen, or
 * the grouped build consumed it. A hidden column's filter does not. */
function shapesRows(
  tab: BrowseTab,
  view: ViewState,
  key: string,
  column: BrowseColumn | undefined,
): boolean {
  return !!tab.consumedFilters?.has(key) || (!!column && columnVisible(column, view));
}

/** Columns in view order: stored order for keys that still exist, then new
 * keys in adapter order. */
export function orderedColumns(tab: BrowseTab, view: ViewState): BrowseColumn[] {
  const stored = view.columnOrder;
  if (!stored || stored.length === 0) return [...tab.columns];
  const byKey = new Map(tab.columns.map((column) => [column.key, column]));
  const ordered: BrowseColumn[] = [];
  for (const key of stored) {
    const column = byKey.get(key);
    if (column) {
      ordered.push(column);
      byKey.delete(key);
    }
  }
  for (const column of tab.columns) if (byKey.has(column.key)) ordered.push(column);
  return ordered;
}

/** The columns a tab shows. Paint, chooser and CSV export all read this. */
export function visibleColumns(tab: BrowseTab, view: ViewState): BrowseColumn[] {
  return orderedColumns(tab, view).filter((column) => columnVisible(column, view));
}

/**
 * What the header is built FROM, as one string, so it moves whenever a
 * rebuild would look different: the VISIBLE keys, plus every cell state such
 * as the group control. Picking Load after LMP keeps the same column keys,
 * so keys alone would leave stale disabled buttons. Sort arrows and filter
 * marks repaint in place and stay out of it. Asserted in
 * `tests/test_browse.mjs`.
 */
export function headerSignature(tab: BrowseTab, view: ViewState): string {
  const parts = [tab.id, view.groupBy ?? '', tab.rowActions ? 'actions' : ''];
  for (const column of visibleColumns(tab, view)) {
    parts.push(
      column.key,
      column.label,
      column.kind,
      column.computed ? '1' : '0',
      column.context ? '1' : '0',
      column.groupable ? '1' : '0',
      column.groupDisabledReason ?? '',
    );
    const control = tab.switches?.get(column.key);
    if (control) {
      parts.push(control.value, control.refusal ?? '', control.title, control.note ?? '');
      for (const option of control.options) {
        parts.push(option.value, option.label, option.disabled ?? '');
      }
    }
  }
  // A separator no key, label or sentence contains.
  return parts.join('\u0000');
}

/** Move one column to `at` among the on-screen columns. The written order
 * covers hidden columns too, so an unhidden column returns to its place. */
export function moveColumnTo(tab: BrowseTab, view: ViewState, key: string, at: number): ViewState {
  const full = orderedColumns(tab, view);
  if (!full.some((column) => column.key === key)) return view;
  const rest = full.filter((column) => column.key !== key);
  const shown = rest.filter((column) => columnVisible(column, view));
  const target = Math.max(0, Math.min(at, shown.length));
  const keys: string[] = [];
  let passed = 0;
  for (const column of rest) {
    if (columnVisible(column, view)) {
      if (passed === target) keys.push(key);
      passed++;
    }
    keys.push(column.key);
  }
  if (passed === target) keys.push(key);
  return { ...view, columnOrder: keys };
}

/**
 * The text a cell shows, which is also what a text filter matches: the filter
 * follows what the eye reads. Rounding is paint-only. Separators are pinned to
 * en-US so a filter's match does not depend on the host locale.
 */
export function displayCell(value: CellValue, cellClass: CellClass = 'quantity'): string {
  if (value === null) return '';
  if (typeof value === 'number') {
    if (Number.isNaN(value)) return '';
    if (cellClass === 'ratio') {
      const percent = Math.round(value * 100);
      // Non-zero must not display as 0%.
      if (value !== 0 && percent === 0) return value > 0 ? '<1%' : '>-1%';
      return `${percent}%`;
    }
    if (cellClass === 'count') return String(Math.round(value));
    if (cellClass === 'hours') return Math.round(value).toLocaleString('en-US');
    const whole = Math.round(value);
    // Non-zero must not display as 0.
    if (value !== 0 && whole === 0) return value > 0 ? '<1' : '>-1';
    // -0 (a reversed member's zero) reads as 0; en-US would print "-0".
    return (whole === 0 ? 0 : whole).toLocaleString('en-US');
  }
  return value;
}

/** The pieces of a typed text filter, as typed; commas and newlines separate. */
function textPieces(text: string): string[] {
  return text
    .split(/[\n,]+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
}

/** The lowercased pieces of a typed text filter. */
export function textTokens(text: string): string[] {
  return textPieces(text).map((t) => t.toLowerCase());
}

/** Whether a cell's displayed text contains any typed piece. No pieces keeps it. */
export function containsAnyToken(tokens: readonly string[], cell: string): boolean {
  if (tokens.length === 0) return true;
  const lower = cell.toLowerCase();
  return tokens.some((token) => lower.includes(token));
}

/**
 * A blank cell as a checklist names it. In a `values` filter a blank is the
 * empty string, which is what a blank cell displays, so ticking it keeps the
 * blank rows with no rule of its own.
 */
export const BLANK_LABEL = '(blank)';

/** A checklist value as it is read: the blank named, any other as itself. */
export function valueLabel(value: string): string {
  return value === '' ? BLANK_LABEL : value;
}

/** Filters are replaced, never mutated, so a set or token list per filter
 * object holds. */
const valueSets = new WeakMap<ColumnFilter, ReadonlySet<string>>();
const tokenLists = new WeakMap<ColumnFilter, readonly string[]>();

function passes(
  filter: ColumnFilter,
  value: CellValue,
  cellClass: CellClass = 'quantity',
): boolean {
  if (filter.kind === 'text') {
    let tokens = tokenLists.get(filter);
    if (!tokens) tokenLists.set(filter, (tokens = textTokens(filter.text)));
    return containsAnyToken(tokens, displayCell(value, cellClass));
  }
  if (filter.kind === 'values') {
    let set = valueSets.get(filter);
    if (!set) valueSets.set(filter, (set = new Set(filter.values)));
    return set.has(displayCell(value, cellClass).trim());
  }
  if (filter.min === null && filter.max === null) return true;
  // A blank cell fails a bound rather than sorting in at zero.
  if (typeof value !== 'number' || Number.isNaN(value)) return false;
  // A bound is typed in the units shown: 80 on a ratio column is 80%. The
  // scaling must not move a value off the bound it sits on (0.29 * 100 is
  // 28.999999999999996), so it keeps 12 significant digits. The comparison is
  // with the value, not the rounded cell: rounding is paint-only.
  const shown = cellClass === 'ratio' ? Number((value * 100).toPrecision(12)) : value;
  if (filter.min !== null && shown < filter.min) return false;
  if (filter.max !== null && shown > filter.max) return false;
  return true;
}

/** Categorical identities; only scalar cells trim their displayed value. */
export function columnFilterValues(column: BrowseColumn, row: number): readonly string[] {
  if (column.filterValues) {
    const values = column.filterValues(row);
    return values.length ? values : [''];
  }
  return [displayCell(column.value(row), cellClassOf(column, row)).trim()];
}

function columnPasses(column: BrowseColumn, row: number, filter: ColumnFilter): boolean {
  if (column.filterValues && filter.kind !== 'range') {
    return columnFilterValues(column, row).some((value) => passes(filter, value));
  }
  return passes(filter, column.value(row), cellClassOf(column, row));
}

/** Membership is categorical without defining disjoint aggregation buckets. */
export function membershipColumn(
  key: string,
  label: string,
  values: (row: number) => readonly string[],
): BrowseColumn {
  return {
    key,
    label,
    kind: 'text',
    computed: false,
    category: true,
    defaultHidden: true,
    filterValues: values,
    value: (row) => values(row).join('; ') || null,
  };
}

/**
 * The filters one pass evaluates. Skipped: keys the build consumed (asking
 * them of the aggregate is a different question), keys with no column (a
 * stale key must not empty the table), and hidden columns.
 */
function activeFilters(
  tab: BrowseTab,
  view: ViewState,
  skip?: ReadonlySet<string>,
): { column: BrowseColumn; filter: ColumnFilter }[] {
  const byKey = new Map(tab.columns.map((column) => [column.key, column]));
  const active: { column: BrowseColumn; filter: ColumnFilter }[] = [];
  for (const [key, filter] of view.filters) {
    if (skip?.has(key)) continue;
    const column = byKey.get(key);
    if (column && columnVisible(column, view)) active.push({ column, filter });
  }
  return active;
}

/**
 * Labels of the column filters removing rows from this tab, so an empty
 * table can say why. Filters are remembered per tab, so switching variable
 * can leave a Case filter that keeps nothing. Unlike `activeFilters`, a key
 * the build consumed is included: it chose which rows exist.
 */
export function filteringColumnLabels(tab: BrowseTab, view: ViewState): string[] {
  const byKey = new Map(tab.columns.map((column) => [column.key, column]));
  const labels: string[] = [];
  for (const key of view.filters.keys()) {
    const column = byKey.get(key);
    if (column && shapesRows(tab, view, key, column)) labels.push(column.label);
  }
  return labels;
}

/**
 * The rows a tab shows, filtered and sorted, as indexes into `tab.rows`.
 * Blanks sort last in both directions, and ties break on row index so the
 * order is stable.
 */
export function visibleRows(tab: BrowseTab, view: ViewState): Int32Array {
  const byKey = new Map(tab.columns.map((column) => [column.key, column]));
  const active = activeFilters(tab, view, tab.consumedFilters);

  const kept: number[] = [];
  outer: for (let row = 0; row < tab.rows.length; row++) {
    for (const { column, filter } of active) {
      if (!columnPasses(column, row, filter)) continue outer;
    }
    kept.push(row);
  }

  const sortColumn = view.sort ? byKey.get(view.sort.key) : undefined;
  if (view.sort && sortColumn) {
    const sign = view.sort.direction === 'asc' ? 1 : -1;
    const blank = (value: CellValue): boolean =>
      value === null || (typeof value === 'number' && Number.isNaN(value));
    // Each value read once: a grouped column's value is a join or a stats pass.
    const values = new Map(kept.map((row) => [row, sortColumn.value(row)]));
    kept.sort((a, b) => {
      const va = values.get(a) as CellValue;
      const vb = values.get(b) as CellValue;
      const aBlank = blank(va);
      const bBlank = blank(vb);
      if (aBlank || bBlank) return aBlank === bBlank ? a - b : aBlank ? 1 : -1;
      if (typeof va === 'number' && typeof vb === 'number') {
        return va === vb ? a - b : va < vb ? -sign : sign;
      }
      const compared = String(va).localeCompare(String(vb), undefined, { numeric: true });
      return compared === 0 ? a - b : compared < 0 ? -sign : sign;
    });
  }

  return Int32Array.from(kept);
}

// ------------------------------------------- filter context into a group
//
// Grouping drops the columns a filter was written against, and a filter
// must never quietly stop constraining the sums. These three functions are
// the kind-neutral mechanism: no kind learns what a filter is.

/** One constraint a grouped row was built under, as the row itself carries
 * it: the column's key and label, the text the context cell shows, and the
 * filter itself. Field names and shapes are bundle wire format. */
export interface FilterContextEntry {
  readonly key: string;
  readonly label: string;
  readonly constraint: string;
  /** The filter as the tab held it, so a pin can test it again on its
   * bucket's members now. `null` when it could not be stored or read back
   * (a NaN bound would reach JSON as `null`, which means unbounded); absent
   * on an entry from an older build, which saved only the text. */
  readonly filter?: ColumnFilter | null;
  /** What the filtered column measured when the constraint was chosen,
   * stamped at freeze on every filter whose cells depend on the variable,
   * and on the Hours: "Max ≥ 500" on Load says nothing about Generation, nor
   * over July about the year. `case` is the Case's NAME (the key a by-Case
   * bucket's row id holds, which a rename in Contents leaves alone), not its
   * id: ids are minted fresh on restore, so a name needs no remap. Do not
   * "fix" it to an id. `perUnit` is written only when the cells were
   * "% of range"; `hours` only when an hour filter was set, absent meaning
   * every hour. */
  readonly chosenOn?: ChosenOn;
  /** The Condition's name when the filter was chosen with one on, as text, so
   * it needs no remap. Its `filter` is then `null`: the hours it was tested
   * over are not saved, so the pin draws the members it was pinned with. */
  readonly condition?: string;
}

export interface ChosenOn {
  readonly variable: string;
  readonly unit: string;
  readonly case?: string;
  readonly perUnit?: true;
  readonly hours?: ChosenHours;
}

const has = (value: object, key: string): boolean => Object.hasOwn(value, key);
const onlyKeys = (value: object, keys: readonly string[]): boolean =>
  Object.keys(value).every((key) => keys.includes(key));
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isBound = (value: unknown): value is number | null =>
  value === null || (typeof value === 'number' && Number.isFinite(value));

/** A saved column filter, read strictly: undefined for anything a tab could
 * not have held. Restore reads every saved filter through it, since one that
 * reaches `passes` unread can keep every row (an unknown kind) or throw (a
 * numeric text). */
export function readColumnFilter(value: unknown): ColumnFilter | undefined {
  if (!isRecord(value)) return undefined;
  if (value.kind === 'text') {
    if (!onlyKeys(value, ['kind', 'text']) || typeof value.text !== 'string') return undefined;
    return { kind: 'text', text: value.text };
  }
  if (value.kind === 'values') {
    const values = value.values;
    if (!onlyKeys(value, ['kind', 'values']) || !Array.isArray(values)) return undefined;
    if (!values.every((entry) => typeof entry === 'string')) return undefined;
    return { kind: 'values', values: values as string[] };
  }
  if (value.kind === 'range') {
    if (!onlyKeys(value, ['kind', 'min', 'max']) || !has(value, 'min') || !has(value, 'max'))
      return undefined;
    if (!isBound(value.min) || !isBound(value.max)) return undefined;
    return { kind: 'range', min: value.min, max: value.max };
  }
  return undefined;
}

const SEASONS: readonly string[] = SEASON_NAMES;
const TOUS: readonly string[] = TOU_LABELS;
const HOUR_KEYS = ['years', 'dates', 'hoursOfDay', 'daysOfWeek', 'seasons', 'tou'] as const;

/** A non-empty array whose every entry passes: an empty one is unreadable,
 * since a set field means some values and never none. */
function listOf<T>(value: unknown, ok: (entry: unknown) => entry is T): T[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || !value.every(ok)) return undefined;
  return value as T[];
}
const integerIn =
  (lo: number, hi: number) =>
  (entry: unknown): entry is number =>
    Number.isInteger(entry) && (entry as number) >= lo && (entry as number) <= hi;
const among =
  (names: readonly string[]) =>
  (entry: unknown): entry is string =>
    typeof entry === 'string' && names.includes(entry);
const isDayRun = (entry: unknown): entry is [number, number] =>
  Array.isArray(entry) &&
  entry.length === 2 &&
  integerIn(0, YEAR_SLOT_DAYS - 1)(entry[0]) &&
  integerIn(0, YEAR_SLOT_DAYS - 1)(entry[1]) &&
  entry[0] <= entry[1];

/** Saved hour filters, read strictly; undefined when any field is not one
 * the rail could have set. */
function readChosenHours(value: unknown): ChosenHours | undefined {
  if (!isRecord(value) || !onlyKeys(value, HOUR_KEYS)) return undefined;
  const fields: [string, unknown][] = [];
  for (const key of HOUR_KEYS) {
    if (!has(value, key)) continue;
    const raw = value[key];
    const read =
      key === 'years'
        ? listOf(raw, Number.isInteger as (entry: unknown) => entry is number)
        : key === 'dates'
          ? listOf(raw, isDayRun)
          : key === 'hoursOfDay'
            ? listOf(raw, integerIn(1, 24))
            : key === 'daysOfWeek'
              ? listOf(raw, integerIn(0, 6))
              : key === 'seasons'
                ? listOf(raw, among(SEASONS))
                : listOf(raw, among(TOUS));
    if (read === undefined) return undefined;
    fields.push([key, read]);
  }
  if (fields.length === 0) return undefined;
  return Object.fromEntries(fields) as ChosenHours;
}

/** A saved `chosenOn`, read strictly: undefined for any field this build
 * would not have written. */
export function readChosenOn(value: unknown): ChosenOn | undefined {
  if (!isRecord(value)) return undefined;
  if (!onlyKeys(value, ['variable', 'unit', 'case', 'perUnit', 'hours'])) return undefined;
  if (typeof value.variable !== 'string' || typeof value.unit !== 'string') return undefined;
  if (has(value, 'case') && typeof value.case !== 'string') return undefined;
  if (has(value, 'perUnit') && value.perUnit !== true) return undefined;
  const hours = has(value, 'hours') ? readChosenHours(value.hours) : undefined;
  if (has(value, 'hours') && hours === undefined) return undefined;
  return {
    variable: value.variable,
    unit: value.unit,
    ...(typeof value.case === 'string' ? { case: value.case } : {}),
    ...(value.perUnit === true ? { perUnit: true as const } : {}),
    ...(hours ? { hours } : {}),
  };
}

/** How a frozen constraint finds the Case it was chosen in. */
export interface CaseNames {
  /** A Case's name, by id. */
  nameOf(caseId: string): string | undefined;
  /** What the Case with this name reads as now; the name itself when none. */
  labelOfName(name: string): string;
}

/** The Hours column's key: variable-free, yet its count is the Case's and
 * the hour filter's, so a filter on it is stamped like a stat's. */
const HOURS_KEY = 'stat.n';

/** Whether a filter on this column depends on the variable shown: the stats
 * do; a list attribute, a group count and the hour count do not. By key,
 * so pins frozen before `chosenOn` existed are judged the same way. */
export function dependsOnVariable(key: string): boolean {
  const stat = STAT_BY_KEY.get(key);
  return key === 'stat.cf' || (stat !== undefined && !stat.variableFree);
}

/** A frozen constraint as the pin now reads it: with what it was chosen on
 * when that is no longer what the pin shows. One text for the legend, the
 * Selected tab and its CSV. A filter whose cells do not depend on the
 * variable (the Hours) names only the Case it was chosen in. Given the hours
 * shown, it names the hours the filter was chosen over when they differ, so
 * a member showing a Max below its bound has its reason on the row. */
export function pinnedConstraint(
  entry: FilterContextEntry,
  ref: Pick<BrowseRowRef, 'variable' | 'unit' | 'caseId'>,
  cases: CaseNames,
  shown?: Filters,
): string {
  // Read, not trusted: a bundle's `chosenOn` reaches here as it was saved.
  const chosen = readChosenOn(entry.chosenOn);
  if (!chosen) return entry.constraint;
  const parts: string[] = [];
  if (chosen.case !== undefined && chosen.case !== cases.nameOf(ref.caseId)) {
    parts.push(`in ${cases.labelOfName(chosen.case)}`);
  }
  if (dependsOnVariable(entry.key)) {
    if (chosen.variable !== ref.variable) parts.push(`on ${chosen.variable}`);
    if (chosen.unit !== ref.unit && (chosen.unit === '%' || ref.unit === '%')) {
      parts.push(`in ${chosen.unit}`);
    }
  }
  // An entry an older build stamped carries no filter, and its hours were
  // never recorded, so nothing is said about them.
  const under = chosenUnder(entry);
  if (shown && entry.filter !== undefined) {
    const hours = filtersOfChosen(chosen.hours);
    // An entry that names its own Condition is compared on the rail's other
    // filters, or it would read "over all hours, under Condition …".
    const now = under === undefined ? shown : { ...shown, condition: null };
    if (filtersKey(hours) !== filtersKey(now)) parts.push(`over ${filtersLabel(hours)}`);
  }
  if (under !== undefined) parts.push(`under Condition ${under}`);
  return parts.length === 0 ? entry.constraint : `${entry.constraint} (chosen ${parts.join(', ')})`;
}

/** The text that states a filter on screen; a range states its bounds. */
export function filterConstraint(
  filter: ColumnFilter,
  column?: Pick<BrowseColumn, 'filterValues'>,
): string {
  if (filter.kind === 'text') {
    const raw = filter.text.trim();
    const tokens = textPieces(raw);
    if (tokens.length <= 1) return `contains ${raw}`;
    return `contains any of (${tokens.join(', ')})`;
  }
  if (filter.kind === 'values') {
    // Ticks are a set (`sameFilter`), so they are stated in one order, or a
    // held build and a fresh one would say one filter two ways. A blank reads
    // last, as the checklist lists it.
    const named = [...new Set(filter.values)]
      .sort((a, b) =>
        a === '' || b === ''
          ? Number(a === '') - Number(b === '')
          : a.localeCompare(b, undefined, { numeric: true }),
      )
      .map(valueLabel);
    if (column?.filterValues) return `in any of (${named.join(', ')})`;
    if (named.length === 1) return `is ${named[0]}`;
    return `is any of (${named.join(', ')})`;
  }
  if (filter.min !== null && filter.max !== null) return `${filter.min} – ${filter.max}`;
  if (filter.min !== null) return `≥ ${filter.min}`;
  if (filter.max !== null) return `≤ ${filter.max}`;
  return '';
}

/**
 * The column key every kind's Case column carries. `view.groupBy` is a column
 * key while a grouped row's `groupBy` is the bucket name (`CASE_GROUP_BY` in
 * src/series/model.ts): two strings for one thing, so both are constants.
 */
export const CASE_COLUMN_KEY = 'case';

/**
 * The (case, slot, entity) key a grouped build probes a kept row by.
 * NUL-separated because a name may contain any printable character. Not the
 * row id, which carries presentation suffixes both sides would have to strip.
 */
export function browseJoinKey(caseId: string, slotKey: string, entity: string | number): string {
  return `${caseId}\u0000${slotKey}\u0000${entity}`;
}

/** Whether any filter narrows `tab` under `view`: exactly when `keptRowKeys`
 * would return a set. */
export function hasActiveFilter(tab: BrowseTab, view: ViewState): boolean {
  return activeFilters(tab, view).length > 0;
}

/** Two filters that keep the same rows. A checklist's ticks are a set, so
 * the order they were ticked in is not a change. */
export function sameFilter(a: ColumnFilter, b: ColumnFilter): boolean {
  if (a.kind === 'text' && b.kind === 'text') return a.text === b.text;
  if (a.kind === 'values' && b.kind === 'values') {
    const ticked = new Set(a.values);
    return ticked.size === new Set(b.values).size && b.values.every((v) => ticked.has(v));
  }
  if (a.kind === 'range' && b.kind === 'range') return a.min === b.min && a.max === b.max;
  return false;
}

/** Two filter maps that keep the same rows (`sameFilter` per column). */
export function sameFilters(
  a: ReadonlyMap<string, ColumnFilter>,
  b: ReadonlyMap<string, ColumnFilter>,
): boolean {
  if (a.size !== b.size) return false;
  for (const [key, filter] of a) {
    const other = b.get(key);
    if (!other || !sameFilter(filter, other)) return false;
  }
  return true;
}

/** A built tab's rows by id and columns by key. */
export interface TabIndex {
  readonly rows: ReadonlyMap<string, number>;
  readonly columns: ReadonlyMap<string, BrowseColumn>;
}

const tabIndexes = new WeakMap<BrowseTab, TabIndex>();

/** `tab`'s index, made once per build and held as long as the build is, so
 * a lookup by pin costs the pins, not the rows. A row id listed twice
 * answers with its last row. */
export function tabIndex(tab: BrowseTab): TabIndex {
  let index = tabIndexes.get(tab);
  if (!index) {
    const rows = new Map<string, number>();
    tab.rows.forEach((row, at) => rows.set(row.id, at));
    index = { rows, columns: new Map(tab.columns.map((column) => [column.key, column])) };
    tabIndexes.set(tab, index);
  }
  return index;
}

/** The keep-set a grouped build consumes: join keys of the ungrouped rows
 * that pass the filters. Undefined when no filter applies. */
export function keptRowKeys(base: BrowseTab, view: ViewState): ReadonlySet<string> | undefined {
  const active = activeFilters(base, view);
  if (active.length === 0) return undefined;
  const kept = new Set<string>();
  outer: for (let row = 0; row < base.rows.length; row++) {
    for (const { column, filter } of active) {
      if (!columnPasses(column, row, filter)) continue outer;
    }
    kept.add(browseJoinKey(base.rows[row].caseId, base.rows[row].slotKey, base.rows[row].entity));
  }
  return kept;
}

/**
 * Whether a build asked for a group-by answered with ungrouped rows, as it
 * does for a quantity that cannot be summed (the group-by stays remembered).
 * Treating that as grouped would skip the filters, freeze a false context
 * into pins and label the CSV "Grouped by". An empty tab answers false.
 */
export function declinedGroupBy(tab: BrowseTab): boolean {
  return tab.rows.length > 0 && !tab.rows.some((row) => row.groupBy !== undefined);
}

/** The view a tab was actually built under: a declined group-by dropped, so
 * paint and export match the rows. The remembered view is left unchanged. */
export function builtView(tab: BrowseTab, view: ViewState): ViewState {
  return view.groupBy && declinedGroupBy(tab) ? { ...view, groupBy: null } : view;
}

/**
 * Restate on a grouped tab the filters its build consumed: a context column
 * per filter, frozen onto each row for pins, plus `consumedFilters` so the
 * post-pass skips them. `base` is the ungrouped tab. A filter on a
 * grouped-only column stays with the post-pass.
 */
export function carryFilterContext(
  tab: BrowseTab,
  base: BrowseTab,
  view: ViewState,
  shown?: Filters,
  cases?: Pick<CaseNames, 'nameOf'>,
): BrowseTab {
  const consumed = activeFilters(base, view);
  if (consumed.length === 0) return tab;
  const context: FilterContextEntry[] = consumed.map(({ column, filter }) => ({
    key: column.key,
    label: column.label,
    constraint: filterConstraint(filter, column),
    filter: readColumnFilter(filter) ?? null,
  }));
  const hours = shown ? chosenHoursOf(shown) : undefined;
  /** Each filter with what it was chosen on in this row's Case: the rows of
   * one grouped tab sit in different Cases. */
  const stampedFor = (row: BrowseRowRef): FilterContextEntry[] => {
    const caseName = cases?.nameOf(row.caseId);
    const chosenOn: ChosenOn = {
      variable: row.variable,
      unit: row.unit,
      ...(caseName !== undefined ? { case: caseName } : {}),
      ...(row.perUnit ? { perUnit: true as const } : {}),
      ...(hours ? { hours } : {}),
    };
    // Only a stamped entry depends on the hours, so only it is frozen by a
    // Condition; the rest are tested over every hour and stay live.
    const frozen = shown?.condition ? { filter: null, condition: shown.condition.name } : {};
    return context.map((entry) =>
      dependsOnVariable(entry.key) || entry.key === HOURS_KEY
        ? { ...entry, chosenOn, ...frozen }
        : entry,
    );
  };
  const contextColumns: BrowseColumn[] = context.map((entry) => ({
    // Prefixed: grouping BY a filtered column puts that column's key on the
    // grouped tab already.
    key: `context.${entry.key}`,
    label: `${entry.label} (filter)`,
    kind: 'text',
    computed: true,
    context: true,
    value: () => entry.constraint,
  }));
  return {
    ...tab,
    // A bucket's label loses its count, which went stale with the next list;
    // its id is rebuilt on the filters it now carries.
    rows: tab.rows.map((row) =>
      withRowId({
        ...row,
        ...(relabels(row) ? { label: row.groupValue } : {}),
        filterContext: stampedFor(row),
      }),
    ),
    columns: [...tab.columns, ...contextColumns],
    consumedFilters: new Set(consumed.map(({ column }) => column.key)),
  };
}

// ---------------------------------------------------------------- selection

/**
 * What is drawn, and in what colour. A click PREVIEWS (transient) and the
 * checkbox PINS. A pin's colour is held for its life: unpinning one series
 * must never recolour others, so the store hands out the lowest free palette
 * colour and reclaims it on unpin.
 */
export interface SelectionEntry {
  readonly ref: BrowseRowRef;
  readonly color: string;
}

export interface SelectionStore {
  /** Pinned rows in pin order, which is the order they were found in. */
  list(): SelectionEntry[];
  previewed(): BrowseRowRef | null;
  isPinned(id: string): boolean;
  colorOf(id: string): string | undefined;
  /** Pin a row. Any change to the pinned set drops the preview. */
  pin(ref: BrowseRowRef): void;
  unpin(id: string): void;
  toggle(ref: BrowseRowRef): void;
  /** Replace the preview. Previewing a pinned row clears the preview instead. */
  preview(ref: BrowseRowRef | null): void;
  restore(entries: readonly SelectionEntry[]): void;
}

/**
 * A pin as a bundle stores it: by index into the manifest's `cases` (or, for
 * a Calculation, into its `calculations`), never a live id (a restore mints
 * fresh ids). The row id is rebuilt from the restored Case or Calculation.
 * An older build skips a pin with no `case`, so a Calculation pin costs it
 * only that pin.
 */
export type SavedPin = SavedCasePin | SavedCalculationPin;
export interface SavedCasePin {
  /** Index into the bundle manifest's `cases`. */
  readonly case: number;
  readonly ref: Omit<BrowseRowRef, 'id' | 'caseId'>;
  readonly color: string;
}
export interface SavedCalculationPin {
  /** Index into the bundle manifest's `calculations`. */
  readonly calculation: number;
  readonly perUnit?: true;
  readonly color: string;
}

/** A narrowed bucket reads as its value alone: it freezes no member count.
 * A by-Case bucket's label is read through `rowSubject`'s prefix rule. */
function relabels(ref: Pick<BrowseRowRef, 'groupBy' | 'groupValue' | 'members'>): boolean {
  return (
    ref.groupBy !== undefined &&
    ref.groupBy !== CASE_GROUP_BY &&
    ref.members !== undefined &&
    typeof ref.groupValue === 'string'
  );
}

/** A saved filter context with every entry's filter and stamp read: an
 * entry carrying one this build cannot read keeps `filter: null`, so the pin
 * draws its stored members rather than test a broken filter. */
function readContext(context: unknown): FilterContextEntry[] | undefined {
  // A context that is not a list is dropped: the pin draws its stored
  // members, as an unfiltered frozen group does.
  if (!Array.isArray(context)) return undefined;
  return context.map((entry) => {
    const object = entryOf(entry);
    // A filter is there but unreadable: the pin draws its stored members.
    if (!object) return { key: '', label: '', constraint: '', filter: null };
    const badFilter = has(object, 'filter') && readColumnFilter(object.filter) === undefined;
    const badStamp = has(object, 'chosenOn') && readChosenOn(object.chosenOn) === undefined;
    return (badFilter || badStamp ? { ...object, filter: null } : entry) as FilterContextEntry;
  });
}

/** Drop the fields a restore rebuilds, so a saved ref cannot carry them. */
function storedRef(ref: BrowseRowRef): SavedCasePin['ref'] {
  // A saved ref never carries `caseName`: the Case is the pin's index.
  const { id, caseId, caseName, ...rest } = ref as BrowseRowRef & { caseName?: string };
  return rest;
}

/** Live pins as a bundle stores them. `caseIds` and `calcIds` are the
 * bundle's Case and Calculation lists in manifest order; a pin whose Case or
 * Calculation the bundle does not carry is not saved, since nothing could
 * restore it. */
export function savePins(
  entries: readonly SelectionEntry[],
  caseIds: readonly string[],
  calcIds: readonly string[] = [],
): SavedPin[] {
  const out: SavedPin[] = [];
  for (const entry of entries) {
    if (entry.ref.kind === CALC_KIND) {
      const id = calcIdOf(entry.ref);
      const index = id === undefined ? -1 : calcIds.indexOf(id);
      if (index >= 0) {
        out.push({
          calculation: index,
          ...(entry.ref.perUnit ? { perUnit: true as const } : {}),
          color: entry.color,
        });
      }
      continue;
    }
    const index = caseIds.indexOf(entry.ref.caseId);
    if (index >= 0) out.push({ case: index, ref: storedRef(entry.ref), color: entry.color });
  }
  return out;
}

/** Whether a saved ref's fields have the types every reader of a ref assumes
 * (`rowIdOf`, `rowSubject`), so a crafted value is refused at restore rather
 * than throwing in a restore or a draw. */
function wellTypedRef(ref: Record<string, unknown>): boolean {
  const text = (value: unknown): boolean => typeof value === 'string';
  const optional = (value: unknown): boolean => value === undefined || text(value);
  return (
    text(ref.kind) &&
    text(ref.slotKey) &&
    text(ref.variable) &&
    text(ref.unit) &&
    (text(ref.entity) || (typeof ref.entity === 'number' && Number.isFinite(ref.entity))) &&
    optional(ref.label) &&
    optional(ref.groupBy) &&
    optional(ref.groupValue)
  );
}

/**
 * Saved pins resolved against the Cases a restore made (index i is the Case
 * from `manifest.cases[i]`): the ONE place a saved pin meets a live id. A
 * Calculation pin is rebuilt by `calcRefOf` from its index; a Case pin whose
 * ref claims to be a Calculation is skipped, since it would take a
 * Calculation pin's row id and draw one series twice.
 */
export function restorePins(
  saved: readonly SavedPin[],
  cases: readonly { readonly id: string }[],
  calcRefOf: (index: number, perUnit: boolean) => BrowseRowRef | undefined = () => undefined,
  said?: string[],
): SelectionEntry[] {
  const out: SelectionEntry[] = [];
  // A bundle is untrusted: a pin that is not a well-formed entry is counted
  // and left out, one line for all of them. An index past the Cases this
  // restore made is a silent drop, as is a Calculation that did not restore.
  let unreadable = 0;
  const finish = (): SelectionEntry[] => {
    if (unreadable > 0) {
      said?.push(
        `${unreadable} saved ${unreadable === 1 ? 'pin' : 'pins'} could not be read and ${unreadable === 1 ? 'was' : 'were'} left out.`,
      );
    }
    return out;
  };
  if (!Array.isArray(saved)) {
    unreadable = 1;
    return finish();
  }
  for (const pin of saved) {
    if (typeof pin !== 'object' || pin === null || typeof pin.color !== 'string') {
      unreadable++;
      continue;
    }
    const named = (pin as { calculation?: unknown }).calculation;
    if (named !== undefined) {
      if (typeof named !== 'number' || !Number.isInteger(named)) {
        unreadable++;
        continue;
      }
      const ref = calcRefOf(named, (pin as SavedCalculationPin).perUnit === true);
      if (ref) out.push({ ref, color: pin.color });
      continue;
    }
    const casePin = pin as SavedCasePin;
    if (
      !Number.isInteger(casePin.case) ||
      !isRecord(casePin.ref) ||
      casePin.ref.kind === CALC_KIND ||
      !wellTypedRef(casePin.ref)
    ) {
      unreadable++;
      continue;
    }
    const owner = cases[casePin.case];
    if (!owner) continue;
    // Fields replaced in place, so a re-save writes them in their saved order.
    const ref: Record<string, unknown> = { ...casePin.ref, caseId: owner.id };
    // Members that are not a list of entities draw none, never the whole
    // group; a narrowed pin's filters are then not tested either, so it
    // draws that empty list and says its filter could not be read.
    const badMembers = has(ref, 'members') && readMembers(ref.members) === undefined;
    if (badMembers) ref.members = [];
    if (has(ref, 'filterContext')) {
      const context = readContext(ref.filterContext);
      if (context === undefined) delete ref.filterContext;
      else ref.filterContext = badMembers ? context.map((e) => ({ ...e, filter: null })) : context;
    }
    const read = ref as unknown as BrowseRowRef;
    if (relabels(read)) ref.label = read.groupValue;
    out.push({ ref: withRowId(read), color: casePin.color });
  }
  return finish();
}

export function createSelection(
  palette: readonly string[] = CASE_COLORS,
  resolveSemanticColor?: (ref: BrowseRowRef) => string | undefined,
): SelectionStore {
  const pinned = new Map<string, SelectionEntry>();
  let previewRef: BrowseRowRef | null = null;

  const nextColor = (ref: BrowseRowRef): string => {
    const semantic = resolveSemanticColor?.(ref);
    if (semantic) return semantic;
    const taken = new Set([...pinned.values()].map((entry) => entry.color));
    const free = palette.find((color) => !taken.has(color));
    // Past ten pins the palette repeats. Stated, not prevented: the tool does
    // not limit what an analyst may look at.
    return free ?? palette[pinned.size % palette.length];
  };

  return {
    list: () => [...pinned.values()],
    previewed: () => previewRef,
    isPinned: (id) => pinned.has(id),
    colorOf: (id) => pinned.get(id)?.color,
    // A change to the pinned set ends the preview: a preview has no swatch
    // or Selected row, so leaving it drawn would show an unexplained line.
    pin(ref: BrowseRowRef): void {
      if (pinned.has(ref.id)) return;
      pinned.set(ref.id, { ref, color: nextColor(ref) });
      previewRef = null;
    },
    unpin(id: string): void {
      if (pinned.delete(id)) previewRef = null;
    },
    toggle(ref: BrowseRowRef): void {
      if (pinned.delete(ref.id)) {
        previewRef = null;
      } else {
        this.pin(ref);
      }
    },
    preview(ref: BrowseRowRef | null): void {
      previewRef = ref && !pinned.has(ref.id) ? ref : null;
    },
    restore(entries: readonly SelectionEntry[]): void {
      pinned.clear();
      // Two saved pins can share a row id (two older narrowed pins of one
      // bucket); the first keeps it, as `firstPerId` does for a switch.
      for (const entry of entries) {
        if (!pinned.has(entry.ref.id)) pinned.set(entry.ref.id, entry);
      }
      previewRef = null;
    },
  };
}
