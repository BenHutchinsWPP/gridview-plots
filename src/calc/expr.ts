// src/calc/expr.ts
//
// The formula language of a Calculation: text to an expression tree
// (`parseFormula`), a tree back to text (`printFormula`), and the reader for a
// tree a bundle supplies (`readSavedFormula`). A tree, not source text, is
// what is saved, so a new function changes no wire shape. There is no `eval`:
// a bundle is a file people send each other, and a formula in it must never
// run as code.
//
// One function, `treeLimitProblem`, measures a tree against the node and
// depth limits. The parser and the reader both call it, so every formula that
// parses can be read back, and every tree the printer and the evaluator
// recurse over is at most `FORMULA_MAX_DEPTH` deep.

export const FORMULA_VERSION = 1;
export const FORMULA_MAX_NODES = 2000;
export const FORMULA_MAX_DEPTH = 64;
export const CALC_MAX_OPERANDS = 26;
export const CALC_MAX_CHAIN = 32;

export type BinaryOp =
  '+' | '-' | '*' | '/' | '^' | '<' | '<=' | '>' | '>=' | '==' | '!=' | 'and' | 'or';
export type ExprNode =
  | { readonly n: number }
  | { readonly x: number }
  | { readonly op: BinaryOp; readonly a: ExprNode; readonly b: ExprNode }
  | { readonly op: 'neg'; readonly a: ExprNode }
  | { readonly op: 'not'; readonly a: ExprNode }
  | { readonly op: '?'; readonly if: ExprNode; readonly then: ExprNode; readonly else: ExprNode }
  | { readonly fn: 'abs' | 'min' | 'max'; readonly args: readonly ExprNode[] };

export interface SavedFormula {
  readonly v: number;
  readonly tree: ExprNode;
}
export interface FormulaProblem {
  readonly start: number;
  readonly end: number;
  readonly message: string;
}
export interface ParsedFormula {
  readonly tree: ExprNode | null;
  readonly problems: readonly FormulaProblem[];
  readonly names: readonly number[];
}

const TOO_LONG = 'The formula is too long.';
const TOO_DEEP = 'The formula nests too deep.';
const NOT_READABLE = 'is not a formula this build can read';

const BINARY_OPS: readonly string[] = [
  '+',
  '-',
  '*',
  '/',
  '^',
  '<',
  '<=',
  '>',
  '>=',
  '==',
  '!=',
  'and',
  'or',
];
const OTHER_OPS: readonly string[] = ['neg', 'not', '?'];
const FUNCTIONS: readonly string[] = ['abs', 'min', 'max'];
const COMPARE_OPS: readonly string[] = ['<', '<=', '>', '>=', '==', '!='];
const KEYWORDS: readonly string[] = ['and', 'or', 'not'];

// ------------------------------------------------------------------ limits

/** The nodes sentence, else the depth sentence, else undefined. Iterative, so a
 * tree of any shape is measured without recursion; it stops counting at the
 * node limit, so a huge tree costs at most that many steps. */
export function treeLimitProblem(tree: ExprNode): string | undefined {
  const stack: ExprNode[] = [tree];
  const depths: number[] = [1];
  let nodes = 0;
  let deepest = 0;
  while (stack.length > 0) {
    const node = stack.pop() as ExprNode;
    const depth = depths.pop() as number;
    nodes++;
    if (nodes > FORMULA_MAX_NODES) return TOO_LONG;
    if (depth > deepest) deepest = depth;
    if ('n' in node || 'x' in node) continue;
    if ('fn' in node) {
      for (const arg of node.args) {
        stack.push(arg);
        depths.push(depth + 1);
      }
    } else if (node.op === 'neg' || node.op === 'not') {
      stack.push(node.a);
      depths.push(depth + 1);
    } else if (node.op === '?') {
      stack.push(node.if, node.then, node.else);
      depths.push(depth + 1, depth + 1, depth + 1);
    } else {
      stack.push(node.a, node.b);
      depths.push(depth + 1, depth + 1);
    }
  }
  return deepest > FORMULA_MAX_DEPTH ? TOO_DEEP : undefined;
}

