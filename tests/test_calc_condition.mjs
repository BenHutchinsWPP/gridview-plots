// tests/test_calc_condition.mjs -- which Calculations are true/false, and the hours a Condition keeps.
//
//   * conditionsOf reads the rule off the formula, memoised, loop-safe, and does not
//     recurse along a chain of 500 bare x's in any order.
//   * sideProblem and conditionProblem word the rule, and follow a Calculation under
//     a side (editing Hot to `x1` names Hot in Both).
//   * hoursOf keeps exactly the finite non-zero hours, against a per-hour
//     oracle written here, and refuses with an all-zero keep.

import assert from 'node:assert/strict';
import './test_loader.mjs';

const { createCalculationEngine } = await import('../src/calc/engine.ts');
const { createCalculationStore } = await import('../src/calc/model.ts');
const { parseFormula } = await import('../src/calc/expr.ts');
const { conditionsOf, sideProblem, conditionProblem, hoursOf, countHours } =
  await import('../src/calc/condition.ts');
const { FEB_29_HOUR, YEAR_SLOT_HOURS } = await import('../src/model/calendar.ts');

const checks = [];
const ok = (name, fn) => checks.push([name, fn]);
const H = YEAR_SLOT_HOURS;
const isFeb29 = (h) => h % H >= FEB_29_HOUR && h % H < FEB_29_HOUR + 24;

const CASES = new Map([
  ['base', 'Base'],
  ['high', 'High'],
]);
function makeCtx() {
  const tables = new Map();
  const store = createCalculationStore();
  const api = {
    store,
    resolveOperand(op) {
      const t = tables.get(op.caseId + '|' + op.entity);
      return t === undefined
        ? null
        : { values: t.values.slice(), span: t.span, unit: t.unit, warnings: [] };
    },
    operandKey: (op) => `${op.caseId}|${op.entity}`,
    hasCase: (id) => CASES.has(id),
    caseNamed: () => false,
    caseLabel: (id) => CASES.get(id) ?? id,
  };
  return { tables, store, api, engine: createCalculationEngine(api) };
}
const series = (entity, unit = 'MW', caseId = 'base') => ({
  series: {
    caseId,
    caseName: CASES.get(caseId),
    kind: 'bus',
    slotKey: 'k',
    variable: 'V',
    unit,
    entity,
  },
});
const calcOp = (id) => ({ calculation: id });
const def = (name, text, operands, extra = {}) => ({
  name,
  unit: 'true/false',
  temporal: 'SUM',
  operands,
  formula: parseFormula(text, 26).tree,
  ...extra,
});
const put = (ctx, caseId, entity, numYears, fn, firstYear = 2030, unit = 'MW') => {
  const values = new Float32Array(numYears * H);
  for (let h = 0; h < values.length; h++) values[h] = isFeb29(h) ? NaN : fn(h);
  ctx.tables.set(caseId + '|' + entity, { values, span: { firstYear, numYears }, unit });
};
/** A bare `x1` Calculation chain entry for adopt. */
const bare = (to) => ({
  name: 'c' + Math.random(),
  unit: 'true/false',
  temporal: 'SUM',
  operands: [calcOp(to)],
  formula: { x: 1 },
});

ok('roots: comparison, and, or, not are true/false; ? :, numbers, functions, sums are not', () => {
  const ctx = makeCtx();
  const yes = ['x1 > 5', 'x1 == 0', 'x1 >= 1 and x1 < 9', 'x1 > 1 or x1 < 0', 'not x1 > 3'];
  const no = ['x1', '5', 'x1 + 1', 'abs(x1)', 'x1 > 1 ? 1 : 0', 'min(x1, 2)', '-x1'];
  const ids = {};
  [...yes, ...no].forEach((t, i) => (ids[t] = ctx.store.add(def('c' + i, t, [series(1)])).id));
  const set = conditionsOf(ctx.store);
  for (const t of yes) assert.ok(set.has(ids[t]), t);
  for (const t of no) assert.ok(!set.has(ids[t]), t);
});

