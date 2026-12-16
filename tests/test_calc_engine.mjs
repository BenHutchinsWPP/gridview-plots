// tests/test_calc_engine.mjs — the Calculation engine over a fake host.
//
//   * A plane equals a plain loop written here, not `evaluatePlane`.
//   * Feb 29 slot hours are NaN and in no tally, leap year or not.
//   * Cache: same key, same plane object and no resolve; a moved key
//     recomputes exactly the Calculations that read it.
//   * Every refusal is one sentence and nothing throws.
//   * The drawn line copies the plane, masks Feb 29, and states its blanks.

import assert from 'node:assert/strict';
import './test_loader.mjs';

const { createCalculationEngine, calculationLine, calcMask, spanText, NO_FILTERS } =
  await import('../src/calc/engine.ts');
const { createCalculationStore } = await import('../src/calc/model.ts');
const { parseFormula } = await import('../src/calc/expr.ts');
const { createSeriesBuffers } = await import('../src/series/model.ts');
const { FEB_29_HOUR, YEAR_SLOT_HOURS, YEARLESS } = await import('../src/model/calendar.ts');

const checks = [];
const ok = (name, fn) => checks.push([name, fn]);

const H = YEAR_SLOT_HOURS;
const isFeb29 = (hour) => hour % H >= FEB_29_HOUR && hour % H < FEB_29_HOUR + 24;

/** A fake host. `tables` maps an operand's slot key to what resolves. */
function makeHost() {
  const host = {
    cases: new Map([['case-1', 'SAMPLE_Summer']]), // id -> label
    names: new Set(['SAMPLE_Summer']),
    tables: new Map(),
    versions: new Map(),
    resolves: 0,
    scratch: null,
  };
  const store = createCalculationStore();
  const api = {
    store,
    resolveOperand(op) {
      host.resolves++;
      const table = host.tables.get(op.slotKey + '|' + op.entity);
      if (table === undefined) return null;
      if ('refusal' in table) return table;
      // One shared buffer, overwritten by each call: the engine must copy.
      if (host.scratch?.length !== table.values.length)
        host.scratch = new Float32Array(table.values.length);
      host.scratch.set(table.values);
      return {
        values: host.scratch,
        span: table.span,
        unit: table.unit,
        warnings: table.warnings ?? [],
      };
    },
    operandKey(op) {
      return `${op.slotKey}|${op.entity}|${host.versions.get(op.slotKey + '|' + op.entity) ?? 0}|${host.tables.has(op.slotKey + '|' + op.entity) ? 'in' : 'gone'}`;
    },
    hasCase: (id) => host.cases.has(id),
    caseNamed: (name) => host.names.has(name),
    caseLabel: (id) => host.cases.get(id) ?? id,
  };
  return { host, api, store };
}

const op = (entity, extra = {}) => ({
  series: {
    caseId: 'case-1',
    caseName: 'SAMPLE_Summer',
    kind: 'bus',
    slotKey: 'bus LMP',
    variable: 'LMP ($/MWh)',
    unit: '$/MWh',
    entity,
    ...extra,
  },
});
const calcOp = (id) => ({ calculation: id });
const def = (name, text, operands, extra = {}) => ({
  name,
  unit: 'MW',
  temporal: 'MEAN',
  operands,
  formula: parseFormula(text, 26).tree,
  ...extra,
});
/** A plane with real values in every slot hour, Feb 29 included unless `phantom`. */
const plane = (numYears, fn, { phantom = false } = {}) => {
  const out = new Float32Array(numYears * H);
  for (let h = 0; h < out.length; h++) out[h] = phantom && isFeb29(h) ? NaN : fn(h);
  return out;
};
const put = (ctx, entity, values, firstYear = 2036, extra = {}) =>
  ctx.host.tables.set('bus LMP|' + entity, {
    values,
    span: { firstYear, numYears: values.length / H },
    unit: '$/MWh',
    ...extra,
  });
const engineOf = (ctx) => createCalculationEngine(ctx.api);

