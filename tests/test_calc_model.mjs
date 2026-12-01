// tests/test_calc_model.mjs — Calculation definitions, their store and the unit list.
//
//   * Every `canSave` reason, in its order, with its exact text.
//   * Dependency answers: dependents, usedBy, the delete refusal, chain depth.
//   * Ids come from a counter and are never reused; `adopt` mints a new
//     generation and never throws on a broken entry.
//   * A Calculation's row keeps its id across a rename; an operand's ref has
//     no Case name.
//   * The unit list merges the kinds' rule files in a fixed order.

import assert from 'node:assert/strict';
import './test_loader.mjs';

const { createCalculationStore, operandRef, calculationRef } = await import('../src/calc/model.ts');
const { parseFormula } = await import('../src/calc/expr.ts');
const { CALC_KIND, calcIdOf, calcSlotKey, isCalculationRef, isCalculationRowId } =
  await import('../src/calc/ids.ts');
const { mergeUnitChoices, temporalOfUnit } = await import('../src/calc/units.ts');
const { unitChoices } = await import('../src/app/browse-wiring.ts');

const checks = [];
const ok = (name, fn) => checks.push([name, fn]);

const series = (n) => ({
  series: {
    caseId: 'case-1',
    caseName: 'SAMPLE_Summer',
    kind: 'bus',
    slotKey: 'bus LMP ($/MWh)',
    variable: 'LMP ($/MWh)',
    unit: '$/MWh',
    entity: 90000 + n,
  },
});
const calcOperand = (id) => ({ calculation: id });
const formula = (text, operands = 26) => parseFormula(text, operands).tree;
const def = (name, text, operands = [series(1), series(2)], extra = {}) => ({
  name,
  unit: 'MW',
  temporal: 'MEAN',
  operands,
  formula: formula(text),
  ...extra,
});

ok('canSave reasons, in order', () => {
  const store = createCalculationStore();
  const base = def('Spread', 'x1 - x2');
  assert.equal(store.canSave({ ...base, name: '   ' }), 'name the Calculation.');
  store.add(base);
  assert.equal(store.canSave(def('  spread ', 'x1')), "spread is already a Calculation's name.");
  // The same Calculation may keep its own name.
  assert.equal(store.canSave(base, 'calc-1'), undefined);
  assert.equal(store.canSave(def('B', 'x1', [])), 'pick x1.');
  assert.equal(store.canSave({ ...def('B', 'x1'), formula: null }), 'write a formula.');
  assert.equal(store.canSave(def('B', 'x1 + x3')), 'x3 is not one of its series.');
  const many = Array.from({ length: 27 }, (_, i) => series(i));
  assert.equal(store.canSave(def('B', 'x1', many)), 'it has more than 26 series.');
  assert.equal(
    store.canSave(def('B', 'x1', [series(1), calcOperand('calc-9')])),
    'x2 names a Calculation that is gone.',
  );
  // An earlier reason wins: a blank name beats a missing formula.
  assert.equal(
    store.canSave({ name: '', unit: '', temporal: 'MEAN', operands: [], formula: null }),
    'name the Calculation.',
  );
  // The name reason comes before the operand reasons, the formula before a loop.
  assert.equal(store.canSave(def('Spread', 'x1', [])), "Spread is already a Calculation's name.");
});

