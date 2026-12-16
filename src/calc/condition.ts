// src/calc/condition.ts
//
// Which Calculations are true/false and which hours a Condition keeps. A
// Condition is a Calculation whose formula is true/false, read off the formula
// each time and never stored, so a bundle cannot hold a flag that disagrees
// with it. Everything here is iterative over the store: a restored bundle may
// hold loops and chains of 500, and neither may overflow a render.

import {
  FEB_29_HOUR,
  realHours,
  STAND_IN_YEAR,
  statedFirstYear,
  YEAR_SLOT_HOURS,
  type YearSpan,
} from '../model/calendar';
import type { HourCondition } from '../model/types';
import type { CalcResult } from './engine';
import { formulaNames, printFormula, type ExprNode } from './expr';
import type { Calculation, CalculationDef, CalculationStore } from './model';

type Store = Pick<CalculationStore, 'get' | 'list' | 'rev'>;

const COMPARE: readonly string[] = ['<', '<=', '>', '>=', '==', '!='];
const LOGIC: readonly string[] = ['and', 'or', 'not'];

/** The op of a node, defensively: a restored tree is whatever the bundle said. */
function opOf(node: unknown): string | undefined {
  const op = (node as { op?: unknown } | null)?.op;
  return typeof op === 'string' ? op : undefined;
}
/** The sides of an `and`, `or` or `not` node, else none. */
function logicSides(node: unknown): ExprNode[] {
  const op = opOf(node);
  const n = node as { a?: ExprNode; b?: ExprNode };
  if (op === 'not') return n.a === undefined ? [] : [n.a];
  if (op === 'and' || op === 'or') return [n.a, n.b].filter((s): s is ExprNode => s !== undefined);
  return [];
}
function xOf(node: unknown): number | undefined {
  const x = (node as { x?: unknown } | null)?.x;
  return typeof x === 'number' ? x : undefined;
}
/** A comparison, `and`, `or` or `not`: a node that is true/false by its shape. */
function isTrueFalseShape(node: unknown): boolean {
  const op = opOf(node);
  return op !== undefined && (COMPARE.includes(op) || LOGIC.includes(op));
}
/** The Calculation id the operand x{n} names, or undefined for a series. */
function calcIdAt(def: CalculationDef, x: number): string | undefined {
  const op = Array.isArray(def.operands) ? def.operands[x - 1] : undefined;
  const named = (op as { calculation?: unknown } | null | undefined)?.calculation;
  return typeof named === 'string' ? named : undefined;
}

/** Every node of a tree, pre-order, tolerating shapes it does not know. */
function nodesOf(tree: ExprNode): ExprNode[] {
  const out: ExprNode[] = [];
  const stack: ExprNode[] = [tree];
  while (stack.length > 0) {
    const node = stack.pop() as ExprNode;
    if (typeof node !== 'object' || node === null) continue;
    out.push(node);
    const n = node as unknown as Record<string, unknown>;
    if (Array.isArray(n.args)) for (let i = n.args.length - 1; i >= 0; i--) stack.push(n.args[i]);
    if (n.op === '?') stack.push(n.else as ExprNode, n.then as ExprNode, n.if as ExprNode);
    else {
      if (n.b !== undefined) stack.push(n.b as ExprNode);
      if (n.a !== undefined) stack.push(n.a as ExprNode);
    }
  }
  return out;
}

// ------------------------------------------------------------ true/false set

const memo = new WeakMap<object, { rev: number; set: ReadonlySet<string> }>();

/** Ids of the Calculations whose formula is true/false: the root is a
 * comparison, `and`, `or` or `not`, or a bare x naming one that is. A loop, a
 * missing or unreadable Calculation is not. One pass, no recursion: a chain of
 * bare x's is walked with an explicit path, whatever order the store lists it. */
