// src/calc/ui/editor-model.ts
//
// The Calculation editor as data: the draft being edited, the four-column
// picker (Case, table, object, variable) with what each choice may and may not
// do, and the left list of series. It is DOM-free and imports no table kind;
// everything a kind knows reaches it through the `OperandCatalog`. It also
// says what Save waits on, the status line under the formula, and the rows
// of the "Check my math" table.
//
//   * **Offer only what can answer.** With x1 picked, a Case or Calculation of
//     another year count carries its refusal, so the choice is refused where it
//     is made; picking a Calculation skips the Variable column, since it has
//     one value in its own unit.
//   * **An operand never freezes.** A stored group operand names its group and
//     the grouping, never its `members`, so a Calculation follows group edits;
//     `cleanOperand` copies only the fields an operand has, whatever row the
//     caller picked from.
//   * **The unit follows the formula** (`settleUnit`): while it is true/false
//     the unit is `true/false`, a total over hours meaningful, and the unit
//     the author had picked comes back when it stops being so. It is read off
//     the formula at every repaint, so the way the editor was opened does not
//     matter.
//   * **Removing an x renumbers the formula**, through the tree when the text
//     parses and token by token when it does not; an x the formula names
//     cannot be removed.

import {
  FEB_29_HOUR,
  MONTH_NAMES,
  YEAR_SLOT_HOURS,
  buildCalendar,
  getDayOfMonth,
  getHourOfDay,
  getMonth,
  isLeapYear,
  type YearSpan,
} from '../../model/calendar';
import type { Filters } from '../../model/types';
import { spanText, type DraftResult } from '../engine';
import { conditionProblem, countHours, sideProblem } from '../condition';
import { evaluateHour } from '../evaluate';
import {
  CALC_MAX_OPERANDS,
  parseFormula,
  printFormula,
  renumberFormula,
  type ExprNode,
  type ParsedFormula,
} from '../expr';
import { CALC_TAB_ID } from '../ids';
import type { UnitChoice } from '../units';
import {
  operandRef,
  type Calculation,
  type CalculationDef,
  type CalculationStore,
  type Operand,
  type SeriesOperand,
} from '../model';
import type { OperandCatalog, PickObject, PickTable } from './catalog';

export interface Draft {
  /** The Calculation being edited. */
  readonly id?: string;
  readonly name: string;
  /** Null: not picked. */
  readonly unit: string | null;
  readonly custom: boolean;
  readonly temporal: 'SUM' | 'MEAN' | null;
  readonly operands: readonly Operand[];
  readonly formula: string;
  /** The 1-based x the list has selected. */
  readonly selected: number | null;
}

/** The unit of a true/false Calculation: its total is the hours true. */
export const CONDITION_UNIT = 'true/false';

export function newDraft(): Draft {
  return {
    name: '',
    unit: null,
    custom: false,
    temporal: null,
    operands: [],
    formula: '',
    selected: null,
  };
}

/** The editor's draft of a stored Calculation. `units` is the root's list of
 * choices: a unit outside it is Custom, so Save does not snap it to a listed
 * one. Without the list `custom` is false. */
export function draftOf(calc: Calculation, units: readonly UnitChoice[]): Draft {
  return {
    id: calc.id,
    name: calc.name,
    unit: calc.unit,
    custom:
      units !== undefined &&
      calc.unit !== CONDITION_UNIT &&
      !units.some((choice) => choice.unit === calc.unit),
    temporal: calc.temporal,
    operands: calc.operands.map(cleanOperand),
    formula: calc.formula === null ? '' : printFormula(calc.formula),
    selected: null,
  };
}

/** Whether `now` differs from the draft as the editor opened. Selection and
 * the id are UI state; an edit undone by hand is no change. */
export function draftChanged(opened: Draft, now: Draft): boolean {
  return (
    opened.name !== now.name ||
    opened.unit !== now.unit ||
    opened.custom !== now.custom ||
    opened.temporal !== now.temporal ||
    opened.formula !== now.formula ||
    opened.operands.length !== now.operands.length ||
    opened.operands.some((operand, index) => !sameValue(operand, now.operands[index]))
  );
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => key in right && sameValue(left[key], right[key]))
  );
}

/** The unit choice a draft had before the formula was true/false. */
export interface UnitMemory {
  readonly unit: string | null;
  readonly custom: boolean;
  readonly temporal: 'SUM' | 'MEAN' | null;
}

/** Whether the draft's formula is true/false now: it reads, every x is
 * picked, and `conditionProblem` finds nothing. */
