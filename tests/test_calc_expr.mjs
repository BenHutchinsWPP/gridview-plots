// tests/test_calc_expr.mjs — the formula language and its evaluator.
//
//   * The parser and evaluator agree with arrows written by hand here, never
//     derived from the parser, on random tuples with zeros, negatives, NaN.
//   * Every problem message, with its range; limits that refuse and never throw.
//   * `printFormula` round-trips every valid tree, and `readSavedFormula`
//     reads back whatever the parser built, refusing what it should.
//   * No source line runs a string as code.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import './test_loader.mjs';

const expr = await import('../src/calc/expr.ts');
const { evaluateHour, evaluatePlane } = await import('../src/calc/evaluate.ts');
const { parseFormula, printFormula, readSavedFormula, formulaNames, renumberFormula } = expr;

const checks = [];
const ok = (name, fn) => checks.push([name, fn]);

/** The tree of a formula that must parse, with every x counted as an operand. */
const tree = (text, operands = 12) => {
  const parsed = parseFormula(text, operands);
  assert.deepEqual(parsed.problems, [], `"${text}" should parse`);
  assert.ok(parsed.tree, `"${text}" gave no tree`);
  return parsed.tree;
};

// A seeded generator, so a failure repeats.
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ------------------------------------------------------------------ oracle
//
// Each case: the formula, the operand indexes it names, an arrow typed by hand
// over x[0..], and `zero(x)` where a division by zero would run.

const CASES = [
  { f: 'x1 + x2', uses: [1, 2], arrow: (x) => x[0] + x[1] },
  { f: 'x1 - x2', uses: [1, 2], arrow: (x) => x[0] - x[1] },
  { f: 'x1 * x2', uses: [1, 2], arrow: (x) => x[0] * x[1] },
  { f: 'x1 / x2', uses: [1, 2], arrow: (x) => x[0] / x[1], zero: (x) => x[1] === 0 },
  {
    f: 'x1 / x2 * 100',
    uses: [1, 2],
    arrow: (x) => (x[0] / x[1]) * 100,
    zero: (x) => x[1] === 0,
  },
  { f: '1 + 2 * 3', uses: [], arrow: () => 7 },
  { f: '-x1^2', uses: [1], arrow: (x) => -(x[0] ** 2) },
  { f: '2^3^2', uses: [], arrow: () => 512 },
  { f: 'x1 - x2 - x3', uses: [1, 2, 3], arrow: (x) => x[0] - x[1] - x[2] },
  {
    f: 'x1 / x2 / x3',
    uses: [1, 2, 3],
    arrow: (x) => x[0] / x[1] / x[2],
    zero: (x) => x[1] === 0 || x[2] === 0,
  },
  { f: '(x1 + x2) * x3', uses: [1, 2, 3], arrow: (x) => (x[0] + x[1]) * x[2] },
  { f: 'x1 + x2 * x3', uses: [1, 2, 3], arrow: (x) => x[0] + x[1] * x[2] },
  { f: 'x1 ^ 2', uses: [1], arrow: (x) => x[0] ** 2 },
  { f: '2 ^ -1', uses: [], arrow: () => 0.5 },
  { f: 'x1 ^ x2', uses: [1, 2], arrow: (x) => x[0] ** x[1] },
  { f: 'abs(x1 - x2)', uses: [1, 2], arrow: (x) => Math.abs(x[0] - x[1]) },
  { f: 'min(x1, x2)', uses: [1, 2], arrow: (x) => Math.min(x[0], x[1]) },
  { f: 'max(x1, x2, x3)', uses: [1, 2, 3], arrow: (x) => Math.max(x[0], x[1], x[2]) },
  { f: 'min(x1, x2, x3, 5)', uses: [1, 2, 3], arrow: (x) => Math.min(x[0], x[1], x[2], 5) },
  { f: 'max(x1 - 5, 0)', uses: [1], arrow: (x) => Math.max(x[0] - 5, 0) },
  { f: 'x1 < x2 ? 1 : 0', uses: [1, 2], arrow: (x) => (x[0] < x[1] ? 1 : 0) },
  { f: 'x1 >= 0 ? x1 : -x1', uses: [1], arrow: (x) => (x[0] >= 0 ? x[0] : -x[0]) },
  {
    f: 'x1 == x2 ? 10 : x1 != 0 ? 20 : 30',
    uses: [1, 2],
    arrow: (x) => (x[0] === x[1] ? 10 : x[0] !== 0 ? 20 : 30),
  },
  {
    f: 'x1 > 0 ? x2 > 0 ? 1 : 2 : 3',
    uses: [1, 2],
    arrow: (x) => (x[0] > 0 ? (x[1] > 0 ? 1 : 2) : 3),
  },
  {
    f: 'x2 == 0 ? 0 : x1 / x2',
    uses: [1, 2],
    arrow: (x) => (x[1] === 0 ? 0 : x[0] / x[1]),
  },
  {
    f: 'x1 > 0 ? x1 / x2 : 0',
    uses: [1, 2],
    arrow: (x) => (x[0] > 0 ? x[0] / x[1] : 0),
    zero: (x) => x[0] > 0 && x[1] === 0,
  },
  {
    f: 'min(x1 / x2, 5)',
    uses: [1, 2],
    arrow: (x) => Math.min(x[0] / x[1], 5),
    zero: (x) => x[1] === 0,
  },
  {
    f: 'x1 × x2 ÷ x3 − 1',
    uses: [1, 2, 3],
    arrow: (x) => (x[0] * x[1]) / x[2] - 1,
    zero: (x) => x[2] === 0,
  },
  { f: '(x2 - x1) * 0.4', uses: [1, 2], arrow: (x) => (x[1] - x[0]) * 0.4 },
  { f: 'x1 * 1e-3 + .5', uses: [1], arrow: (x) => x[0] * 1e-3 + 0.5 },
  { f: 'x1 - -x2', uses: [1, 2], arrow: (x) => x[0] - -x[1] },
  { f: '- - x1', uses: [1], arrow: (x) => -(-x[0]) },
  { f: 'x1 <= x2 + 1', uses: [1, 2], arrow: (x) => (x[0] <= x[1] + 1 ? 1 : 0) },
  {
    f: '1 / (x1 - 1)',
    uses: [1],
    arrow: (x) => 1 / (x[0] - 1),
    zero: (x) => x[0] - 1 === 0,
  },
  { f: 'x1 ^ 0.5', uses: [1], arrow: (x) => x[0] ** 0.5 },
  { f: 'X1 + X2', uses: [1, 2], arrow: (x) => x[0] + x[1] },
  { f: '2 * x1 ^ 2 + 3 * x1 + 1', uses: [1], arrow: (x) => 2 * x[0] ** 2 + 3 * x[0] + 1 },
  { f: 'abs(x1) ^ 0.5 > 2 ? 1 : 0', uses: [1], arrow: (x) => (Math.abs(x[0]) ** 0.5 > 2 ? 1 : 0) },
  { f: '-x1 ^ x2 ^ 2', uses: [1, 2], arrow: (x) => -(x[0] ** (x[1] ** 2)) },
  { f: '−x1 + 1', uses: [1], arrow: (x) => -x[0] + 1 },
  { f: 'x1 − −x2', uses: [1, 2], arrow: (x) => x[0] - -x[1] },
  { f: 'x1 != x2', uses: [1, 2], arrow: (x) => (x[0] !== x[1] ? 1 : 0) },
  { f: 'x1 + x2 + x3 + x4', uses: [1, 2, 3, 4], arrow: (x) => x[0] + x[1] + x[2] + x[3] },
];