// ------------------------------------------------------------------ names

export function formulaNames(tree: ExprNode): number[] {
  const seen = new Set<number>();
  const stack: ExprNode[] = [tree];
  while (stack.length > 0) {
    const node = stack.pop() as ExprNode;
    if ('n' in node) continue;
    if ('x' in node) seen.add(node.x);
    else if ('fn' in node) stack.push(...node.args);
    else if (node.op === 'neg' || node.op === 'not') stack.push(node.a);
    else if (node.op === '?') stack.push(node.if, node.then, node.else);
    else stack.push(node.a, node.b);
  }
  return [...seen].sort((p, q) => p - q);
}

export function renumberFormula(tree: ExprNode, to: (x: number) => number): ExprNode {
  if ('n' in tree) return tree;
  if ('x' in tree) return { x: to(tree.x) };
  if ('fn' in tree) return { fn: tree.fn, args: tree.args.map((a) => renumberFormula(a, to)) };
  if (tree.op === 'neg' || tree.op === 'not')
    return { op: tree.op, a: renumberFormula(tree.a, to) };
  if (tree.op === '?') {
    return {
      op: '?',
      if: renumberFormula(tree.if, to),
      then: renumberFormula(tree.then, to),
      else: renumberFormula(tree.else, to),
    };
  }
  return { op: tree.op, a: renumberFormula(tree.a, to), b: renumberFormula(tree.b, to) };
}

// ----------------------------------------------------------------- printer

/** Binding strength, loosest first: ? : , or, and, not, compare, sum,
 * product, unary minus, power, atom. */
function strength(node: ExprNode): number {
  if ('n' in node || 'x' in node || 'fn' in node) return 10;
  switch (node.op) {
    case '?':
      return 1;
    case 'or':
      return 2;
    case 'and':
      return 3;
    case 'not':
      return 4;
    case '<':
    case '<=':
    case '>':
    case '>=':
    case '==':
    case '!=':
      return 5;
    case '+':
    case '-':
      return 6;
    case '*':
    case '/':
      return 7;
    case 'neg':
      return 8;
    default:
      return 9;
  }
}

function print(node: ExprNode, least: number): string {
  const text = printBare(node);
  return strength(node) < least ? `(${text})` : text;
}

function printBare(node: ExprNode): string {
  if ('n' in node) return String(node.n);
  if ('x' in node) return `x${node.x}`;
  if ('fn' in node) return `${node.fn}(${node.args.map((a) => print(a, 1)).join(', ')})`;
  switch (node.op) {
    case 'neg':
      return `-${print(node.a, 8)}`;
    case 'not':
      return `not ${print(node.a, 4)}`;
    case '?':
      return `${print(node.if, 2)} ? ${print(node.then, 1)} : ${print(node.else, 1)}`;
    case 'or':
      return `${print(node.a, 2)} or ${print(node.b, 3)}`;
    case 'and':
      return `${print(node.a, 3)} and ${print(node.b, 4)}`;
    case '+':
    case '-':
      return `${print(node.a, 6)} ${node.op} ${print(node.b, 7)}`;
    case '*':
    case '/':
      return `${print(node.a, 7)} ${node.op} ${print(node.b, 8)}`;
    case '^':
      return `${print(node.a, 10)} ^ ${print(node.b, 8)}`;
    default:
      return `${print(node.a, 6)} ${node.op} ${print(node.b, 6)}`;
  }
}

export function printFormula(tree: ExprNode): string {
  return print(tree, 1);
}

// --------------------------------------------------------------- tokenizer

type TokenKind = 'num' | 'x' | 'word' | 'kw' | 'op' | '(' | ')' | ',' | '?' | ':' | 'bad';
interface Token {
  readonly kind: TokenKind;
  readonly text: string;
  readonly start: number;
  readonly end: number;
  /** The canonical operator of an `op` token, ASCII. */
  readonly op?: string;
  /** What a `bad` token (or an unknown word) says when the parser reaches it. */
  readonly message?: string;
}