ok('x1 / x2 over a leap and a non-leap year skips Feb 29 and tallies nothing for it', () => {
  for (const [year, phantom] of [
    [2036, false],
    [2037, true],
  ]) {
    const ctx = makeHost();
    const zeros = [5, 100, 3000, 8000, 8700];
    put(
      ctx,
      1,
      plane(1, (h) => 10 + (h % 7)),
      year,
      {},
    );
    put(
      ctx,
      2,
      plane(1, (h) => (zeros.includes(h) ? 0 : 2 + (h % 3)), { phantom }),
      year,
    );
    ctx.host.tables.get('bus LMP|1').values.forEach((v, h, a) => {
      if (phantom && isFeb29(h)) a[h] = NaN;
    });
    const calc = ctx.store.add(def('Ratio', 'x1 / x2', [op(1), op(2)]));
    const result = engineOf(ctx).result(calc.id);
    assert.equal(result.ok, true, JSON.stringify(result));
    for (let h = 0; h < H; h++)
      if (isFeb29(h)) assert.ok(Number.isNaN(result.plane[h]), `hour ${h}`);
    const divide = result.evaluation.blanks.find((b) => b.reason.kind === 'divide');
    assert.equal(divide.count, zeros.length);
    assert.equal(result.evaluation.blanks.length, 1, 'Feb 29 is in no tally');
    assert.equal(result.evaluation.valued, 8760 - zeros.length);
    assert.deepEqual(result.span, { firstYear: year, numYears: 1 });
  }
});

ok('a 3-operand formula equals a plain loop written here', () => {
  const ctx = makeHost();
  const n = 2;
  const x1 = plane(n, (h) => ((h * 37) % 101) - 50);
  const x2 = plane(n, (h) => ((h * 13) % 29) / 4);
  const x3 = plane(n, (h) => (h % 11 === 0 ? 0 : ((h * 7) % 17) - 8));
  x2[777] = NaN;
  put(ctx, 1, x1);
  put(ctx, 2, x2);
  put(ctx, 3, x3);
  const calc = ctx.store.add(
    def('Mix', 'x1 * 2 + x2 / x3 - abs(x1) + (x2 > 3 ? 1 : 0)', [op(1), op(2), op(3)]),
  );
  const result = engineOf(ctx).result(calc.id);
  assert.equal(result.ok, true);
  let valued = 0;
  for (let h = 0; h < n * H; h++) {
    let expected = NaN;
    if (
      !isFeb29(h) &&
      !Number.isNaN(x1[h]) &&
      !Number.isNaN(x2[h]) &&
      !Number.isNaN(x3[h]) &&
      x3[h] !== 0
    ) {
      expected = Math.fround(x1[h] * 2 + x2[h] / x3[h] - Math.abs(x1[h]) + (x2[h] > 3 ? 1 : 0));
      if (Number.isFinite(expected)) valued++;
      else expected = NaN;
    }
    const got = result.plane[h];
    assert.ok(
      Object.is(got, expected) || (Number.isNaN(got) && Number.isNaN(expected)),
      `hour ${h}: ${got} vs ${expected}`,
    );
  }
  assert.equal(result.evaluation.valued, valued);
});

ok('a chain recomputes on a replace, and an unchanged key costs no resolve', () => {
  const ctx = makeHost();
  put(
    ctx,
    1,
    plane(1, () => 4),
  );
  put(
    ctx,
    2,
    plane(1, () => 2),
  );
  const a = ctx.store.add(def('A', 'x1 + x2', [op(1), op(2)]));
  const b = ctx.store.add(def('B', 'x1 * 2', [calcOp(a.id)]));
  const c = ctx.store.add(def('C', 'x1 + 1', [calcOp(b.id)]));
  const engine = engineOf(ctx);
  const first = engine.result(c.id);
  assert.equal(first.plane[0], 13);
  const planes = [engine.result(a.id), engine.result(b.id), engine.result(c.id)].map(
    (r) => r.plane,
  );
  ctx.host.resolves = 0;
  assert.equal(engine.result(c.id).plane, planes[2], 'same object');
  assert.equal(engine.result(a.id).plane, planes[0]);
  assert.equal(ctx.host.resolves, 0, 'no resolve on an unchanged key');
  ctx.store.replace(a.id, def('A', 'x1 + x2 + 10', [op(1), op(2)]));
  const after = engine.result(c.id);
  assert.equal(after.plane[0], 33);
  assert.notEqual(after.plane, planes[2]);
  assert.notEqual(engine.result(b.id).plane, planes[1]);
  assert.equal(engine.result(b.id).plane[0], 32);
});

