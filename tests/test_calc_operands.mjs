// tests/test_calc_operands.mjs — how a Calculation's operand is read and keyed.
//
// `src/app/calc-operands.ts` is the engine host's half that touches tables.
// Run over fake accessors, and one real engine for the warning's whole path:
//
//   * The key moves on a table replace, on each group revision for a group
//     operand only, and on a lookup replace.
//   * An Area operand is keyed by the table the Area resolver draws from (its
//     Case's), whatever its slot key says.
//   * A kind this build does not know is refused with its one text, before
//     any draw.
//   * An operand line's warnings reach the OperandLine, the engine's result
//     and the drawn line.
//
// Run:  node tests/test_calc_operands.mjs

import assert from 'node:assert/strict';
import './test_loader.mjs';

const { createCalcOperands, UNKNOWN_KIND_REFUSAL } = await import('../src/app/calc-operands.ts');
const { createCalculationEngine, calculationLine, NO_FILTERS } =
  await import('../src/calc/engine.ts');
const { createCalculationStore } = await import('../src/calc/model.ts');
const { parseFormula } = await import('../src/calc/expr.ts');
const { createSeriesBuffers } = await import('../src/series/model.ts');
const { YEAR_SLOT_HOURS: H } = await import('../src/model/calendar.ts');

const checks = [];
const ok = (name, fn) => checks.push([name, fn]);

let nextId = 0;
const ids = new WeakMap();
const identityOf = (value) => {
  if (!ids.has(value)) ids.set(value, ++nextId);
  return ids.get(value);
};

/** Fake tables per kind: an Area is found by Case alone, the rest by slot key. */
function makeHost() {
  const state = {
    area: { 'case-1': { name: 'area table' } },
    bus: { 'case-1 bus LMP': { name: 'bus table' } },
    revs: [0, 0, 0, 0],
    lookups: new Map([['buslist', { name: 'list' }]]),
    drawn: [],
    warnings: [],
  };
  const host = {
    kinds: ['area', 'bus'],
    tableOf: (kind, caseId, slotKey) =>
      kind === 'area'
        ? state.area[caseId]
        : kind === 'bus'
          ? state.bus[`${caseId} ${slotKey}`]
          : undefined,
    resolve(draw) {
      state.drawn.push(draw.ref);
      const values = new Float32Array(H).fill(2);
      return {
        name: 'n',
        detail: 'n',
        color: draw.color,
        dashed: false,
        unit: 'MW',
        quantity: 'q',
        values,
        warnings: state.warnings,
        sorted: values,
        n: H,
        stats: {},
        quantiles: {},
        allZero: false,
        facets: { years: { firstYear: 2036, numYears: 1 } },
      };
    },
    spanOfCase: () => ({ firstYear: 2036, numYears: 1 }),
    groupsRev: () => state.revs.join('.'),
    lookups: () => state.lookups,
    identityOf,
  };
  return { state, host, ...createCalcOperands(host) };
}

const series = (kind, extra = {}) => ({
  caseId: 'case-1',
  caseName: 'SAMPLE_Summer',
  kind,
  slotKey: kind === 'area' ? 'area' : 'bus LMP',
  variable: 'LMP ($/MWh)',
  unit: '$/MWh',
  entity: 1,
  ...extra,
});
const group = (kind) => series(kind, { groupBy: 'Zone', groupValue: 'N' });

ok('the key moves on a table replace and holds while nothing changes', () => {
  const { state, operandKey } = makeHost();
  const op = series('bus');
  const before = operandKey(op);
  assert.equal(operandKey(op), before);
  state.bus['case-1 bus LMP'] = { name: 'replaced' };
  assert.notEqual(operandKey(op), before);
  delete state.bus['case-1 bus LMP'];
  assert.match(operandKey(op), /^gone/);
});

ok('a group operand is keyed on every group revision and the lookups; an entity is not', () => {
  const { state, operandKey } = makeHost();
  const entity = series('bus');
  const grouped = group('bus');
  const base = [operandKey(entity), operandKey(grouped)];
  for (let i = 0; i < 4; i++) {
    state.revs[i]++;
    assert.notEqual(operandKey(grouped), base[1], `revision ${i} moves a group operand`);
    assert.equal(operandKey(entity), base[0], `and not an entity operand`);
    state.revs[i]--;
  }
  state.lookups = new Map([['buslist', { name: 'another list' }]]);
  assert.notEqual(operandKey(grouped), base[1], 'a replaced lookup moves it');
  assert.equal(operandKey(entity), base[0]);
});

ok('an Area operand keys on the table its Case draws from, whatever its slot key', () => {
  const { state, operandKey } = makeHost();
  const op = series('area', { slotKey: 'area-elsewhere' });
  const before = operandKey(op);
  assert.doesNotMatch(before, /^gone/, 'it finds the Area table it draws from');
  state.area['case-1'] = { name: 'a re-dropped file' };
  assert.notEqual(operandKey(op), before, 'and moves when that table is replaced');
});