ok('every adjacent pair of canSave reasons gives the earlier one', () => {
  const store = createCalculationStore();
  // 'Taken' and a blank-named entry exist; calc-3 uses calc-2 so calc-2 has a dependent.
  store.adopt(3, (idAt) =>
    [def('Taken', 'x1'), def('Base', 'x1'), def('Top', 'x1', [calcOperand(idAt(1))])].map((d, i) =>
      i === 0 ? { ...d, name: '' } : d,
    ),
  );
  const many = Array.from({ length: 27 }, (_, i) => series(i));
  // name blank / name taken: a blank name that is also a stored blank name.
  assert.equal(store.canSave(def('  ', 'x1')), 'name the Calculation.');
  // name taken / no operands
  assert.equal(store.canSave(def('base', 'x1', [])), "base is already a Calculation's name.");
  // no operands / no formula
  assert.equal(store.canSave({ ...def('Fresh', 'x1', []), formula: null }), 'pick x1.');
  // no formula / more than 26
  assert.equal(store.canSave({ ...def('Fresh', 'x1', many), formula: null }), 'write a formula.');
  // x past / more than 26
  assert.equal(store.canSave(def('Fresh', 'x30', many)), 'x30 is not one of its series.');
  // more than 26 / loop
  assert.equal(
    store.canSave(def('Base', 'x1', [...many.slice(0, 26), calcOperand('calc-3')]), 'calc-2'),
    'it has more than 26 series.',
  );
  // loop / gone: the gone operand comes first in the list, the loop second
  assert.equal(
    store.canSave(
      def('Base', 'x1 + x2', [calcOperand('calc-99'), calcOperand('calc-3')]),
      'calc-2',
    ),
    'x2 is a Calculation that uses this one, which would loop.',
  );
  // gone / chain: a gone operand ahead of a deep one
  const deep = createCalculationStore();
  deep.add(def('N1', 'x1'));
  for (let i = 2; i <= 32; i++) deep.add(def(`N${i}`, 'x1', [calcOperand(`calc-${i - 1}`)]));
  assert.equal(
    deep.canSave(def('N33', 'x1 + x2', [calcOperand('calc-99'), calcOperand('calc-32')])),
    'x1 names a Calculation that is gone.',
  );
});

ok('adopt keeps an entry of any shape at its place', () => {
  const store = createCalculationStore();
  const made = store.adopt(3, () => [
    { name: 7, unit: '', temporal: 'MEAN', operands: [], formula: null },
    { name: 'A', unit: '', temporal: 'MEAN', operands: 'oops', formula: null },
    { name: 'B', unit: '', temporal: 'MEAN', operands: undefined, formula: null },
  ]);
  assert.deepEqual(
    made.map((c) => c.id),
    ['calc-1', 'calc-2', 'calc-3'],
  );
  assert.equal(made[0].name, '7');
  assert.deepEqual(made[1].operands, []);
  assert.deepEqual(store.usedBy('calc-1'), []);
});

ok('canSave on a lattice 2 wide and 32 deep is fast', () => {
  const store = createCalculationStore();
  const made = store.adopt(64, (idAt) =>
    Array.from({ length: 64 }, (_, i) => {
      const level = Math.floor(i / 2);
      return level === 0
        ? def(`L0_${i}`, 'x1')
        : def(`L${level}_${i % 2}`, 'x1 + x2', [
            calcOperand(idAt(2 * (level - 1))),
            calcOperand(idAt(2 * (level - 1) + 1)),
          ]);
    }),
  );
  const started = performance.now();
  assert.equal(store.canSave(def('L0_0', 'x1'), made[0].id), undefined);
  assert.ok(performance.now() - started < 200, `${performance.now() - started} ms`);
});

ok('a loop is refused, naming the operand', () => {
  const store = createCalculationStore();
  store.add(def('A', 'x1'));
  store.add(def('B', 'x1', [calcOperand('calc-1')]));
  assert.equal(
    store.canSave(def('A', 'x1 + x2', [series(1), calcOperand('calc-2')]), 'calc-1'),
    'x2 is a Calculation that uses this one, which would loop.',
  );
  assert.equal(
    store.canSave(def('A', 'x1', [calcOperand('calc-1')]), 'calc-1'),
    'x1 is a Calculation that uses this one, which would loop.',
  );
});

