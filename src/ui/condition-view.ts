// src/ui/condition-view.ts
//
// What the rail's Conditional section says, composed as plain data: the
// true/false Calculations to choose from, and for the one that is on its
// formula, how many hours it is true in, what it was tested on and what that
// means for the years loaded. The rail draws this and reads nothing else, so
// every sentence is testable in Node and the rail holds no state.
//
//   * **A chosen Condition stays listed** when it has stopped being true/false
//     or is gone from the store; dropping it from the list would leave a
//     filter that is on and cannot be seen or turned off.
//   * **Refused: the reason in place of the counts.** A count of hours for a
//     filter that keeps none would read as a measurement.
//   * **The years sentence is composed at paint** from the years loaded now:
//     a Condition does not know which Cases are loaded beside the ones it read.

import { conditionsOf, countHours } from '../calc/condition';
import type { CalcResult } from '../calc/engine';
import { formulaNames, printFormula } from '../calc/expr';
import type { CalculationStore, Operand } from '../calc/model';
import { oneLine } from '../lookups/parse';
import { isLeapYear, statedFirstYear } from '../model/calendar';
import type { HourCondition } from '../model/types';

export interface ConditionEntry {
  readonly id: string;
  readonly name: string;
  readonly on: boolean;
}

export interface ConditionDetail {
  /** The formula as printed, or '' when it cannot be read. */
  readonly formula: string;
  /** Each x the formula names, with what it is. */
  readonly xs: readonly { readonly x: number; readonly text: string }[];
  /** Set: shown in place of everything below it. */
  readonly refusal?: string;
  readonly counts?: string;
  readonly blanks?: string;
  readonly testedOn?: string;
  readonly leap?: string;
  readonly canEdit: boolean;
}

export interface ConditionView {
  /** True/false Calculations in store order, the chosen one among them. */
  readonly entries: readonly ConditionEntry[];
  readonly detail: ConditionDetail | null;
  /** What this filter does, while there is nothing to choose. */
  readonly intro: string | null;
  /** "New condition…" is offered only with a Case loaded. */
  readonly canCreate: boolean;
}

export const CONDITION_INTRO =
  'Keeps only the hours a formula is true, for example the hours a load is above a level.';

export interface ConditionViewHost {
  readonly store: Pick<CalculationStore, 'get' | 'list' | 'rev'>;
  readonly engine: { result(id: string): CalcResult | undefined };
  /** The chosen Calculation, or null. */
  readonly conditionId: string | null;
  /** The chosen one resolved, as the draw sees it; null when none is chosen. */
  readonly condition: HourCondition | null;
  /** A loaded Case's label; undefined for one no longer loaded. */
  caseLabel(caseId: string): string | undefined;
  /** Every year the loaded Cases cover, ascending. */
  readonly loadedYears: readonly number[];
  readonly hasCases: boolean;
}

const hours = (n: number) => n.toLocaleString('en-US');

/** `2033`, `2033 and 2035`, `2033, 2035 and 2036`. */
export function joinYears(years: readonly number[]): string {
  return years.length <= 1
    ? years.join('')
    : `${years.slice(0, -1).join(', ')} and ${years[years.length - 1]}`;
}

/** What an x is, in a line: the Case, the series and its variable, or the
 * Calculation's name. Every part comes from a bundle: text only. */
function xText(
  operand: Operand | undefined,
  store: ConditionViewHost['store'],
  caseLabel: ConditionViewHost['caseLabel'],
): string {
  if (operand === undefined) return 'not one of its series';
  if ('calculation' in operand) {
    return `Calculation ${store.get(operand.calculation)?.name ?? '(gone)'}`;
  }
  const s = operand.series;
  const subject = s.label ?? String(s.groupBy !== undefined ? s.groupValue : s.entity);
  return `${caseLabel(s.caseId) ?? s.caseName} · ${subject} · ${s.variable}`;
}

/** The sentence on the years: where the Condition was tested and what the
 * other loaded years get. */
function testedSentence(condition: HourCondition, loaded: readonly number[]): string | undefined {
  const parts: string[] = [];
  if (condition.testedOn !== '') parts.push(`Tested on ${condition.testedOn}`);
  const first = statedFirstYear(condition.span);
  if (first !== undefined) {
    const last = first + condition.span.numYears - 1;
    if (condition.span.numYears === 1) {
      const others = loaded.filter((year) => year !== first);
      if (others.length > 0) parts.push(`the same dates are kept in ${joinYears(others)}`);
    } else {
      const missing = loaded.filter((year) => year < first || year > last);
      if (missing.length > 0) parts.push(`does not cover ${joinYears(missing)}`);
    }
  }
  return parts.length === 0 ? undefined : parts.join('; ');
}

export function composeConditionView(host: ConditionViewHost): ConditionView {
  const { store, conditionId: chosen, condition } = host;
  const trueFalse = conditionsOf(store);
  const entries: ConditionEntry[] = store
    .list()
    .filter((calc) => trueFalse.has(calc.id) || calc.id === chosen)
    .map((calc) => ({ id: calc.id, name: calc.name, on: calc.id === chosen }));
  if (chosen !== null && !entries.some((entry) => entry.id === chosen)) {
    entries.push({ id: chosen, name: condition?.name ?? '(deleted)', on: true });
  }

  let detail: ConditionDetail | null = null;
  const calc = chosen === null ? undefined : store.get(chosen);
  if (chosen !== null && condition !== null) {
    const formulaTree = calc?.formula ?? null;
    let formula = '';
    let xs: { x: number; text: string }[] = [];
    if (formulaTree !== null && typeof formulaTree === 'object') {
      try {
        formula = printFormula(formulaTree);
        xs = formulaNames(formulaTree).map((x) => ({
          x,
          text: xText(calc?.operands[x - 1], store, host.caseLabel),
        }));
      } catch {
        formula = '';
        xs = [];
      }
    }
    const canEdit = calc !== undefined && calc.problem === undefined;
    const result = host.engine.result(chosen);
    if (condition.refusal !== undefined || result === undefined || !result.ok) {
      detail = {
        formula,
        xs,
        refusal:
          condition.refusal ??
          (result !== undefined && !result.ok ? result.refusal : 'it cannot be worked out.'),
        canEdit,
      };
    } else {
      const { trueHours, blankHours, ofHours } = countHours(result.plane, result.span);
      const leap = host.loadedYears.some(isLeapYear);
      const tested = testedSentence(condition, host.loadedYears);
      detail = {
        formula,
        xs,
        counts: `True in ${hours(trueHours)} of ${hours(ofHours)} h`,
        ...(blankHours > 0 ? { blanks: `${hours(blankHours)} blank, left out` } : {}),
        ...(tested !== undefined ? { testedOn: tested } : {}),
        ...(leap ? { leap: 'Feb 29 not tested' } : {}),
        canEdit,
      };
    }
  }

  return {
    entries,
    detail,
    intro: entries.length === 0 ? CONDITION_INTRO : null,
    canCreate: host.hasCases,
  };
}

/** The Condition as a CSV's `# Condition:` text: its formula and what each x
 * is, which a name alone cannot be checked against. The name and what it was
 * tested on are in the Hours line. '' for none. One line: text from a bundle. */
export function conditionLine(detail: ConditionDetail | null): string {
  if (detail === null) return '';
  const parts = [
    detail.formula === '' ? '(formula cannot be read)' : detail.formula,
    ...detail.xs.map(({ x, text }) => `x${x} = ${text}`),
    ...(detail.refusal !== undefined ? [`refused: ${detail.refusal}`] : []),
  ];
  return oneLine(parts.join('; '));
}