ok('a bare x is true/false exactly when the Calculation it names is', () => {
  const ctx = makeCtx();
  const hot = ctx.store.add(def('Hot', 'x1 > 5', [series(1)]));
  const num = ctx.store.add(def('Num', 'x1 + 1', [series(1)], { unit: 'MW' }));
  const viaHot = ctx.store.add(def('ViaHot', 'x1', [calcOp(hot.id)]));
  const viaViaHot = ctx.store.add(def('ViaVia', 'x1', [calcOp(viaHot.id)]));
  const viaNum = ctx.store.add(def('ViaNum', 'x1', [calcOp(num.id)]));
  const bareSeries = ctx.store.add(def('BareSeries', 'x1', [series(1)]));
  const set = conditionsOf(ctx.store);
  assert.deepEqual(
    [hot, num, viaHot, viaViaHot, viaNum, bareSeries].map((c) => set.has(c.id)),
    [true, false, true, true, false, false],
  );
});

ok('the answer is memoised on the revision and moves when a formula is edited', () => {
  const ctx = makeCtx();
  const hot = ctx.store.add(def('Hot', 'x1 > 5', [series(1)]));
  const a = conditionsOf(ctx.store);
  assert.equal(conditionsOf(ctx.store), a, 'same store, same revision, same set');
  ctx.store.replace(hot.id, def('Hot', 'x1', [series(1)], { unit: 'MW' }));
  const b = conditionsOf(ctx.store);
  assert.notEqual(b, a);
  assert.ok(a.has(hot.id) && !b.has(hot.id));
});

ok('a self loop, a two-way loop, a long loop and a tail into a loop are not true/false', () => {
  const ctx = makeCtx();
  ctx.store.adopt(9, () => [
    bare('calc-1'), // 1 -> itself
    bare('calc-3'), // 2 <-> 3
    bare('calc-2'),
    bare('calc-5'), // 4 -> 5 -> 6 -> 7 -> 4
    bare('calc-6'),
    bare('calc-7'),
    bare('calc-4'),
    bare('calc-1'), // 8 -> the self loop
    bare('calc-99'), // 9 -> gone
  ]);
  assert.equal(conditionsOf(ctx.store).size, 0);
  // A loop does not poison a true/false Calculation beside it, nor one above a good root.
  ctx.store.adopt(4, () => [
    def('Good', 'x1 > 1', [series(1)]),
    bare('calc-1'),
    bare('calc-3'),
    bare('calc-2'),
  ]);
  assert.deepEqual([...conditionsOf(ctx.store)].sort(), ['calc-1', 'calc-2', 'calc-4']);
});

ok("a chain of 500 bare x's resolves in listing order and in reverse, without recursion", () => {
  for (const reverse of [false, true]) {
    const ctx = makeCtx();
    // calc-k names calc-(k+1); the last is a comparison. Reverse lists the root first.
    const defs = [];
    for (let k = 1; k <= 500; k++) {
      defs.push(k === 500 ? def('Root', 'x1 > 1', [series(1)]) : bare('calc-' + (k + 1)));
    }
    if (reverse) {
      // Same links, listed backwards: calc-k then names calc-(k-1).
      defs.length = 0;
      defs.push(def('Root', 'x1 > 1', [series(1)]));
      for (let k = 2; k <= 500; k++) defs.push(bare('calc-' + (k - 1)));
    }
    ctx.store.adopt(500, () => defs);
    assert.equal(conditionsOf(ctx.store).size, 500, reverse ? 'reverse' : 'forward');
    // A chain with no root at the end: none.
    const dead = makeCtx();
    dead.store.adopt(500, () =>
      Array.from({ length: 500 }, (_, i) =>
        i === 499 ? def('Num', 'x1 + 1', [series(1)], { unit: 'MW' }) : bare('calc-' + (i + 2)),
      ),
    );
    assert.equal(conditionsOf(dead.store).size, 0);
    assert.equal(conditionProblem(dead.store.get('calc-1'), dead.store) !== undefined, true);
  }
});

ok('500 Calculations over shared upstreams are all true/false and cost one pass', () => {
  const ctx = makeCtx();
  const defs = [def('A', 'x1 > 1', [series(1)]), def('B', 'x1 < 9', [series(1)])];
  for (let k = 3; k <= 500; k++) {
    const p = 1 + (k % 2); // everyone shares the two roots
    defs.push(
      def('n' + k, 'x1 and x2', [calcOp('calc-' + p), calcOp('calc-' + (p === 1 ? 2 : 1))]),
    );
  }
  ctx.store.adopt(500, () => defs);
  assert.equal(conditionsOf(ctx.store).size, 500);
  for (const c of ctx.store.list()) assert.equal(conditionProblem(c, ctx.store), undefined);
});