ok('dependents of a two-level chain; usedBy with as', () => {
  const store = createCalculationStore();
  store.add(def('A', 'x1'));
  store.add(def('B', 'x1 + x2', [calcOperand('calc-1'), calcOperand('calc-1')]));
  store.add(def('C', 'x1', [calcOperand('calc-2')]));
  store.add(def('Other', 'x1'));
  assert.deepEqual([...store.dependents('calc-1')].sort(), ['calc-1', 'calc-2', 'calc-3']);
  assert.deepEqual([...store.dependents('calc-2')].sort(), ['calc-2', 'calc-3']);
  assert.deepEqual([...store.dependents('calc-4')], ['calc-4']);
  const users = store.usedBy('calc-1');
  assert.equal(users.length, 1);
  assert.equal(users[0].calc.id, 'calc-2');
  assert.deepEqual(users[0].as, [1, 2]);
  assert.deepEqual(store.usedBy('calc-3'), []);
});

ok('remove is refused with the exact text for one and for two users', () => {
  const store = createCalculationStore();
  store.add(def('A', 'x1'));
  store.add(def('B', 'x1', [calcOperand('calc-1')]));
  assert.deepEqual(store.remove('calc-1'), {
    refused:
      'A cannot be deleted. Used by: B (as x1). Delete that first, or edit it to use something else.',
  });
  store.add(def('C', 'x1 + x2', [calcOperand('calc-1'), calcOperand('calc-1')]));
  assert.deepEqual(store.remove('calc-1'), {
    refused:
      'A cannot be deleted. Used by: B (as x1), C (as x1, x2). Delete those first, or edit them to use something else.',
  });
  assert.equal(store.list().length, 3);
  assert.deepEqual(store.remove('calc-3'), { removed: true });
  assert.deepEqual(store.remove('calc-2'), { removed: true });
  assert.deepEqual(store.remove('calc-1'), { removed: true });
  assert.equal(store.list().length, 0);
});

ok('ids come from a counter and are never reused', () => {
  const store = createCalculationStore();
  assert.equal(store.add(def('A', 'x1')).id, 'calc-1');
  assert.equal(store.add(def('B', 'x1')).id, 'calc-2');
  store.remove('calc-2');
  assert.equal(store.add(def('C', 'x1')).id, 'calc-3');
  assert.deepEqual(
    store.list().map((c) => c.id),
    ['calc-1', 'calc-3'],
  );
});