export function isTrueFalseDraft(draft: Draft, store: CalculationStore): boolean {
  const def = draftDef(draft);
  return def !== null && conditionProblem(def, store) === undefined;
}

/** The draft with the unit its formula calls for. True/false: the fixed unit,
 * remembering the one it had. Not true/false while holding that fixed unit:
 * the remembered unit back, or none, which must be picked. A Custom unit the
 * author typed is theirs and is never replaced by leaving true/false. */
export function settleUnit(
  draft: Draft,
  trueFalse: boolean,
  remembered: UnitMemory | null,
): { readonly draft: Draft; readonly remembered: UnitMemory | null } {
  const fixed = draft.unit === CONDITION_UNIT && !draft.custom;
  if (trueFalse) {
    if (fixed && draft.temporal === 'SUM') return { draft, remembered };
    return {
      draft: { ...draft, unit: CONDITION_UNIT, custom: false, temporal: 'SUM' },
      remembered: fixed
        ? remembered
        : { unit: draft.unit, custom: draft.custom, temporal: draft.temporal },
    };
  }
  if (!fixed) return { draft, remembered };
  const back = remembered ?? { unit: null, custom: false, temporal: null };
  return { draft: { ...draft, ...back }, remembered: null };
}

/** The draft an editor opens with: the stored Calculation, or a blank one,
 * with the unit its formula calls for. A saved true/false Calculation that
 * carries another unit opens already corrected, so the correction is no
 * unsaved change, and what it carried is kept to give back. */
export function openingDraft(
  calc: Calculation | undefined,
  units: readonly UnitChoice[],
  store: CalculationStore,
): { readonly draft: Draft; readonly remembered: UnitMemory | null } {
  const draft = calc !== undefined ? draftOf(calc, units) : newDraft();
  return settleUnit(draft, isTrueFalseDraft(draft, store), null);
}

export interface PickPath {
  readonly caseId?: string;
  readonly tableId?: string;
  readonly objectKey?: string;
}
export interface PickerView {
  readonly cases: readonly {
    readonly id: string;
    readonly label: string;
    readonly detail: string;
    readonly refusal?: string;
  }[];
  /** `1 Case · not used`, while a Calculation is the table. */
  readonly caseNote?: string;
  /** The Case's tables, then `Calculations`. */
  readonly tables: readonly PickTable[];
  readonly tableNote?: string;
  readonly objects: readonly (PickObject & { readonly refusal?: string })[];
  readonly variables: readonly {
    readonly variable: string;
    readonly unit: string;
    readonly refusal?: string;
  }[];
  readonly variableNote?: string;
  /** What the four columns now name, and where. */
  readonly picked?: { readonly operand: Operand; readonly path: string };
  readonly add?: { readonly label: string; readonly refusal?: string };
}

const CALCULATIONS_TABLE: PickTable = { id: CALC_TAB_ID, label: 'Calculations' };
export const VARIABLE_NOT_NEEDED = 'Not needed: a Calculation has one value, in its own unit.';
const NEVER_NAMED = '\u0000chain check';

const yearsText = (n: number) => `${n} year${n === 1 ? '' : 's'}`;
const unitText = (unit: string) => (unit === '' ? 'ratio' : unit);

/** A series operand with only the fields an operand has. A caller may hand a
 * whole browse row, `members` and all; none of that is kept. */
function cleanOperand(operand: Operand): Operand {
  if ('calculation' in operand) return { calculation: operand.calculation };
  const s = operand.series;
  return {
    series: {
      caseId: s.caseId,
      caseName: s.caseName,
      kind: s.kind,
      slotKey: s.slotKey,
      variable: s.variable,
      unit: s.unit,
      entity: s.entity,
      ...(s.label !== undefined ? { label: s.label } : {}),
      ...(s.groupBy !== undefined ? { groupBy: s.groupBy } : {}),
      ...(s.groupValue !== undefined ? { groupValue: s.groupValue } : {}),
    },
  };
}

const sameOperand = (a: Operand, b: Operand): boolean =>
  'calculation' in a || 'calculation' in b
    ? 'calculation' in a && 'calculation' in b && a.calculation === b.calculation
    : operandRef(a.series).id === operandRef(b.series).id;

/** Appends as the next x and leaves nothing selected. */
export function addOperand(draft: Draft, operand: Operand, units: readonly UnitChoice[]): Draft {
  const next = { ...draft, operands: [...draft.operands, cleanOperand(operand)], selected: null };
  return draft.operands.length === 0 ? unitFromFirst(next, operand, units) : next;
}