ok('operandKey moving recomputes only the calcs that read that operand', () => {
  const ctx = makeHost();
  put(
    ctx,
    1,
    plane(1, () => 4),
  );
  put(
    ctx,
    2,
    plane(1, () => 2),
  );
  put(
    ctx,
    3,
    plane(1, () => 7),
  );
  const a = ctx.store.add(def('A', 'x1', [op(1)]));
  const b = ctx.store.add(def('B', 'x1 + 1', [calcOp(a.id)]));
  const other = ctx.store.add(def('Other', 'x1 + x2', [op(2), op(3)]));
  const engine = engineOf(ctx);
  const before = [a, b, other].map((c) => engine.result(c.id).plane);
  ctx.host.versions.set('bus LMP|1', 1);
  put(
    ctx,
    1,
    plane(1, () => 40),
  );
  const after = [a, b, other].map((c) => engine.result(c.id).plane);
  assert.notEqual(after[0], before[0]);
  assert.notEqual(after[1], before[1]);
  assert.equal(after[2], before[2]);
  assert.equal(after[1][0], 41);
});

ok('a cached refusal follows the Case state', () => {
  const ctx = makeHost();
  put(
    ctx,
    1,
    plane(1, () => 4),
  );
  const calc = ctx.store.add(def('A', 'x1', [op(1)]));
  const engine = engineOf(ctx);
  assert.equal(engine.result(calc.id).ok, true);
  ctx.host.cases.clear();
  ctx.host.names.clear();
  ctx.host.tables.clear();
  const removed = engine.result(calc.id);
  assert.equal(
    removed.refusal,
    'Cannot be drawn. x1 (SAMPLE_Summer · Bus · 1 · LMP ($/MWh)): its Case was removed; pick it again.',
  );
  assert.deepEqual(removed.brokenHere, [1]);
  assert.equal(engine.result(calc.id), removed, 'held while the key is unchanged');
  ctx.host.names.add('SAMPLE_Summer');
  ctx.host.cases.set('case-9', 'SAMPLE_Summer');
  // operandKey is 'gone' in both states; only the Case state moved.
  const replaced = engine.result(calc.id);
  assert.equal(
    replaced.refusal,
    'Cannot be drawn. x1 (SAMPLE_Summer · Bus · 1 · LMP ($/MWh)): its Case was replaced; pick it again.',
  );
});