ok('the name is stored trimmed and replace keeps the place in the list', () => {
  const store = createCalculationStore();
  store.add(def('  A  ', 'x1'));
  store.add(def('B', 'x1'));
  assert.equal(store.get('calc-1').name, 'A');
  store.replace('calc-1', def('A2', 'x1 + x2'));
  assert.deepEqual(
    store.list().map((c) => c.name),
    ['A2', 'B'],
  );
  assert.throws(() => store.replace('calc-1', def('B', 'x1')), /already a Calculation's name/);
  assert.throws(() => store.add(def('', 'x1')), /name the Calculation/);
  assert.throws(() => store.replace('calc-7', def('Z', 'x1')), /calc-7/);
});

ok('rev moves on each mutation, and a replace moves that Calculation rev', () => {
  const store = createCalculationStore();
  const seen = [store.rev()];
  const push = () => seen.push(store.rev());
  const a = store.add(def('A', 'x1'));
  push();
  const a2 = store.replace('calc-1', def('A', 'x1 + x2'));
  push();
  assert.notEqual(a.rev, a2.rev);
  store.add(def('B', 'x1'));
  push();
  store.remove('calc-2');
  push();
  store.adopt(0, () => []);
  push();
  for (let i = 1; i < seen.length; i++) assert.ok(seen[i] > seen[i - 1], `rev step ${i}: ${seen}`);
  // A refused call moves nothing.
  const before = store.rev();
  assert.throws(() => store.add(def('', 'x1')));
  store.remove('calc-99');
  assert.equal(store.rev(), before);
});

ok('a chain of 32 is allowed, the 33rd is refused', () => {
  const store = createCalculationStore();
  store.add(def('N1', 'x1'));
  for (let i = 2; i <= 32; i++) store.add(def(`N${i}`, 'x1', [calcOperand(`calc-${i - 1}`)]));
  assert.equal(store.list().length, 32);
  assert.equal(
    store.canSave(def('N33', 'x1', [calcOperand('calc-32')])),
    'x1 would make a chain of more than 32 Calculations.',
  );
});

ok('a replace that lengthens the chain above it is refused', () => {
  const store = createCalculationStore();
  store.add(def('Base', 'x1'));
  store.add(def('N1', 'x1', [calcOperand('calc-1')]));
  for (let i = 2; i <= 31; i++) store.add(def(`N${i}`, 'x1', [calcOperand(`calc-${i}`)]));
  // calc-1 .. calc-32: a 32-deep chain. Another level under calc-1 makes 33.
  store.add(def('Deep', 'x1'));
  assert.equal(store.list().length, 33);
  assert.equal(
    store.canSave(def('Base', 'x1', [calcOperand('calc-33')]), 'calc-1'),
    'x1 would make a chain of more than 32 Calculations.',
  );
  assert.equal(store.canSave(def('Base', 'x1', [series(1)]), 'calc-1'), undefined);
});

ok('adopt: forward references, fresh ids in manifest order, never throws', () => {
  const store = createCalculationStore();
  store.add(def('Old1', 'x1'));
  store.add(def('Old2', 'x1'));
  store.add(def('Old3', 'x1'));
  const asked = [];
  const made = store.adopt(3, (idAt) => {
    asked.push(idAt(0), idAt(2), idAt(3), idAt(-1));
    return [def('First', 'x1', [calcOperand(idAt(2))]), def('Third', 'x1'), def('Third2', 'x1')];
  });
  assert.deepEqual(asked, ['calc-1', 'calc-3', undefined, undefined]);
  assert.deepEqual(
    made.map((c) => c.id),
    ['calc-1', 'calc-2', 'calc-3'],
  );
  assert.deepEqual(
    store.list().map((c) => c.name),
    ['First', 'Third', 'Third2'],
  );
  assert.deepEqual(store.get('calc-1').operands, [calcOperand('calc-3')]);
  // The counter restarted: the next add is calc-4.
  assert.equal(store.add(def('Next', 'x1')).id, 'calc-4');

  const broken = createCalculationStore();
  const entries = broken.adopt(5, (idAt) => [
    def('Same', 'x1', [calcOperand(idAt(1))]),
    def('same', 'x1', [calcOperand(idAt(0))]),
    {
      name: 'Raw',
      unit: '',
      temporal: 'SUM',
      operands: [],
      formula: null,
      problem: 'newer',
      raw: { v: 2 },
    },
    {
      name: 'X9',
      unit: '',
      temporal: 'MEAN',
      operands: [series(1), series(2)],
      formula: formula('x9'),
    },
    {
      name: 'Kind',
      unit: '',
      temporal: 'MEAN',
      operands: [{ series: { ...series(1).series, kind: 'tidal' } }],
      formula: formula('x1'),
    },
  ]);
  assert.equal(entries.length, 5);
  assert.deepEqual(
    entries.map((c) => c.name),
    ['Same', 'same', 'Raw', 'X9', 'Kind'],
  );
  assert.equal(entries[2].problem, 'newer');
  assert.deepEqual(entries[2].raw, { v: 2 });
  assert.equal(entries[3].formula !== null, true);
  // A loop and a duplicate name leave the store usable.
  assert.deepEqual([...broken.dependents('calc-1')].sort(), ['calc-1', 'calc-2']);
  assert.ok(broken.canSave(def('Fresh', 'x1', [calcOperand('calc-1')])) === undefined);
  assert.equal(
    broken.canSave(def('Z', 'x1', [calcOperand('calc-1')]), 'calc-2')?.includes('loop'),
    true,
  );
  assert.equal(broken.remove('calc-1').refused !== undefined, true);
});

ok('calculationRef is the K1 row and keeps its id across a rename', () => {
  const store = createCalculationStore();
  const calc = store.add(def('Spread', 'x1 - x2'));
  const ref = calculationRef(calc, 4, false);
  assert.deepEqual(ref, {
    id: 'calculation calc-1',
    kind: CALC_KIND,
    caseId: '',
    slotKey: 'calculation calc-1',
    entity: 'calc-1',
    label: 'Spread',
    variable: 'MW',
    unit: 'MW',
    axisIndex: 4,
  });
  const renamed = store.replace('calc-1', { ...def('Wider', 'x1 - x2'), unit: '$' });
  assert.equal(calculationRef(renamed, 0, false).id, ref.id);
  const pu = calculationRef(renamed, 0, true);
  assert.equal(pu.id, 'calculation calc-1 | p.u.');
  assert.equal(pu.unit, '%');
  assert.equal(pu.perUnit, true);
  assert.equal(pu.variable, '$');
  assert.ok(isCalculationRef(ref) && isCalculationRowId(ref.id) && isCalculationRowId(pu.id));
  assert.equal(calcIdOf(ref), 'calc-1');
  assert.equal(ref.slotKey, calcSlotKey('calc-1'));
});

ok('a Case pin cannot pass for a Calculation', () => {
  const crafted = { kind: 'bus', slotKey: 'calculation calc-1' };
  assert.equal(isCalculationRef(crafted), false);
  assert.equal(calcIdOf(crafted), undefined);
  assert.equal(isCalculationRef({ kind: CALC_KIND, slotKey: 'bus LMP' }), false);
});

ok('operandRef has no Case name and sits off the axis', () => {
  const op = {
    ...series(1).series,
    label: 'ALDER (90001)',
    groupBy: 'zone',
    groupValue: 'North',
  };
  const ref = operandRef(op);
  assert.equal('caseName' in ref, false);
  assert.equal(ref.axisIndex, -1);
  assert.equal(ref.caseId, 'case-1');
  assert.equal(ref.groupBy, 'zone');
  assert.equal(ref.label, 'ALDER (90001)');
  assert.equal(typeof ref.id, 'string');
  assert.ok(ref.id.length > 0);
  const plain = operandRef(series(2).series);
  assert.equal('groupBy' in plain, false);
  assert.equal('label' in plain, false);
});

ok('unitChoices gives the fixed order, then ratio', () => {
  const units = unitChoices().map((u) => u.unit);
  assert.deepEqual(units, ['MW', 'MWh', '$', 'k$', '$/MWh', '$/MW', '%', 'kV', 'MMBtu', 'h', '']);
  const last = unitChoices().at(-1);
  assert.deepEqual(last, { unit: '', label: 'ratio, no unit', temporal: 'MEAN' });
  assert.equal(temporalOfUnit(unitChoices(), 'MWh'), 'SUM');
  assert.equal(temporalOfUnit(unitChoices(), 'MW'), 'MEAN');
  assert.equal(temporalOfUnit(unitChoices(), 'MVA'), undefined);
  assert.equal(unitChoices(), unitChoices());
});

ok('mergeUnitChoices keeps unknown units in list order and throws on a disagreement', () => {
  const merged = mergeUnitChoices([
    [
      { unit: 'zz', temporal: 'SUM' },
      { unit: 'MW', temporal: 'MEAN' },
    ],
    [
      { unit: 'aa', temporal: 'MEAN' },
      { unit: 'zz', temporal: 'SUM' },
    ],
  ]);
  assert.deepEqual(
    merged.map((u) => u.unit),
    ['MW', 'zz', 'aa', ''],
  );
  assert.throws(
    () => mergeUnitChoices([[{ unit: 'MW', temporal: 'MEAN' }], [{ unit: 'MW', temporal: 'SUM' }]]),
    /MW/,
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
