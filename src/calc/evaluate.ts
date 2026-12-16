// src/calc/evaluate.ts
//
// Runs a formula tree over hourly planes: `evaluatePlane` for a whole plane,
// `evaluateHour` for one hour (the editor's worked example). Arithmetic is in
// double precision and the result is stored as Float32. A blank is never
// turned into 0 or any fill value: an hour whose operand is blank, whose
// division by zero ran, or whose result is not finite is blank and counted by
// reason. The tree is compiled to closures, never handed to `eval` or `Function`.

import { formulaNames, type ExprNode } from './expr';

export type BlankReason =
  | { readonly kind: 'operand'; readonly x: number }
  | { readonly kind: 'divide' }
  | { readonly kind: 'nonFinite' };
export interface BlankTally {
  readonly reason: BlankReason;
  readonly count: number;
  readonly firstHours: readonly number[];
}
export const BLANK_SAMPLE_HOURS = 3;
export interface Evaluation {
  readonly valued: number;
  readonly blanks: readonly BlankTally[];
}

/** Set by a division by zero that ran; read and cleared by each caller. A
 * module flag rather than a return value so a compiled formula allocates
 * nothing per hour. */
let divideRan = false;

type Hourly = (hour: number) => number;

/** The formula as nested closures over the operand planes, built once per
 * call so the hour loop does no dispatch on node shape. A comparison, or a
 * `?` condition, with a NaN or infinite input is NaN: a blank is never
 * turned into a 0 or a 1 by being compared. */
function compile(node: ExprNode, columns: readonly ArrayLike<number>[]): Hourly {
  if ('n' in node) {
    const n = node.n;
    return () => n;
  }
  if ('x' in node) {
    const column = columns[node.x - 1];
    return (hour) => column[hour];
  }
  if ('fn' in node) {
    const args = node.args.map((arg) => compile(arg, columns));
    if (node.fn === 'abs') {
      const only = args[0];
      return (hour) => Math.abs(only(hour));
    }
    const pick = node.fn === 'min' ? Math.min : Math.max;
    return (hour) => {
      let best = args[0](hour);
      for (let k = 1; k < args.length; k++) best = pick(best, args[k](hour));
      return best;
    };
  }
  if (node.op === 'neg') {
    const a = compile(node.a, columns);
    return (hour) => -a(hour);
  }
  if (node.op === 'not') {
    const a = compile(node.a, columns);
    return (hour) => {
      const p = a(hour);
      return Number.isFinite(p) ? (p === 0 ? 1 : 0) : NaN;
    };
  }
  if (node.op === '?') {
    const test = compile(node.if, columns);
    const yes = compile(node.then, columns);
    const no = compile(node.else, columns);
    return (hour) => {
      const c = test(hour);
      if (!Number.isFinite(c)) return NaN;
      return c !== 0 ? yes(hour) : no(hour);
    };
  }
  const a = compile(node.a, columns);
  const b = compile(node.b, columns);
  switch (node.op) {
    // The right side runs only when the left does not settle the answer, so a
    // division by zero there is not counted in an hour that never reached it.
    case 'and':
      return (hour) => {
        const p = a(hour);
        if (!Number.isFinite(p)) return NaN;
        if (p === 0) return 0;
        const q = b(hour);
        return Number.isFinite(q) ? (q !== 0 ? 1 : 0) : NaN;
      };
    case 'or':
      return (hour) => {
        const p = a(hour);
        if (!Number.isFinite(p)) return NaN;
        if (p !== 0) return 1;
        const q = b(hour);
        return Number.isFinite(q) ? (q !== 0 ? 1 : 0) : NaN;
      };
    case '+':
      return (hour) => a(hour) + b(hour);
    case '-':
      return (hour) => a(hour) - b(hour);
    case '*':
      return (hour) => a(hour) * b(hour);
    case '/':
      return (hour) => {
        const p = a(hour);
        const q = b(hour);
        if (q === 0) {
          divideRan = true;
          return NaN;
        }
        return p / q;
      };
    case '^':
      return (hour) => Math.pow(a(hour), b(hour));
    default: {
      const test = COMPARES[node.op];
      return (hour) => {
        const p = a(hour);
        const q = b(hour);
        if (!Number.isFinite(p) || !Number.isFinite(q)) return NaN;
        return test(p, q) ? 1 : 0;
      };
    }
  }
}