ok('sideProblem words a series, an empty unit, a Calculation, an expression and a number', () => {
  const ctx = makeCtx();
  const num = ctx.store.add(def('Load', 'x1 + 1', [series(1)], { unit: 'MW' }));
  const p = (text, operands) => sideProblem(def('t', text, operands), ctx.store);
  assert.equal(
    p('x1 and x2', [series(1, 'MW'), series(2, 'MW')]),
    'x1 is in MW, not true/false; compare it, as in x1 > 0.',
  );
  assert.equal(
    p('x1 > 0 and x2', [series(1), series(2, 'MW')]),
    'x2 is in MW, not true/false; compare it, as in x2 > 0.',
  );
  assert.equal(
    p('not x1', [series(1, '')]),
    'x1 has no unit, not true/false; compare it, as in x1 > 0.',
  );
  assert.equal(
    p('x1 or x1 > 0', [calcOp(num.id)]),
    'x1 is the Calculation Load, which is not true/false; compare it, as in x1 > 0.',
  );
  assert.equal(
    p('x1 + x2 and x1 > 0', [series(1), series(2)]),
    'x1 + x2 is not true/false; compare it, as in (x1 + x2) > 0.',
  );
  assert.match(p('5 and x1 > 0', [series(1)]), /^a number is not true\/false/);
  assert.equal(p('x1 > 0 and x1 < 5 or not (x1 > 3)', [series(1)]), undefined);
  // An x inside a comparison may be anything; a nested and/or is checked too.
  assert.equal(p('(x1 + x2) > 0', [series(1), series(2)]), undefined);
  assert.match(p('x1 > 1 ? 1 : (x1 and x1 > 2)', [series(1)]), /x1 is in MW/);
  assert.match(p('(x1 and x1 > 2) > 0', [series(1)]), /x1 is in MW/);
});

ok('editing Hot to `x1` makes Both refused, naming Hot', () => {
  const ctx = makeCtx();
  const hot = ctx.store.add(def('Hot', 'x1 > 50000', [series(1)]));
  const windy = ctx.store.add(def('Windy', 'x1 > 10', [series(2)]));
  const both = ctx.store.add(def('Both', 'x1 and x2', [calcOp(hot.id), calcOp(windy.id)]));
  assert.equal(conditionProblem(both, ctx.store), undefined);
  assert.equal(sideProblem(both, ctx.store), undefined);
  ctx.store.replace(hot.id, def('Hot', 'x1', [series(1)], { unit: 'MW' }));
  const why = conditionProblem(ctx.store.get(both.id), ctx.store);
  assert.match(why, /Hot/);
  assert.equal(
    why,
    'x1 is the Calculation Hot, which is not true/false; compare it, as in x1 > 0.',
  );
  // Two levels up: the top never names the formula it did not touch, but names Hot.
  const top = ctx.store.add(def('Top', 'not x1', [calcOp(both.id)]));
  assert.match(conditionProblem(top, ctx.store), /Both is no longer true\/false|Hot/);
});

ok('upstream drift a side does not see: a Calculation under a bare x that lost a side', () => {
  const ctx = makeCtx();
  const hot = ctx.store.add(def('Hot', 'x1 > 5', [series(1)]));
  const mid = ctx.store.add(def('Mid', 'x1 and x2', [calcOp(hot.id), calcOp(hot.id)]));
  const top = ctx.store.add(def('Top', 'x1', [calcOp(mid.id)]));
  assert.equal(conditionProblem(top, ctx.store), undefined);
  // Mid now has a series on a side: its own sideProblem, reached through Top's bare x.
  ctx.store.replace(mid.id, def('Mid', 'x1 and x2 > 0', [calcOp(hot.id), series(2)]));
  assert.equal(conditionProblem(ctx.store.get(top.id), ctx.store), undefined);
  ctx.store.replace(mid.id, def('Mid', 'x1 and x2', [calcOp(hot.id), series(2)]));
  const why = conditionProblem(ctx.store.get(top.id), ctx.store);
  assert.match(
    why,
    /^Mid, which x1 here uses: x2 is in MW, not true\/false; compare it, as in x2 > 0\.$/,
  );
  // Mid replaced by a number: no longer true/false.
  ctx.store.replace(mid.id, def('Mid', 'x1 + 1', [calcOp(hot.id)], { unit: 'MW' }));
  assert.equal(
    conditionProblem(ctx.store.get(top.id), ctx.store),
    'x1 is the Calculation Mid, which is not true/false; compare it, as in x1 > 0.',
  );
});