ok('refusal sentences', () => {
  const ctx = makeHost();
  const engine = engineOf(ctx);
  put(
    ctx,
    1,
    plane(1, () => 1),
  );
  put(
    ctx,
    2,
    plane(2, () => 1),
    2036,
  );
  const years = ctx.store.add(def('Years', 'x1 + x2', [op(1), op(2)]));
  assert.equal(engine.result(years.id).refusal, 'x2 spans 2 years; x1 spans 1 year.');
  const back = ctx.store.add(def('Back', 'x1 + x2', [op(2), op(1)]));
  assert.equal(engine.result(back.id).refusal, 'x2 spans 1 year; x1 spans 2 years.');

  // Table gone, Case loaded.
  const gone = ctx.store.add(def('Gone', 'x1', [op(99)]));
  assert.equal(
    engine.result(gone.id).refusal,
    'Cannot be drawn. x1 (SAMPLE_Summer · Bus · 99 · LMP ($/MWh)): its table is no longer loaded; pick it again.',
  );
  // Two operands of one table, grouped.
  const two = ctx.store.add(def('Two', 'x1 + x2', [op(98), op(99)]));
  assert.equal(
    engine.result(two.id).refusal,
    'Cannot be drawn. x1, x2 (SAMPLE_Summer · Bus · 98, 99 · LMP ($/MWh)): their table is no longer loaded; pick them again.',
  );
  // Groups joined by "; ", a group operand's noun and label.
  const mixed = ctx.store.add(
    def('Mixed', 'x1 + x2 + x3', [
      op(98),
      op('N', { groupBy: 'zone', groupValue: 'North', label: 'North zone' }),
      op(97, { variable: 'Load (MW)' }),
    ]),
  );
  assert.equal(
    engine.result(mixed.id).refusal,
    'Cannot be drawn. x1 (SAMPLE_Summer · Bus · 98 · LMP ($/MWh)): its table is no longer loaded; pick it again; ' +
      'x2 (SAMPLE_Summer · Bus Groups · North zone · LMP ($/MWh)): its table is no longer loaded; pick it again; ' +
      'x3 (SAMPLE_Summer · Bus · 97 · Load (MW)): its table is no longer loaded; pick it again.',
  );
  // Through one and two levels.
  const one = ctx.store.add(def('Summer spread', 'x1', [op(99)]));
  const l1 = ctx.store.add(def('L1', 'x1 + x2', [op(1), calcOp(one.id)]));
  assert.equal(
    engine.result(l1.id).refusal,
    'Cannot be drawn. Broken through x2 (Summer spread): its x1 (SAMPLE_Summer · Bus · 99 · LMP ($/MWh)): its table is no longer loaded; pick it again.',
  );
  assert.deepEqual(engine.result(l1.id).brokenHere, []);
  const l2 = ctx.store.add(def('L2', 'x1', [calcOp(l1.id)]));
  assert.equal(
    engine.result(l2.id).refusal,
    'Cannot be drawn. Broken through x1 (L1), then its x2 (Summer spread): its x1 (SAMPLE_Summer · Bus · 99 · LMP ($/MWh)): its table is no longer loaded; pick it again.',
  );
  // An own refusal seen through a level keeps its sentence.
  const l3 = ctx.store.add(def('L3', 'x1', [calcOp(years.id)]));
  assert.equal(
    engine.result(l3.id).refusal,
    'Cannot be drawn. Broken through x1 (Years): x2 spans 2 years; x1 spans 1 year.',
  );
  // A resolver refusal is carried as it is, including an unknown kind.
  ctx.host.tables.set('bus LMP|50', {
    refusal: 'it is from a table kind this build does not know.',
  });
  const kind = ctx.store.add(def('Kind', 'x1', [op(50)]));
  assert.equal(
    engine.result(kind.id).refusal,
    'Cannot be drawn. x1 (SAMPLE_Summer · Bus · 50 · LMP ($/MWh)): it is from a table kind this build does not know.',
  );
});

ok('a restored problem refuses, here and through another Calculation', () => {
  const ctx = makeHost();
  const made = ctx.store.adopt(2, (idAt) => [
    {
      name: 'New',
      unit: '',
      temporal: 'MEAN',
      operands: [],
      formula: null,
      problem: 'made by a newer build',
      raw: {},
    },
    def('User', 'x1', [calcOp(idAt(0))]),
  ]);
  const engine = engineOf(ctx);
  assert.equal(
    engine.result(made[0].id).refusal,
    'Cannot be drawn. It could not be read: made by a newer build.',
  );
  assert.equal(
    engine.result(made[1].id).refusal,
    'Cannot be drawn. Broken through x1 (New): it could not be read: made by a newer build.',
  );
});