const NUMBER = /(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/y;
const WORD = /[A-Za-z_][A-Za-z0-9_]*/y;
const XNAME = /^[xX][1-9][0-9]*$/;
const UNICODE_OPS: Readonly<Record<string, string>> = { '−': '-', '×': '*', '÷': '/' };

/** The word to write for a symbol other people's formulas use. */
const SYMBOL_WORDS: Readonly<Record<string, string>> = {
  '&&': 'and',
  '&': 'and',
  '||': 'or',
  '|': 'or',
  '!': 'not',
};

const notHere = (c: string) => `“${c}” is not part of a formula here.`;
const unknownWord = (w: string) =>
  `${w} is not a series or a function here. Series are x1, x2, …; functions are abs, min and max.`;

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(text[i + 1] ?? ''))) {
      NUMBER.lastIndex = i;
      const m = NUMBER.exec(text) as RegExpExecArray;
      tokens.push({ kind: 'num', text: m[0], start: i, end: i + m[0].length });
      i += m[0].length;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      WORD.lastIndex = i;
      const w = (WORD.exec(text) as RegExpExecArray)[0];
      const isKeyword = KEYWORDS.includes(w.toLowerCase());
      const kind: TokenKind = XNAME.test(w) ? 'x' : isKeyword ? 'kw' : 'word';
      const known = kind === 'x' || kind === 'kw' || FUNCTIONS.includes(w);
      tokens.push({
        kind,
        text: w,
        start: i,
        end: i + w.length,
        ...(known ? {} : { message: unknownWord(w) }),
      });
      i += w.length;
      continue;
    }
    const two = text.slice(i, i + 2);
    const symbol = SYMBOL_WORDS[two] ?? SYMBOL_WORDS[c === '!' || c === '&' || c === '|' ? c : ''];
    if (symbol !== undefined && two !== '!=') {
      const len = SYMBOL_WORDS[two] !== undefined ? 2 : 1;
      tokens.push({
        kind: 'bad',
        text: text.slice(i, i + len),
        start: i,
        end: i + len,
        message: `Write ${symbol}, not ${text.slice(i, i + len)}.`,
      });
      i += len;
      continue;
    }
    if (two === '<=' || two === '>=' || two === '==' || two === '!=') {
      tokens.push({ kind: 'op', text: two, start: i, end: i + 2, op: two });
      i += 2;
      continue;
    }
    if ('+-*/^<>'.includes(c) || c in UNICODE_OPS) {
      tokens.push({ kind: 'op', text: c, start: i, end: i + 1, op: UNICODE_OPS[c] ?? c });
      i++;
      continue;
    }
    if (c === '(' || c === ')' || c === ',' || c === '?' || c === ':') {
      tokens.push({ kind: c, text: c, start: i, end: i + 1 });
      i++;
      continue;
    }
    const whole = String.fromCodePoint(text.codePointAt(i) as number);
    tokens.push({
      kind: 'bad',
      text: whole,
      start: i,
      end: i + whole.length,
      message: notHere(whole),
    });
    i += whole.length;
  }
  return tokens;
}

// ------------------------------------------------------------------ parser

/** Thrown to stop the parse at its first syntax problem. */
class Stop {
  readonly problem: FormulaProblem;
  constructor(problem: FormulaProblem) {
    this.problem = problem;
  }
}

const VERBS: Readonly<Record<string, string>> = {
  '+': 'add',
  '-': 'subtract',
  '*': 'multiply',
  '/': 'divide',
  '^': 'raise',
};

function operandList(count: number): string {
  if (count <= 0) return 'no series yet';
  if (count === 1) return 'x1';
  const names = Array.from({ length: count }, (_, k) => `x${k + 1}`);
  return `${names.slice(0, -1).join(', ')} and ${names[count - 1]}`;
}

