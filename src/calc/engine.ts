// src/calc/engine.ts
//
// The one module that turns Calculation definitions into hourly planes, in
// dependency order, and into the line a pane draws. It holds only a cache
// (per Calculation, keyed on everything its result reads), so an unchanged
// Calculation costs no resolve and returns the same plane object. It never
// throws out of `result` or `draft`: whatever cannot be computed is one
// refusal sentence. Tables are reached only through the `EngineHost` the root
// hands in, so this module imports no table kind.
//
// Three rules worth keeping. A Calculation skips every Feb 29 slot hour (NaN,
// counted nowhere), so a leap year counts 8,760 hours. A loop or a chain past
// `CALC_MAX_CHAIN` is found before any plane is built, from the definitions
// alone, so its refusal never depends on which Calculation was asked for
// first. A Calculation never masks its shared plane in place: the drawn line
// is a copy.

import { applyMask, isAllZero, quantiles, stats } from '../kernels';
import {
  YEAR_SLOT_HOURS,
  buildCalendar,
  buildMask,
  conditionRefusal,
  FEB_29_HOUR,
  statedFirstYear,
} from '../model/calendar';
import type { YearSpan } from '../model/calendar';
import type { Filters } from '../model/types';
import { PERCENT, normalizeToRange, rangeLabel } from '../series/range';
import { refusedSeries } from '../series/model';
import type { ResolveOptions, SeriesBuffers } from '../series/model';
import type { CaseSeries } from '../ui/charts';
import { evaluatePlane, type Evaluation } from './evaluate';
import { CALC_MAX_CHAIN, CALC_MAX_OPERANDS, formulaNames } from './expr';
import type {
  Calculation,
  CalculationDef,
  CalculationStore,
  Operand,
  SeriesOperand,
} from './model';

export const NO_FILTERS: Filters = Object.freeze({
  years: null,
  dates: null,
  hoursOfDay: null,
  daysOfWeek: null,
  seasons: null,
  tou: null,
  condition: null,
});

export interface OperandLine {
  readonly values: Float32Array;
  readonly span: YearSpan;
  readonly unit: string;
  /** The operand line's own warnings (a plain-mean fallback, a capless unit). */
  readonly warnings: readonly string[];
}
export interface EngineHost {
  store: Pick<CalculationStore, 'get' | 'list'>;
  /** One series raw: no hour filter, own unit. `values` is valid until the
   * next call. null: its table is not loaded. */
  resolveOperand(op: SeriesOperand): OperandLine | { readonly refusal: string } | null;
  /** Moves whenever resolveOperand(op) could return something else. */
  operandKey(op: SeriesOperand): string;
  hasCase(caseId: string): boolean;
  /** A loaded Case has this name. */
  caseNamed(name: string): boolean;
  caseLabel(caseId: string): string;
}
export type CalcResult =
  | {
      readonly ok: true;
      readonly key: string;
      readonly plane: Float32Array;
      readonly span: YearSpan;
      readonly unit: string;
      readonly evaluation: Evaluation;
      readonly operandSpans: readonly YearSpan[];
      /** Operand warnings, each prefixed `x{k}: `. */
      readonly warnings: readonly string[];
    }
  | {
      readonly ok: false;
      readonly key: string;
      readonly refusal: string;
      /** This Calculation's own broken series x's. */
      readonly brokenHere: readonly number[];
    };
export interface DraftResult {
  readonly result: CalcResult;
  /** Copies, for "Check my math"; null where the operand is broken. */
  readonly operands: readonly (OperandLine | null)[];
}
export interface CalculationEngine {
  /** undefined: no such Calculation. */
  result(id: string): CalcResult | undefined;
  /** Uncached. */
  draft(def: CalculationDef): DraftResult;
  forget(id: string): void;
}

/** Why a refusal is what it is, kept beside the result so a Calculation above
 * can word one sentence for the bottom-most broken series. */
type Cause =
  | { readonly kind: 'series'; readonly groups: readonly BrokenGroup[] }
  | { readonly kind: 'text'; readonly text: string; readonly whole: boolean };
interface BrokenGroup {
  readonly xs: readonly number[];
  readonly what: string;
  readonly why: (plural: boolean) => string;
}
interface Bottom {
  /** `x{k} ({name})` per Calculation between this one and the cause. */
  readonly levels: readonly string[];
  readonly cause: Cause;
}

const DRAFT_ID = '';