export function conditionsOf(store: Store): ReadonlySet<string> {
  const rev = store.rev();
  const known = memo.get(store);
  if (known !== undefined && known.rev === rev) return known.set;

  const yes = new Set<string>();
  const decided = new Set<string>();
  for (const start of store.list()) {
    if (decided.has(start.id)) continue;
    const path: string[] = [];
    const onPath = new Set<string>();
    let at: Calculation | undefined = start;
    let answer = false;
    for (;;) {
      if (at === undefined) break; // gone: not true/false
      if (decided.has(at.id)) {
        answer = yes.has(at.id);
        break;
      }
      if (onPath.has(at.id)) break; // a loop
      path.push(at.id);
      onPath.add(at.id);
      const root = at.formula as unknown;
      if (root === null || typeof root !== 'object') break;
      if (isTrueFalseShape(root)) {
        answer = true;
        break;
      }
      const x = xOf(root);
      const under = x === undefined ? undefined : calcIdAt(at, x);
      if (under === undefined) break;
      at = store.get(under);
    }
    for (const id of path) {
      decided.add(id);
      if (answer) yes.add(id);
    }
  }
  memo.set(store, { rev, set: yes });
  return yes;
}

// ------------------------------------------------------------------ wording

function clip(text: string): string {
  return text.length > 60 ? text.slice(0, 57) + '...' : text;
}

/** Why `node`, standing where a true/false is needed, is not one; undefined
 * when it is. */
function notTrueFalse(node: ExprNode, def: CalculationDef, store: Store): string | undefined {
  if (typeof node !== 'object' || node === null) {
    return 'its formula is not one this build can read.';
  }
  if (isTrueFalseShape(node)) return undefined;
  const x = xOf(node);
  if (x !== undefined) {
    const under = calcIdAt(def, x);
    if (under !== undefined) {
      if (conditionsOf(store).has(under)) return undefined;
      const name = store.get(under)?.name;
      return name === undefined
        ? `x${x} names a Calculation that is gone; pick another, or compare a series, as in x${x} > 0.`
        : `x${x} is the Calculation ${name}, which is not true/false; compare it, as in x${x} > 0.`;
    }
    const op = Array.isArray(def.operands) ? def.operands[x - 1] : undefined;
    const series = (op as { series?: { unit?: unknown } } | undefined)?.series;
    if (series === undefined) return `x${x} is not one of its series.`;
    const unit = typeof series.unit === 'string' ? series.unit : '';
    return unit === ''
      ? `x${x} has no unit, not true/false; compare it, as in x${x} > 0.`
      : `x${x} is in ${unit}, not true/false; compare it, as in x${x} > 0.`;
  }
  if ('n' in node) return 'a number is not true/false; compare a series to it, as in x1 > 5.';
  let text: string;
  try {
    text = clip(printFormula(node));
  } catch {
    return 'its formula is not one this build can read.';
  }
  return `${text} is not true/false; compare it, as in (${text}) > 0.`;
}

/** Why a side of `and`, `or` or `not` anywhere in the formula is not
 * true/false, as one sentence, or undefined. */
export function sideProblem(def: CalculationDef, store: Store): string | undefined {
  if (def.formula === null || typeof def.formula !== 'object') return undefined;
  for (const node of nodesOf(def.formula)) {
    for (const side of logicSides(node)) {
      const why = notTrueFalse(side, def, store);
      if (why !== undefined) return why;
    }
  }
  return undefined;
}

/** The Calculations a formula reaches through a bare x standing as a side of
 * `and`/`or`/`not` or as the whole formula, with the x that names each. */
function reached(def: CalculationDef): { x: number; id: string }[] {
  const out: { x: number; id: string }[] = [];
  if (def.formula === null || typeof def.formula !== 'object') return out;
  const take = (node: unknown) => {
    const x = xOf(node);
    const id = x === undefined ? undefined : calcIdAt(def, x);
    if (x !== undefined && id !== undefined) out.push({ x, id });
  };
  take(def.formula);
  for (const node of nodesOf(def.formula)) {
    for (const side of logicSides(node)) take(side);
  }
  return out;
}