ok("the draw's own lookup finds an Area by its Case, so key and draw read one table", async () => {
  const { resolveDraw, tableOfKind } = await import('../src/app/draw.ts');
  const { createSeriesPool } = await import('../src/series/pool.ts');
  const data = { name: 'the Area table' };
  const context = {
    areaCases: () => [{ id: 'case-1', name: 'SAMPLE_Summer', color: '#000000', data }],
    interfaceRows: () => [],
    busRows: () => [],
    generatorRows: () => [],
    lines: createSeriesPool(),
  };
  assert.equal(tableOfKind(context, 'area', 'case-1', 'area-elsewhere'), data);
  assert.equal(tableOfKind(context, 'area', 'case-2', 'area'), undefined);
  assert.equal(tableOfKind(context, 'constructor', 'case-1', 'area'), undefined);
});

ok(
  'a group operand on a signed Area group reads the difference, and a sign-only edit moves its key',
  async () => {
    const { resolveDraw } = await import('../src/app/draw.ts');
    const { createSeriesPool } = await import('../src/series/pool.ts');
    const { setGroupings } = await import('../src/tables/area/groupings.ts');
    const areas = ['SAMPLE_AREA_1', 'SAMPLE_AREA_2'];
    const data = {
      cube: new Float32Array(areas.length * H),
      areas,
      metrics: ['Load (MWh)'],
      presence: new Uint8Array(areas.length).fill(1),
      tou: new Uint8Array(H),
      sourceColumns: ['Load (MWh)'],
      firstYear: 2036,
      numYears: 1,
    };
    data.cube.fill(1000, 0, H);
    data.cube.fill(100, H, 2 * H);
    const context = {
      filters: NO_FILTERS,
      caseLabel: () => 'SAMPLE_Summer',
      caseNames: new Map(),
      areaCases: () => [{ id: 'case-1', name: 'SAMPLE_Summer', color: '#000000', data }],
      interfaceRows: () => [],
      busRows: () => [],
      generatorRows: () => [],
      lines: createSeriesPool(),
    };
    let rev = 0;
    const { host } = makeHost();
    const real = createCalcOperands({
      ...host,
      kinds: ['area'],
      tableOf: () => data,
      resolve: (draw) => resolveDraw(context, draw),
      groupsRev: () => String(rev),
    });
    const op = series('area', {
      variable: 'Load (MWh)',
      unit: 'MWh',
      entity: undefined,
      groupBy: 'Group',
      groupValue: 'Net',
    });
    const edit = (csv) => {
      setGroupings(csv);
      rev++;
    };
    try {
      edit('Name,Grouping\nSAMPLE_AREA_1,Net\nSAMPLE_AREA_2,Net');
      const plain = real.operandKey(op);
      assert.equal(real.resolveOperand(op).values[0], 1100);
      edit('Name,Grouping,Sign\nSAMPLE_AREA_1,Net,added\nSAMPLE_AREA_2,Net,subtracted');
      assert.equal(real.resolveOperand(op).values[0], 900, 'the operand reads the difference');
      assert.notEqual(real.operandKey(op), plain, 'a sign-only edit moves the key');
    } finally {
      setGroupings('Name,Grouping\nAREA_AV,Northwest\nAREA_NV,Northwest');
    }
  },
);

ok('an unknown kind is refused with its one text, before any draw', () => {
  const { state, resolveOperand, operandKey } = makeHost();
  const result = resolveOperand(series('wind'));
  assert.deepEqual(result, { refusal: 'it is from a table kind this build does not know.' });
  assert.equal(UNKNOWN_KIND_REFUSAL, result.refusal);
  assert.equal(state.drawn.length, 0);
  assert.match(operandKey(series('constructor')), /^gone/, 'and a prototype name keys on nothing');
});

ok('the operand line carries its warnings, unit and years', () => {
  const { state, resolveOperand } = makeHost();
  state.warnings = ['plain mean: no weight column'];
  const line = resolveOperand(series('bus'));
  assert.deepEqual(line.warnings, ['plain mean: no weight column']);
  assert.equal(line.unit, 'MW');
  assert.deepEqual(line.span, { firstYear: 2036, numYears: 1 });
  assert.equal(state.drawn[0].kind, 'bus', 'it draws the operand as its own row');
});

ok('an operand warning reaches the drawn Calculation line, end to end', () => {
  const made = makeHost();
  made.state.warnings = ['plain mean: no weight column'];
  const store = createCalculationStore();
  const engine = createCalculationEngine({
    store,
    resolveOperand: made.resolveOperand,
    operandKey: made.operandKey,
    hasCase: () => true,
    caseNamed: () => true,
    caseLabel: () => 'SAMPLE_Summer',
  });
  const calc = store.add({
    name: 'Twice',
    unit: 'MW',
    temporal: 'MEAN',
    operands: [{ series: series('bus') }],
    formula: parseFormula('x1 * 2', 26).tree,
  });
  const result = engine.result(calc.id);
  assert.equal(result.ok, true, JSON.stringify(result));
  const options = { name: 'n', detail: 'n', tableLabel: 't', color: '#000000', dashed: false };
  const line = calculationLine(calc, result, NO_FILTERS, createSeriesBuffers(H), options, false);
  assert.ok(
    line.warnings.some((text) => text.includes('plain mean: no weight column')),
    line.warnings.join(' | '),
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
