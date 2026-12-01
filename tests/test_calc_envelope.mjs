// tests/test_calc_envelope.mjs — Calculations in a bundle: written by index,
// read without throwing, restored onto the Cases a restore made.
//
//   * An entry this build cannot read keeps its place and is written back as
//     it was read; only its `case`/`calculation` index fields are remapped,
//     and only when its operands were read. Otherwise it goes back verbatim
//     with a warning once a Case or Calculation was removed.
//   * Untrusted input (deep, huge, 27 operands, a prototype key, a non-list)
//     never throws out of a restore, and the entries and pins around it land.
//   * A hand-written expected fragment, never `saveCalculations` of the
//     restored set, is what a round trip is compared with.
//   * A verbatim copy of the older build's `restorePins` reads a new
//     manifest's pins without throwing and skips a Calculation pin.
//
// Run: node tests/test_calc_envelope.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import './test_loader.mjs';

const { createCalculationStore, calculationRef } = await import('../src/calc/model.ts');
const { createCalculationEngine } = await import('../src/calc/engine.ts');
const {
  readSavedCalculations,
  restoreCalculations,
  saveCalculations,
  CALC_MAX_COUNT,
  CALC_RAW_MAX_DEPTH,
} = await import('../src/calc/envelope.ts');
const { savePins, restorePins, withRowId } = await import('../src/ui/browse-model.ts');
const { YEAR_SLOT_HOURS } = await import('../src/model/calendar.ts');
const { TABLE_KINDS } = await import('../src/tables/registry.ts');

let passed = 0;
function check(label, fn) {
  fn();
  passed++;
  console.log(`ok - ${label}`);
}

const KINDS = ['area', 'bus', 'generator', 'interface'];

const series = (caseIndex, entity, extra = {}) => ({
  case: caseIndex,
  caseName: caseIndex === 0 ? 'SAMPLE_A' : 'SAMPLE_B',
  kind: 'bus',
  slotKey: 'bus LMP',
  variable: 'LMP ($/MWh)',
  unit: '$/MWh',
  entity,
  ...extra,
});
const plus = (a, b) => ({ op: '+', a, b });
const entry = (name, operands, tree = plus({ x: 1 }, { x: 2 })) => ({
  name,
  unit: '$/MWh',
  temporal: 'MEAN',
  operands,
  formula: { v: 1, tree },
});

/** Restore a manifest's calculations onto `made`, as `restoreView` does. */
function restoreOnto(raw, made, store = createCalculationStore()) {
  const read = readSavedCalculations(raw);
  const restored = restoreCalculations(read.entries, made, store, KINDS);
  return { store, read, restored };
}
const made2 = [
  { id: 'case-7', name: 'SAMPLE_A' },
  { id: 'case-8', name: 'SAMPLE_B' },
];
const ids = (list) => list.map((one) => one.id);

// A newer build's entry: formula version 2, an extra field, operand on Case 1.
const NEWER = {
  name: 'Newer',
  unit: 'MW',
  temporal: 'SUM',
  colour: 'teal',
  operands: [series(1, 'SAMPLE_BUS_1', { extra: 'kept' })],
  formula: { v: 2, tree: { fn: 'log', args: [{ x: 1 }] } },
};
const mystery = (operands) => ({ ...NEWER, name: 'Mystery', operands });

// ------------------------------------------------------ ruling (c), arm one

check('operands read: untouched saves deep-equal, no warning', () => {
  const manifest = [NEWER];
  const { store, restored } = restoreOnto(manifest, made2);
  assert.ok(store.list()[0].problem?.includes('newer build'));
  const out = saveCalculations(store.list(), ids(made2), restored.restoredFrom);
  assert.deepEqual(out.entries, manifest);
  assert.deepEqual(out.warnings, []);
});

check('operands read: after Case 0 is removed only operands[0].case moves, no warning', () => {
  const { store, restored } = restoreOnto([NEWER], made2);
  const out = saveCalculations(store.list(), ['case-8'], restored.restoredFrom);
  assert.deepEqual(out.entries, [
    { ...NEWER, operands: [series(0, 'SAMPLE_BUS_1', { extra: 'kept', caseName: 'SAMPLE_B' })] },
  ]);
  assert.deepEqual(out.warnings, []);
  assert.equal(out.entries[0].colour, 'teal', 'the newer build field survives');
  assert.deepEqual(out.entries[0].formula, NEWER.formula, 'and so does its formula');
});