/** A draft with no unit takes x1's, when the root's choices list it: the
 * analyst then starts from the unit the series is in. */
function unitFromFirst(draft: Draft, first: Operand, units: readonly UnitChoice[]): Draft {
  if (draft.unit !== null || 'calculation' in first) return draft;
  const choice = units.find((entry) => entry.unit === first.series.unit);
  return choice === undefined
    ? draft
    : { ...draft, unit: choice.unit, temporal: choice.temporal, custom: false };
}

/** Shift every `x{k}` token past `removed` down one, leaving the rest of the
 * text alone: the rewrite for a formula that does not parse. */
function renumberText(text: string, removed: number): string {
  return text.replace(/[A-Za-z_][A-Za-z0-9_]*/g, (word) => {
    const named = /^([xX])([1-9][0-9]*)$/.exec(word);
    return named !== null && Number(named[2]) > removed
      ? `${named[1]}${Number(named[2]) - 1}`
      : word;
  });
}

export function removeOperand(
  draft: Draft,
  x: number,
): { readonly draft: Draft; readonly note?: string } | { readonly refused: string } {
  const count = draft.operands.length;
  if (!Number.isInteger(x) || x < 1 || x > count) return { draft };
  const parsed = parseFormula(draft.formula, count);
  if (parsed.names.includes(x)) {
    return { refused: `x${x} is in the formula. Take it out of the formula to remove it.` };
  }
  // Text is rewritten only when some x moves: removing the last x leaves the
  // user's spacing and glyphs alone.
  const formula = !parsed.names.some((k) => k > x)
    ? draft.formula
    : parsed.tree !== null
      ? printFormula(renumberFormula(parsed.tree, (k) => (k > x ? k - 1 : k)))
      : renumberText(draft.formula, x);
  const moved: string[] = [];
  for (let k = x + 1; k <= count; k++) moved.push(`x${k} is now x${k - 1}.`);
  const selected =
    draft.selected === null || draft.selected === x
      ? null
      : draft.selected > x
        ? draft.selected - 1
        : draft.selected;
  return {
    draft: {
      ...draft,
      operands: draft.operands.filter((_, i) => i !== x - 1),
      formula,
      selected,
    },
    ...(moved.length > 0 ? { note: moved.join(' ') } : {}),
  };
}

type SpanOf = (operand: Operand) => YearSpan | undefined;

/** Why `span` cannot be x{k}: x1 sets the years, so every other x must span
 * as many. Replacing x1 itself is never refused on years. */
function yearRefusal(first: YearSpan | undefined, span: YearSpan | undefined): string | undefined {
  if (first === undefined || span === undefined) return undefined;
  if (first.numYears === span.numYears) return undefined;
  return `x1 spans ${yearsText(first.numYears)}; this spans ${span.numYears}.`;
}

/** What the store says about a chain this Calculation would make by taking
 * `calcId` as its next operand: only the chain reason, since the rest of the
 * draft is not being judged. */
function chainRefusal(draft: Draft, calcId: string, store: CalculationStore): string | undefined {
  const next: Operand = { calculation: calcId };
  const whole = [...draft.operands, next];
  for (const operands of [whole, [next]]) {
    const why = store.canSave(
      { name: NEVER_NAMED, unit: '', temporal: 'MEAN', operands, formula: { n: 0 } },
      draft.id,
    );
    if (why !== undefined && /chain of more than/.test(why)) return why;
  }
  return undefined;
}

/** Why `operand` cannot be added as the next x. */
function operandRefusal(
  draft: Draft,
  operand: Operand,
  store: CalculationStore,
  spanOf: SpanOf,
): string | undefined {
  const twin = draft.operands.findIndex((held) => sameOperand(held, operand));
  if (twin >= 0) return `already x${twin + 1}`;
  if (draft.operands.length >= CALC_MAX_OPERANDS) {
    return `a Calculation has at most ${CALC_MAX_OPERANDS} series.`;
  }
  const first = draft.operands.length > 0 ? spanOf(draft.operands[0]) : undefined;
  const years = yearRefusal(first, spanOf(operand));
  if (years !== undefined) return years;
  return 'calculation' in operand ? chainRefusal(draft, operand.calculation, store) : undefined;
}