ok('at least 30 oracle formulas', () => assert.ok(CASES.length >= 30));

ok('evaluateHour matches a hand-written arrow on 200 tuples per formula', () => {
  const rand = rng(7);
  const pool = [0, -1, 1, 2.5, -3.5, 100, 0.1, NaN];
  const pick = () => (rand() < 0.5 ? pool[Math.floor(rand() * pool.length)] : rand() * 200 - 100);
  for (const c of CASES) {
    const t = tree(c.f);
    for (let k = 0; k < 200; k++) {
      const raw = [pick(), pick(), pick(), pick()];
      const x = raw.map(Math.fround);
      const got = evaluateHour(t, raw);
      const nan = c.uses.find((j) => Number.isNaN(x[j - 1]));
      if (nan !== undefined) {
        assert.deepEqual(got, { blank: { kind: 'operand', x: nan } }, `${c.f} ${x}`);
      } else if (c.zero?.(x)) {
        assert.deepEqual(got, { blank: { kind: 'divide' } }, `${c.f} ${x}`);
      } else {
        const want = Math.fround(c.arrow(x));
        if (Number.isFinite(want)) {
          assert.ok(
            'value' in got && got.value === want,
            `${c.f} ${x}: ${JSON.stringify(got)} vs ${want}`,
          );
        } else {
          assert.deepEqual(got, { blank: { kind: 'nonFinite' } }, `${c.f} ${x}`);
        }
      }
    }
  }
});

ok('precedence and associativity read as written', () => {
  assert.equal(evaluateHour(tree('1 + 2 * 3'), []).value, 7);
  assert.equal(evaluateHour(tree('-x1^2'), [3]).value, -9);
  assert.equal(evaluateHour(tree('2^3^2'), []).value, 512);
  assert.equal(evaluateHour(tree('x1 - x2 - x3'), [10, 3, 2]).value, 5);
  assert.equal(evaluateHour(tree('x1 / x2 / x3'), [100, 5, 2]).value, 10);
  assert.equal(evaluateHour(tree('2^-1'), []).value, 0.5);
});