ok('nothing throws: loops, deep chains, x past the operands, resolver refusal', () => {
  const ctx = makeHost();
  const engine = engineOf(ctx);
  const loop = ctx.store.adopt(2, (idAt) => [
    def('A', 'x1', [calcOp(idAt(1))]),
    def('B', 'x1', [calcOp(idAt(0))]),
  ]);
  assert.equal(engine.result(loop[0].id).refusal, 'A uses itself through A → B → A.');
  assert.equal(engine.result(loop[1].id).refusal, 'B uses itself through B → A → B.');
  assert.equal(engine.draft(def('D', 'x1', [calcOp(loop[0].id)])).result.ok, false);

  const self = ctx.store.adopt(1, (idAt) => [def('Self', 'x1', [calcOp(idAt(0))])]);
  assert.equal(engine.result(self[0].id).refusal, 'Self uses itself through Self → Self.');

  put(
    ctx,
    1,
    plane(1, () => 1),
  );
  const chain = ctx.store.adopt(33, (idAt) =>
    Array.from({ length: 33 }, (_, i) =>
      def(`N${i + 1}`, 'x1', [i === 0 ? op(1) : calcOp(idAt(i - 1))]),
    ),
  );
  assert.equal(engine.result(chain[32].id).refusal, 'N33 sits under more than 32 Calculations.');
  assert.equal(engine.result(chain[31].id).ok, true, '32 deep is fine');

  const x9 = ctx.store.adopt(1, () => [def('X9', 'x9', [op(1), op(1)])]);
  assert.equal(engine.result(x9[0].id).refusal, 'Cannot be drawn. x9 is not one of its series.');
  const drafted = engine.draft(def('Draft', 'x9', [op(1), op(1)]));
  assert.equal(drafted.result.refusal, 'Cannot be drawn. x9 is not one of its series.');
  assert.equal(drafted.operands.length, 2, 'one entry per operand, null when unresolved');
  assert.deepEqual(drafted.operands, [null, null]);

  ctx.host.tables.set('bus LMP|7', { refusal: 'Not enough rows.' });
  const refused = engine.draft(def('R', 'x1', [op(7)]));
  assert.equal(refused.result.ok, false);
  assert.match(refused.result.refusal, /Not enough rows\.$/);
  assert.deepEqual(refused.operands, [null]);
  assert.equal(engine.result('calc-404'), undefined);
});

ok('a diamond of Calculations is read once per call', () => {
  const ctx = makeHost();
  put(
    ctx,
    1,
    plane(1, () => 1),
  );
  const levels = [ctx.store.add(def('D0', 'x1', [op(1)]))];
  for (let i = 1; i <= 30; i++) {
    const below = levels[i - 1].id;
    levels.push(ctx.store.add(def(`D${i}`, 'x1 + x2', [calcOp(below), calcOp(below)])));
  }
  const engine = engineOf(ctx);
  const result = engine.result(levels[30].id);
  assert.equal(result.ok, true);
  assert.equal(result.plane[0], 2 ** 30);
});

ok('operand warnings reach the result and the drawn line', () => {
  const ctx = makeHost();
  put(
    ctx,
    1,
    plane(1, () => 3),
    2036,
    { warnings: ['weighted by a plain mean: no LOAD column'] },
  );
  const calc = ctx.store.add(def('W', 'x1', [op(1)]));
  const engine = engineOf(ctx);
  const result = engine.result(calc.id);
  assert.deepEqual(result.warnings, ['x1: weighted by a plain mean: no LOAD column']);
  const buffers = createSeriesBuffers(H);
  const line = calculationLine(
    calc,
    result,
    NO_FILTERS,
    buffers,
    { name: 'W', detail: 'W', tableLabel: '', color: '#000' },
    false,
  );
  assert.deepEqual(line.warnings, ['x1: weighted by a plain mean: no LOAD column']);
  // A Calculation reading it as x2 carries the warning under its own x.
  const above = ctx.store.add(def('Above', 'x1', [calcOp(calc.id)]));
  assert.deepEqual(engine.result(above.id).warnings, [
    'x1: x1: weighted by a plain mean: no LOAD column',
  ]);
});