export function pickerView(
  draft: Draft,
  path: PickPath,
  variable: string | undefined,
  catalog: OperandCatalog,
  store: CalculationStore,
  spanOf: SpanOf,
): PickerView {
  const onCalculations = path.tableId === CALC_TAB_ID;
  const first = draft.operands.length > 0 ? spanOf(draft.operands[0]) : undefined;
  const refuseSpan = (span: YearSpan | undefined): string | undefined => yearRefusal(first, span);

  const cases = catalog.cases().map((entry) => {
    const refusal = refuseSpan(entry.span);
    return {
      id: entry.id,
      label: entry.label,
      detail: spanText(entry.span),
      ...(refusal !== undefined ? { refusal } : {}),
    };
  });
  const chosenCase = cases.find((entry) => entry.id === path.caseId);
  const caseRefusal = chosenCase?.refusal;

  const tables: PickTable[] = [
    ...(path.caseId !== undefined ? catalog.tables(path.caseId) : []),
    CALCULATIONS_TABLE,
  ];
  const nCases = cases.length;

  let objects: (PickObject & { refusal?: string })[] = [];
  let variables: { variable: string; unit: string; refusal?: string }[] = [];
  let picked: PickerView['picked'];
  let pickedRefusal: string | undefined;
  let variableNote: string | undefined = onCalculations ? VARIABLE_NOT_NEEDED : undefined;

  if (onCalculations) {
    const above = draft.id !== undefined ? store.dependents(draft.id) : new Set<string>();
    objects = store
      .list()
      .filter((calc) => !above.has(calc.id))
      .map((calc) => {
        const operand: Operand = { calculation: calc.id };
        const span = spanOf(operand);
        const refusal = refuseSpan(span) ?? chainRefusal(draft, calc.id, store);
        return {
          key: calc.id,
          label: calc.name,
          group: false,
          detail:
            span === undefined ? unitText(calc.unit) : `${unitText(calc.unit)} · ${spanText(span)}`,
          ...(refusal !== undefined ? { refusal } : {}),
        };
      });
    const calc = path.objectKey !== undefined ? store.get(path.objectKey) : undefined;
    if (calc !== undefined && objects.some((entry) => entry.key === calc.id)) {
      picked = {
        operand: { calculation: calc.id },
        path: `${CALCULATIONS_TABLE.label} › ${calc.name}`,
      };
    }
  } else if (path.caseId !== undefined && path.tableId !== undefined) {
    const tableLabel = tables.find((entry) => entry.id === path.tableId)?.label ?? path.tableId;
    const listed = catalog.objects(path.caseId, path.tableId);
    objects = listed.map((entry) => ({
      ...entry,
      ...(caseRefusal !== undefined ? { refusal: caseRefusal } : {}),
    }));
    if (path.objectKey !== undefined) {
      const offered = catalog.variables(path.caseId, path.tableId, path.objectKey);
      const object = listed.find((entry) => entry.key === path.objectKey);
      variables = offered.map((entry) => {
        const refusal = caseRefusal ?? entry.refusal;
        return {
          variable: entry.variable,
          unit: entry.unit,
          ...(refusal !== undefined ? { refusal } : {}),
        };
      });
      if (offered.length === 0) {
        variableNote = object?.refusal ?? 'No variable of this table has data for it.';
      }
      const held = offered.find((entry) => entry.variable === variable);
      if (held !== undefined && object !== undefined && chosenCase !== undefined) {
        picked = {
          operand: { series: held.operand },
          path: [chosenCase.label, tableLabel, object.label, held.variable].join(' › '),
        };
        pickedRefusal = held.refusal;
      }
    }
  }

  const n = draft.operands.length;
  const addRefusal =
    picked && (pickedRefusal ?? operandRefusal(draft, picked.operand, store, spanOf));

  return {
    cases,
    ...(onCalculations ? { caseNote: `${nCases} Case${nCases === 1 ? '' : 's'} · not used` } : {}),
    tables,
    ...(path.caseId === undefined && !onCalculations
      ? { tableNote: 'Pick a Case to see its tables.' }
      : {}),
    objects,
    variables,
    ...(variableNote !== undefined ? { variableNote } : {}),
    ...(picked !== undefined ? { picked } : {}),
    ...(picked !== undefined
      ? {
          add: {
            label: `Add as x${n + 1}`,
            ...(addRefusal ? { refusal: addRefusal } : {}),
          },
        }
      : {}),
  };
}

export interface SeriesRow {
  readonly x: number;
  readonly where: string;
  readonly subject: string;
  readonly group: boolean;
  readonly variable: string;
  readonly years: string;
  readonly note?: string;
}

/** The left list: one row per x, in order. `caseLabel` answers undefined for a
 * Case no longer loaded, and the row then names the Case the operand saved. */