check('operands read: a calculation operand follows its Calculation when one ahead goes', () => {
  const lead = entry('Lead', [series(0, 'SAMPLE_BUS_1'), series(0, 'SAMPLE_BUS_2')]);
  const tail = { ...NEWER, name: 'Tail', operands: [{ calculation: 1 }, { calculation: 0 }] };
  const manifest = [lead, entry('Mid', [series(0, 'SAMPLE_BUS_3')], { x: 1 }), tail];
  const { store, restored } = restoreOnto(manifest, made2);
  // Mid (index 1) is deleted: Tail's x1 named it, so the remap leaves -1 for
  // it, and Lead moves nowhere.
  const kept = store.list().filter((calc) => calc.name !== 'Mid');
  const out = saveCalculations(kept, ids(made2), restored.restoredFrom);
  assert.deepEqual(out.entries[1].operands, [{ calculation: -1 }, { calculation: 0 }]);
});

// ------------------------------------------------------ ruling (c), arm two

check('operands not read: verbatim, and the warning only when something moved', () => {
  const raw = mystery('?');
  const { store, read, restored } = restoreOnto([raw], made2);
  assert.equal(read.entries[0].operandsRead, false);
  assert.deepEqual(store.list()[0].operands, []);
  const from = restored.restoredFrom;
  const untouched = saveCalculations(store.list(), ids(made2), from);
  assert.deepEqual(untouched.entries, [raw]);
  assert.deepEqual(untouched.warnings, []);

  const removed = saveCalculations(store.list(), ['case-8'], from);
  assert.deepEqual(removed.entries, [raw], 'verbatim even so');
  assert.equal(removed.warnings.length, 1);
  assert.equal(
    removed.warnings[0],
    'Calculation “Mystery” is kept as saved, but a Case or Calculation was removed since it ' +
      'was restored, so its series may now name others.',
  );

  const added = saveCalculations(store.list(), [...ids(made2), 'case-9'], from);
  assert.deepEqual(added.warnings, [], 'a Case added at the end moves no index');

  const moved = saveCalculations(store.list(), ['case-8', 'case-7'], from);
  assert.equal(moved.warnings.length, 1, 'a moved Case warns too');
});

check('operands not read: a Calculation removed ahead of it warns', () => {
  const manifest = [entry('First', [series(0, 'SAMPLE_BUS_1')]), mystery('?')];
  const { store, restored } = restoreOnto(manifest, made2);
  const kept = store.list().slice(1);
  const out = saveCalculations(kept, ids(made2), restored.restoredFrom);
  assert.equal(out.warnings.length, 1);
  assert.match(out.warnings[0], /Mystery/);
  assert.deepEqual(out.entries, [manifest[1]]);
});

check('operands not read: the last Case or Calculation removed warns too', () => {
  const manifest = [entry('Last', [series(0, 'SAMPLE_BUS_1')]), mystery('?')];
  const { store, restored } = restoreOnto(manifest, made2);
  const lastCase = saveCalculations(store.list(), ['case-7'], restored.restoredFrom);
  assert.equal(lastCase.warnings.length, 1, 'Case 1 was the last, and it may be named');
  const lastCalc = saveCalculations(store.list().slice(0, 1), ids(made2), restored.restoredFrom);
  assert.deepEqual(lastCalc.entries.length, 1);
  const both = saveCalculations(store.list(), [], restored.restoredFrom);
  assert.equal(both.warnings.length, 1, 'a study with no Cases left');
});

check('operands not read, and no restore since: no warning is made up', () => {
  const { store } = restoreOnto([mystery('?')], made2);
  assert.deepEqual(saveCalculations(store.list(), ['case-8']).warnings, []);
});

