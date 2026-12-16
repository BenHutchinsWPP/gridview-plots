// src/calc/ui/tab.ts
//
// The Calculations tab of the browse drawer: one row per Calculation, built
// from what the root hands in (the list, each result, the hour filters, the
// row's statistics), so it runs under Node and imports no table kind.
//
//   * **Every Calculation is a row, drawable or not.** A refused one keeps
//     its row with blank statistics and its reason in the Check column, which
//     exists only while some row has one; `keepsEmptyRows` stops the hours
//     filter dropping it, since a row with a reason is not an empty one.
//   * **An unreadable entry offers Delete only.** Its formula is not known,
//     so Edit would open on nothing; it is kept as saved.
//   * **The tab is not groupable and has no Case column.** A Calculation
//     belongs to no Case, and a sum over Calculations is no series.
//   * **Statistics are asked once per row**, however many stat columns read
//     them, because each ask is a whole line drawn into a scratch.

import { calculationRef, type Calculation } from '../model';
import { CALC_TAB_ID } from '../ids';
import { printFormula } from '../expr';
import { spanText, type CalcResult } from '../engine';
import { conditionNotes, filtersKey } from '../../app/browse-scope';
import type { Filters } from '../../model/types';
import {
  statColumnsFrom,
  type BrowseColumn,
  type BrowseRowRef,
  type BrowseTab,
  type RowAction,
  type StatFields,
} from '../../ui/browse-model';

export interface CalculationTabInput {
  readonly calcs: readonly Calculation[];
  readonly results: (id: string) => CalcResult | undefined;
  readonly filters: Filters;
  readonly perUnit: boolean;
  readonly hasCases: boolean;
  /** The row's stats under the current filters and perUnit, or null when
   * refused. The root computes them through `calculationLine` into one
   * scratch of its own, so no drawn line's buffers move. */
  readonly statsOf: (id: string) => StatFields | null;
}

export const EMPTY_NOTE =
  'No Calculations yet. A Calculation is a series the files do not carry, made by a formula ' +
  'over series you pick. It gets a row here with its statistics, and you pin, chart and ' +
  'download it like any other row.';
export const NO_CASES_NOTE =
  'No Cases loaded. A Calculation is a formula over series from your Cases, so there is ' +
  'nothing to pick from yet. Add a Case first; then New calculation… opens here.';
export const CHECK_NOTE =
  'A row with a Check cannot be drawn; Fix opens Edit on the broken series.';
export const TOU_NOTE =
  'A Calculation has no TOU hours, so a TOU filter cannot keep any of them: its statistics are blank.';

/** An unreadable entry's Check cell. */
const unreadable = (problem: string): string =>
  `Could not be read: ${problem}. It is kept as saved.`;

/** The Check cell: why this row cannot be drawn, or blank. */
function checkOf(calc: Calculation, result: CalcResult | undefined): string {
  if (calc.problem !== undefined) return unreadable(calc.problem);
  return result && !result.ok ? result.refusal : '';
}

export function buildCalculationTab(input: CalculationTabInput): BrowseTab {
  const { calcs, perUnit } = input;
  const rows: BrowseRowRef[] = calcs.map((calc, i) => calculationRef(calc, i, perUnit));
  const results = calcs.map((calc) => input.results(calc.id));
  const checks = calcs.map((calc, i) => checkOf(calc, results[i]));
  const anyCheck = checks.some((text) => text !== '');

  const held = new Map<number, StatFields | null>();
  const statsAt = (row: number): StatFields | null => {
    if (!held.has(row)) {
      const calc = calcs[row];
      const result = results[row];
      held.set(row, calc.problem !== undefined || !result?.ok ? null : input.statsOf(calc.id));
    }
    return held.get(row) ?? null;
  };

  const columns: BrowseColumn[] = [
    {
      key: 'entity',
      label: 'Name',
      kind: 'text',
      computed: false,
      value: (row) => calcs[row].name,
    },
    {
      key: 'calc.unit',
      label: 'Unit',
      kind: 'text',
      computed: false,
      category: true,
      value: (row) => calcs[row].unit,
    },
    {
      key: 'calc.formula',
      label: 'Formula',
      kind: 'text',
      computed: false,
      value: (row) => {
        const calc = calcs[row];
        return calc.problem !== undefined || calc.formula === null
          ? ''
          : printFormula(calc.formula);
      },
    },
    {
      key: 'calc.years',
      label: 'Years',
      kind: 'text',
      computed: false,
      value: (row) => {
        const result = results[row];
        return result?.ok ? spanText(result.span) : '';
      },
    },
    // Hours is a whole-year count on most rows, but a Calculation skips Feb 29
    // and blanks hours, so it is the first thing to read here.
    ...statColumnsFrom(statsAt, perUnit ? 'ratio' : 'quantity').map((column) => {
      if (column.key !== 'stat.n') return column;
      const { defaultHidden: _hidden, ...shown } = column;
      return shown;
    }),
  ];
  if (anyCheck) {
    columns.push({
      key: 'calc.check',
      label: 'Check',
      kind: 'text',
      computed: true,
      value: (row) => checks[row],
    });
  }

  const notes: string[] = [];
  if (!input.hasCases) notes.push(NO_CASES_NOTE);
  else if (calcs.length === 0) notes.push(EMPTY_NOTE);
  if (anyCheck) notes.push(CHECK_NOTE);
  if (input.filters.tou !== null && calcs.length > 0) notes.push(TOU_NOTE);
  notes.push(
    ...conditionNotes(
      input.filters.condition,
      results.map((result) => (result?.ok ? result.span : null)),
    ),
  );

  return {
    id: CALC_TAB_ID,
    label: 'Calculations',
    rows,
    columns,
    notes,
    ...(input.hasCases ? { actions: [{ id: 'new', label: 'New calculation…' }] } : {}),
    keepsEmptyRows: true,
    rowActions(row): readonly RowAction[] {
      const calc = calcs[row];
      const remove: RowAction = { id: 'delete', label: 'Delete' };
      if (calc.problem !== undefined) return [remove];
      const result = results[row];
      const broken = result && !result.ok ? result.brokenHere[0] : undefined;
      return [
        broken === undefined
          ? { id: 'edit', label: 'Edit…' }
          : { id: `fix:${broken}`, label: `Fix x${broken}…` },
        remove,
      ];
    },
  };
}

/** Moves exactly when a rebuild of the tab would differ: the list (a rename
 * moves its revision), each result's key, the hour filters, the mode and
 * whether any Case is loaded. */
export function calculationTabSignature(input: CalculationTabInput): string {
  return [
    input.hasCases ? 'cases' : 'none',
    input.perUnit ? 'pu' : 'abs',
    filtersKey(input.filters),
    ...input.calcs.map(
      (calc) => `${calc.id}@${calc.rev}:${calc.name}:${input.results(calc.id)?.key ?? '-'}`,
    ),
  ].join('|');
}