export function seriesRows(
  draft: Draft,
  store: CalculationStore,
  caseLabel: (id: string) => string | undefined,
  spanOf: SpanOf,
  tableLabel: (kind: string, group: boolean) => string,
): SeriesRow[] {
  const first = draft.operands.length > 0 ? spanOf(draft.operands[0]) : undefined;
  return draft.operands.map((operand, i) => {
    const x = i + 1;
    const span = spanOf(operand);
    const years = span === undefined ? '' : spanText(span);
    const mismatch =
      x > 1 && first !== undefined && span !== undefined && first.numYears !== span.numYears
        ? `spans ${yearsText(span.numYears)}; x1 spans ${first.numYears}.`
        : undefined;
    if ('calculation' in operand) {
      const calc = store.get(operand.calculation);
      const note = calc === undefined ? 'This Calculation is gone.' : mismatch;
      return {
        x,
        where: 'Calculation',
        subject: calc?.name ?? operand.calculation,
        group: false,
        variable: calc === undefined ? '' : unitText(calc.unit),
        years,
        ...(note !== undefined ? { note } : {}),
      };
    }
    const s: SeriesOperand = operand.series;
    const group = s.groupBy !== undefined;
    const note = span === undefined ? 'Not loaded: pick it again.' : mismatch;
    return {
      x,
      where: `${caseLabel(s.caseId) ?? `${s.caseName} (no longer loaded)`} · ${tableLabel(s.kind, group)}`,
      subject: s.label ?? (group ? String(s.groupValue) : String(s.entity)),
      group,
      variable: s.variable,
      years,
      ...(note !== undefined ? { note } : {}),
    };
  });
}

// ------------------------------------------------------------ save and check

/** The definition Save would store, or null while the formula has a problem,
 * names an x past the operands (the next one, still being picked) or there is
 * no operand: `engine.draft` is never handed such a formula. */
export function draftDef(draft: Draft): CalculationDef | null {
  const count = draft.operands.length;
  const parsed = parseFormula(draft.formula, count);
  if (count === 0 || parsed.tree === null || parsed.problems.length > 0) return null;
  if (parsed.names.length > 0 && parsed.names[parsed.names.length - 1] > count) return null;
  return {
    name: draft.name,
    unit: draft.unit ?? '',
    temporal: draft.temporal ?? 'MEAN',
    operands: draft.operands,
    formula: parsed.tree,
  };
}

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

/** What Save waits on, each without the `Save waits: ` the view prefixes. The
 * store's own reasons come first; its "x past the operands" is the formula's
 * problem or the next pick, so it is not said twice. */
export function saveWaits(
  draft: Draft,
  parsed: ParsedFormula,
  store: CalculationStore,
  spanOf: SpanOf,
  /** The editor was opened as a condition: the formula must be true/false. */
  condition = false,
): string[] {
  const out: string[] = [];
  const count = draft.operands.length;
  const named = draft.formula.trim() !== '';
  const why = store.canSave(
    {
      name: draft.name,
      unit: draft.unit ?? '',
      temporal: draft.temporal ?? 'MEAN',
      operands: draft.operands,
      formula: parsed.tree,
    },
    draft.id,
  );
  const covered =
    why !== undefined &&
    (/^x\d+ is not one of its series\.$/.test(why) || (why === 'write a formula.' && named));
  if (why !== undefined && !covered) out.push(why);
  const next = parsed.names.length > 0 ? parsed.names[parsed.names.length - 1] : 0;
  if (next === count + 1) out.push(`pick x${next}.`);
  // An empty formula is `write a formula.` above, not a problem to count.
  const issues = trueFalseIssues(draft, parsed, store);
  const counted = parsed.problems.length + issues.length;
  if (named && counted > 0) out.push(`the formula has ${plural(counted, 'problem')}.`);
  if (condition && issues.length === 0) {
    const why = conditionWait(draft, parsed, store);
    if (why !== undefined) out.push(`the formula must be true or false: ${why}`);
  }
  const first = count > 0 ? spanOf(draft.operands[0]) : undefined;
  if (first !== undefined) {
    draft.operands.forEach((operand, i) => {
      const span = i > 0 ? spanOf(operand) : undefined;
      if (span !== undefined && span.numYears !== first.numYears) {
        out.push(
          `x${i + 1} spans ${yearsText(span.numYears)}; x1 spans ${yearsText(first.numYears)}.`,
        );
      }
    });
  }
  if (draft.unit === null) out.push('pick a unit.');
  if (draft.custom && draft.temporal === null) {
    out.push('say whether a total over hours means anything.');
  }
  return out;
}