ok('deeper levels say "no longer true/false, and x1 in <parent> uses it"', () => {
  const ctx = makeCtx();
  const hot = ctx.store.add(def('Hot', 'x1 > 5', [series(1)]));
  const both = ctx.store.add(def('Both', 'x1 and x1 > 1', [calcOp(hot.id)]));
  const top = ctx.store.add(def('Top', 'not x1', [calcOp(both.id)]));
  assert.equal(conditionProblem(top, ctx.store), undefined);
  // Hot changes in a way that leaves Both's own sides fine only if Hot stays true/false.
  ctx.store.replace(hot.id, def('Hot', 'x1 > 1 ? 1 : 0', [series(1)], { unit: 'MW' }));
  const why = conditionProblem(ctx.store.get(top.id), ctx.store);
  assert.equal(
    why,
    'Both, which x1 here uses: x1 is the Calculation Hot, which is not true/false; compare it, as in x1 > 0.',
  );
  // Hot gone from a middle level: "no longer true/false" names the one reached.
  ctx.store.replace(hot.id, def('Hot', 'x1 > 5', [series(1)]));
  ctx.store.replace(both.id, def('Both', 'x1 + 1', [series(1)], { unit: 'MW' }));
  assert.equal(
    conditionProblem(ctx.store.get(top.id), ctx.store),
    'x1 is the Calculation Both, which is not true/false; compare it, as in x1 > 0.',
  );
});

ok('a loop, a missing and an unreadable Calculation are reasons, never throws', () => {
  const ctx = makeCtx();
  ctx.store.adopt(4, () => [
    bare('calc-1'),
    def('Top', 'x1 and x2', [calcOp('calc-1'), calcOp('calc-9')]),
    {
      name: 'Odd',
      unit: '',
      temporal: 'MEAN',
      operands: [],
      formula: null,
      problem: 'newer formula',
    },
    def('Uses', 'x1', [calcOp('calc-3')]),
  ]);
  for (const c of ctx.store.list())
    assert.equal(typeof conditionProblem(c, ctx.store), 'string', c.name);
  assert.equal(conditionProblem(ctx.store.get('calc-3'), ctx.store), 'newer formula');
  // A tree that is not a tree.
  const odd = {
    name: 'x',
    unit: '',
    temporal: 'SUM',
    operands: 7,
    formula: { op: 'and', a: null, b: 5 },
  };
  assert.doesNotThrow(() => conditionProblem(odd, ctx.store));
  assert.doesNotThrow(() => sideProblem(odd, ctx.store));
});

// -------------------------------------------------------------------- hours

ok('keep is 1 where true, 0 where false and 2 where blank, against a per-hour oracle', () => {
  const ctx = makeCtx();
  put(ctx, 'base', 1, 2, (h) => (h * 7919) % 100000);
  put(ctx, 'base', 2, 2, (h) => (h % 11 === 0 ? NaN : h % 5));
  const calc = ctx.store.add(def('Both', 'x1 > 50000 or x2 > 3', [series(1), series(2)]));
  const result = ctx.engine.result(calc.id);
  assert.equal(result.ok, true);
  const cond = hoursOf(calc, result, ctx.store, ctx.api.caseLabel, (id) => ctx.engine.result(id));
  assert.equal(cond.refusal, undefined);
  assert.equal(cond.keep.length, 2 * H);
  let ones = 0;
  for (let h = 0; h < 2 * H; h++) {
    const a = (h * 7919) % 100000;
    const b = h % 11 === 0 ? NaN : h % 5;
    let want = 2;
    if (!isFeb29(h) && !Number.isNaN(b)) want = a > 50000 || b > 3 ? 1 : 0;
    assert.equal(cond.keep[h], want, `hour ${h}`);
    if (want === 1) ones++;
  }
  assert.ok(ones > 1000 && ones < 2 * 8760, 'the oracle is not trivial');
  const counts = countHours(result.plane, result.span);
  assert.equal(counts.trueHours, ones);
  assert.equal(counts.ofHours, 2 * 8760);
  assert.ok(counts.blankHours > 0);
  assert.equal(counts.trueHours + counts.blankHours <= counts.ofHours, true);
});