ok('a blank operand wins over a division by zero, even on an untaken branch', () => {
  assert.deepEqual(evaluateHour(tree('x1 > 0 ? 1 : x2'), [1, NaN]), {
    blank: { kind: 'operand', x: 2 },
  });
  assert.deepEqual(evaluateHour(tree('x1 / x2'), [NaN, 0]), { blank: { kind: 'operand', x: 1 } });
});

const NON_FINITE = { blank: { kind: 'nonFinite' } };

ok('a comparison or a ? condition with a NaN or infinite input is blank, never 0 or 1', () => {
  const hour = (f, x) => evaluateHour(tree(f), x);
  assert.deepEqual(hour('x1 ^ 0.5 > 0', [-4]), NON_FINITE);
  assert.deepEqual(hour('x1 ^ 0.5 != 1', [-4]), NON_FINITE);
  assert.deepEqual(hour('x1 ^ 0.5 == x1 ^ 0.5', [-4]), NON_FINITE);
  assert.deepEqual(hour('x1 ^ 0.5 ? 1 : 2', [-4]), NON_FINITE);
  assert.deepEqual(hour('x1 * 1e308 * 10 > 0', [5]), NON_FINITE);
  assert.deepEqual(hour('x1 * 1e308 * 10 ? 1 : 2', [5]), NON_FINITE);
  // the same formulas with finite inputs are ordinary
  assert.deepEqual(hour('x1 ^ 0.5 > 0', [4]), { value: 1 });
  assert.deepEqual(hour('x1 ^ 0.5 ? 1 : 2', [0]), { value: 2 });
  // an infinite condition runs neither branch, so a division by zero there is not reported
  assert.deepEqual(hour('x1 ^ 0.5 ? 1 / x2 : 0', [-4, 0]), NON_FINITE);
  const out = new Float32Array(3);
  const r = evaluatePlane(tree('x1 ^ 0.5 > 0'), [Float32Array.from([-4, 4, -1])], out);
  assert.deepEqual(
    [...out].map((v) => (Number.isNaN(v) ? null : v)),
    [null, 1, null],
  );
  assert.deepEqual(r.blanks, [{ reason: { kind: 'nonFinite' }, count: 2, firstHours: [0, 2] }]);
});

ok('evaluateHour stores as the plane does: Float32 in, Float32 out', () => {
  assert.deepEqual(evaluateHour(tree('x1 * 1e38'), [10]), NON_FINITE);
  assert.deepEqual(evaluateHour(tree('x1 == 0.1'), [0.1]), { value: 0 });
  assert.deepEqual(evaluateHour(tree('x1 == 0.5'), [0.5]), { value: 1 });
  assert.deepEqual(evaluateHour(tree('x1 + 0'), [0.1]), { value: Math.fround(0.1) });
});

ok('evaluateHour and evaluatePlane agree hour for hour on 300 random trees', () => {
  const rand = rng(2024);
  const pool = [0, -1, 1, 2, 0.1, -7.5, 3e38, 1e-30, NaN, 100];
  const HOURS = 40;
  for (let k = 0; k < 300; k++) {
    const t = randomTree(rand, 2 + (k % 6));
    const operands = [1, 2, 3, 4].map(() =>
      Float32Array.from({ length: HOURS }, () =>
        rand() < 0.6 ? pool[Math.floor(rand() * pool.length)] : rand() * 20 - 10,
      ),
    );
    const out = new Float32Array(HOURS);
    const plane = evaluatePlane(t, operands, out);
    const tallies = new Map();
    let valued = 0;
    for (let h = 0; h < HOURS; h++) {
      const got = evaluateHour(
        t,
        operands.map((o) => o[h]),
      );
      if ('value' in got) {
        valued++;
        assert.equal(out[h], got.value, `${printFormula(t)} hour ${h}`);
      } else {
        assert.ok(Number.isNaN(out[h]), `${printFormula(t)} hour ${h}`);
        const key = JSON.stringify(got.blank);
        const tally = tallies.get(key) ?? { reason: got.blank, count: 0, firstHours: [] };
        tally.count++;
        if (tally.firstHours.length < 3) tally.firstHours.push(h);
        tallies.set(key, tally);
      }
    }
    assert.equal(plane.valued, valued, printFormula(t));
    const rank = (b) =>
      b.reason.kind === 'operand' ? b.reason.x : b.reason.kind === 'divide' ? 100 : 101;
    assert.deepEqual(
      plane.blanks,
      [...tallies.values()].sort((p, q) => rank(p) - rank(q)),
      printFormula(t),
    );
  }
});