/** Why `def` cannot be a Condition now, or undefined (transitive): not
 * true/false at its root, a side that is not, or the same in any Calculation
 * it reaches. Never throws, whatever the store holds. */
export function conditionProblem(def: CalculationDef, store: Store): string | undefined {
  if (def.formula === null || typeof def.formula !== 'object') {
    return def.problem ?? 'it has no formula this build can read.';
  }
  const rootWhy = notTrueFalse(def.formula, def, store);
  if (rootWhy !== undefined) return rootWhy;
  const own = sideProblem(def, store);
  if (own !== undefined) return own;

  const seen = new Set<string>();
  const queue: { def: CalculationDef; label: string }[] = [{ def, label: 'here' }];
  while (queue.length > 0) {
    const { def: from, label } = queue.shift()!;
    for (const { x, id } of reached(from)) {
      if (seen.has(id)) continue;
      seen.add(id);
      const under = store.get(id);
      if (under === undefined) return `x${x} ${label} names a Calculation that is gone.`;
      const use = `x${x} ${label} uses it`;
      if (under.formula === null || typeof under.formula !== 'object') {
        return `${under.name} cannot be read, and ${use}.`;
      }
      if (!conditionsOf(store).has(id)) {
        return `${under.name} is no longer true/false, and ${use}.`;
      }
      const why = sideProblem(under, store);
      if (why !== undefined) return `${under.name}, which x${x} ${label} uses: ${why}`;
      queue.push({ def: under, label: `in ${under.name}` });
    }
  }
  return undefined;
}

// ------------------------------------------------------------------- hours

/** Cases and years a calculation reads, in first-use order, through upstream
 * Calculations too, and the first year of each series read. `resultOf`
 * supplies an upstream's result for its spans; a Case with no stated year is
 * named alone. */
function seriesRead(
  calc: Calculation,
  own: CalcResult,
  store: Store,
  caseLabel: (caseId: string) => string,
  resultOf: (id: string) => CalcResult | undefined,
): { readonly testedOn: string; readonly starts: ReadonlySet<number> } {
  const starts = new Set<number>();
  const cases = new Map<string, { first: number; last: number } | null>();
  const seen = new Set<string>([calc.id]);
  // One frame per Calculation being read: its used x's in order, and where it is.
  interface Frame {
    readonly calc: Calculation;
    readonly spans: readonly YearSpan[];
    readonly xs: number[];
    at: number;
  }
  const frameOf = (at: Calculation, result: CalcResult | undefined): Frame => ({
    calc: at,
    spans: result?.ok === true ? result.operandSpans : [],
    xs: at.formula !== null && typeof at.formula === 'object' ? formulaNames(at.formula) : [],
    at: 0,
  });
  const frames: Frame[] = [frameOf(calc, own)];
  while (frames.length > 0) {
    const frame = frames[frames.length - 1];
    if (frame.at >= frame.xs.length) {
      frames.pop();
      continue;
    }
    const x = frame.xs[frame.at++];
    const under = calcIdAt(frame.calc, x);
    if (under !== undefined) {
      const next = store.get(under);
      if (next !== undefined && !seen.has(under)) {
        seen.add(under);
        frames.push(frameOf(next, resultOf(under)));
      }
      continue;
    }
    const read: YearSpan | undefined = frame.spans[x - 1];
    if (read !== undefined) starts.add(read.firstYear);
    const op = Array.isArray(frame.calc.operands) ? frame.calc.operands[x - 1] : undefined;
    const caseId = (op as { series?: { caseId?: unknown } } | undefined)?.series?.caseId;
    if (typeof caseId !== 'string' || caseId === '') continue;
    const stated = read === undefined ? undefined : statedFirstYear(read);
    const years =
      read === undefined || stated === undefined
        ? null
        : { first: stated, last: stated + read.numYears - 1 };
    const have = cases.get(caseId);
    if (have === undefined) cases.set(caseId, years);
    else if (years !== null) {
      cases.set(
        caseId,
        have === null
          ? years
          : { first: Math.min(have.first, years.first), last: Math.max(have.last, years.last) },
      );
    }
  }
  const parts = [...cases].map(([id, years]) => {
    const label = caseLabel(id);
    if (years === null) return label;
    return years.first === years.last
      ? `${label} ${years.first}`
      : `${label} ${years.first}–${years.last}`;
  });
  const testedOn =
    parts.length <= 1
      ? parts.join('')
      : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
  return { testedOn, starts };
}