check('a pin naming the entry after an unreadable one lands, in both arms', () => {
  for (const first of [NEWER, mystery('?')]) {
    const manifest = [first, entry('Second', [series(0, 'SAMPLE_BUS_1')])];
    const { store, restored } = restoreOnto(manifest, made2);
    const live = store.list();
    const wire = JSON.parse(
      JSON.stringify(
        savePins(
          [{ ref: calculationRef(live[1], 1, false), color: '#111111' }],
          ids(made2),
          ids(live),
        ),
      ),
    );
    assert.deepEqual(wire, [{ calculation: 1, color: '#111111' }]);
    const back = restorePins(
      wire,
      made2,
      (i, pu) => restored.calcs[i] && calculationRef(restored.calcs[i], i, pu),
    );
    assert.equal(back.length, 1);
    assert.equal(back[0].ref.id, 'calculation calc-2');
  }
});

// ------------------------------------------------------------- read limits

check('absent key is [] with no warning; a non-list is [] with one', () => {
  assert.deepEqual(readSavedCalculations(undefined), { entries: [], warnings: [] });
  for (const bad of ['x', 7, null, { 0: 1 }]) {
    const read = readSavedCalculations(bad);
    assert.deepEqual(read.entries, [], String(bad));
    assert.equal(read.warnings.length, 1, String(bad));
  }
});

check('every field fault keeps the entry at its index, raw untouched, with a warning', () => {
  const good = entry('Good', [series(0, 'SAMPLE_BUS_1')]);
  const faults = [
    { ...good, name: 5 },
    { ...good, unit: null },
    { ...good, temporal: 'AVG' },
    { ...good, operands: [series(0, 'SAMPLE_BUS_1', { entity: {} })] },
    { ...good, operands: [{ calculation: 'calc-1' }] },
    { ...good, operands: [series(-2, 'SAMPLE_BUS_1')] },
    { ...good, formula: { v: 1, tree: { op: 'constructor', a: { x: 1 }, b: { x: 1 } } } },
    { ...good, formula: { v: 1, tree: { x: 1.5 } } },
    { ...good, formula: undefined },
    'a string',
    null,
    [],
  ];
  const raws = [good, ...faults, good];
  const { entries, warnings } = readSavedCalculations(raws);
  assert.equal(entries.length, raws.length, 'no index shifts');
  assert.equal(entries[0].problem, undefined);
  assert.equal(entries.at(-1).problem, undefined);
  faults.forEach((fault, i) => {
    const read = entries[i + 1];
    assert.ok(read.problem, `fault ${i} is a problem`);
    assert.equal(read.raw, fault, `fault ${i}: raw is the entry itself`);
    assert.equal(read.tree, null);
  });
  assert.equal(warnings.length, faults.length);
  assert.match(warnings[6], /^Calculation “Good” could not be read: .+\. It is kept as saved\.$/);
  assert.match(warnings[9], /“Calculation 11” could not be read/, 'a nameless one is numbered');
});

check('27 operands is a problem and 26 reads', () => {
  const ops = (n) => Array.from({ length: n }, (_, i) => series(0, `SAMPLE_BUS_${i}`));
  assert.equal(readSavedCalculations([entry('N', ops(26))]).entries[0].problem, undefined);
  const read = readSavedCalculations([entry('N', ops(27))]);
  assert.ok(read.entries[0].problem);
  assert.equal(read.entries[0].operandsRead, false, 'too many to read is not read');
});

check('an x past the operands is not a read problem', () => {
  const read = readSavedCalculations([entry('Far', [series(0, 'a'), series(0, 'b')], { x: 9 })]);
  assert.equal(read.entries[0].problem, undefined);
  assert.deepEqual(read.warnings, []);
});

check('an operand of an unknown kind restores as read and warns, naming both', () => {
  const raw = [entry('Odd', [series(0, 'SAMPLE_X', { kind: 'turbine' })], { x: 1 })];
  const { store, restored } = restoreOnto(raw, made2);
  assert.equal(store.list()[0].operands[0].series.kind, 'turbine');
  assert.equal(restored.warnings.length, 1);
  assert.match(restored.warnings[0], /“Odd”.*“turbine”/);
});

// ----------------------------------------------------------------- restore