ok('evaluateHour throws for a name past the values', () => {
  assert.throws(() => evaluateHour(tree('x1 + x3'), [1, 2]));
});

// ------------------------------------------------------------------- planes

ok('evaluatePlane: hand-computed hours, skip, tallies, three sample hours', () => {
  const x1 = Float32Array.from({ length: 48 }, (_, h) => h + 1);
  const x2 = new Float32Array(48).fill(2);
  x1[10] = NaN;
  for (const h of [11, 12, 13, 14]) x2[h] = NaN;
  for (const h of [5, 6]) x2[h] = 0;
  x1[30] = NaN; // skipped hours appear in no tally
  x2[40] = 0;
  const out = new Float32Array(48).fill(-1);
  const result = evaluatePlane(tree('x1 / x2 * 100'), [x1, x2], out, (h) => h >= 24);
  assert.equal(result.valued, 24 - 1 - 4 - 2);
  assert.deepEqual(result.blanks, [
    { reason: { kind: 'operand', x: 1 }, count: 1, firstHours: [10] },
    { reason: { kind: 'operand', x: 2 }, count: 4, firstHours: [11, 12, 13] },
    { reason: { kind: 'divide' }, count: 2, firstHours: [5, 6] },
  ]);
  for (let h = 0; h < 48; h++) {
    const blank = h >= 24 || h === 10 || (h >= 11 && h <= 14) || h === 5 || h === 6;
    if (blank) assert.ok(Number.isNaN(out[h]), `hour ${h} is blank`);
    else assert.equal(out[h], Math.fround(((h + 1) / 2) * 100), `hour ${h}`);
  }
});

ok('evaluatePlane: a guarded divide gives no blank on x2 = 0', () => {
  const x1 = Float32Array.from([4, 6, 8]);
  const x2 = Float32Array.from([2, 0, 4]);
  const out = new Float32Array(3);
  const r = evaluatePlane(tree('x2 == 0 ? 0 : x1 / x2'), [x1, x2], out);
  assert.deepEqual([...out], [2, 0, 2]);
  assert.deepEqual(r, { valued: 3, blanks: [] });
});

ok('evaluatePlane: a non-finite result, and a result past Float32, are blank', () => {
  const x1 = Float32Array.from([-4, 9, 10]);
  const out = new Float32Array(3);
  const r = evaluatePlane(tree('x1 ^ 0.5'), [x1], out);
  assert.deepEqual(
    [...out].map((v) => (Number.isNaN(v) ? null : v)),
    [null, 3, Math.fround(10 ** 0.5)],
  );
  assert.deepEqual(r.blanks, [{ reason: { kind: 'nonFinite' }, count: 1, firstHours: [0] }]);
  const big = evaluatePlane(tree('x1 * 1e38'), [Float32Array.from([1, 10])], new Float32Array(2));
  assert.equal(big.valued, 1);
  assert.deepEqual(big.blanks, [{ reason: { kind: 'nonFinite' }, count: 1, firstHours: [1] }]);
});

ok('operands are Float32 and constants double: x1 == 0.1 is false for a stored 0.1', () => {
  const x1 = Float32Array.from([0.1, 0.5]);
  const out = new Float32Array(2);
  evaluatePlane(tree('x1 == 0.1'), [x1], out);
  assert.deepEqual([...out], [0, 0]);
  evaluatePlane(tree('x1 == 0.5'), [x1], out);
  assert.deepEqual([...out], [0, 1]);
});

ok('evaluatePlane throws on a length mismatch or a name past the operands', () => {
  assert.throws(() => evaluatePlane(tree('x1'), [new Float32Array(3)], new Float32Array(4)));
  assert.throws(() => evaluatePlane(tree('x2'), [new Float32Array(3)], new Float32Array(3)));
});

// ----------------------------------------------------------------- problems

const only = (text, operands = 2) => {
  const p = parseFormula(text, operands);
  assert.equal(p.problems.length, 1, `"${text}": ${JSON.stringify(p.problems)}`);
  return p.problems[0];
};
const at = (text, needle) => {
  const start = text.indexOf(needle);
  return { start, end: start + needle.length };
};