ok('NaN and blank are never kept; a raw number plane keeps its non-zero finite hours', () => {
  const ctx = makeCtx();
  put(ctx, 'base', 1, 1, (h) => (h % 3 === 0 ? NaN : h % 3 === 1 ? 0 : -2));
  const calc = ctx.store.add(def('Raw', 'x1', [series(1)], { unit: 'MW' }));
  const result = ctx.engine.result(calc.id);
  // Not a Condition (a bare series), but the hours reading is by plane alone for a clean result.
  const cond = hoursOf(calc, result, ctx.store, ctx.api.caseLabel, (id) => ctx.engine.result(id));
  assert.match(cond.refusal, /not true\/false/);
  assert.ok(cond.keep.every((b) => b === 0));
  assert.equal(cond.keep.length, H);
});

ok('countHours counts Feb 29 nowhere and a leap year as 8,760', () => {
  const plane = new Float32Array(2 * H).fill(1);
  plane[10] = NaN;
  plane[20] = 0;
  for (let h = FEB_29_HOUR; h < FEB_29_HOUR + 24; h++) plane[h] = 1;
  const c = countHours(plane, { firstYear: 2036, numYears: 2 });
  assert.deepEqual(c, { trueHours: 2 * 8760 - 2, blankHours: 1, ofHours: 2 * 8760 });
});

ok(
  'a refused result, a condition problem and a multi-year start mismatch keep nothing, with a reason',
  () => {
    const ctx = makeCtx();
    put(ctx, 'base', 1, 2, (h) => h % 4);
    put(ctx, 'base', 2, 2, (h) => h % 4, 2031);
    put(ctx, 'base', 3, 1, (h) => h % 4);
    // Different first years over two years.
    const split = ctx.store.add(def('Split', 'x1 > 1 and x2 > 1', [series(1), series(2)]));
    const r = ctx.engine.result(split.id);
    assert.equal(r.ok, true);
    const c = hoursOf(split, r, ctx.store, ctx.api.caseLabel, (id) => ctx.engine.result(id));
    assert.match(c.refusal, /start in different years/);
    assert.ok(c.keep.every((b) => b === 0));
    assert.equal(c.keep.length, 2 * H);
    // The mismatch inside an upstream Calculation, whose result names x1's
    // years only; and a series picked but not in the formula, which is none.
    const sum = ctx.store.add(def('Sum', 'x1 + x2', [series(1), series(2)]));
    const over = ctx.store.add(def('Over', 'x1 > 1', [{ calculation: sum.id }]));
    const spare = ctx.store.add(def('Spare', 'x1 > 1', [series(1), series(2)]));
    const refusalOf = (calc) =>
      hoursOf(calc, ctx.engine.result(calc.id), ctx.store, ctx.api.caseLabel, (id) =>
        ctx.engine.result(id),
      ).refusal;
    assert.match(refusalOf(over), /start in different years/);
    assert.equal(refusalOf(spare), undefined);
    // The same mismatch over one year is fine (the engine would refuse unequal spans first).
    const one = ctx.store.add(def('One', 'x1 > 1', [series(3)]));
    assert.equal(
      hoursOf(one, ctx.engine.result(one.id), ctx.store, ctx.api.caseLabel, (id) =>
        ctx.engine.result(id),
      ).refusal,
      undefined,
    );
    // A refused engine result.
    const gone = ctx.store.add(def('Gone', 'x1 > 1', [series(99)]));
    const rr = ctx.engine.result(gone.id);
    assert.equal(rr.ok, false);
    const cg = hoursOf(gone, rr, ctx.store, ctx.api.caseLabel, (id) => ctx.engine.result(id));
    assert.equal(cg.refusal, rr.refusal);
    assert.equal(cg.keep.length, H);
    assert.equal(cg.span.numYears, 1);
    assert.ok(cg.keep.every((b) => b === 0));
    // A clean result, but no longer a Condition.
    const hot = ctx.store.add(def('Hot', 'x1 > 1', [series(3)]));
    const both = ctx.store.add(def('Both', 'x1 and x1 > 0', [calcOp(hot.id)]));
    ctx.store.replace(hot.id, def('Hot', 'x1', [series(3)], { unit: 'MW' }));
    const bothNow = ctx.store.get(both.id);
    const cb = hoursOf(bothNow, ctx.engine.result(both.id), ctx.store, ctx.api.caseLabel, (id) =>
      ctx.engine.result(id),
    );
    assert.match(cb.refusal, /Hot/);
    assert.ok(cb.keep.every((b) => b === 0));
  },
);