ok('calculationLine: stats by hand, TOU refusal, per unit, warning, span', () => {
  const ctx = makeHost();
  const n = 2;
  const x1 = plane(n, (h) => ((h * 31) % 97) - 20);
  const x2 = plane(n, (h) => (h % 50 === 0 ? 0 : 5));
  put(ctx, 1, x1);
  put(ctx, 2, x2);
  const calc = ctx.store.add(def('Q', 'x1 / x2', [op(1), op(2)]));
  const engine = engineOf(ctx);
  const result = engine.result(calc.id);
  const buffers = createSeriesBuffers(n * H);
  const options = { name: 'Q', detail: 'Q', tableLabel: 'Q', color: '#123' };
  const filters = { ...NO_FILTERS, hoursOfDay: new Set([3, 4]) };
  const planeBefore = result.plane.slice();
  const line = calculationLine(calc, result, filters, buffers, options, false);
  assert.deepEqual(result.plane, planeBefore, 'the shared plane is not masked in place');
  // By hand: hour-ending 3 and 4 are slot hours with (h % 24) = 2, 3; not Feb 29.
  const kept = [];
  for (let h = 0; h < n * H; h++) {
    if (isFeb29(h)) continue;
    const he = (h % 24) + 1;
    if (he !== 3 && he !== 4) continue;
    const v = result.plane[h];
    if (!Number.isNaN(v)) kept.push(v);
  }
  assert.equal(line.n, kept.length);
  const mean = kept.reduce((s, v) => s + v, 0) / kept.length;
  assert.ok(Math.abs(line.stats.mean - mean) < 1e-3, `${line.stats.mean} vs ${mean}`);
  assert.equal(line.stats.max, Math.max(...kept));
  assert.equal(line.stats.min, Math.min(...kept));
  assert.equal(line.unit, 'MW');
  assert.equal(line.quantity, 'Q');
  assert.deepEqual(line.span, { firstYear: 2036, numYears: 2, skipsLeapDay: true });
  assert.equal(line.values, buffers.display);
  for (let h = 0; h < n * H; h++) {
    const shown = !isFeb29(h) && ((h % 24) + 1 === 3 || (h % 24) + 1 === 4);
    if (!shown) assert.ok(Number.isNaN(line.values[h]));
  }

  // The warning, from the evaluation's own tally.
  const blank = result.evaluation.blanks.reduce((s, b) => s + b.count, 0);
  const divided = result.evaluation.blanks.find((b) => b.reason.kind === 'divide').count;
  assert.ok(blank > 0);
  assert.deepEqual(line.warnings, [
    `Q: ${blank} of 17,520 hours blank (${divided} divided by zero).`,
  ]);

  // A TOU filter keeps nothing a Calculation has.
  const tou = calculationLine(
    calc,
    result,
    { ...NO_FILTERS, tou: new Set(['OnPeak']) },
    buffers,
    options,
    false,
  );
  assert.equal(
    tou.refusal,
    'A Calculation has no TOU hours, so a TOU filter cannot keep any of them.',
  );
  assert.equal(tou.values, null);

  // A refused result is the line's refusal.
  const bad = ctx.store.add(def('Bad', 'x1', [op(404)]));
  const refused = calculationLine(bad, engine.result(bad.id), NO_FILTERS, buffers, options, false);
  assert.match(refused.refusal, /^Cannot be drawn\./);

  // Per unit peaks at 100 and says what it divided by.
  const pu = calculationLine(calc, result, NO_FILTERS, buffers, options, true);
  assert.equal(pu.unit, '%');
  assert.equal(pu.stats.max, 100);
  assert.equal(pu.rangeLabel, '% of peak');
  assert.deepEqual(result.plane, planeBefore);
});

ok('blank parts name each reason', () => {
  const ctx = makeHost();
  const x1 = plane(1, () => 1);
  const x2 = plane(1, () => 1);
  x1[10] = NaN;
  x1[11] = NaN;
  x2[20] = 0;
  put(ctx, 1, x1);
  put(ctx, 2, x2);
  const calc = ctx.store.add(def('P', 'x1 / x2', [op(1), op(2)]));
  const result = engineOf(ctx).result(calc.id);
  const line = calculationLine(
    calc,
    result,
    NO_FILTERS,
    createSeriesBuffers(H),
    { name: 'P', detail: 'P', tableLabel: '', color: '#0' },
    false,
  );
  assert.deepEqual(line.warnings, [
    'P: 3 of 8,760 hours blank (2 with no x1 value, 1 divided by zero).',
  ]);
});

ok('draft returns copies of the operands, uncached', () => {
  const ctx = makeHost();
  put(
    ctx,
    1,
    plane(1, () => 3),
  );
  put(
    ctx,
    2,
    plane(1, () => 4),
  );
  const engine = engineOf(ctx);
  const drafted = engine.draft(def('D', 'x1 + x2', [op(1), op(2)]));
  assert.equal(drafted.result.ok, true);
  assert.equal(drafted.operands.length, 2);
  assert.equal(drafted.operands[0].values[0], 3);
  assert.equal(drafted.operands[1].values[0], 4, 'the first operand survived the second resolve');
  assert.notEqual(drafted.operands[0].values, ctx.host.scratch);
  const again = engine.draft(def('D', 'x1 + x2', [op(1), op(2)]));
  assert.notEqual(again.result.plane, drafted.result.plane);
});