ok('every K2 problem message, with its range', () => {
  const cases = [
    ['', 'Write a formula.', { start: 0, end: 0 }],
    ['  ', 'Write a formula.', { start: 0, end: 2 }],
    ['x1 +', 'The formula ends before it says what to add with.', at('x1 +', '+')],
    ['x1 -', 'The formula ends before it says what to subtract with.', at('x1 -', '-')],
    ['2 *', 'The formula ends before it says what to multiply with.', at('2 *', '*')],
    ['2 ÷', 'The formula ends before it says what to divide with.', at('2 ÷', '÷')],
    ['2 ^', 'The formula ends before it says what to raise with.', at('2 ^', '^')],
    ['x1 <=', 'The formula ends before it says what to compare with.', at('x1 <=', '<=')],
    ['x1 * (x2 + 3', 'A ( is never closed. It opens after x1 *.', at('x1 * (x2 + 3', '(')],
    [
      '1000000000 + (x1',
      'A ( is never closed. It opens after 000000 +.',
      at('1000000000 + (x1', '('),
    ],
    ['max(x1, x2', 'A ( is never closed. It opens after max.', at('max(x1, x2', '(')],
    ['x1 + 2)', 'This ) closes nothing.', at('x1 + 2)', ')')],
    [')', 'This ) closes nothing.', { start: 0, end: 1 }],
    [') + x1', 'This ) closes nothing.', { start: 0, end: 1 }],
    ['1e-400', '1e-400 is too small a number for a formula.', { start: 0, end: 6 }],
    ['1e999', '1e999 is larger than a formula can hold.', { start: 0, end: 5 }],
    ['x1 # 2', '“#” is not part of a formula here.', at('x1 # 2', '#')],
    ['x1 = 2', '“=” is not part of a formula here.', at('x1 = 2', '=')],
    ['é', '“é” is not part of a formula here.', { start: 0, end: 1 }],
    [
      'foo + 1',
      'foo is not a series or a function here. Series are x1, x2, …; functions are abs, min and max.',
      { start: 0, end: 3 },
    ],
    [
      'x1x2',
      'x1x2 is not a series or a function here. Series are x1, x2, …; functions are abs, min and max.',
      { start: 0, end: 4 },
    ],
    [
      'x0',
      'x0 is not a series or a function here. Series are x1, x2, …; functions are abs, min and max.',
      { start: 0, end: 2 },
    ],
    [
      'x01',
      'x01 is not a series or a function here. Series are x1, x2, …; functions are abs, min and max.',
      { start: 0, end: 3 },
    ],
    [
      'sqrt(x1)',
      'sqrt is not a function here; the functions are abs, min and max.',
      { start: 0, end: 4 },
    ],
    ['abs(x1, x2)', 'abs takes one value.', { start: 0, end: 11 }],
    ['abs()', 'abs takes one value.', { start: 0, end: 5 }],
    ['max(x1)', 'max takes two or more values.', { start: 0, end: 7 }],
    ['min()', 'min takes two or more values.', { start: 0, end: 5 }],
    ['x1 < x2 < 3', 'Compare two things at a time; use ? : or parentheses.', { start: 8, end: 9 }],
    ['2x1', 'Put an operator between 2 and x1; write 2 * x1, not 2x1.', { start: 0, end: 3 }],
    ['x1 x2', 'Put an operator between x1 and x2; write 2 * x1, not 2x1.', { start: 0, end: 5 }],
    ['(x1)(x2)', 'Put an operator between ) and (; write 2 * x1, not 2x1.', { start: 3, end: 5 }],
    ['1.2.3', 'Put an operator between 1.2 and .3; write 2 * x1, not 2x1.', { start: 0, end: 5 }],
  ];
  for (const [text, message, range] of cases) {
    const p = parseFormula(text, 2);
    assert.equal(p.tree, null, `"${text}" has no tree`);
    assert.equal(p.problems.length, 1, `"${text}": ${JSON.stringify(p.problems)}`);
    assert.equal(p.problems[0].message, message, text);
    assert.equal(p.problems[0].start, range.start, `${text} start`);
    assert.equal(p.problems[0].end, range.end, `${text} end`);
  }
});

ok('the x-name problem lists the series you have', () => {
  const list = (count, text) => only(text, count).message;
  assert.equal(list(0, 'x2'), 'x2 is not one of your series. You have no series yet.');
  assert.equal(list(1, 'x3'), 'x3 is not one of your series. You have x1.');
  assert.equal(list(2, 'x4'), 'x4 is not one of your series. You have x1 and x2.');
  assert.equal(list(3, 'x5'), 'x5 is not one of your series. You have x1, x2 and x3.');
  assert.deepEqual(only('1 + x9', 3), {
    start: 4,
    end: 6,
    message: 'x9 is not one of your series. You have x1, x2 and x3.',
  });
});

ok('the next index is the series being picked, no problem, and is in names', () => {
  const p = parseFormula('x1 + x3', 2);
  assert.deepEqual(p.problems, []);
  assert.deepEqual(p.names, [1, 3]);
  assert.deepEqual(parseFormula('x3 * x1 + x3', 2).names, [1, 3]);
});