function parseTokens(text: string, tokens: readonly Token[]): ExprNode {
  let p = 0;
  // Two counters, both bounded at the depth limit, so the parser's own
  // recursion is bounded before any tree is built: parentheses make no node
  // and nodes that nest do.
  let parens = 0;
  let groups = 0;
  let levels = 0;

  const peek = (): Token | undefined => tokens[p];
  const fail = (start: number, end: number, message: string): never => {
    throw new Stop({ start, end, message });
  };
  const tooDeep = (): never => fail(0, text.length, TOO_DEEP);
  const enter = () => {
    if (++levels > FORMULA_MAX_DEPTH) tooDeep();
  };
  const unclosed = (open: Token): never => {
    const before = text.slice(0, open.start).trim().slice(-8);
    const where = before === '' ? 'at the start of the formula' : `after ${before}`;
    return fail(open.start, open.end, `A ( is never closed. It opens ${where}.`);
  };
  const ternaryNeeds = (at: Token): never =>
    fail(at.start, at.end, 'A ? needs a : and a value after each part.');

  /** An atom was expected and `tok` (or the end) stands there. */
  const missingValue = (): never => {
    const last = tokens[p - 1];
    const tok = peek();
    if (last !== undefined && last.kind === 'op') {
      const verb =
        last.op !== undefined && COMPARE_OPS.includes(last.op) ? 'compare' : VERBS[last.op ?? ''];
      return fail(last.start, last.end, `The formula ends before it says what to ${verb} with.`);
    }
    if (last !== undefined && (last.kind === '?' || last.kind === ':')) return ternaryNeeds(last);
    if (last !== undefined && last.kind === 'kw') {
      return fail(last.start, last.end, `${last.text} needs a value after it.`);
    }
    if (tok !== undefined && tok.kind === ')' && groups === 0) {
      return fail(tok.start, tok.end, 'This ) closes nothing.');
    }
    if (tok === undefined) {
      if (last !== undefined && last.kind === '(') return unclosed(last);
      return fail(0, text.length, 'Write a formula.');
    }
    return fail(tok.start, tok.end, notHere(tok.text));
  };

  const isValueStart = (t: Token | undefined) =>
    t !== undefined &&
    (t.kind === 'num' || t.kind === 'x' || t.kind === 'word' || t.kind === '(' || t.kind === 'bad');

  const keywordIs = (t: Token | undefined, word: string) =>
    t !== undefined && t.kind === 'kw' && t.text.toLowerCase() === word;

  function parseTernary(): ExprNode {
    const cond = parseOr();
    const after = peek();
    if (after !== undefined && keywordIs(after, 'not')) {
      fail(after.start, after.end, 'not goes before a value; write x1 and not x2, not x1 not x2.');
    }
    const q = peek();
    if (q !== undefined && q.kind === '?') {
      p++;
      enter();
      const then = parseTernary();
      const colon = peek();
      if (colon === undefined || colon.kind !== ':') return ternaryNeeds(colon ?? q);
      p++;
      const other = parseTernary();
      levels--;
      return { op: '?', if: cond, then, else: other };
    }
    const next = peek();
    if (isValueStart(next)) {
      const left = tokens[p - 1];
      const right = next as Token;
      if (right.message !== undefined) fail(right.start, right.end, right.message);
      fail(
        left.start,
        right.end,
        `Put an operator between ${left.text} and ${right.text}; write 2 * x1, not 2x1.`,
      );
    }
    return cond;
  }

  function parseOr(): ExprNode {
    let left = parseAnd();
    while (keywordIs(peek(), 'or')) {
      p++;
      left = { op: 'or', a: left, b: parseAnd() };
    }
    return left;
  }

  function parseAnd(): ExprNode {
    let left = parseNot();
    while (keywordIs(peek(), 'and')) {
      p++;
      left = { op: 'and', a: left, b: parseNot() };
    }
    return left;
  }

  function parseNot(): ExprNode {
    if (keywordIs(peek(), 'not')) {
      p++;
      enter();
      const a = parseNot();
      levels--;
      return { op: 'not', a };
    }
    return parseCompare();
  }

  function parseCompare(): ExprNode {
    const left = parseSum();
    const t = peek();
    if (t !== undefined && t.kind === 'op' && COMPARE_OPS.includes(t.op as string)) {
      p++;
      const right = parseSum();
      const again = peek();
      if (again !== undefined && again.kind === 'op' && COMPARE_OPS.includes(again.op as string)) {
        fail(
          again.start,
          again.end,
          'Compare two things at a time; join them with and, as in x1 > 1 and x1 < 5.',
        );
      }
      return { op: t.op as BinaryOp, a: left, b: right };
    }
    return left;
  }

  function parseSum(): ExprNode {
    let left = parseProduct();
    for (;;) {
      const t = peek();
      if (t === undefined || t.kind !== 'op' || (t.op !== '+' && t.op !== '-')) return left;
      p++;
      left = { op: t.op, a: left, b: parseProduct() };
    }
  }

  function parseProduct(): ExprNode {
    let left = parseUnary();
    for (;;) {
      const t = peek();
      if (t === undefined || t.kind !== 'op' || (t.op !== '*' && t.op !== '/')) return left;
      p++;
      left = { op: t.op, a: left, b: parseUnary() };
    }
  }

  function parseUnary(): ExprNode {
    const t = peek();
    if (t !== undefined && t.kind === 'op' && t.op === '-') {
      p++;
      enter();
      const a = parseUnary();
      levels--;
      return { op: 'neg', a };
    }
    return parsePower();
  }

  function parsePower(): ExprNode {
    const base = parseAtom();
    const t = peek();
    if (t !== undefined && t.kind === 'op' && t.op === '^') {
      p++;
      enter();
      const exponent = parseUnary();
      levels--;
      return { op: '^', a: base, b: exponent };
    }
    return base;
  }

  function parseAtom(): ExprNode {
    const t = peek();
    if (t === undefined) return missingValue();
    switch (t.kind) {
      case 'num': {
        p++;
        const n = Number(t.text);
        if (!Number.isFinite(n)) {
          return fail(t.start, t.end, `${t.text} is larger than a formula can hold.`);
        }
        if (n === 0 && /[1-9]/.test(t.text.split(/[eE]/)[0])) {
          return fail(t.start, t.end, `${t.text} is too small a number for a formula.`);
        }
        return { n };
      }
      case 'x':
        p++;
        return { x: Number(t.text.slice(1)) };
      case 'bad':
        return fail(t.start, t.end, t.message as string);
      case 'word':
        return parseCall(t);
      case 'kw': {
        if (keywordIs(t, 'not')) {
          return fail(
            t.start,
            t.end,
            'not cannot follow an operator or a minus here; put it in parentheses, as (not x1).',
          );
        }
        const before = tokens[p - 1];
        if (before !== undefined && before.kind === 'kw') return missingValue();
        // The spreadsheet form, AND(a, b).
        if (tokens[p + 1]?.kind === '(') {
          const word = t.text.toLowerCase();
          return fail(
            t.start,
            t.end,
            `Write ${word} between the two, as in x1 > 5 ${word} x2 > 3.`,
          );
        }
        return fail(t.start, t.end, `${t.text} needs a value before it.`);
      }
      case '(': {
        p++;
        if (++parens > FORMULA_MAX_DEPTH) tooDeep();
        groups++;
        const inner = parseTernary();
        const close = peek();
        if (close === undefined) return unclosed(t);
        if (close.kind !== ')') return fail(close.start, close.end, notHere(close.text));
        p++;
        parens--;
        groups--;
        return inner;
      }
      default:
        return missingValue();
    }
  }

  function parseCall(name: Token): ExprNode {
    const open = tokens[p + 1];
    if (!FUNCTIONS.includes(name.text)) {
      if (open !== undefined && open.kind === '(') {
        return fail(
          name.start,
          name.end,
          `${name.text} is not a function here; the functions are abs, min and max.`,
        );
      }
      return fail(name.start, name.end, name.message as string);
    }
    const fn = name.text as 'abs' | 'min' | 'max';
    const arity = fn === 'abs' ? 'abs takes one value.' : `${fn} takes two or more values.`;
    if (open === undefined || open.kind !== '(') return fail(name.start, name.end, arity);
    p += 2;
    groups++;
    enter();
    const args: ExprNode[] = [];
    let close = peek();
    if (close !== undefined && close.kind === ')') return fail(name.start, close.end, arity);
    for (;;) {
      args.push(parseTernary());
      const t = peek();
      if (t !== undefined && t.kind === ',') {
        p++;
        continue;
      }
      close = t;
      break;
    }
    if (close === undefined) return unclosed(open);
    if (close.kind !== ')') return fail(close.start, close.end, notHere(close.text));
    p++;
    groups--;
    levels--;
    if (fn === 'abs' ? args.length !== 1 : args.length < 2)
      return fail(name.start, close.end, arity);
    return { fn, args };
  }

  const tree = parseTernary();
  const rest = peek();
  if (rest !== undefined) {
    if (rest.kind === ')') fail(rest.start, rest.end, 'This ) closes nothing.');
    fail(rest.start, rest.end, notHere(rest.text));
  }
  return tree;
}