check('restore: Case by index to the made id, Calculation by index to a fresh id', () => {
  const raw = [
    entry(
      'First',
      [series(1, 'SAMPLE_BUS_1'), series(-1, 'SAMPLE_BUS_2')],
      plus({ x: 1 }, { x: 2 }),
    ),
    entry('Second', [{ calculation: 0 }, series(0, 'SAMPLE_BUS_3')]),
  ];
  const { store, restored } = restoreOnto(raw, made2);
  const [first, second] = store.list();
  assert.deepEqual(ids(store.list()), ['calc-1', 'calc-2']);
  assert.equal(first.operands[0].series.caseId, 'case-8');
  assert.equal(first.operands[0].series.caseName, 'SAMPLE_B');
  assert.equal(first.operands[1].series.caseId, '', 'a Case not in the bundle is broken');
  assert.equal(first.operands[1].series.caseName, 'SAMPLE_B', 'and keeps its name');
  assert.deepEqual(second.operands[0], { calculation: 'calc-1' });
  assert.equal(second.operands[1].series.caseId, 'case-7');
  assert.deepEqual(restored.restoredFrom, {
    caseIds: ['case-7', 'case-8'],
    calcIds: ['calc-1', 'calc-2'],
  });
});

// ------------------------------------------------------- untrusted input

/** Pins naming calculations 0 and 2 and a Case pin: what must still land. */
function landing(calcs) {
  const saved = [
    {
      case: 0,
      ref: {
        kind: 'bus',
        slotKey: 'bus LMP',
        entity: 'B1',
        variable: 'LMP',
        unit: '$',
        axisIndex: 0,
      },
      color: '#000001',
    },
    { calculation: 0, color: '#000002' },
    { calculation: 2, perUnit: true, color: '#000003' },
  ];
  return restorePins(saved, made2, (i, pu) => calcs[i] && calculationRef(calcs[i], i, pu));
}

check('hostile entries restore with warnings; the others and the pins still land', () => {
  let deep = { x: 1 };
  for (let i = 0; i < 10_000; i++) deep = { op: 'neg', a: deep };
  const wide = { fn: 'max', args: Array.from({ length: 100_000 }, () => ({ n: 1 })) };
  const hostile = {
    'ten thousand deep': deep,
    'a hundred thousand nodes': wide,
    'op constructor': { op: 'constructor', a: { x: 1 }, b: { x: 1 } },
    'fn toString': { fn: 'toString', args: [{ x: 1 }, { x: 1 }] },
  };
  for (const [what, tree] of Object.entries(hostile)) {
    const raw = [
      entry('Fine', [series(0, 'SAMPLE_BUS_1')], { x: 1 }),
      entry(what, [series(0, 'SAMPLE_BUS_1')], tree),
      entry('Also fine', [series(0, 'SAMPLE_BUS_2')], { x: 1 }),
    ];
    const { store, read, restored } = restoreOnto(raw, made2);
    assert.equal(store.list().length, 3, what);
    assert.ok(store.list()[1].problem, what);
    assert.equal(store.list()[0].problem, undefined, what);
    assert.equal(store.list()[2].problem, undefined, what);
    assert.equal(read.warnings.length, 1, what);
    assert.equal(landing(restored.calcs).length, 3, `${what}: pins land`);
    const out = saveCalculations(store.list(), ids(made2), restored.restoredFrom);
    if (what === 'ten thousand deep') {
      assert.deepEqual(out.entries[1], { name: what, unreadable: 'it nests too deep to keep' });
    } else {
      assert.equal(out.entries[1].formula, raw[1].formula, `${what}: its formula is kept as saved`);
    }
  }
  const twentySeven = [
    entry(
      'Wide',
      Array.from({ length: 27 }, (_, i) => series(0, `E${i}`)),
    ),
  ];
  assert.ok(restoreOnto(twentySeven, made2).store.list()[0].problem);
  const asString = restoreOnto('x', made2);
  assert.equal(asString.read.warnings.length, 1);
  assert.deepEqual(asString.store.list(), []);
  const pins = landing(asString.restored.calcs);
  assert.equal(pins.length, 1, 'with no Calculations only the Case pin lands');
});