ok('an unclosed paren and an x problem are both reported, in order', () => {
  const text = '(x2 * 100 + x4';
  const p = parseFormula(text, 2);
  assert.equal(p.tree, null);
  assert.deepEqual(
    p.problems.map((q) => q.message),
    [
      'A ( is never closed. It opens at the start of the formula.',
      'x4 is not one of your series. You have x1 and x2.',
    ],
  );
  assert.equal(p.problems[1].start, text.indexOf('x4'));
  assert.deepEqual(p.names, [2, 4]);
});

ok('x past the operand limit is a problem even when the operands would allow it', () => {
  const p = parseFormula('x27 + x1', 40);
  assert.deepEqual(
    p.problems.map((q) => q.message),
    ['x27 is past the 26 series a Calculation can use.'],
  );
  assert.deepEqual(parseFormula('x26', 30).problems, []);
  assert.equal(parseFormula('x99999999999999999999', 1e30).problems.length, 1);
  assert.deepEqual(parseFormula('0e5 + 0.0', 1).problems, []);
});

ok('an x problem alone leaves the tree, so a caller can still show it', () => {
  const p = parseFormula('x4 + 1', 2);
  assert.equal(p.problems.length, 1);
  assert.ok(p.tree);
});

// ------------------------------------------------------------------- limits

const DEEP = 'The formula nests too deep.';
const LONG = 'The formula is too long.';

ok('parser limits refuse with a sentence and never throw', () => {
  const sentence = (text) => {
    const p = parseFormula(text, 12);
    assert.equal(p.tree, null);
    return p.problems[0].message;
  };
  assert.equal(sentence('('.repeat(65) + 'x1' + ')'.repeat(65)), DEEP);
  assert.deepEqual(parseFormula('('.repeat(64) + 'x1' + ')'.repeat(64), 12).problems, []);
  const sum = (terms) => Array(terms).fill('x1').join(' + ');
  assert.deepEqual(parseFormula(sum(64), 12).problems, []);
  assert.equal(sentence(sum(65)), DEEP);
  const args = (n) => `max(${Array(n).fill('x1').join(', ')})`;
  assert.equal(sentence(args(2000)), LONG);
  assert.deepEqual(parseFormula(args(1999), 12).problems, []);
  assert.equal(sentence('- '.repeat(70) + 'x1'), DEEP);
  // far past any stack
  assert.equal(sentence('('.repeat(200000)), DEEP);
  assert.equal(sentence('-'.repeat(200000) + 'x1'), DEEP);
  assert.equal(sentence('x1 ^ '.repeat(100000) + 'x1'), DEEP);
  assert.equal(sentence('x1 ? '.repeat(100000)), DEEP);
  assert.equal(sentence('max('.repeat(100000)), DEEP);
  assert.equal(sentence(sum(100000)), LONG);
});

// ----------------------------------------------------------------- printing

ok('printFormula writes the documented texts', () => {
  assert.equal(printFormula(tree('x1/x2*100')), 'x1 / x2 * 100');
  assert.equal(printFormula(tree('(x2-x1)*0.4')), '(x2 - x1) * 0.4');
  assert.equal(printFormula(tree('max(x1-5,0)')), 'max(x1 - 5, 0)');
  assert.equal(printFormula(tree('x1 - (x2 - x3)')), 'x1 - (x2 - x3)');
  assert.equal(printFormula(tree('(x1 ^ 2) ^ 3')), '(x1 ^ 2) ^ 3');
  assert.equal(printFormula(tree('(-x1) ^ 2')), '(-x1) ^ 2');
  assert.equal(printFormula(tree('x1 > 0 ? x1 : -x1')), 'x1 > 0 ? x1 : -x1');
  assert.equal(printFormula(tree('1e-7 * x1')), '1e-7 * x1');
});

/** A random tree of every node shape, depth up to `depth`. */
function randomTree(rand, depth) {
  const int = (n) => Math.floor(rand() * n);
  if (depth <= 1 || rand() < 0.2) {
    if (rand() < 0.5) return { x: 1 + int(4) };
    return { n: [0, 1, 2, 0.1, 1e-7, 123.456, 1e21, 5, 0.5][int(9)] };
  }
  const sub = () => randomTree(rand, depth - 1);
  const r = int(6);
  if (r === 0) return { op: 'neg', a: sub() };
  if (r === 1) return { op: '?', if: sub(), then: sub(), else: sub() };
  if (r === 2) {
    const fn = ['abs', 'min', 'max'][int(3)];
    const count = fn === 'abs' ? 1 : 2 + int(3);
    return { fn, args: Array.from({ length: count }, sub) };
  }
  const ops = ['+', '-', '*', '/', '^', '<', '<=', '>', '>=', '==', '!='];
  return { op: ops[int(ops.length)], a: sub(), b: sub() };
}