const COMPARES: Readonly<Record<string, (p: number, q: number) => boolean>> = {
  '<': (p, q) => p < q,
  '<=': (p, q) => p <= q,
  '>': (p, q) => p > q,
  '>=': (p, q) => p >= q,
  '==': (p, q) => p === q,
  '!=': (p, q) => p !== q,
};

function checkNames(names: readonly number[], available: number): void {
  if (names.length > 0 && names[names.length - 1] > available) {
    throw new Error(`the formula names x${names[names.length - 1]}, past ${available} operands`);
  }
}

/** One hour as `evaluatePlane` would compute it from the same stored values:
 * operands and the result both pass through Float32. */
export function evaluateHour(
  tree: ExprNode,
  values: readonly number[],
): { readonly value: number } | { readonly blank: BlankReason } {
  const names = formulaNames(tree);
  checkNames(names, values.length);
  const stored = values.map((v) => Float32Array.of(v));
  for (const k of names) {
    if (Number.isNaN(stored[k - 1][0])) return { blank: { kind: 'operand', x: k } };
  }
  divideRan = false;
  const value = Math.fround(compile(tree, stored)(0));
  if (divideRan) return { blank: { kind: 'divide' } };
  if (!Number.isFinite(value)) return { blank: { kind: 'nonFinite' } };
  return { value };
}

export function evaluatePlane(
  tree: ExprNode,
  operands: readonly Float32Array[],
  out: Float32Array,
  skip?: (hour: number) => boolean,
): Evaluation {
  const names = formulaNames(tree);
  checkNames(names, operands.length);
  const hourly = compile(tree, operands);
  for (const k of names) {
    if (operands[k - 1].length !== out.length) {
      throw new Error(`operand x${k} is ${operands[k - 1].length} hours, the result ${out.length}`);
    }
  }
  const operandCount = new Array<number>(names.length).fill(0);
  const operandFirst: number[][] = names.map(() => []);
  let divideCount = 0;
  const divideFirst: number[] = [];
  let nonFiniteCount = 0;
  const nonFiniteFirst: number[] = [];
  let valued = 0;

  hours: for (let hour = 0; hour < out.length; hour++) {
    if (skip !== undefined && skip(hour)) {
      out[hour] = NaN;
      continue;
    }
    for (let j = 0; j < names.length; j++) {
      if (Number.isNaN(operands[names[j] - 1][hour])) {
        out[hour] = NaN;
        operandCount[j]++;
        if (operandFirst[j].length < BLANK_SAMPLE_HOURS) operandFirst[j].push(hour);
        continue hours;
      }
    }
    divideRan = false;
    const value = hourly(hour);
    if (divideRan) {
      out[hour] = NaN;
      divideCount++;
      if (divideFirst.length < BLANK_SAMPLE_HOURS) divideFirst.push(hour);
      continue;
    }
    // A double past the Float32 range stores as infinity, which is blank too.
    const stored = Math.fround(value);
    if (!Number.isFinite(stored)) {
      out[hour] = NaN;
      nonFiniteCount++;
      if (nonFiniteFirst.length < BLANK_SAMPLE_HOURS) nonFiniteFirst.push(hour);
      continue;
    }
    out[hour] = stored;
    valued++;
  }

  const blanks: BlankTally[] = [];
  names.forEach((x, j) => {
    if (operandCount[j] > 0) {
      blanks.push({
        reason: { kind: 'operand', x },
        count: operandCount[j],
        firstHours: operandFirst[j],
      });
    }
  });
  if (divideCount > 0) {
    blanks.push({ reason: { kind: 'divide' }, count: divideCount, firstHours: divideFirst });
  }
  if (nonFiniteCount > 0) {
    blanks.push({
      reason: { kind: 'nonFinite' },
      count: nonFiniteCount,
      firstHours: nonFiniteFirst,
    });
  }
  return { valued, blanks };
}