ok('a cached refusal seen through another Calculation follows the Case state', () => {
  const ctx = makeHost();
  put(
    ctx,
    1,
    plane(1, () => 4),
  );
  const b = ctx.store.add(def('B', 'x1', [op(1)]));
  const c = ctx.store.add(def('C', 'x1', [calcOp(b.id)]));
  const engine = engineOf(ctx);
  assert.equal(engine.result(c.id).ok, true);
  ctx.host.cases.clear();
  ctx.host.names.clear();
  ctx.host.tables.clear();
  const what = 'SAMPLE_Summer · Bus · 1 · LMP ($/MWh)';
  assert.equal(
    engine.result(c.id).refusal,
    `Cannot be drawn. Broken through x1 (B): its x1 (${what}): its Case was removed; pick it again.`,
  );
  ctx.host.names.add('SAMPLE_Summer');
  ctx.host.cases.set('case-9', 'SAMPLE_Summer');
  assert.equal(
    engine.result(c.id).refusal,
    `Cannot be drawn. Broken through x1 (B): its x1 (${what}): its Case was replaced; pick it again.`,
  );
});

ok('fragments asked directly are whole sentences; K5 sentences stay as they are', () => {
  const ctx = makeHost();
  const engine = engineOf(ctx);
  put(
    ctx,
    1,
    plane(1, () => 1),
  );
  const made = ctx.store.adopt(3, () => [
    { name: 'NoF', unit: '', temporal: 'MEAN', operands: [op(1)], formula: null },
    { name: 'NoX', unit: '', temporal: 'MEAN', operands: [], formula: parseFormula('1', 1).tree },
    def('Past', 'x1 + x3', [op(1), op(1)]),
  ]);
  assert.equal(engine.result(made[0].id).refusal, 'Cannot be drawn. It has no formula.');
  assert.equal(engine.result(made[1].id).refusal, 'Cannot be drawn. It has no series.');
  assert.equal(engine.result(made[2].id).refusal, 'Cannot be drawn. x3 is not one of its series.');
  const through = ctx.store.adopt(2, (idAt) => [
    { name: 'NoF', unit: '', temporal: 'MEAN', operands: [op(1)], formula: null },
    def('Up', 'x1', [calcOp(idAt(0))]),
  ]);
  assert.equal(
    engine.result(through[1].id).refusal,
    'Cannot be drawn. Broken through x1 (NoF): it has no formula.',
  );
  // The years sentence is K5's and stays as written.
  put(
    ctx,
    2,
    plane(2, () => 1),
    2036,
  );
  const years = ctx.store.add(def('Years', 'x1 + x2', [op(1), op(2)]));
  assert.equal(engine.result(years.id).refusal, 'x2 spans 2 years; x1 spans 1 year.');
});

ok('a crafted entry is a refusal, never a throw', () => {
  const ctx = makeHost();
  const engine = engineOf(ctx);
  const bad = [
    {
      name: 42,
      unit: '',
      temporal: 'MEAN',
      operands: [op(1)],
      formula: parseFormula('x1', 1).tree,
    },
    {
      name: 'NoOps',
      unit: '',
      temporal: 'MEAN',
      operands: undefined,
      formula: parseFormula('x1', 1).tree,
    },
    {
      name: 'Str',
      unit: '',
      temporal: 'MEAN',
      operands: 'oops',
      formula: parseFormula('x1', 1).tree,
    },
    { name: 'Junk', unit: '', temporal: 'MEAN', operands: [op(1)], formula: { op: 'constructor' } },
    { name: undefined, unit: '', temporal: 'MEAN', operands: null, formula: undefined },
  ];
  const made = ctx.store.adopt(bad.length, () => bad);
  assert.equal(made.length, bad.length, 'every entry keeps its place');
  assert.equal(made[0].name, '42');
  for (const calc of made) {
    const result = engine.result(calc.id);
    assert.equal(result.ok, false, calc.id);
    assert.match(result.refusal, /^Cannot be drawn\. /);
  }
  for (const entry of bad) {
    const drafted = engine.draft(entry);
    assert.equal(drafted.result.ok, false);
    assert.ok(Array.isArray(drafted.operands));
  }
});