ok('parseFormula(printFormula(t)) deep-equals t: every oracle tree and 500 random trees', () => {
  for (const c of CASES) {
    const t = tree(c.f);
    assert.deepEqual(tree(printFormula(t)), t, c.f);
  }
  const rand = rng(99);
  for (let k = 0; k < 500; k++) {
    const t = randomTree(rand, 2 + (k % 7));
    const text = printFormula(t);
    const back = parseFormula(text, 4);
    assert.deepEqual(back.problems, [], text);
    assert.deepEqual(back.tree, t, text);
  }
});

ok('a minus before a number is a neg node, never a negative constant', () => {
  assert.deepEqual(tree('-2'), { op: 'neg', a: { n: 2 } });
  assert.deepEqual(tree('1 - 2'), { op: '-', a: { n: 1 }, b: { n: 2 } });
});

ok('formulaNames and renumberFormula', () => {
  const t = tree('x3 + x1 * x3 - max(x2, 1)');
  assert.deepEqual(formulaNames(t), [1, 2, 3]);
  assert.equal(printFormula(renumberFormula(t, (x) => x + 1)), 'x4 + x2 * x4 - max(x3, 1)');
  assert.equal(printFormula(t), 'x3 + x1 * x3 - max(x2, 1)');
});

// ------------------------------------------------------------------- reader

ok('readSavedFormula reads what the parser built', () => {
  const texts = CASES.map((c) => c.f);
  texts.push(Array(64).fill('x1').join(' + '));
  texts.push(`max(${Array(1999).fill('x1').join(', ')})`);
  texts.push('x1 ^ -'.repeat(31) + 'x1');
  for (const text of texts) {
    const t = tree(text);
    const read = readSavedFormula({ v: 1, tree: t });
    assert.ok('tree' in read, `${text.slice(0, 40)}: ${JSON.stringify(read).slice(0, 80)}`);
    assert.deepEqual(read.tree, t);
  }
  const sentences = readSavedFormula({ v: 1, tree: JSON.parse(JSON.stringify(tree('x1 + 2'))) });
  assert.ok('tree' in sentences);
});

ok('whatever the parser accepts at the limits, the reader reads back', () => {
  for (let terms = 60; terms <= 70; terms++) {
    const p = parseFormula(Array(terms).fill('x1').join(' + '), 12);
    if (p.tree) assert.ok('tree' in readSavedFormula({ v: 1, tree: p.tree }), `${terms} terms`);
  }
  for (let depth = 60; depth <= 70; depth++) {
    const p = parseFormula('-'.repeat(depth) + 'x1', 12);
    if (p.tree) assert.ok('tree' in readSavedFormula({ v: 1, tree: p.tree }), `${depth} signs`);
  }
});

ok('readSavedFormula refuses what it does not know', () => {
  const problem = (raw) => {
    const r = readSavedFormula(raw);
    assert.ok('problem' in r, JSON.stringify(raw));
    return r.problem;
  };
  const good = { x: 1 };
  assert.equal(problem({ v: 2, tree: good }), 'made by a newer build (formula version 2)');
  assert.equal(problem({ v: 0, tree: good }), 'is not a formula this build can read');
  assert.equal(problem({ tree: good }), 'is not a formula this build can read');
  assert.equal(problem(null), 'is not a formula this build can read');
  assert.equal(problem('x1'), 'is not a formula this build can read');
  assert.equal(
    problem({ v: 1, tree: { fn: 'sqrt', args: [good] } }),
    'uses “sqrt”, which this build does not know',
  );
  assert.equal(
    problem({ v: 1, tree: { op: 'constructor', a: good, b: good } }),
    'uses “constructor”, which this build does not know',
  );
  const proto = JSON.parse('{"op":"__proto__","a":{"x":1},"b":{"x":1}}');
  assert.equal(problem({ v: 1, tree: proto }), 'uses “__proto__”, which this build does not know');
  const unreadable = 'is not a formula this build can read';
  for (const bad of [
    { n: Infinity },
    { n: NaN },
    { n: -2 },
    { n: -0 },
    { n: '1' },
    { x: 0 },
    { x: 1.5 },
    { x: -1 },
    { x: '1' },
    { x: 1, extra: 1 },
    { n: 1, x: 1 },
    {},
    [],
    5,
    null,
    { op: '+', a: good },
    { op: '+', a: good, b: good, c: good },
    { op: 'neg', a: good, b: good },
    { op: '?', if: good, then: good },
    { fn: 'abs', args: [] },
    { fn: 'abs', args: [good, good] },
    { fn: 'min', args: [good] },
    { fn: 'max', args: 'x' },
    { fn: 'max', args: [good, good], extra: 1 },
    { fn: 'max', op: '+', args: [good, good] },
  ]) {
    assert.equal(problem({ v: 1, tree: bad }), unreadable, JSON.stringify(bad));
  }
  assert.ok('tree' in readSavedFormula({ v: 1, tree: { n: 0 } }));
});