function calcOperandId(op: unknown): string | undefined {
  const named = (op as { calculation?: unknown } | null)?.calculation;
  return typeof named === 'string' ? named : undefined;
}
function seriesOf(op: unknown): SeriesOperand | undefined {
  const series = (op as { series?: unknown } | null)?.series;
  return typeof series === 'object' && series !== null ? (series as SeriesOperand) : undefined;
}

export function spanText(span: YearSpan): string {
  const first = statedFirstYear(span);
  if (first === undefined) return 'no stated year';
  return span.numYears <= 1 ? String(first) : `${first}–${first + span.numYears - 1}`;
}

const yearsText = (n: number) => `${n} year${n === 1 ? '' : 's'}`;
const withPeriod = (text: string) => (text.endsWith('.') ? text : `${text}.`);
// A series name (x9) keeps its case: X9 would name nothing the formula holds.
const capital = (text: string) =>
  /^x\d/.test(text) ? text : text.charAt(0).toUpperCase() + text.slice(1);

let zeroTou = new Uint8Array(0);

/** Keep-mask over x1's calendar with every Feb 29 hour off. */
export function calcMask(filters: Filters, span: YearSpan, out: Uint8Array): Uint8Array {
  if (zeroTou.length < out.length) zeroTou = new Uint8Array(out.length);
  buildMask(filters, buildCalendar(span.firstYear, span.numYears), zeroTou, out);
  for (let year = 0; year < span.numYears; year++) {
    const start = year * YEAR_SLOT_HOURS + FEB_29_HOUR;
    out.fill(0, start, start + 24);
  }
  return out;
}