check('a Case pin claiming to be a Calculation is skipped, beside a real pin', () => {
  const { restored } = restoreOnto([entry('One', [series(0, 'SAMPLE_BUS_1')], { x: 1 })], made2);
  const crafted = {
    case: 0,
    ref: {
      kind: 'calculation',
      slotKey: 'calculation calc-1',
      entity: 'calc-1',
      variable: 'x',
      unit: 'x',
      axisIndex: 0,
    },
    color: '#ff0000',
  };
  const real = { calculation: 0, color: '#00ff00' };
  const back = restorePins(
    [crafted, real],
    made2,
    (i, pu) => restored.calcs[i] && calculationRef(restored.calcs[i], i, pu),
  );
  assert.equal(back.length, 1, 'one pin, not two');
  assert.equal(back[0].color, '#00ff00');
  for (const odd of [
    null,
    3,
    { calculation: 'length' },
    { calculation: 1.5 },
    { calculation: -1, color: 'x' },
  ]) {
    assert.deepEqual(
      restorePins([odd], made2, () => undefined),
      [],
    );
  }
});

// ------------------------------------------------- depth, count and empty

const nest = (depth, leaf) => {
  let out = leaf;
  for (let i = 0; i < depth; i++) out = [out];
  return out;
};

check('an entry too deep to keep restores as a placeholder; the save stringifies', () => {
  assert.equal(CALC_RAW_MAX_DEPTH, 256);
  let deepTree = { x: 1 };
  for (let i = 0; i < 5000; i++) deepTree = { op: 'neg', a: deepTree };
  const deepFormula = entry('Deep formula', [series(0, 'SAMPLE_BUS_1')], deepTree);
  const deepExtra = {
    ...entry('Deep extra', [series(0, 'SAMPLE_BUS_1')], { x: 1 }),
    note: nest(5000, 'x'),
  };
  const manifest = [deepFormula, deepExtra, entry('After', [series(0, 'SAMPLE_BUS_2')], { x: 1 })];
  const { store, read, restored } = restoreOnto(manifest, made2);
  assert.equal(store.list().length, 3);
  assert.equal(read.warnings.length, 2);
  assert.equal(
    read.warnings[0],
    'Calculation “Deep formula” could not be read: it nests too deep to keep. It will not be kept when you save.',
  );
  const out = saveCalculations(store.list(), ids(made2), restored.restoredFrom);
  assert.deepEqual(out.entries[0], {
    name: 'Deep formula',
    unreadable: 'it nests too deep to keep',
  });
  assert.deepEqual(out.entries[1], { name: 'Deep extra', unreadable: 'it nests too deep to keep' });
  assert.doesNotThrow(() => JSON.stringify(out.entries));
  assert.deepEqual(out.warnings, [], 'a placeholder is not a kept-as-saved entry');
  const gone = saveCalculations(store.list(), ['case-8'], restored.restoredFrom);
  assert.deepEqual(gone.warnings, [], 'even after a removal');
  const pins = restorePins(
    [{ calculation: 2, color: '#123456' }],
    made2,
    (i, pu) => restored.calcs[i] && calculationRef(restored.calcs[i], i, pu),
  );
  assert.equal(pins.length, 1, 'a later pin lands');
  assert.equal(pins[0].ref.slotKey, 'calculation calc-3');
  const nameless = readSavedCalculations([{ operands: nest(5000, 1) }]);
  assert.equal(nameless.entries[0].name, 'Calculation 1');
});

check('an entry at depth 200 is still kept verbatim', () => {
  const raw = { ...mystery('?'), note: nest(200, 'x') };
  const { store, read, restored } = restoreOnto([raw], made2);
  assert.ok(!read.warnings[0].includes('will not be kept'));
  const out = saveCalculations(store.list(), ids(made2), restored.restoredFrom);
  assert.equal(out.entries[0], raw);
});

check('40,000 unreadable entries save fast with one warning', () => {
  const raw = Array.from({ length: 40_000 }, () => ({ name: 'x', operands: '?' }));
  const { store, read, restored } = restoreOnto(raw, made2);
  assert.equal(read.warnings.length, CALC_MAX_COUNT + 1, 'the cap collapses to one line');
  assert.match(read.warnings.at(-1), /^39500 Calculations past the first 500 /);
  const began = performance.now();
  const out = saveCalculations(store.list(), ['case-8'], restored.restoredFrom);
  assert.ok(performance.now() - began < 1000, 'linear in the entries');
  assert.equal(out.warnings.length, 1);
  assert.match(
    out.warnings[0],
    /^40000 Calculations are kept as saved, but a Case or Calculation was removed since they were restored, so their series may now name others\.$/,
  );
});