export function parseFormula(text: string, operandCount: number): ParsedFormula {
  const tokens = tokenize(text);
  const problems: FormulaProblem[] = [];
  const seen = new Set<number>();
  for (const t of tokens) {
    if (t.kind !== 'x') continue;
    const k = Number(t.text.slice(1));
    seen.add(k);
    if (k > operandCount + 1) {
      problems.push({
        start: t.start,
        end: t.end,
        message: `x${k} is not one of your series. You have ${operandList(operandCount)}.`,
      });
    } else if (k > CALC_MAX_OPERANDS) {
      problems.push({
        start: t.start,
        end: t.end,
        message: `x${k} is past the ${CALC_MAX_OPERANDS} series a Calculation can use.`,
      });
    }
  }
  const names = [...seen].sort((p, q) => p - q);

  let tree: ExprNode | null = null;
  if (tokens.length === 0) {
    problems.push({ start: 0, end: text.length, message: 'Write a formula.' });
  } else {
    try {
      tree = parseTokens(text, tokens);
      const limit = treeLimitProblem(tree);
      if (limit !== undefined) {
        problems.push({ start: 0, end: text.length, message: limit });
        tree = null;
      }
    } catch (error) {
      if (!(error instanceof Stop)) throw error;
      problems.push(error.problem);
      tree = null;
    }
  }
  problems.sort((p, q) => p.start - q.start);
  return { tree, problems, names };
}