export function createCalculationEngine(host: EngineHost): CalculationEngine {
  interface Entry {
    readonly key: string;
    readonly result: CalcResult;
  }
  const cache = new Map<string, Entry>();
  let planeSeq = 0;
  const bottoms = new WeakMap<CalcResult, Bottom>();

  const refuse = (
    calc: Calculation,
    bottom: Bottom,
    brokenHere: readonly number[] = [],
  ): CalcResult => {
    const { levels, cause } = bottom;
    let refusal: string;
    if (cause.kind === 'text') {
      // A sentence stands as it is; a fragment is made one.
      refusal =
        levels.length > 0
          ? `Cannot be drawn. Broken through ${levels.join(', then its ')}: ${withPeriod(cause.text)}`
          : cause.whole
            ? cause.text
            : `Cannot be drawn. ${withPeriod(capital(cause.text))}`;
    } else {
      const through = levels.length > 0;
      const groups = cause.groups
        .map((group) => {
          const plural = group.xs.length > 1;
          return `${through ? 'its ' : ''}${group.xs.map((x) => `x${x}`).join(', ')} (${group.what}): ${group.why(plural).replace(/\.$/, '')}`;
        })
        .join('; ');
      refusal = `Cannot be drawn. ${through ? `Broken through ${levels.join(', then its ')}: ` : ''}${groups}.`;
    }
    const result: CalcResult = {
      ok: false,
      key: `${calc.id}@${calc.rev}:${refusal}`,
      refusal,
      brokenHere,
    };
    bottoms.set(result, bottom);
    return result;
  };
  const refuseText = (
    calc: Calculation,
    text: string,
    brokenHere: readonly number[] = [],
    whole = false,
  ) => refuse(calc, { levels: [], cause: { kind: 'text', text, whole } }, brokenHere);

  /** A loop or an over-long chain, from the definitions alone. */
  function structureProblem(root: Calculation): string | undefined {
    const memo = new Map<string, number>();
    const stack: Calculation[] = [];
    let loop: string | undefined;
    const visit = (calc: Calculation): number => {
      stack.push(calc);
      let deepest = 0;
      for (const op of calc.operands) {
        const under = calcOperandId(op);
        if (under === undefined || loop !== undefined) continue;
        const at = stack.findIndex((c) => c.id === under);
        if (at >= 0) {
          const path = [...stack.slice(at).map((c) => c.name), stack[at].name];
          loop = `${path[0]} uses itself through ${path.join(' → ')}.`;
          continue;
        }
        const next = host.store.get(under);
        if (next === undefined) continue;
        let depth = memo.get(under);
        if (depth === undefined) {
          depth = stack.length > CALC_MAX_CHAIN + 1 ? CALC_MAX_CHAIN + 1 : visit(next);
          memo.set(under, depth);
        }
        deepest = Math.max(deepest, depth);
      }
      stack.pop();
      return deepest + 1;
    };
    const depth = visit(root);
    if (loop !== undefined) return loop;
    return depth > CALC_MAX_CHAIN
      ? `${root.name} sits under more than ${CALC_MAX_CHAIN} Calculations.`
      : undefined;
  }

  function ownProblem(calc: Calculation): string | undefined {
    if (calc.problem !== undefined) return `it could not be read: ${calc.problem}`;
    if (calc.formula === null) return 'it has no formula.';
    if (calc.operands.length === 0) return 'it has no series.';
    if (calc.operands.length > CALC_MAX_OPERANDS) {
      return `it has more than ${CALC_MAX_OPERANDS} series.`;
    }
    for (const x of formulaNames(calc.formula)) {
      if (x > calc.operands.length) return `x${x} is not one of its series.`;
    }
    return undefined;
  }

  function caseState(op: SeriesOperand): string {
    return `${host.hasCase(op.caseId) ? 1 : 0}${host.caseNamed(op.caseName) ? 1 : 0}${host.caseLabel(op.caseId)}`;
  }

  function describe(op: SeriesOperand): { caseText: string; subject: string; table: string } {
    const caseText = host.hasCase(op.caseId) ? host.caseLabel(op.caseId) : op.caseName;
    const table = capital(op.kind) + (op.groupBy !== undefined ? ' Groups' : '');
    const subject =
      op.label ?? (op.groupBy !== undefined ? String(op.groupValue) : String(op.entity));
    return { caseText, subject, table };
  }

  interface Context {
    /** Results made during this call: a Calculation used twice is read once. */
    readonly memo: Map<string, { result: CalcResult; lines: (OperandLine | null)[] }>;
    readonly keepLines: boolean;
  }

  function compute(
    calc: Calculation,
    context: Context,
    cached: boolean,
  ): { result: CalcResult; lines: (OperandLine | null)[] } {
    const known = cached ? context.memo.get(calc.id) : undefined;
    if (known !== undefined) return known;
    let made: { result: CalcResult; lines: (OperandLine | null)[] };
    try {
      made = build(calc, context, cached);
    } catch (error) {
      const text = `it could not be computed: ${error instanceof Error ? error.message : String(error)}`;
      made = { result: refuseText(calc, text), lines: [] };
    }
    if (cached) context.memo.set(calc.id, made);
    return made;
  }

  function build(calc: Calculation, context: Context, cached: boolean) {
    const empty = (result: CalcResult) => ({ result, lines: [] as (OperandLine | null)[] });
    const problem = ownProblem(calc);
    if (problem !== undefined) return empty(refuseText(calc, problem));
    const formula = calc.formula!;
    const count = calc.operands.length;

    // Upstream Calculations first, then a key from everything this result reads.
    const upstream: (CalcResult | undefined)[] = [];
    const pieces: string[] = [];
    calc.operands.forEach((op, i) => {
      const under = calcOperandId(op);
      const series = seriesOf(op);
      if (under !== undefined) {
        const next = host.store.get(under);
        if (next === undefined) {
          upstream[i] = undefined;
          pieces.push('c:gone');
        } else {
          const got = compute(next, context, true).result;
          upstream[i] = got;
          pieces.push(`c:${got.key}`);
        }
      } else if (series !== undefined) {
        pieces.push(`s:${host.operandKey(series)}|${caseState(series)}`);
      } else {
        pieces.push('?');
      }
    });
    const key = `${calc.rev}|${pieces.join('|')}`;
    if (cached) {
      const held = cache.get(calc.id);
      if (held !== undefined && held.key === key) {
        return { result: held.result, lines: [] as (OperandLine | null)[] };
      }
    }

    const done = (result: CalcResult, lines: (OperandLine | null)[]) => {
      if (cached) cache.set(calc.id, { key, result });
      return { result, lines };
    };

    // Resolve every operand; a broken one is named, never skipped.
    const lines: (OperandLine | null)[] = new Array(count).fill(null);
    const planes: Float32Array[] = new Array(count);
    const spans: YearSpan[] = new Array(count);
    const warnings: string[] = [];
    interface Broken {
      x: number;
      op: SeriesOperand;
      why: string | ((plural: boolean) => string);
    }
    const broken: Broken[] = [];
    let throughX = 0;
    for (let i = 0; i < count; i++) {
      const x = i + 1;
      const op = calc.operands[i];
      const under = calcOperandId(op);
      const series = seriesOf(op);
      if (under !== undefined) {
        const got = upstream[i];
        if (got === undefined)
          return done(refuseText(calc, `x${x} names a Calculation that is gone.`), lines);
        if (!got.ok) {
          if (throughX === 0) throughX = x;
          continue;
        }
        planes[i] = got.plane;
        spans[i] = got.span;
        lines[i] = {
          values: context.keepLines ? got.plane.slice() : got.plane,
          span: got.span,
          unit: got.unit,
          warnings: got.warnings,
        };
        for (const w of got.warnings) warnings.push(`x${x}: ${w}`);
      } else if (series !== undefined) {
        let why: Broken['why'] | undefined;
        if (!host.hasCase(series.caseId)) {
          const replaced = host.caseNamed(series.caseName);
          why = (plural) =>
            `${plural ? 'their' : 'its'} Case was ${replaced ? 'replaced' : 'removed'}; pick ${plural ? 'them' : 'it'} again.`;
        } else {
          const line = host.resolveOperand(series);
          if (line === null) {
            why = (plural) =>
              `${plural ? 'their' : 'its'} table is no longer loaded; pick ${plural ? 'them' : 'it'} again.`;
          } else if ('refusal' in line) {
            why = line.refusal;
          } else {
            const copy = line.values.slice();
            planes[i] = copy;
            spans[i] = line.span;
            lines[i] = { values: copy, span: line.span, unit: line.unit, warnings: line.warnings };
            for (const w of line.warnings) warnings.push(`x${x}: ${w}`);
          }
        }
        if (why !== undefined) broken.push({ x, op: series, why });
      } else {
        return done(refuseText(calc, `x${x} is not a series this build can read.`), lines);
      }
    }

    if (broken.length > 0) {
      // One group per (Case, table, variable, reason), in order of first x.
      const groups = new Map<string, Broken[]>();
      for (const item of broken) {
        const { caseText, table } = describe(item.op);
        const whyText = typeof item.why === 'string' ? item.why : item.why(false);
        const id = [caseText, table, item.op.variable, whyText].join('\u0000');
        groups.set(id, [...(groups.get(id) ?? []), item]);
      }
      const grouped: BrokenGroup[] = [...groups.values()].map((items) => {
        const { caseText, table } = describe(items[0].op);
        const subjects = items.map((item) => describe(item.op).subject).join(', ');
        const why = items[0].why;
        return {
          xs: items.map((item) => item.x),
          what: `${caseText} · ${table} · ${subjects} · ${items[0].op.variable}`,
          why: typeof why === 'string' ? () => why : why,
        };
      });
      const result = refuse(
        calc,
        { levels: [], cause: { kind: 'series', groups: grouped } },
        broken.map((b) => b.x),
      );
      return done(result, lines);
    }
    if (throughX > 0) {
      const above = upstream[throughX - 1] as Extract<CalcResult, { ok: false }>;
      const bottom = bottoms.get(above) ?? {
        levels: [],
        cause: { kind: 'text', text: above.refusal, whole: true } as Cause,
      };
      const name = host.store.get(calcOperandId(calc.operands[throughX - 1])!)?.name ?? '';
      return done(
        refuse(calc, {
          levels: [`x${throughX} (${name})`, ...bottom.levels],
          cause: bottom.cause,
        }),
        lines,
      );
    }

    // Every operand reads the same number of years as x1.
    for (let i = 1; i < count; i++) {
      if (spans[i].numYears !== spans[0].numYears) {
        return done(
          refuseText(
            calc,
            `x${i + 1} spans ${yearsText(spans[i].numYears)}; x1 spans ${yearsText(spans[0].numYears)}.`,
            [],
            true,
          ),
          lines,
        );
      }
    }

    const plane = new Float32Array(planes[0].length);
    const evaluation = evaluatePlane(formula, planes, plane, (hour) => {
      const slot = hour % YEAR_SLOT_HOURS;
      return slot >= FEB_29_HOUR && slot < FEB_29_HOUR + 24;
    });
    const result: CalcResult = {
      ok: true,
      key: `t${++planeSeq}`,
      plane,
      span: spans[0],
      unit: calc.unit,
      evaluation,
      operandSpans: spans,
      warnings,
    };
    return done(result, lines);
  }

  /** The refusal a loop or a long chain gets, or undefined. */
  function checked(calc: Calculation): CalcResult | undefined {
    const text = structureProblem(calc);
    return text === undefined ? undefined : refuseText(calc, text, [], true);
  }

  /** Never throws: a definition of any shape is a refusal at worst. */
  function run(calc: Calculation, context: Context, cached: boolean) {
    try {
      const refused = checked(calc);
      if (refused !== undefined) return { result: refused, lines: [] as (OperandLine | null)[] };
      return compute(calc, context, cached);
    } catch (error) {
      const text = `it could not be computed: ${error instanceof Error ? error.message : String(error)}`;
      return { result: refuseText(calc, text), lines: [] as (OperandLine | null)[] };
    }
  }

  return {
    result(id) {
      const calc = host.store.get(id);
      if (calc === undefined) return undefined;
      return run(calc, { memo: new Map(), keepLines: false }, true).result;
    },
    draft(def) {
      const operands: readonly Operand[] = Array.isArray(def.operands) ? def.operands : [];
      const calc: Calculation = { ...def, operands, id: DRAFT_ID, rev: -1 };
      const made = run(calc, { memo: new Map(), keepLines: true }, false);
      return {
        result: made.result,
        operands: operands.map((_, i) => made.lines[i] ?? null),
      };
    },
    forget(id) {
      cache.delete(id);
    },
  };
}