check('a non-record entry makes no kept-as-saved warning', () => {
  const { store, restored } = restoreOnto([5, mystery('?')], made2);
  const out = saveCalculations(store.list(), ['case-8'], restored.restoredFrom);
  assert.equal(out.warnings.length, 1);
  assert.match(out.warnings[0], /^Calculation “Mystery”/);
});

check('an unknown kind is named once per Calculation and kind', () => {
  const odd = (n) => series(0, `E${n}`, { kind: 'turbine' });
  const { restored } = restoreOnto([entry('Odd', [odd(1), odd(2), odd(3)], { x: 1 })], made2);
  assert.equal(restored.warnings.length, 1);
});

check('a bundle with no calculations empties a store that held some', () => {
  for (const empty of [[], undefined]) {
    const { store } = restoreOnto([entry('Old', [series(0, 'a')], { x: 1 })], made2);
    assert.equal(store.list().length, 1);
    const read = readSavedCalculations(empty);
    const restored = restoreCalculations(read.entries, made2, store, KINDS);
    assert.deepEqual(store.list(), []);
    assert.deepEqual(restored.restoredFrom.calcIds, []);
    assert.deepEqual(restored.restoredFrom.caseIds, ['case-7', 'case-8']);
  }
});

// ------------------------------------------------------------- the 501 cap

check('the 501st entry restores unreadable, is never evaluated, and its pin lands', () => {
  const raw = Array.from({ length: CALC_MAX_COUNT + 1 }, (_, i) =>
    entry(`C${i}`, [series(0, i === CALC_MAX_COUNT ? 'OVER_THE_CAP' : `E${i}`)], { x: 1 }),
  );
  const { store, read, restored } = restoreOnto(raw, made2);
  assert.equal(store.list().length, CALC_MAX_COUNT + 1);
  assert.equal(read.entries[CALC_MAX_COUNT].problem, 'more than 500 Calculations in one bundle');
  assert.equal(read.entries[CALC_MAX_COUNT - 1].problem, undefined);
  assert.equal(read.warnings.length, 1);
  let resolved = [];
  const engine = createCalculationEngine({
    store,
    resolveOperand(op) {
      resolved.push(op.entity);
      return {
        values: new Float32Array(YEAR_SLOT_HOURS).fill(1),
        span: { firstYear: 2036, numYears: 1 },
        unit: '$/MWh',
        warnings: [],
      };
    },
    operandKey: (op) => String(op.entity),
    hasCase: () => true,
    caseNamed: () => true,
    caseLabel: (id) => id,
  });
  for (const calc of store.list()) engine.result(calc.id);
  assert.equal(resolved.length, CALC_MAX_COUNT, 'every readable entry resolved once');
  assert.ok(!resolved.includes('OVER_THE_CAP'), 'the 501st never reached a resolve');
  const last = engine.result(`calc-${CALC_MAX_COUNT + 1}`);
  assert.equal(last.ok, false);
  assert.match(last.refusal, /could not be read/);
  const pins = restorePins(
    [{ calculation: CALC_MAX_COUNT, color: '#abcdef' }],
    made2,
    (i, pu) => restored.calcs[i] && calculationRef(restored.calcs[i], i, pu),
  );
  assert.equal(pins.length, 1);
  assert.equal(pins[0].ref.slotKey, `calculation calc-${CALC_MAX_COUNT + 1}`);
  const out = saveCalculations(store.list(), ids(made2), restored.restoredFrom);
  assert.equal(out.entries[CALC_MAX_COUNT], raw[CALC_MAX_COUNT], 'and it is written back as saved');
});

// ----------------------------------------------------------- the engine

function engineOver(store, plane) {
  return createCalculationEngine({
    store,
    resolveOperand: () => ({
      values: plane,
      span: { firstYear: 2036, numYears: 1 },
      unit: '$/MWh',
      warnings: [],
    }),
    operandKey: () => 'k',
    hasCase: () => true,
    caseNamed: () => true,
    caseLabel: (id) => id,
  });
}