/** A span for a Condition that did not compute: an upstream's, else a single
 * year with no stated one. */
function fallbackSpan(
  calc: Calculation,
  resultOf: (id: string) => CalcResult | undefined,
): YearSpan {
  for (const op of Array.isArray(calc.operands) ? calc.operands : []) {
    const under = (op as { calculation?: unknown } | null)?.calculation;
    const got = typeof under === 'string' ? resultOf(under) : undefined;
    if (got?.ok === true) return got.span;
  }
  return { firstYear: STAND_IN_YEAR, numYears: 1, yearless: true };
}

/** The hours a Condition keeps: 1 exactly where the result is finite and not
 * zero, so a blank hour (NaN) and Feb 29 are 0. Refused for any reason, it
 * keeps nothing and says why. `resultOf` is the engine's, for the Cases and
 * years an upstream Calculation read. */
export function hoursOf(
  calc: Calculation,
  result: CalcResult,
  store: Store,
  caseLabel: (caseId: string) => string,
  resultOf: (id: string) => CalcResult | undefined,
): HourCondition {
  const { testedOn, starts } = seriesRead(calc, result, store, caseLabel, resultOf);
  const refuse = (why: string, span: YearSpan): HourCondition => ({
    id: calc.id,
    name: calc.name,
    testedOn,
    span,
    keep: new Uint8Array(span.numYears * YEAR_SLOT_HOURS),
    refusal: why,
  });
  if (!result.ok) return refuse(result.refusal, fallbackSpan(calc, resultOf));
  const span = result.span;
  const problem = conditionProblem(calc, store);
  if (problem !== undefined) return refuse(problem, span);
  // Over several years a result carries x1's years only, so a series from
  // others, here or in an upstream Calculation, would be tested on dates its
  // own Case is then dropped from.
  if (span.numYears > 1 && [...starts].some((year) => year !== span.firstYear)) {
    return refuse(
      `its series start in different years, so one set of dates cannot cover them all; ` +
        `use series that start in the same year.`,
      span,
    );
  }
  const keep = new Uint8Array(span.numYears * YEAR_SLOT_HOURS);
  const plane = result.plane;
  const n = Math.min(keep.length, plane.length);
  for (let h = 0; h < n; h++) {
    const v = plane[h];
    keep[h] = Number.isFinite(v) && v !== 0 ? 1 : 0;
  }
  return { id: calc.id, name: calc.name, testedOn, span, keep };
}

/** What the rail says of a Condition's plane: hours true, hours blank and the
 * real hours it is out of. Feb 29 is counted nowhere (a Calculation skips it),
 * so a year is 8,760. */
export function countHours(
  plane: Float32Array,
  span: YearSpan,
): { readonly trueHours: number; readonly blankHours: number; readonly ofHours: number } {
  let trueHours = 0;
  let blankHours = 0;
  const n = Math.min(plane.length, span.numYears * YEAR_SLOT_HOURS);
  for (let h = 0; h < n; h++) {
    const slot = h % YEAR_SLOT_HOURS;
    if (slot >= FEB_29_HOUR && slot < FEB_29_HOUR + 24) continue;
    const v = plane[h];
    if (Number.isNaN(v)) blankHours++;
    else if (v !== 0) trueHours++;
  }
  return { trueHours, blankHours, ofHours: realHours(span.firstYear, span.numYears, true) };
}