ok(
  'readSavedFormula returns a fresh tree from own values, and never throws on a getter or Proxy',
  () => {
    const inherited = Object.create({ n: 7 });
    inherited.x = 1;
    const read = readSavedFormula({ v: 1, tree: inherited });
    assert.deepEqual(read.tree, { x: 1 });
    assert.equal(Object.getPrototypeOf(read.tree), Object.prototype);
    assert.equal(evaluateHour(read.tree, [42]).value, 42);
    const raw = { v: 1, tree: { op: '+', a: { x: 1 }, b: { n: 2 } } };
    const copy = readSavedFormula(raw).tree;
    assert.deepEqual(copy, raw.tree);
    assert.notEqual(copy, raw.tree);
    assert.notEqual(copy.a, raw.tree.a);
    const getter = {
      v: 1,
      tree: {
        get x() {
          throw new Error('boom');
        },
      },
    };
    assert.ok('problem' in readSavedFormula(getter));
    const proxy = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error('boom');
        },
        get() {
          throw new Error('boom');
        },
      },
    );
    assert.ok('problem' in readSavedFormula({ v: 1, tree: proxy }));
    assert.ok('problem' in readSavedFormula(proxy));
  },
);

ok('readSavedFormula holds x to the operand limit, and v to an integer', () => {
  assert.ok('tree' in readSavedFormula({ v: 1, tree: { x: 26 } }));
  for (const x of [27, 1000, 2 ** 53]) {
    assert.ok('problem' in readSavedFormula({ v: 1, tree: { x } }), `x ${x}`);
  }
  for (const v of [1.5, Infinity, NaN, '2']) {
    assert.equal(
      readSavedFormula({ v, tree: { x: 1 } }).problem,
      'is not a formula this build can read',
      `v ${v}`,
    );
  }
});

ok('readSavedFormula never throws on a tree far past the limits', () => {
  let deep = { x: 1 };
  for (let k = 0; k < 10000; k++) deep = { op: 'neg', a: deep };
  assert.ok([LONG, DEEP].includes(readSavedFormula({ v: 1, tree: deep }).problem));
  const wide = { fn: 'max', args: Array.from({ length: 100000 }, () => ({ x: 1 })) };
  assert.equal(readSavedFormula({ v: 1, tree: wide }).problem, LONG);
  let chain = { x: 1 };
  for (let k = 0; k < 100000; k++) chain = { op: '+', a: chain, b: { x: 1 } };
  assert.equal(readSavedFormula({ v: 1, tree: chain }).problem, LONG);
  // 65 deep within the node limit: the depth sentence
  let sixtyFive = { x: 1 };
  for (let k = 0; k < 64; k++) sixtyFive = { op: 'neg', a: sixtyFive };
  assert.equal(readSavedFormula({ v: 1, tree: sixtyFive }).problem, DEEP);
  // a cycle costs at most the node limit
  const cyc = { op: 'neg', a: null };
  cyc.a = cyc;
  assert.equal(readSavedFormula({ v: 1, tree: cyc }).problem, LONG);
});

// ------------------------------------------------------------------- no eval

function listTs(dir) {
  const out = [];
  for (const e of readdirSync(new URL(dir, import.meta.url), { withFileTypes: true })) {
    const rel = `${dir}${e.name}`;
    if (e.isDirectory()) out.push(...listTs(`${rel}/`));
    else if (e.name.endsWith('.ts')) out.push(rel);
  }
  return out;
}

ok('no source line runs a string as code', () => {
  const files = listTs('../src/');
  assert.ok(
    files.some((f) => f.endsWith('calc/evaluate.ts')),
    'the scan found the evaluator',
  );
  const offenders = [];
  for (const f of files) {
    readFileSync(new URL(f, import.meta.url), 'utf8')
      .split('\n')
      .forEach((line, i) => {
        if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
        if (/\beval\s*\(|\bFunction\s*\(/.test(line)) offenders.push(`${f}:${i + 1}`);
      });
  }
  assert.deepEqual(offenders, []);
  assert.ok(/\beval\s*\(/.test('eval(x)') && !/\beval\s*\(/.test('retrieval(x)'));
});

let failed = 0;
for (const [name, fn] of checks) {
  try {
    await fn();
    console.log(`ok - ${name}`);
  } catch (error) {
    failed++;
    console.error(`FAIL - ${name}`);
    console.error(error);
  }
}
if (failed > 0) {
  console.error(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log(`\n${checks.length} checks passed`);