ok('calculationLine refuses to run on buffers shorter than the plane', () => {
  const ctx = makeHost();
  put(
    ctx,
    1,
    plane(2, () => 1),
  );
  const calc = ctx.store.add(def('S', 'x1', [op(1)]));
  const result = engineOf(ctx).result(calc.id);
  assert.throws(
    () =>
      calculationLine(
        calc,
        result,
        NO_FILTERS,
        createSeriesBuffers(H),
        { name: 'S', detail: 'S', tableLabel: '', color: '#0' },
        false,
      ),
    /cannot hold a plane/,
  );
});

ok('a lattice two wide and 32 deep: refusal cost stays linear', () => {
  const ctx = makeHost();
  put(
    ctx,
    1,
    plane(1, () => 1),
  );
  const made = ctx.store.adopt(64, (idAt) =>
    Array.from({ length: 64 }, (_, i) => {
      const level = Math.floor(i / 2);
      return level === 0
        ? def(`L0_${i}`, 'x1', [op(1)])
        : def(`L${level}_${i % 2}`, 'x1 + x2', [
            calcOp(idAt(2 * (level - 1))),
            calcOp(idAt(2 * (level - 1) + 1)),
          ]);
    }),
  );
  const started = performance.now();
  assert.equal(ctx.store.canSave(def('L0_0', 'x1', [op(1)]), made[0].id), undefined);
  assert.equal(
    ctx.store.canSave(def('L0_0', 'x1', [calcOp(made[2].id)]), made[0].id)?.includes('loop'),
    true,
  );
  assert.ok(performance.now() - started < 200, `canSave took ${performance.now() - started} ms`);
  const t = performance.now();
  assert.equal(engineOf(ctx).result(made[63].id).ok, true);
  assert.ok(performance.now() - t < 2000);
});

ok('calcMask turns every Feb 29 off, and spanText', () => {
  const mask = calcMask(NO_FILTERS, { firstYear: 2036, numYears: 2 }, new Uint8Array(2 * H));
  for (let h = 0; h < 2 * H; h++) {
    assert.equal(mask[h], isFeb29(h) ? 0 : 1, `hour ${h}`);
  }
  assert.equal(spanText({ firstYear: 2036, numYears: 1 }), '2036');
  assert.equal(spanText({ firstYear: 2035, numYears: 3 }), '2035–2037');
  assert.equal(spanText(YEARLESS), 'no stated year');
  assert.ok(Object.isFrozen(NO_FILTERS));
});

ok('a guarded and skips its divide: no divide tally where the left side is false', () => {
  const ctx = makeHost();
  const zeros = [5, 100, 3000];
  put(
    ctx,
    1,
    plane(1, (h) => 10 + (h % 7)),
  );
  put(
    ctx,
    2,
    plane(1, (h) => (zeros.includes(h) ? 0 : 2)),
  );
  const guarded = ctx.store.add(def('Guard', 'x2 != 0 and x1 / x2 > 3', [op(1), op(2)]));
  const bare = ctx.store.add(def('Bare', 'x2 == 0 or x1 / x2 > 3', [op(1), op(2)]));
  const raw = ctx.store.add(def('Raw', 'x2 == 0 and x1 / x2 > 3', [op(1), op(2)]));
  const engine = engineOf(ctx);
  const g = engine.result(guarded.id);
  assert.equal(g.ok, true);
  assert.deepEqual(g.evaluation.blanks, []);
  for (const h of zeros) assert.equal(g.plane[h], 0);
  for (let h = 0; h < H; h++) {
    if (isFeb29(h) || zeros.includes(h)) continue;
    assert.equal(g.plane[h], (10 + (h % 7)) / 2 > 3 ? 1 : 0, `hour ${h}`);
  }
  assert.deepEqual(engine.result(bare.id).evaluation.blanks, []);
  const r = engine.result(raw.id);
  assert.deepEqual(
    r.evaluation.blanks.map((b) => [b.reason.kind, b.count]),
    [['divide', zeros.length]],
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