/** One result as a drawn line, the way a kind's resolver builds one. */
export function calculationLine(
  calc: Calculation,
  result: CalcResult,
  filters: Filters,
  buffers: SeriesBuffers,
  options: ResolveOptions,
  perUnit: boolean,
): CaseSeries {
  if (filters.tou !== null) {
    return refusedSeries(
      options,
      calc.name,
      'A Calculation has no TOU hours, so a TOU filter cannot keep any of them.',
      buffers,
      calc.unit,
    );
  }
  if (!result.ok) return refusedSeries(options, calc.name, result.refusal, buffers, calc.unit);
  const unkept = conditionRefusal(filters.condition, result.span);
  if (unkept !== undefined) return refusedSeries(options, calc.name, unkept, buffers, calc.unit);

  // The plane is shared by every reader: the line works on a copy. Buffers
  // shorter than the plane are a caller's error, never a silent truncation.
  if (buffers.series.length < result.plane.length) {
    throw new Error(
      `buffers of ${buffers.series.length} hours cannot hold a plane of ${result.plane.length}`,
    );
  }
  buffers.series.set(result.plane);
  calcMask(filters, result.span, buffers.mask);
  const rangeText = perUnit
    ? rangeLabel(normalizeToRange(buffers.series, {}, PERCENT, buffers.mask))
    : undefined;
  for (let hour = 0; hour < buffers.series.length; hour++) {
    buffers.display[hour] = buffers.mask[hour] === 1 ? buffers.series[hour] : NaN;
  }
  const n = applyMask(buffers.series, buffers.mask, buffers.gathered);
  const summary = stats(buffers.gathered, n);
  const allZero = isAllZero(buffers.gathered, n);
  const spread = quantiles(buffers.gathered, n);

  const warnings = [...result.warnings];
  let blank = 0;
  const parts: string[] = [];
  for (const tally of result.evaluation.blanks) {
    blank += tally.count;
    const { reason } = tally;
    parts.push(
      reason.kind === 'operand'
        ? `${tally.count} with no x${reason.x} value`
        : reason.kind === 'divide'
          ? `${tally.count} divided by zero`
          : `${tally.count} not a number`,
    );
  }
  if (blank > 0) {
    warnings.push(
      `${calc.name}: ${blank.toLocaleString('en-US')} of ${(8760 * result.span.numYears).toLocaleString('en-US')} hours blank (${parts.join(', ')}).`,
    );
  }

  const line: CaseSeries & { span: YearSpan & { skipsLeapDay: true } } = {
    name: options.name,
    detail: options.detail,
    color: options.color,
    dashed: options.dashed,
    unit: rangeText ? '%' : calc.unit,
    quantity: calc.name,
    values: buffers.display,
    warnings,
    sorted: buffers.gathered,
    n,
    stats: summary,
    quantiles: spread,
    allZero,
    ...(rangeText ? { rangeLabel: rangeText } : {}),
    span: { ...result.span, skipsLeapDay: true },
  };
  return line;
}