/** The `def` a formula that reads would be saved as, or null while it does
 * not (a problem, an x past the operands, no operand). */
function readableDef(draft: Draft, parsed: ParsedFormula): CalculationDef | null {
  const count = draft.operands.length;
  if (count === 0 || parsed.tree === null || parsed.problems.length > 0) return null;
  if (parsed.names.length > 0 && parsed.names[parsed.names.length - 1] > count) return null;
  return {
    name: draft.name,
    unit: '',
    temporal: 'MEAN',
    operands: draft.operands,
    formula: parsed.tree,
  };
}

/** A side of `and`, `or` or `not` that is not true/false, as the formula's
 * own problems, in any Calculation. Empty while the formula does not
 * read. */
export function trueFalseIssues(
  draft: Draft,
  parsed: ParsedFormula,
  store: CalculationStore,
): string[] {
  const def = readableDef(draft, parsed);
  const why = def === null ? undefined : sideProblem(def, store);
  return why === undefined ? [] : [why];
}

/** Why a formula that reads is not a Condition, or undefined. */
function conditionWait(
  draft: Draft,
  parsed: ParsedFormula,
  store: CalculationStore,
): string | undefined {
  const def = readableDef(draft, parsed);
  return def === null ? undefined : conditionProblem(def, store);
}

export interface CheckView {
  readonly state: 'works' | 'waits' | 'refused';
  readonly lead: string;
  readonly years?: string;
  readonly yearsNote?: string;
  readonly hours?: string;
  readonly blanks: readonly string[];
  readonly warnings: readonly string[];
  readonly leapNote?: string;
}

/** One hour of the "Check my math" table, as the cells show it. */
export interface CheckRow {
  readonly when: string;
  readonly values: readonly string[];
  readonly result: string;
  readonly blank: boolean;
}
/** A formula worked through at one hour: each x token carries its value. */
export type WorkedTokens = readonly { readonly text: string; readonly x?: number }[];

/** Four significant figures at every magnitude, grouped: 812, 81.2, 1,235,
 * 0.0004567, -1,235. */
const valueText = (v: number) =>
  v.toLocaleString('en-US', { maximumSignificantDigits: 4, useGrouping: true });
const BLANK_CELL = '—';
/** A true/false value as the check prints it: `true`, `false`. */
const truthText = (v: number) => (v !== 0 ? 'true' : 'false');
/** The engine's refusal of a line under a TOU filter; a test pins the two together. */
const TOU_REFUSAL = 'A Calculation has no TOU hours, so a TOU filter cannot keep any of them.';

/** One slot hour as x1's calendar names it (month 1-12, hour-ending 1-24), read off the packed entry: never a `Date`, whose time zone would move the day. */
function dayOf(calendar: Uint32Array, hour: number, year: number | null): string {
  const entry = calendar[hour];
  const date = `${MONTH_NAMES[getMonth(entry) - 1]} ${getDayOfMonth(entry)}`;
  return year === null ? date : `${date} ${year}`;
}
const whenOf = (calendar: Uint32Array, hour: number, year: number) =>
  `${dayOf(calendar, hour, year)}, HE ${getHourOfDay(calendar[hour])}`;

/** Hours of the same day compacted: `Apr 12 HE 2–4`; days joined by `; `. The
 * year is named only when the span has more than one. */
function hoursText(
  calendar: Uint32Array,
  hours: readonly number[],
  firstYear: number,
  years: number,
): string {
  const byDay = new Map<number, number[]>();
  for (const hour of hours) {
    const day = Math.floor(hour / 24);
    byDay.set(day, [...(byDay.get(day) ?? []), getHourOfDay(calendar[hour])]);
  }
  return [...byDay.entries()]
    .map(([day, ends]) => {
      const runs: string[] = [];
      for (let i = 0; i < ends.length;) {
        let j = i;
        while (j + 1 < ends.length && ends[j + 1] === ends[j] + 1) j++;
        runs.push(j > i ? `${ends[i]}–${ends[j]}` : String(ends[i]));
        i = j + 1;
      }
      const year = years > 1 ? firstYear + Math.floor((day * 24) / YEAR_SLOT_HOURS) : null;
      return `${dayOf(calendar, day * 24, year)} HE ${runs.join(', ')}`;
    })
    .join('; ');
}