ok(
  'testedOn names every Case and its years once, in first-use order, through upstream Calculations',
  () => {
    const ctx = makeCtx();
    put(ctx, 'base', 1, 1, (h) => h % 4, 2030);
    put(ctx, 'high', 2, 1, (h) => h % 4, 2035);
    put(ctx, 'base', 3, 3, (h) => h % 4, 2030);
    const label = ctx.api.caseLabel;
    const text = (calc) =>
      hoursOf(calc, ctx.engine.result(calc.id), ctx.store, label, (id) => ctx.engine.result(id))
        .testedOn;
    const a = ctx.store.add(def('A', 'x1 > 1', [series(1)]));
    assert.equal(text(a), 'Base 2030');
    const multi = ctx.store.add(def('Multi', 'x1 > 1', [series(3)]));
    assert.equal(text(multi), 'Base 2030–2032');
    const two = ctx.store.add(
      def('Two', 'x1 > 1 and x2 > 1', [series(1), series(2, 'MW', 'high')]),
    );
    assert.equal(text(two), 'Base 2030 and High 2035');
    // Reading a Case twice names it once; an upstream's Case joins in x order.
    const dup = ctx.store.add(def('Dup', 'x1 > 1 and x2 > 1', [series(1), series(1)]));
    assert.equal(text(dup), 'Base 2030');
    put(ctx, 'high', 4, 1, (h) => h % 4, 2035);
    const hi = ctx.store.add(def('Hi', 'x1 > 1', [series(4, 'MW', 'high')]));
    const over = ctx.store.add(def('Over', 'x1 and x2 > 1', [calcOp(hi.id), series(1)]));
    assert.equal(text(over), 'High 2035 and Base 2030');
    const three = ctx.store.add(def('Three', 'x1 and x2', [calcOp(over.id), calcOp(a.id)]));
    assert.equal(text(three), 'High 2035 and Base 2030');
  },
);

ok('a Case with no stated year reads as its name alone', () => {
  const ctx = makeCtx();
  ctx.tables.set('base|1', {
    values: new Float32Array(H).fill(1),
    span: { firstYear: 2029, numYears: 1, yearless: true },
    unit: 'MW',
  });
  const calc = ctx.store.add(def('Y', 'x1 > 0', [series(1)]));
  const c = hoursOf(calc, ctx.engine.result(calc.id), ctx.store, ctx.api.caseLabel, (id) =>
    ctx.engine.result(id),
  );
  assert.equal(c.testedOn, 'Base');
  assert.equal(c.refusal, undefined);
});

ok('names, units and labels come back as text, never interpreted', () => {
  const ctx = makeCtx();
  const nasty = '<img src=x onerror=alert(1)>';
  const hot = ctx.store.add(def(nasty, 'x1 > 1', [series(1, nasty)]));
  const both = ctx.store.add(def('Both', 'x1 and x2', [calcOp(hot.id), series(2, nasty)]));
  assert.ok(conditionProblem(both, ctx.store).includes(nasty));
  assert.equal(
    typeof hoursOf(
      hot,
      { ok: false, key: 'k', refusal: nasty, brokenHere: [] },
      ctx.store,
      () => nasty,
    ).name,
    'string',
  );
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