// ------------------------------------------------------------------ reader

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Exactly these own keys, no more. */
function hasExactly(node: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(node).length === keys.length && keys.every((k) => Object.hasOwn(node, k));
}

const unknownKey = (v: string) => `uses “${v.slice(0, 40)}”, which this build does not know`;

/** Read a saved formula, never throwing. Walks with an explicit stack and
 * builds a fresh tree from the own values it checked, so nothing on a
 * prototype chain, and no getter, reaches the printer or the evaluator. The
 * node count only bounds the work; `treeLimitProblem` measures the result. */
export function readSavedFormula(
  raw: unknown,
): { readonly tree: ExprNode } | { readonly problem: string } {
  try {
    return readChecked(raw);
  } catch {
    return { problem: NOT_READABLE };
  }
}

function readChecked(raw: unknown): { readonly tree: ExprNode } | { readonly problem: string } {
  if (!isRecord(raw) || !Object.hasOwn(raw, 'v') || !Object.hasOwn(raw, 'tree')) {
    return { problem: NOT_READABLE };
  }
  const v = raw.v;
  if (typeof v === 'number' && Number.isInteger(v) && v > FORMULA_VERSION) {
    return { problem: `made by a newer build (formula version ${v})` };
  }
  if (v !== FORMULA_VERSION) return { problem: NOT_READABLE };

  // Slots a child is written into: a made node's key, or an args index.
  const holder: Record<string | number, unknown> = {};
  const stack: unknown[] = [raw.tree];
  const parents: Record<string | number, unknown>[] = [holder];
  const keys: (string | number)[] = ['tree'];
  let pushed = 1;
  while (stack.length > 0) {
    const node = stack.pop();
    const parent = parents.pop() as Record<string | number, unknown>;
    const key = keys.pop() as string | number;
    if (!isRecord(node)) return { problem: NOT_READABLE };
    const children: [unknown, Record<string | number, unknown>, string | number][] = [];
    let made: Record<string, unknown>;
    if (Object.hasOwn(node, 'op') && typeof node.op === 'string') {
      const op = node.op;
      if (!BINARY_OPS.includes(op) && !OTHER_OPS.includes(op)) return { problem: unknownKey(op) };
      if (op === 'neg' || op === 'not') {
        if (!hasExactly(node, ['op', 'a'])) return { problem: NOT_READABLE };
        made = { op, a: undefined };
        children.push([node.a, made, 'a']);
      } else if (op === '?') {
        if (!hasExactly(node, ['op', 'if', 'then', 'else'])) return { problem: NOT_READABLE };
        made = { op, if: undefined, then: undefined, else: undefined };
        children.push([node.if, made, 'if'], [node.then, made, 'then'], [node.else, made, 'else']);
      } else {
        if (!hasExactly(node, ['op', 'a', 'b'])) return { problem: NOT_READABLE };
        made = { op, a: undefined, b: undefined };
        children.push([node.a, made, 'a'], [node.b, made, 'b']);
      }
    } else if (Object.hasOwn(node, 'fn') && typeof node.fn === 'string') {
      const fn = node.fn;
      if (!FUNCTIONS.includes(fn)) return { problem: unknownKey(fn) };
      if (!hasExactly(node, ['fn', 'args']) || !Array.isArray(node.args)) {
        return { problem: NOT_READABLE };
      }
      const args: unknown[] = node.args;
      if (args.length > FORMULA_MAX_NODES) return { problem: TOO_LONG };
      if (fn === 'abs' ? args.length !== 1 : args.length < 2) return { problem: NOT_READABLE };
      const madeArgs: unknown[] = new Array(args.length);
      made = { fn, args: madeArgs };
      for (let k = 0; k < args.length; k++) {
        children.push([args[k], madeArgs as unknown as Record<number, unknown>, k]);
      }
    } else if (Object.hasOwn(node, 'n')) {
      const n = node.n;
      if (!hasExactly(node, ['n']) || typeof n !== 'number') return { problem: NOT_READABLE };
      if (!Number.isFinite(n) || n < 0 || Object.is(n, -0)) return { problem: NOT_READABLE };
      made = { n };
    } else if (Object.hasOwn(node, 'x')) {
      const x = node.x;
      if (!hasExactly(node, ['x']) || typeof x !== 'number') return { problem: NOT_READABLE };
      if (!Number.isSafeInteger(x) || x < 1 || x > CALC_MAX_OPERANDS) {
        return { problem: NOT_READABLE };
      }
      made = { x };
    } else {
      return { problem: NOT_READABLE };
    }
    parent[key] = made;
    pushed += children.length;
    if (pushed > FORMULA_MAX_NODES) return { problem: TOO_LONG };
    for (const [child, into, at] of children) {
      stack.push(child);
      parents.push(into);
      keys.push(at);
    }
  }
  const tree = holder.tree as ExprNode;
  const limit = treeLimitProblem(tree);
  return limit === undefined ? { tree } : { problem: limit };
}