/** Every divisor in the tree, to name the one that was zero. */
function divisors(tree: ExprNode, out: ExprNode[] = []): ExprNode[] {
  if ('n' in tree || 'x' in tree) return out;
  if ('fn' in tree) tree.args.forEach((arg) => divisors(arg, out));
  else if (tree.op === 'neg' || tree.op === 'not') divisors(tree.a, out);
  else if (tree.op === '?') {
    divisors(tree.if, out);
    divisors(tree.then, out);
    divisors(tree.else, out);
  } else {
    if (tree.op === '/') out.push(tree.b);
    divisors(tree.a, out);
    divisors(tree.b, out);
  }
  return out;
}

const joinAnd = (items: readonly string[]) =>
  items.length <= 1
    ? (items[0] ?? '')
    : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;

/** Whether the formula works on the loaded data, how many hours have a value
 * and why the rest do not: the status line under the formula and the head of
 * "Check my math". It is not a chart preview: nothing is pinned or drawn. `spanOf` lets the
 * "pick the next x" lead say x1's years when no result exists yet. */
export function checkView(
  draft: Draft,
  parsed: ParsedFormula,
  result: DraftResult | null,
  filters: Filters,
  lastWorked: string | undefined,
  spanOf: SpanOf,
  /** The formula is true/false: the hours line counts the hours it is true. */
  trueFalse = false,
): CheckView {
  const waits = (lead: string): CheckView => ({
    state: 'waits',
    lead,
    blanks: [],
    warnings: [],
  });
  if (draft.formula.trim() === '') return waits('Write a formula to check it.');
  if (parsed.problems.length > 0 || parsed.tree === null) {
    return waits(
      `No check until the formula reads.${lastWorked !== undefined ? ` The last formula that worked: ${lastWorked}.` : ''}`,
    );
  }
  const count = draft.operands.length;
  const top = parsed.names.length > 0 ? parsed.names[parsed.names.length - 1] : 0;
  if (count === 0) return waits('Pick x1 to check the formula.');
  if (top > count) {
    const first = spanOf(draft.operands[0]);
    return waits(
      `Pick x${top} to check the formula.` +
        (first !== undefined ? ` x1 gives the result years: ${spanText(first)}.` : ''),
    );
  }
  if (result === null) return waits('No check yet.');
  if (!result.result.ok) {
    return {
      state: 'refused',
      lead: result.result.refusal,
      blanks: [],
      warnings: [],
    };
  }
  const done = result.result;
  // The engine draws no line under a TOU filter, so the check says so too: a
  // table would show hours the chart cannot.
  if (filters.tou !== null) {
    return { state: 'refused', lead: TOU_REFUSAL, blanks: [], warnings: [] };
  }
  const span = done.span;
  const calendar = buildCalendar(span.firstYear, span.numYears);

  const leaps: number[] = [];
  for (let y = span.firstYear; y < span.firstYear + span.numYears; y++) {
    if (isLeapYear(y)) leaps.push(y);
  }
  const apart = done.operandSpans
    .map((other, i) => ({ x: i + 1, other }))
    .filter(({ x, other }) => x > 1 && other.firstYear !== span.firstYear);

  const operandValues = (hour: number) =>
    result.operands.map((line) => (line === null ? NaN : line.values[hour]));
  const blanks = done.evaluation.blanks.map((tally) => {
    const where = hoursText(calendar, tally.firstHours, span.firstYear, span.numYears);
    const reason = tally.reason;
    const why =
      reason.kind === 'operand'
        ? `no value in x${reason.x} on ${where}`
        : reason.kind === 'nonFinite'
          ? `not a number on ${where}`
          : (() => {
              const values = operandValues(tally.firstHours[0]);
              const zero = divisors(parsed.tree as ExprNode)
                .filter((d) => {
                  const got = evaluateHour(d, values);
                  return 'value' in got && got.value === 0;
                })
                .map((d) => `${printFormula(d)} is 0`);
              return `divided by zero (${zero.length > 0 ? joinAnd(zero) : 'a divisor is 0'} on ${where})`;
            })();
    return `${tally.count.toLocaleString('en-US')} blank: ${why}`;
  });

  return {
    state: 'works',
    lead: '✓ Works',
    years: `${spanText(span)} (${yearsText(span.numYears)}, from x1)`,
    ...(apart.length > 0
      ? {
          yearsNote: `Years and weekdays follow x1 (${spanText(span)}). ${joinAnd(apart.map(({ x, other }) => `x${x} is ${spanText(other)}`))}: hours pair by date.`,
        }
      : {}),
    hours: trueFalse
      ? (() => {
          const { trueHours, ofHours } = countHours(done.plane, span);
          return `true in ${trueHours.toLocaleString('en-US')} of ${ofHours.toLocaleString('en-US')} hours`;
        })()
      : `${done.evaluation.valued.toLocaleString('en-US')} of ${(8760 * span.numYears).toLocaleString('en-US')} hours have a value`,
    blanks,
    warnings: [...done.warnings],
    ...(leaps.length > 0
      ? {
          leapNote: `Feb 29 ${joinAnd(leaps.map(String))} ${leaps.length === 1 ? 'is' : 'are'} left out: Calculations skip Feb 29.`,
        }
      : {}),
  };
}