check('an entry naming x9 over two operands restores and is refused, never thrown', () => {
  const raw = [entry('Far', [series(0, 'a'), series(0, 'b')], plus({ x: 1 }, { x: 9 }))];
  const { store } = restoreOnto(raw, made2);
  const engine = engineOver(store, new Float32Array(YEAR_SLOT_HOURS).fill(1));
  const result = engine.result('calc-1');
  assert.equal(result.ok, false);
  assert.match(result.refusal, /x9 is not one of its series\./);
});

check('two restores in a row mint calc-1 again, and the second never reads the first plane', () => {
  const plane = new Float32Array(YEAR_SLOT_HOURS).fill(2);
  const store = createCalculationStore();
  const engine = engineOver(store, plane);
  const times = (k) => ({ op: '*', a: { x: 1 }, b: { n: k } });
  const draw = (k) => {
    for (const calc of store.list()) engine.forget(calc.id);
    restoreOnto([entry('Twice', [series(0, 'a')], times(k))], made2, store);
    return engine.result('calc-1');
  };
  const first = draw(3);
  const second = draw(5);
  assert.equal(first.plane[0], 6);
  assert.equal(second.plane[0], 10, 'the second restore computed its own plane');
  assert.notEqual(second.plane, first.plane);
  assert.deepEqual(ids(store.list()), ['calc-1']);
});

check('the root forgets every Calculation before it restores, and restores before the pins', () => {
  const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
  const view = main.slice(main.indexOf('function restoreView('));
  const forget = view.indexOf('calcEngine.forget(');
  const restore = view.indexOf('restoreCalculations(');
  const pins = view.indexOf('restorePins(');
  assert.ok(
    forget > 0 && restore > forget && pins > restore,
    'forget < restoreCalculations < restorePins',
  );
  assert.match(view, /calcRestoredFrom = /);
  assert.match(view, /return restored\.warnings/);
});

// ------------------------------------------------------------ older builds

/** The older build's `restorePins`, typed in from 2923e2e:src/ui/browse-model.ts
 * (:1275-1287), so a new manifest is read by independent code. */
function restorePinsOlderBuild(saved, cases) {
  const out = [];
  for (const pin of saved) {
    const owner = cases[pin.case];
    if (!owner) continue;
    const ref = { ...pin.ref, caseId: owner.id };
    out.push({ ref: withRowId(ref), color: pin.color });
  }
  return out;
}

check('an older build reads a new manifest: Case pins land in order, Calculation pins skip', () => {
  const { store } = restoreOnto([entry('One', [series(0, 'SAMPLE_BUS_1')], { x: 1 })], made2);
  const casePin = (entity, caseIndex, colour) => ({
    ref: {
      kind: 'bus',
      caseId: made2[caseIndex].id,
      slotKey: 'bus LMP',
      entity,
      variable: 'LMP ($/MWh)',
      unit: '$/MWh',
      axisIndex: 0,
    },
    color: colour,
  });
  const live = [
    casePin('B1', 0, '#000001'),
    { ref: calculationRef(store.list()[0], 0, false), color: '#000002' },
    casePin('B2', 1, '#000003'),
    { ref: calculationRef(store.list()[0], 0, true), color: '#000004' },
  ].map((one) => ({ ...one, ref: one.ref.id ? one.ref : withRowId(one.ref) }));
  const wire = JSON.parse(JSON.stringify(savePins(live, ids(made2), ids(store.list()))));
  assert.deepEqual(
    wire.map((pin) => pin.color),
    ['#000001', '#000002', '#000003', '#000004'],
    'order kept',
  );
  assert.deepEqual(wire[3], { calculation: 0, perUnit: true, color: '#000004' });
  const older = restorePinsOlderBuild(wire, made2);
  assert.deepEqual(
    older.map((pin) => [pin.ref.entity, pin.ref.caseId, pin.color]),
    [
      ['B1', 'case-7', '#000001'],
      ['B2', 'case-8', '#000003'],
    ],
  );
});

check('every registered kind is a kind the restore recognises', () => {
  assert.deepEqual([...TABLE_KINDS].sort(), [...KINDS].sort());
});

console.log(`\n${passed} checks passed.`);