/** The slot hours the "Check my math" table lists: every hour of the span,
 * whatever the rail's filters keep, less each year's Feb 29, which a
 * Calculation never fills. */
export function checkHours(span: YearSpan): Int32Array {
  const hours = new Int32Array(span.numYears * (YEAR_SLOT_HOURS - 24));
  let at = 0;
  for (let year = 0; year < span.numYears; year++) {
    for (let hour = 0; hour < YEAR_SLOT_HOURS; hour++) {
      if (hour >= FEB_29_HOUR && hour < FEB_29_HOUR + 24) continue;
      hours[at++] = year * YEAR_SLOT_HOURS + hour;
    }
  }
  return hours;
}

/** One row of the table: x1's date for `hour`, each operand's value and the
 * result. An x from another first year pairs by date, as the engine does. */
export function checkRow(
  result: DraftResult,
  calendar: Uint32Array,
  hour: number,
  /** The result is true/false: it prints `true` or `false`. */
  trueFalse = false,
): CheckRow {
  const done = result.result;
  const firstYear = done.ok ? done.span.firstYear : 0;
  const value = done.ok ? done.plane[hour] : NaN;
  return {
    when: whenOf(calendar, hour, firstYear + Math.floor(hour / YEAR_SLOT_HOURS)),
    values: result.operands.map((line) => {
      const v = line === null ? NaN : line.values[hour];
      if (Number.isNaN(v)) return BLANK_CELL;
      return line?.unit === CONDITION_UNIT ? truthText(v) : valueText(v);
    }),
    result: Number.isNaN(value) ? BLANK_CELL : trueFalse ? truthText(value) : valueText(value),
    blank: Number.isNaN(value),
  };
}

/** The formula as typed with each x replaced by its value at `hour`, then
 * `= result`; or, for a blank hour, why it is blank. */
export function workedAt(
  draft: Draft,
  result: DraftResult,
  hour: number,
): { readonly tokens: WorkedTokens } | { readonly blank: string } {
  const done = result.result;
  if (!done.ok) return { blank: done.refusal };
  if (Number.isNaN(done.plane[hour])) {
    const parsed = parseFormula(draft.formula, draft.operands.length);
    const values = result.operands.map((line) => (line === null ? NaN : line.values[hour]));
    const got = parsed.tree === null ? undefined : evaluateHour(parsed.tree, values);
    const why =
      got === undefined || 'value' in got
        ? 'no value'
        : got.blank.kind === 'operand'
          ? `no value in x${got.blank.x}`
          : got.blank.kind === 'divide'
            ? 'divided by zero'
            : 'not a number';
    return { blank: `blank: ${why}` };
  }
  const count = draft.operands.length;
  const unit = draft.unit ?? '';
  const tokens: { text: string; x?: number }[] = [];
  let at = 0;
  const text = draft.formula.trim();
  for (const word of text.matchAll(/[A-Za-z_][A-Za-z0-9_]*/g)) {
    const named = /^[xX]([1-9][0-9]*)$/.exec(word[0]);
    if (named === null || Number(named[1]) > count) continue;
    const x = Number(named[1]);
    if (word.index > at) tokens.push({ text: text.slice(at, word.index) });
    const line = result.operands[x - 1];
    const v = line === null ? NaN : line.values[hour];
    const have = line === null ? '' : line.unit;
    tokens.push({
      text:
        have === CONDITION_UNIT
          ? `x${x} ${truthText(v)}`
          : `x${x} ${valueText(v)}${have === '' ? '' : ` ${have}`}`,
      x,
    });
    at = word.index + word[0].length;
  }
  if (at < text.length) tokens.push({ text: text.slice(at) });
  if (unit === CONDITION_UNIT) {
    tokens.push({ text: ` = ${truthText(done.plane[hour])}` });
    return { tokens };
  }
  const total = valueText(done.plane[hour]);
  tokens.push({ text: ` = ${unit === '' ? total : `${total} ${unit}`}` });
  return { tokens };
}
