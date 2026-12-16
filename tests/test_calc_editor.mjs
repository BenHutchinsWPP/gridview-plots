// tests/test_calc_editor.mjs — the Calculation editor's model: the operand
// catalog, the picker and the series list.
//
//   * The year rule: with x1 picked, a Case or Calculation of another year
//     count is refused where it is chosen, whichever x is selected.
//   * The Calculations table leaves out the one edited and every Calculation
//     that uses it, and refuses one that would make a chain of 33.
//   * A pick equal to a listed operand cannot be added; removing an x
//     renumbers the formula or is refused when named.
//   * The check: its status counts, "Check my math" lists every hour but
//     Feb 29 whatever the filters keep, and each Help example reads.
//   * Over real tables of the four kinds, a group operand has the row id its
//     groups tab builds, offers only what the kind sums, and never carries
//     `members`, however the picked row was built.
//
// Run:  node tests/test_calc_editor.mjs

import assert from 'node:assert/strict';
import './test_loader.mjs';
import { AREAS, groupingsCsv } from './test_fixtures.mjs';

const {
  newDraft,
  draftOf,
  draftChanged,
  pickerView,
  addOperand: addWithUnits,
  removeOperand,
  seriesRows,
  draftDef,
  saveWaits,
  checkView,
  checkHours,
  checkRow,
  workedAt,
  VARIABLE_NOT_NEEDED,
} = await import('../src/calc/ui/editor-model.ts');
const { createCalculationStore, operandRef } = await import('../src/calc/model.ts');
const { parseFormula } = await import('../src/calc/expr.ts');
const { CALC_TAB_ID } = await import('../src/calc/ids.ts');
const { createCalculationEngine, NO_FILTERS } = await import('../src/calc/engine.ts');
const { YEAR_SLOT_HOURS: H, FEB_29_HOUR, buildCalendar } = await import('../src/model/calendar.ts');

/** The model asks for the root's unit list; most checks have none to give. */
const addOperand = (draft, operand, units = []) => addWithUnits(draft, operand, units);
const checks = [];
const ok = (name, fn) => checks.push([name, fn]);

// ------------------------------------------------------------ fake catalog

const series = (extra = {}) => ({
  caseId: 'case-1',
  caseName: 'SAMPLE_2036',
  kind: 'generator',
  slotKey: 'generator Max Cap (MW)',
  variable: 'Max Cap (MW)',
  unit: 'MW',
  entity: 'G1',
  ...extra,
});
const spanOf2036 = { firstYear: 2036, numYears: 1 };
const spanOf3 = { firstYear: 2035, numYears: 3 };
/** Two Cases (one year, three years) and one table with one group. */
const fakeCatalog = {
  cases: () => [
    { id: 'case-1', name: 'SAMPLE_2036', label: 'SAMPLE_2036', span: spanOf2036 },
    { id: 'case-3', name: 'SAMPLE_3Y', label: 'SAMPLE_3Y', span: spanOf3 },
  ],
  tables: (caseId) => [{ id: 'generator-groups', label: 'Generator Groups' }],
  objects: () => [{ key: 'Hydro', label: 'Hydro', group: true, detail: '3 members' }],
  tableLabel: (kind, group) => `${kind[0].toUpperCase()}${kind.slice(1)}${group ? ' Groups' : ''}`,
  variables: (caseId) => [
    {
      variable: 'Max Cap (MW)',
      unit: 'MW',
      operand: series({
        caseId,
        entity: 'Hydro',
        groupBy: 'Injection Group',
        groupValue: 'Hydro',
      }),
    },
  ],
};
const spanOfOperand = (operand) =>
  'calculation' in operand
    ? { firstYear: 2036, numYears: 1 }
    : operand.series.caseId === 'case-3'
      ? spanOf3
      : spanOf2036;

const calcDef = (name, operands, extra = {}) => ({
  name,
  unit: 'MW',
  temporal: 'MEAN',
  operands,
  formula: parseFormula('x1', 26).tree,
  ...extra,
});
const x1Draft = () => addOperand(newDraft(), { series: series() });

ok('with x1 picked, a Case of another year count is refused and cannot be added', () => {
  const store = createCalculationStore();
  const view = pickerView(
    x1Draft(),
    { caseId: 'case-3' },
    undefined,
    fakeCatalog,
    store,
    spanOfOperand,
  );
  const refused = view.cases.find((entry) => entry.id === 'case-3');
  assert.equal(refused.refusal, 'x1 spans 1 year; this spans 3.');
  assert.equal(view.cases.find((entry) => entry.id === 'case-1').refusal, undefined);
  assert.deepEqual(
    view.cases.map((entry) => entry.detail),
    ['2036', '2035–2037'],
  );

  const picked = pickerView(
    x1Draft(),
    { caseId: 'case-3', tableId: 'generator-groups', objectKey: 'Hydro' },
    'Max Cap (MW)',
    fakeCatalog,
    store,
    spanOfOperand,
  );
  assert.equal(picked.add.label, 'Add as x2');
  assert.equal(picked.add.refusal, 'x1 spans 1 year; this spans 3.');
  assert.ok(
    picked.objects.every((entry) => entry.refusal !== undefined),
    'its objects too',
  );
});

ok('x1 selected keeps the year rule, and with no x1 nothing is refused on years', () => {
  const store = createCalculationStore();
  const view = pickerView(
    { ...x1Draft(), selected: 1 },
    { caseId: 'case-3' },
    undefined,
    fakeCatalog,
    store,
    spanOfOperand,
  );
  assert.equal(
    view.cases.find((entry) => entry.id === 'case-3').refusal,
    'x1 spans 1 year; this spans 3.',
    'a selection only shows where x1 came from; it replaces nothing',
  );
  const empty = pickerView(newDraft(), {}, undefined, fakeCatalog, store, spanOfOperand);
  assert.ok(empty.cases.every((entry) => entry.refusal === undefined));
  assert.equal(empty.tableNote, 'Pick a Case to see its tables.');
});

ok("the tables are the Case's, then Calculations", () => {
  const store = createCalculationStore();
  const view = pickerView(
    newDraft(),
    { caseId: 'case-1' },
    undefined,
    fakeCatalog,
    store,
    spanOfOperand,
  );
  assert.deepEqual(view.tables, [
    { id: 'generator-groups', label: 'Generator Groups' },
    { id: CALC_TAB_ID, label: 'Calculations' },
  ]);
});

// ---------------------------------------------------------- Calculations

ok('the Calculations table leaves out the one edited and every Calculation above it', () => {
  const store = createCalculationStore();
  const a = store.add(calcDef('A', [{ series: series() }]));
  const b = store.add(calcDef('B', [{ calculation: a.id }]));
  store.add(calcDef('C', [{ calculation: b.id }]));
  const d = store.add(calcDef('D', [{ series: series() }], { unit: '' }));
  const draft = { ...draftOf(a), selected: null };
  const view = pickerView(
    draft,
    { tableId: CALC_TAB_ID },
    undefined,
    fakeCatalog,
    store,
    spanOfOperand,
  );
  assert.deepEqual(
    view.objects.map((entry) => entry.label),
    ['D'],
  );
  assert.equal(view.objects[0].key, d.id);
  assert.equal(view.objects[0].detail, 'ratio · 2036', 'unit and years');
  assert.equal(view.variableNote, VARIABLE_NOT_NEEDED);
  assert.equal(view.caseNote, '2 Cases · not used');
  assert.deepEqual(view.variables, []);
  // A new Calculation may use any of them.
  const fresh = pickerView(
    newDraft(),
    { tableId: CALC_TAB_ID },
    undefined,
    fakeCatalog,
    store,
    spanOfOperand,
  );
  assert.deepEqual(
    fresh.objects.map((entry) => entry.label),
    ['A', 'B', 'C', 'D'],
  );
});

ok('a Calculation that would make a chain of 33 is listed with its refusal', () => {
  const store = createCalculationStore();
  let prior = store.add(calcDef('L1', [{ series: series() }]));
  for (let i = 2; i <= 32; i++) prior = store.add(calcDef(`L${i}`, [{ calculation: prior.id }]));
  const view = pickerView(
    newDraft(),
    { tableId: CALC_TAB_ID, objectKey: prior.id },
    undefined,
    fakeCatalog,
    store,
    spanOfOperand,
  );
  const top = view.objects.find((entry) => entry.label === 'L32');
  const below = view.objects.find((entry) => entry.label === 'L31');
  assert.match(top.refusal, /^x1 would make a chain of more than 32 Calculations\.$/);
  assert.equal(below.refusal, undefined);
  assert.match(view.add.refusal, /chain of more than 32/);
  assert.equal(view.picked.path, 'Calculations › L32');
  assert.deepEqual(view.picked.operand, { calculation: prior.id });
});

ok('a Calculation of another year count is refused like a Case', () => {
  const store = createCalculationStore();
  const a = store.add(calcDef('A', [{ series: series() }]));
  const spans = (operand) => ('calculation' in operand ? spanOf3 : spanOf2036);
  const view = pickerView(
    x1Draft(),
    { tableId: CALC_TAB_ID, objectKey: a.id },
    undefined,
    fakeCatalog,
    store,
    spans,
  );
  assert.equal(view.objects[0].refusal, 'x1 spans 1 year; this spans 3.');
  assert.equal(view.add.refusal, 'x1 spans 1 year; this spans 3.');
});

// ---------------------------------------------------------------- add, remove

ok('a pick equal to a listed operand cannot be added: already x{k}', () => {
  const store = createCalculationStore();
  const group = fakeCatalog.variables('case-1')[0].operand;
  const draft = addOperand(addOperand(newDraft(), { series: series() }), { series: group });
  const same = pickerView(
    draft,
    { caseId: 'case-1', tableId: 'generator-groups', objectKey: 'Hydro' },
    'Max Cap (MW)',
    fakeCatalog,
    store,
    spanOfOperand,
  );
  assert.equal(same.add.refusal, 'already x2');
  assert.equal(same.add.label, 'Add as x3');
  assert.equal(same.picked.path, 'SAMPLE_2036 › Generator Groups › Hydro › Max Cap (MW)');
  assert.equal(Object.hasOwn(same, 'replace'), false, 'there is no Replace');
  const calc = store.add(calcDef('A', [{ series: series() }]));
  const twice = addOperand(draft, { calculation: calc.id });
  const again = pickerView(
    twice,
    { tableId: CALC_TAB_ID, objectKey: calc.id },
    undefined,
    fakeCatalog,
    store,
    spanOfOperand,
  );
  assert.equal(again.add.refusal, 'already x3');
});

ok('an added x leaves nothing selected, and a selection offers only Add', () => {
  const store = createCalculationStore();
  const three = ['G1', 'G2', 'G3'].reduce(
    (d, name) => addOperand(d, { series: series({ entity: name }) }),
    newDraft(),
  );
  assert.equal(three.selected, null);
  const view = pickerView(
    { ...three, selected: 2 },
    { caseId: 'case-1', tableId: 'generator-groups', objectKey: 'Hydro' },
    'Max Cap (MW)',
    fakeCatalog,
    store,
    spanOfOperand,
  );
  assert.equal(Object.hasOwn(view, 'replace'), false);
  assert.equal(view.add.label, 'Add as x4');
  assert.equal(view.add.refusal, undefined);
});

ok('remove is refused while the formula names the x', () => {
  const draft = { ...three(), formula: 'x1 + x3' };
  assert.deepEqual(removeOperand(draft, 3), {
    refused: 'x3 is in the formula. Take it out of the formula to remove it.',
  });
  assert.deepEqual(
    removeOperand({ ...draft, formula: 'x1 +' }, 1),
    {
      refused: 'x1 is in the formula. Take it out of the formula to remove it.',
    },
    'a formula that does not parse still names its x',
  );
});

function three() {
  return ['G1', 'G2', 'G3'].reduce(
    (d, name) => addOperand(d, { series: series({ entity: name }) }),
    newDraft(),
  );
}

ok('removing x2 from x1 + x3 rewrites the formula to x1 + x2, and says so', () => {
  const out = removeOperand({ ...three(), formula: 'x1 + x3', selected: 3 }, 2);
  assert.equal(out.draft.formula, 'x1 + x2');
  assert.equal(out.note, 'x3 is now x2.');
  assert.deepEqual(
    out.draft.operands.map((o) => o.series.entity),
    ['G1', 'G3'],
  );
  assert.equal(out.draft.selected, 2, 'the selection moves with its x');
  const four = addOperand(three(), { series: series({ entity: 'G4' }) });
  const two = removeOperand({ ...four, formula: 'x1 * x4 / x3' }, 2);
  assert.equal(two.note, 'x3 is now x2. x4 is now x3.');
  assert.equal(two.draft.formula, 'x1 * x3 / x2');
  const last = removeOperand({ ...three(), formula: 'x1' }, 3);
  assert.equal(last.note, undefined, 'nothing moved, nothing said');
  assert.equal(last.draft.selected, null, 'the removed x was selected');
});

ok('a formula that does not parse is renumbered token by token', () => {
  const out = removeOperand({ ...three(), formula: 'x1 +  X3 *' }, 2);
  assert.equal(out.draft.formula, 'x1 +  X2 *', 'spacing and case kept');
  assert.equal(out.note, 'x3 is now x2.');
  const next = removeOperand({ ...three(), formula: 'x1 + x4' }, 2);
  assert.equal(next.draft.formula, 'x1 + x3', 'the x being picked moves too');
});

// ------------------------------------------------------------ seriesRows

ok('seriesRows names a group, a Calculation, a gone Calculation and a year mismatch', () => {
  const store = createCalculationStore();
  const calc = store.add(calcDef('Spread', [{ series: series() }], { unit: '' }));
  const group = fakeCatalog.variables('case-1')[0].operand;
  const draft = [
    { series: series({ entity: 'G1', label: 'Gen One' }) },
    { series: group },
    { calculation: calc.id },
    { calculation: 'calc-99' },
    { series: series({ caseId: 'case-3', entity: 'G2' }) },
  ].reduce((d, o) => addOperand(d, o), newDraft());
  const rows = seriesRows(
    draft,
    store,
    (id) => `Label ${id}`,
    spanOfOperand,
    fakeCatalog.tableLabel,
  );
  assert.deepEqual(rows[0], {
    x: 1,
    where: 'Label case-1 · Generator',
    subject: 'Gen One',
    group: false,
    variable: 'Max Cap (MW)',
    years: '2036',
  });
  assert.deepEqual(rows[1], {
    x: 2,
    where: 'Label case-1 · Generator Groups',
    subject: 'Hydro',
    group: true,
    variable: 'Max Cap (MW)',
    years: '2036',
  });
  assert.deepEqual(rows[2], {
    x: 3,
    where: 'Calculation',
    subject: 'Spread',
    group: false,
    variable: 'ratio',
    years: '2036',
  });
  assert.equal(rows[3].subject, 'calc-99');
  assert.equal(rows[3].note, 'This Calculation is gone.');
  assert.equal(rows[4].note, 'spans 3 years; x1 spans 1.');
  assert.equal(rows[4].years, '2035–2037');
});

ok('draftChanged sees a draft edit, ignores selection, and an edit undone by hand is none', () => {
  const store = createCalculationStore();
  const calc = store.add(calcDef('A', [{ series: series() }, { series: series() }]));
  const opened = draftOf(calc);
  assert.equal(draftChanged(opened, draftOf(calc)), false);
  assert.equal(draftChanged(opened, { ...opened, selected: 2 }), false);
  assert.equal(draftChanged(opened, { ...opened, id: 'other' }), false);
  assert.equal(draftChanged(opened, { ...opened, name: 'B' }), true);
  assert.equal(draftChanged(opened, { ...opened, unit: 'MWh' }), true);
  assert.equal(draftChanged(opened, { ...opened, custom: true }), true);
  assert.equal(draftChanged(opened, { ...opened, temporal: 'SUM' }), true);
  assert.equal(draftChanged(opened, { ...opened, formula: 'x1+x2' }), true);
  assert.equal(draftChanged(opened, removeOperand(opened, 2)), true);
  const other = { series: { ...series(), variable: 'SAMPLE_OTHER' } };
  assert.equal(draftChanged(opened, { ...opened, operands: [opened.operands[0], other] }), true);
  const typed = { ...opened, name: 'AB' };
  assert.equal(draftChanged(opened, { ...typed, name: opened.name }), false);
  const rebuilt = { ...opened, operands: opened.operands.map((o) => structuredClone(o)) };
  assert.equal(draftChanged(opened, rebuilt), false);
});

ok('draftOf reads a stored Calculation and never carries members into a draft', () => {
  const store = createCalculationStore();
  const withMembers = {
    ...series({ groupBy: 'Injection Group', groupValue: 'Hydro' }),
    members: ['G1'],
  };
  const calc = store.add(calcDef('A', [{ series: withMembers }]));
  const draft = draftOf(calc);
  assert.equal(draft.id, calc.id);
  assert.equal(draft.formula, 'x1');
  assert.equal(draft.unit, 'MW');
  assert.equal(draft.temporal, 'MEAN');
  assert.equal(Object.hasOwn(draft.operands[0].series, 'members'), false);
  assert.deepEqual(newDraft().operands, []);
  assert.equal(newDraft().unit, null);
});

// ------------------------------------------------- the real catalog, four kinds

const { CaseStore } = await import('../src/model/case-model.ts');
const { createCaseViews } = await import('../src/app/case-views.ts');
const { createBrowseWiring } = await import('../src/app/browse-wiring.ts');
const { setAxis, setGroupings } = await import('../src/tables/area/groupings.ts');
const { setGeneratorMembership, GENERATOR_GROUP_BY } =
  await import('../src/tables/generator/groups.ts');
const { setBusMembership, BUS_GROUP_BY } = await import('../src/tables/bus/groups.ts');
const { setInterfaceMembership, INTERFACE_GROUP_BY } =
  await import('../src/tables/interface/groups.ts');
const { buildAreaTab } = await import('../src/tables/area/ui/browse.ts');
const { buildGeneratorTab } = await import('../src/tables/generator/ui/browse.ts');
const { buildBusTab } = await import('../src/tables/bus/ui/browse.ts');
const { buildInterfaceTab } = await import('../src/tables/interface/ui/browse.ts');

const AREA_NAMES = AREAS.slice(0, 4);
const GENS = ['SAMPLE_G1', 'SAMPLE_G2', 'SAMPLE_G3'];
const BUSES = [90001, 90002, 90003];
const IFACES = ['SAMPLE_IF1', 'SAMPLE_IF2'];
const base = (count, extra = {}) => ({
  cube: new Float32Array(count * H).fill(1),
  tou: new Uint8Array(H),
  firstYear: 2036,
  numYears: 1,
  ...extra,
});

setAxis(AREAS);
setGroupings(groupingsCsv());
setGeneratorMembership(new Map([['Hydro', ['SAMPLE_G1', 'SAMPLE_G2']]]));
setBusMembership(new Map([['North', [90001, 90002]]]));
setInterfaceMembership(
  new Map([
    [
      'Corridor',
      [
        { name: 'SAMPLE_IF1', direction: 'forward' },
        { name: 'SAMPLE_IF2', direction: 'reversed' },
      ],
    ],
  ]),
);

const store = new CaseStore();
const made = store.createCase('SAMPLE_2036');
const areaData = {
  ...base(AREA_NAMES.length * 4),
  areas: AREA_NAMES,
  metrics: [
    'Load (MWh)',
    'Simple Average LMP($/MWh)',
    'LMP - Energy ($/MWh)',
    'Avg LMP Weighted by Gen ($/MWh)',
  ],
  presence: new Uint8Array(AREA_NAMES.length * 4).fill(1),
  sourceColumns: [],
};
// The last area carries nothing: it is not an object to pick.
areaData.presence.fill(0, 12);
const generator = (quantity) => ({
  ...base(GENS.length),
  generators: GENS,
  presence: Uint8Array.from([1, 1, 0]),
  sourceColumns: [],
  quantity,
});
const bus = (quantity) => ({
  ...base(BUSES.length),
  buses: Int32Array.from(BUSES),
  names: ['Alder', '', 'Cedar'],
  presence: new Uint8Array(3).fill(1),
  sourceColumns: [],
  quantity,
});
const iface = {
  ...base(IFACES.length),
  interfaces: IFACES,
  presence: new Uint8Array(2).fill(1),
  sourceColumns: [],
  quantity: 'Power Flow (MW)',
  unit: 'MW',
};
store.attachTable(made.id, { kind: 'area', variant: '' }, areaData);
store.attachTable(
  made.id,
  { kind: 'generator', variant: 'Generation (MWh)' },
  generator('Generation (MWh)'),
);
store.attachTable(made.id, { kind: 'generator', variant: 'LMP ($/MWh)' }, generator('LMP ($/MWh)'));
store.attachTable(made.id, { kind: 'bus', variant: 'Load (MW)' }, bus('Load (MW)'));
store.attachTable(made.id, { kind: 'interface', variant: 'Power Flow (MW)' }, iface);

const views = createCaseViews(store);
const catalog = createBrowseWiring({ views, calculations: () => [] }).operandCatalog();
const mask = new Uint8Array(H).fill(1);
const at = (row) => ({
  caseId: row.caseId,
  caseName: made.name,
  caseLabel: made.name,
  slotKey: row.slotKey,
  data: row.data,
  mask,
});
const ids = (tab) => new Set(tab.rows.map((row) => row.id));

/** The ids each kind's own tabs build, entity rows and group rows. */
function tabIds() {
  const area = views.areaRows().map(at);
  const generators = views.generatorRows().map(at);
  const buses = views.busRows().map(at);
  const ifaces = views.interfaceRows().map(at);
  const out = {
    area: new Set(),
    'area-groups': new Set(),
    generator: new Set(),
    'generator-groups': new Set(),
    bus: new Set(),
    'bus-groups': new Set(),
    interface: new Set(),
    'interface-groups': new Set(),
  };
  const add = (key, tab) => ids(tab).forEach((id) => out[key].add(id));
  for (const variable of areaData.metrics) {
    const input = { tables: area, variable, areas: null };
    add('area', buildAreaTab(input));
    add('area-groups', buildAreaTab({ ...input, isGroupTab: true, groupBy: 'Group' }));
  }
  for (const table of generators) {
    add('generator', buildGeneratorTab({ tables: [table], list: undefined, areas: null }));
    add(
      'generator-groups',
      buildGeneratorTab({ tables: [table], list: undefined, areas: null, isGroupTab: true }),
    );
  }
  for (const table of buses) {
    add('bus', buildBusTab({ tables: [table], list: undefined, areas: null }));
    add(
      'bus-groups',
      buildBusTab({ tables: [table], list: undefined, areas: null, isGroupTab: true }),
    );
  }
  for (const table of ifaces) {
    add('interface', buildInterfaceTab({ tables: [table], areas: null }));
    add('interface-groups', buildInterfaceTab({ tables: [table], areas: null, isGroupTab: true }));
  }
  return out;
}

ok('the Case offers a table per kind it holds, groups after entities', () => {
  assert.deepEqual(
    catalog.cases().map((entry) => [entry.name, entry.span.numYears]),
    [['SAMPLE_2036', 1]],
  );
  assert.deepEqual(
    catalog.tables(made.id).map((entry) => entry.id),
    [
      'area',
      'area-groups',
      'generator',
      'generator-groups',
      'bus',
      'bus-groups',
      'interface',
      'interface-groups',
    ],
  );
  assert.deepEqual(
    catalog
      .tables(made.id)
      .map((entry) => entry.label)
      .filter((label) => label.endsWith('Groups')),
    ['Area Groups', 'Generator Groups', 'Bus Groups', 'Interface Groups'],
  );
});

ok('objects: entities present in a table, groups by name with member counts', () => {
  assert.deepEqual(
    catalog.objects(made.id, 'area').map((entry) => entry.key),
    AREA_NAMES.slice(0, 3),
  );
  assert.deepEqual(
    catalog.objects(made.id, 'generator').map((entry) => entry.key),
    ['SAMPLE_G1', 'SAMPLE_G2'],
  );
  assert.deepEqual(
    catalog.objects(made.id, 'bus').map((entry) => [entry.key, entry.label]),
    [
      ['90001', 'Alder (90001)'],
      ['90002', 'bus 90002'],
      ['90003', 'Cedar (90003)'],
    ],
  );
  assert.deepEqual(catalog.objects(made.id, 'generator-groups'), [
    { key: 'Hydro', label: 'Hydro', group: true, detail: '2 members' },
  ]);
  assert.equal(catalog.objects(made.id, 'interface-groups')[0].detail, '2 members');
  assert.equal(catalog.objects(made.id, 'bus-groups')[0].detail, '2 members');
  assert.equal(catalog.objects(made.id, 'area-groups')[0].key, 'All areas');
  assert.deepEqual(catalog.objects(made.id, 'nonsense'), []);
});

ok('a group lists only what its kind sums; an entity lists everything it holds', () => {
  const names = (tab, key) => catalog.variables(made.id, tab, key).map((entry) => entry.variable);
  assert.deepEqual(names('generator', 'SAMPLE_G1'), ['Generation (MWh)', 'LMP ($/MWh)']);
  assert.deepEqual(names('generator-groups', 'Hydro'), ['Generation (MWh)'], 'LMP is intensive');
  assert.deepEqual(names('area', 'AREA01'), [
    'Load (MWh)',
    'Simple Average LMP($/MWh)',
    'LMP - Energy ($/MWh)',
    'Avg LMP Weighted by Gen ($/MWh)',
  ]);
  assert.deepEqual(
    names('area-groups', 'Zone 1'),
    ['Load (MWh)', 'LMP - Energy ($/MWh)'],
    'a plain mean has no group total; a weighted mean needs its weight in the same table',
  );
  assert.deepEqual(names('bus', '90001'), ['Load (MW)']);
  assert.deepEqual(names('bus-groups', 'North'), ['Load (MW)']);
  assert.deepEqual(names('interface-groups', 'Corridor'), ['Power Flow (MW)']);
  assert.deepEqual(names('generator', 'SAMPLE_G3'), [], 'an absent generator has no data');
  const operand = catalog.variables(made.id, 'generator-groups', 'Hydro')[0];
  assert.equal(operand.unit, 'MWh');
  assert.equal(operand.operand.slotKey, 'generator Generation (MWh)');
  assert.equal(operand.operand.caseName, 'SAMPLE_2036');
  assert.equal(operand.operand.groupBy, GENERATOR_GROUP_BY);
});

ok(
  'an operand resolves through operandRef to the row id its tab builds, for all four kinds',
  () => {
    const built = tabIds();
    let seen = 0;
    for (const table of catalog.tables(made.id)) {
      for (const object of catalog.objects(made.id, table.id)) {
        for (const variable of catalog.variables(made.id, table.id, object.key)) {
          const id = operandRef(variable.operand).id;
          assert.ok(
            built[table.id].has(id),
            `${table.id} ${object.key} ${variable.variable}: ${id} is not a row of its tab`,
          );
          seen++;
        }
      }
    }
    assert.ok(seen >= 20, `checked ${seen} operands`);
    for (const [tab, by] of [
      ['area-groups', 'Group'],
      ['generator-groups', GENERATOR_GROUP_BY],
      ['bus-groups', BUS_GROUP_BY],
      ['interface-groups', INTERFACE_GROUP_BY],
    ]) {
      const object = catalog.objects(made.id, tab)[0];
      const operand = catalog.variables(made.id, tab, object.key)[0].operand;
      assert.equal(operand.groupBy, by, `${tab} builds its rows with ${by}`);
      assert.equal(operand.groupValue, object.key);
    }
  },
);

ok('no operand the catalog builds, and none the model stores, carries members', () => {
  let seen = 0;
  for (const table of catalog.tables(made.id)) {
    for (const object of catalog.objects(made.id, table.id)) {
      for (const variable of catalog.variables(made.id, table.id, object.key)) {
        assert.equal(
          Object.hasOwn(variable.operand, 'members'),
          false,
          `${table.id} ${object.key}`,
        );
        seen++;
      }
    }
  }
  assert.ok(seen > 0);
  // A row picked from a filtered groups tab has them; storing it drops them.
  const filtered = {
    ...catalog.variables(made.id, 'generator-groups', 'Hydro')[0].operand,
    members: ['SAMPLE_G1'],
    filterContext: [],
    perUnit: true,
    id: 'x',
    axisIndex: -1,
  };
  const added = addOperand(newDraft(), { series: filtered });
  for (const draft of [added]) {
    assert.deepEqual(Object.keys(draft.operands[0].series).sort(), [
      'caseId',
      'caseName',
      'entity',
      'groupBy',
      'groupValue',
      'kind',
      'slotKey',
      'unit',
      'variable',
    ]);
  }
  // And through the picker, the picked operand is the catalog's own.
  const view = pickerView(
    newDraft(),
    { caseId: made.id, tableId: 'bus-groups', objectKey: 'North' },
    'Load (MW)',
    catalog,
    createCalculationStore(),
    () => undefined,
  );
  assert.equal(Object.hasOwn(view.picked.operand.series, 'members'), false);
  assert.equal(view.picked.path, 'SAMPLE_2036 › Bus Groups › North › Load (MW)');
});

ok('a bus entity operand keeps its number and its label', () => {
  const [operand] = catalog.variables(made.id, 'bus', '90001');
  assert.equal(operand.operand.entity, 90001);
  assert.equal(operand.operand.label, 'Alder (90001)');
  const [blank] = catalog.variables(made.id, 'bus', '90002');
  assert.equal(blank.operand.label, undefined);
});

// ----------------------------------------------------- the review's rules

ok('with x2 or x1 selected a 3-year Case is still refused', () => {
  const store = createCalculationStore();
  const two = addOperand(x1Draft(), { series: series({ entity: 'G2' }) });
  const selected = { ...two, selected: 2 };
  const view = pickerView(
    selected,
    { caseId: 'case-3', tableId: 'generator-groups', objectKey: 'Hydro' },
    'Max Cap (MW)',
    fakeCatalog,
    store,
    spanOfOperand,
  );
  assert.equal(
    view.cases.find((entry) => entry.id === 'case-3').refusal,
    'x1 spans 1 year; this spans 3.',
  );
  assert.equal(view.add.refusal, 'x1 spans 1 year; this spans 3.');
  const first = pickerView(
    { ...two, selected: 1 },
    { caseId: 'case-3', tableId: 'generator-groups', objectKey: 'Hydro' },
    'Max Cap (MW)',
    fakeCatalog,
    store,
    spanOfOperand,
  );
  assert.equal(first.add.refusal, 'x1 spans 1 year; this spans 3.');
});

ok('a Case with 26 series cannot take a 27th', () => {
  const store = createCalculationStore();
  let draft = newDraft();
  for (let i = 1; i <= 26; i++) draft = addOperand(draft, { series: series({ entity: `G${i}` }) });
  const view = pickerView(
    draft,
    { caseId: 'case-1', tableId: 'generator-groups', objectKey: 'Hydro' },
    'Max Cap (MW)',
    fakeCatalog,
    store,
    spanOfOperand,
  );
  assert.equal(view.add.label, 'Add as x27');
  assert.equal(view.add.refusal, 'a Calculation has at most 26 series.');
  const fewer = removeOperand(draft, 26).draft;
  assert.equal(
    pickerView(
      fewer,
      { caseId: 'case-1', tableId: 'generator-groups', objectKey: 'Hydro' },
      'Max Cap (MW)',
      fakeCatalog,
      store,
      spanOfOperand,
    ).add.refusal,
    undefined,
  );
});

ok('a Calculation of unknown span still shows the chain refusal Add gives', () => {
  const store = createCalculationStore();
  let prior = store.add(calcDef('L1', [{ series: series() }]));
  for (let i = 2; i <= 32; i++) prior = store.add(calcDef(`L${i}`, [{ calculation: prior.id }]));
  const view = pickerView(
    newDraft(),
    { tableId: CALC_TAB_ID, objectKey: prior.id },
    undefined,
    fakeCatalog,
    store,
    () => undefined,
  );
  assert.match(
    view.objects.find((entry) => entry.label === 'L32').refusal,
    /chain of more than 32/,
  );
  assert.match(view.add.refusal, /chain of more than 32/);
});

ok('removing an x that moves nothing leaves the formula text alone', () => {
  const out = removeOperand({ ...three(), formula: 'x1  ×  x2' }, 3);
  assert.equal(out.draft.formula, 'x1  ×  x2');
  assert.equal(out.note, undefined);
  const moved = removeOperand({ ...three(), formula: 'x1  ×  x3' }, 2);
  assert.equal(moved.draft.formula, 'x1 * x2', 'moving one re-prints');
});

ok("a removed Case's operand names the Case it saved", () => {
  const store = createCalculationStore();
  const draft = addOperand(addOperand(newDraft(), { series: series() }), {
    series: series({ caseId: 'gone', caseName: 'SAMPLE_2040', entity: 'G7' }),
  });
  const rows = seriesRows(
    draft,
    store,
    (id) => (id === 'case-1' ? 'SAMPLE_2036' : undefined),
    (op) => (op.series.caseId === 'gone' ? undefined : spanOf2036),
    fakeCatalog.tableLabel,
  );
  assert.equal(rows[0].where, 'SAMPLE_2036 · Generator');
  assert.equal(rows[1].where, 'SAMPLE_2040 (no longer loaded) · Generator');
  assert.equal(rows[1].note, 'Not loaded: pick it again.');
});

ok('an object with nothing to offer says why, through variableNote', () => {
  const store = createCalculationStore();
  const empty = {
    ...fakeCatalog,
    objects: () => [
      {
        key: 'Hydro',
        label: 'Hydro',
        group: true,
        refusal: 'No member of Hydro has data in this Case.',
      },
    ],
    variables: () => [],
  };
  const view = pickerView(
    newDraft(),
    { caseId: 'case-1', tableId: 'generator-groups', objectKey: 'Hydro' },
    undefined,
    empty,
    store,
    spanOfOperand,
  );
  assert.equal(view.variableNote, 'No member of Hydro has data in this Case.');
  const plain = pickerView(
    newDraft(),
    { caseId: 'case-1', tableId: 'generator-groups', objectKey: 'Hydro' },
    undefined,
    { ...empty, objects: () => [{ key: 'Hydro', label: 'Hydro', group: true }] },
    store,
    spanOfOperand,
  );
  assert.equal(
    plain.variableNote,
    'No variable of this table has data for it.',
    'never a silent empty list',
  );
});

ok(
  'a variable two tables of one Case hold is listed once with a refusal, and cannot be added',
  () => {
    const twin = new CaseStore();
    const c = twin.createCase('SAMPLE_TWIN');
    twin.attachTable(c.id, { kind: 'interface', variant: 'Base' }, structuredClone(iface));
    twin.attachTable(c.id, { kind: 'interface', variant: 'Sens' }, structuredClone(iface));
    const cat = createBrowseWiring({
      views: createCaseViews(twin),
      calculations: () => [],
    }).operandCatalog();
    const listed = cat.variables(c.id, 'interface', 'SAMPLE_IF1');
    assert.equal(listed.length, 1, 'once, not once per table');
    assert.equal(
      listed[0].refusal,
      'Power Flow (MW) is held by more than one Interface table in this Case, so it names no one series.',
    );
    const view = pickerView(
      newDraft(),
      { caseId: c.id, tableId: 'interface', objectKey: 'SAMPLE_IF1' },
      'Power Flow (MW)',
      cat,
      createCalculationStore(),
      () => undefined,
    );
    assert.equal(view.variables[0].refusal, listed[0].refusal);
    assert.equal(view.add.refusal, listed[0].refusal);
    assert.equal(view.add.label, 'Add as x1');
    // The same group lists it refused too.
    const grouped = cat.variables(c.id, 'interface-groups', 'Corridor');
    assert.equal(grouped.length, 1);
    assert.match(grouped[0].refusal, /more than one Interface table/);
    // One table of it is a plain offer.
    assert.equal(catalog.variables(made.id, 'interface', 'SAMPLE_IF1')[0].refusal, undefined);
  },
);

ok(
  'a group with no data in the Case, and a groups table whose quantities are all refused, say why',
  () => {
    // Bus LMP only: intensive, so no bus group can sum it.
    const only = new CaseStore();
    const c = only.createCase('SAMPLE_LMP');
    only.attachTable(c.id, { kind: 'bus', variant: 'LMP ($/MWh)' }, bus('LMP ($/MWh)'));
    const cat = createBrowseWiring({
      views: createCaseViews(only),
      calculations: () => [],
    }).operandCatalog();
    const [north] = cat.objects(c.id, 'bus-groups');
    assert.deepEqual(cat.variables(c.id, 'bus-groups', 'North'), []);
    assert.match(north.refusal, /\$\/MWh/, 'the kind says why it will not sum it');
    const view = pickerView(
      newDraft(),
      { caseId: c.id, tableId: 'bus-groups', objectKey: 'North' },
      undefined,
      cat,
      createCalculationStore(),
      () => undefined,
    );
    assert.equal(view.variableNote, north.refusal);
    // A group none of whose units the Case holds.
    setGeneratorMembership(
      new Map([
        ['Hydro', ['SAMPLE_G1', 'SAMPLE_G2']],
        ['Elsewhere', ['SAMPLE_X9']],
      ]),
    );
    try {
      const away = catalog
        .objects(made.id, 'generator-groups')
        .find((entry) => entry.key === 'Elsewhere');
      assert.equal(away.refusal, 'No member of Elsewhere has data in this Case.');
      assert.equal(
        catalog.objects(made.id, 'generator-groups').find((entry) => entry.key === 'Hydro').refusal,
        undefined,
      );
    } finally {
      setGeneratorMembership(new Map([['Hydro', ['SAMPLE_G1', 'SAMPLE_G2']]]));
    }
  },
);

ok('a catalog made before a load sees the table loaded after it', () => {
  const live = new CaseStore();
  const c = live.createCase('SAMPLE_LATE');
  const cat = createBrowseWiring({
    views: createCaseViews(live),
    calculations: () => [],
  }).operandCatalog();
  assert.deepEqual(cat.tables(c.id), []);
  live.attachTable(
    c.id,
    { kind: 'generator', variant: 'Generation (MWh)' },
    generator('Generation (MWh)'),
  );
  assert.deepEqual(
    cat.tables(c.id).map((entry) => entry.id),
    ['generator', 'generator-groups'],
  );
  assert.equal(cat.variables(c.id, 'generator-groups', 'Hydro')[0].variable, 'Generation (MWh)');
  assert.equal(cat.tableLabel('generator', true), 'Generator Groups');
});

// ------------------------------------------------------- Save waits, the check

const UNITS = [
  { unit: 'MW', label: 'MW', temporal: 'MEAN' },
  { unit: 'MWh', label: 'MWh', temporal: 'SUM' },
  { unit: '%', label: '%', temporal: 'MEAN' },
  { unit: '', label: 'ratio, no unit', temporal: 'MEAN' },
];
const waitsOf = (draft, store = createCalculationStore(), spanOf = () => spanOf2036) =>
  saveWaits(draft, parseFormula(draft.formula, draft.operands.length), store, spanOf);
const ready = () => ({
  ...newDraft(),
  name: 'Share',
  unit: '%',
  temporal: 'MEAN',
  operands: [{ series: series({ entity: 'A' }) }, { series: series({ entity: 'B' }) }],
  formula: 'x1 / x2 * 100',
});

ok('Save waits says each reason once, in order', () => {
  assert.deepEqual(waitsOf(ready()), []);
  assert.deepEqual(waitsOf({ ...ready(), name: ' ' }), ['name the Calculation.']);
  const store = createCalculationStore();
  store.add(calcDef('Share', [{ series: series() }]));
  assert.deepEqual(waitsOf(ready(), store), ["Share is already a Calculation's name."]);
  assert.deepEqual(waitsOf({ ...ready(), operands: [], formula: '' }), ['pick x1.']);
  assert.deepEqual(waitsOf({ ...ready(), formula: '' }), ['write a formula.']);
  assert.deepEqual(
    waitsOf({ ...ready(), formula: 'x1 / x3' }),
    ['pick x3.'],
    'the next x is a pick, not a refusal',
  );
  assert.deepEqual(waitsOf({ ...ready(), formula: 'x1 / (x2' }), ['the formula has 1 problem.']);
  assert.deepEqual(
    waitsOf({ ...ready(), formula: 'x1 / x9' }),
    ['the formula has 1 problem.'],
    "x past the next is the formula's problem",
  );
  const spans = (operand) => (operand.series.entity === 'B' ? spanOf3 : spanOf2036);
  assert.deepEqual(waitsOf(ready(), createCalculationStore(), spans), [
    'x2 spans 3 years; x1 spans 1 year.',
  ]);
  assert.deepEqual(waitsOf({ ...ready(), unit: null, temporal: null }), ['pick a unit.']);
  assert.deepEqual(waitsOf({ ...ready(), custom: true, temporal: null }), [
    'say whether a total over hours means anything.',
  ]);
  assert.deepEqual(waitsOf({ ...ready(), custom: true, temporal: null, unit: null, name: '' }), [
    'name the Calculation.',
    'pick a unit.',
    'say whether a total over hours means anything.',
  ]);
});

ok('picking x1 into a draft with no unit takes the series unit when the root lists it', () => {
  const mw = { series: series({ unit: 'MW' }) };
  const picked = addOperand(newDraft(), mw, UNITS);
  assert.equal(picked.unit, 'MW');
  assert.equal(picked.temporal, 'MEAN');
  assert.equal(addOperand(newDraft(), { series: series({ unit: 'MWh' }) }, UNITS).temporal, 'SUM');
  assert.equal(
    addOperand(newDraft(), { series: series({ unit: 'MVA' }) }, UNITS).unit,
    null,
    'not listed: left to the analyst',
  );
  assert.equal(addOperand(newDraft(), mw).unit, null, 'no list handed in, no guess');
  const chosen = { ...newDraft(), unit: '%', temporal: 'MEAN' };
  assert.equal(addOperand(chosen, mw, UNITS).unit, '%', 'a unit already chosen stays');
  assert.equal(
    addOperand(picked, { series: series({ unit: 'MWh', entity: 'G2' }) }, UNITS).unit,
    'MW',
    'only x1',
  );
  const unitless = addOperand(newDraft(), { series: series({ unit: 'MVA' }) }, UNITS);
  assert.equal(
    addOperand(unitless, { series: series({ unit: 'MWh', entity: 'G2' }) }, UNITS).unit,
    null,
    'a later x never sets the unit',
  );
});

ok("draftOf marks a unit outside the root's choices as Custom", () => {
  const store = createCalculationStore();
  const listed = store.add(calcDef('A', [{ series: series() }]));
  const custom = store.add(calcDef('B', [{ series: series() }], { unit: 'MVA' }));
  const ratio = store.add(calcDef('C', [{ series: series() }], { unit: '' }));
  assert.equal(draftOf(listed, UNITS).custom, false);
  assert.equal(draftOf(custom, UNITS).custom, true);
  assert.equal(draftOf(ratio, UNITS).custom, false, 'ratio is a choice');
  assert.equal(draftOf(custom, UNITS).unit, 'MVA');
});

/** A planned operand plane: a typed array and the span it states. */
const planeOf = (years, fill, first = 2036) => ({
  values: new Float32Array(years * 8784).fill(fill),
  span: { firstYear: first, numYears: years },
});
function engineOf(planes) {
  const store = createCalculationStore();
  return createCalculationEngine({
    store,
    resolveOperand(op) {
      const found = planes[op.series ? op.series.entity : op.entity];
      return found === undefined ? null : { ...found, warnings: found.warnings ?? [] };
    },
    operandKey: (op) => String(op.entity),
    hasCase: () => true,
    caseNamed: () => true,
    caseLabel: (id) => id,
  });
}
const draftResult = (draft, planes) => {
  const def = draftDef(draft);
  return def === null ? null : engineOf(planes).draft(def);
};
const runCheck = (draft, planes, filters = NO_FILTERS, lastWorked) => {
  const parsed = parseFormula(draft.formula, draft.operands.length);
  const result = draftResult(draft, planes);
  return checkView(draft, parsed, result, filters, lastWorked, () => spanOf2036);
};
/** The "Check my math" row at `hour`, as the table draws it. */
const rowAt = (draft, planes, hour) => {
  const result = draftResult(draft, planes);
  const span = result.result.span;
  return checkRow(result, buildCalendar(span.firstYear, span.numYears), hour);
};
const workedText = (draft, planes, hour) => {
  const got = workedAt(draft, draftResult(draft, planes), hour);
  return 'tokens' in got ? got.tokens.map((token) => token.text).join('') : got.blank;
};
/** The board's hand plane: x1 = 812 MWh, x2 = 1,000 MW except zero on Apr 12 HE 2-4 (slot hours 2449-2451). */
function board(first = 2036) {
  const a = { ...planeOf(1, 812, first), unit: 'MWh' };
  const b = { ...planeOf(1, 1000, first), unit: 'MW' };
  b.values.fill(0, 2449, 2452);
  return { A: a, B: b };
}

ok('the check reproduces the board: 812 / 1,000 * 100 = 81.2, three zero hours blank', () => {
  const view = runCheck(ready(), board());
  assert.equal(view.state, 'works');
  assert.equal(view.lead, '✓ Works');
  assert.equal(view.years, '2036 (1 year, from x1)');
  assert.equal(view.yearsNote, undefined);
  assert.equal(view.hours, '8,757 of 8,760 hours have a value');
  assert.deepEqual(view.blanks, ['3 blank: divided by zero (x2 is 0 on Apr 12 HE 2–4)']);
  assert.deepEqual(view.warnings, []);
  assert.equal(view.leapNote, 'Feb 29 2036 is left out: Calculations skip Feb 29.');
  assert.deepEqual(rowAt(ready(), board(), 0), {
    when: 'Jan 1 2036, HE 1',
    values: ['812', '1,000'],
    result: '81.2',
    blank: false,
  });
  assert.deepEqual(rowAt(ready(), board(), 2449), {
    when: 'Apr 12 2036, HE 2',
    values: ['812', '0'],
    result: '—',
    blank: true,
  });
  assert.equal(workedText(ready(), board(), 0), 'x1 812 MWh / x2 1,000 MW * 100 = 81.2 %');
  assert.equal(workedText(ready(), board(), 2449), 'blank: divided by zero');
  const worked = workedAt(ready(), draftResult(ready(), board()), 0).tokens;
  assert.deepEqual(
    worked.filter((token) => token.x !== undefined).map((token) => token.x),
    [1, 2],
  );
});

ok('a non-leap span has no leap note and counts 8,760', () => {
  const view = runCheck(ready(), {
    A: { ...planeOf(1, 812, 2037), unit: 'MWh' },
    B: { ...planeOf(1, 1000, 2037), unit: 'MW' },
  });
  assert.equal(view.leapNote, undefined);
  assert.equal(view.hours, '8,760 of 8,760 hours have a value');
  assert.deepEqual(view.blanks, []);
  const two = runCheck(ready(), {
    A: { ...planeOf(2, 812, 2035), unit: 'MWh' },
    B: { ...planeOf(2, 1000, 2035), unit: 'MW' },
  });
  assert.equal(two.years, '2035–2036 (2 years, from x1)');
  assert.equal(two.hours, '17,520 of 17,520 hours have a value');
  assert.equal(two.leapNote, 'Feb 29 2036 is left out: Calculations skip Feb 29.');
});

ok('Check my math lists every hour but Feb 29, whatever the filters keep', () => {
  const leap = checkHours({ firstYear: 2036, numYears: 1 });
  assert.equal(leap.length, 8760, 'a leap year still lists 8,760: a Calculation skips Feb 29');
  assert.equal(leap[FEB_29_HOUR - 1], FEB_29_HOUR - 1);
  assert.equal(leap[FEB_29_HOUR], FEB_29_HOUR + 24, 'Feb 28 HE 24 is followed by Mar 1 HE 1');
  const two = checkHours({ firstYear: 2035, numYears: 2 });
  assert.equal(two.length, 17520);
  assert.equal(two[8760], H, 'the second year starts at its own slot');
  assert.ok(!two.some((hour) => hour % H >= FEB_29_HOUR && hour % H < FEB_29_HOUR + 24));
  const july = { ...NO_FILTERS, dates: [{ start: 182, end: 212 }] };
  assert.equal(runCheck(ready(), board(), july).hours, '8,757 of 8,760 hours have a value');
  const none = runCheck(ready(), board(), { ...NO_FILTERS, hoursOfDay: new Set() });
  assert.equal(none.state, 'works', 'a filter that keeps no hour leaves the check working');
});

ok('every Help example reads and gives a number at its stated values', async () => {
  const { HELP_EXAMPLES, HELP_VALUES, helpResult } = await import('../src/calc/ui/formula-help.ts');
  assert.deepEqual(HELP_VALUES, [600, 400, 250]);
  const gives = Object.fromEntries(
    HELP_EXAMPLES.map(([formula]) => [formula, helpResult(formula)]),
  );
  assert.deepEqual(gives, {
    'x1 + x2': '1,000',
    'x1 - x2': '200',
    'x1 * 1.05': '630',
    'x1 / x2 * 100': '150',
    '(x1 + x2) / 2': '500',
    'x1 ^ 2': '360,000',
    'abs(x1 - x2)': '200',
    'max(x1, 0)': '600',
    'min(x1, x2, x3)': '250',
    'x1 > 500': '1',
    'x1 > x2 ? x1 - x2 : 0': '200',
    'x2 != 0 ? x1 / x2 : 0': '1.5',
    'x1 > 500 and x2 > 300': '1',
    'x1 > 500 or x2 > 300': '1',
    'not x1 > 500': '0',
    'x2 != 0 and x1 / x2 > 5': '0',
  });
  const syntax = HELP_EXAMPLES.map(([formula]) => formula).join(' ');
  for (const token of [
    '+',
    '-',
    '*',
    '/',
    '^',
    '(',
    'abs(',
    'min(',
    'max(',
    '>',
    '!=',
    '?',
    ':',
    '1.05',
    ' and ',
    ' or ',
    'not ',
  ]) {
    assert.ok(syntax.includes(token), `an example shows ${token}`);
  }
});

ok('a divisor under and, or and not is named when its divide ran', () => {
  const zero = { A: { ...planeOf(1, 812), unit: 'MW' }, B: { ...planeOf(1, 0), unit: 'MW' } };
  for (const formula of [
    'x2 == 0 and x1 / x2 > 5',
    'not (x2 == 0 and x1 / x2 > 5)',
    'x2 == 0 and not x1 / x2 > 5',
  ]) {
    const view = runCheck({ ...ready(), formula }, zero);
    assert.match(
      view.blanks[0],
      /^8,760 blank: divided by zero \(x2 is 0 on Jan 1 HE 1–3\)$/,
      formula,
    );
  }
  const guarded = runCheck({ ...ready(), formula: 'x2 != 0 and x1 / x2 > 5' }, zero);
  assert.deepEqual(guarded.blanks, []);
  assert.equal(guarded.hours, '8,760 of 8,760 hours have a value');
});

ok('a missing operand value names its x, and a row with two years names the hour by x1', () => {
  const planes = board();
  planes.B.values.fill(1000, 2449, 2452);
  planes.B.values[4373] = NaN; // Jul 1 HE 6
  assert.equal(workedText(ready(), planes, 4373), 'blank: no value in x2');
  assert.equal(rowAt(ready(), planes, 4373).values[1], '—');
  const span3 = {
    A: { ...planeOf(3, 1, 2035), unit: 'MWh' },
    B: { ...planeOf(3, 2, 2035), unit: 'MW' },
  };
  assert.equal(rowAt(ready(), span3, 2 * H).when, 'Jan 1 2037, HE 1');
});

ok('an x from another first year names both years, and its own year in the lead', () => {
  const planes = board();
  planes.B = { ...planeOf(1, 1000, 2040), unit: 'MW' };
  const view = runCheck(ready(), planes);
  assert.equal(
    view.yearsNote,
    'Years and weekdays follow x1 (2036). x2 is 2040: hours pair by date.',
  );
  assert.equal(rowAt(ready(), planes, 0).when, 'Jan 1 2036, HE 1', "a row names x1's date");
  assert.equal(view.years, '2036 (1 year, from x1)');
});

ok('x1 + x3 with two operands gives draftDef null and the pick-x3 lead, never a throw', () => {
  const draft = { ...ready(), formula: 'x1 + x3' };
  assert.equal(draftDef(draft), null);
  const view = runCheck(draft, board());
  assert.equal(view.state, 'waits');
  assert.equal(view.lead, 'Pick x3 to check the formula. x1 gives the result years: 2036.');
  assert.deepEqual(view.blanks, []);
  assert.equal(draftDef({ ...ready(), formula: 'x1 +' }), null, 'a problem');
  assert.equal(draftDef({ ...ready(), formula: 'x1 + x9' }), null);
  assert.equal(draftDef({ ...ready(), operands: [] }), null);
  const def = draftDef(ready());
  assert.deepEqual(
    [def.name, def.unit, def.temporal, def.operands.length],
    ['Share', '%', 'MEAN', 2],
  );
  assert.equal(
    draftDef({ ...ready(), unit: null, temporal: null }).unit,
    '',
    'a unit not yet picked reads as none',
  );
});

ok('a formula problem waits, naming the last one that worked when there is one', () => {
  const draft = { ...ready(), formula: 'x1 / (x2' };
  assert.equal(runCheck(draft, board()).lead, 'No check until the formula reads.');
  const view = runCheck(draft, board(), NO_FILTERS, 'x1 / x2 * 100');
  assert.equal(
    view.lead,
    'No check until the formula reads. The last formula that worked: x1 / x2 * 100.',
  );
  assert.equal(view.state, 'waits');
});

ok('an operand warning shows as the engine gives it, and a missing series refuses', () => {
  const planes = board();
  planes.A.warnings = ['plain mean: no weight column'];
  const view = runCheck(ready(), planes);
  assert.deepEqual(view.warnings, ['x1: plain mean: no weight column']);
  const refused = runCheck(ready(), { B: planes.B });
  assert.equal(refused.state, 'refused');
  assert.match(refused.lead, /^Cannot be drawn\./);
  assert.deepEqual(refused.blanks, []);
});

ok('blank reasons: no value in an x, not a number, a nested divisor', () => {
  const planes = board();
  planes.B.values.fill(1000, 2449, 2452);
  planes.B.values[4373] = NaN; // Jul 1 HE 6 (slot hour 182 * 24 + 5)
  const gap = runCheck(ready(), planes);
  assert.deepEqual(gap.blanks, ['1 blank: no value in x2 on Jul 1 HE 6']);
  assert.equal(gap.hours, '8,759 of 8,760 hours have a value');
  const roots = runCheck(
    { ...ready(), formula: 'x1 ^ 0.5' },
    { A: { ...planeOf(1, -4), unit: 'MWh' }, B: planes.B },
  );
  assert.match(roots.blanks[0], /^8,760 blank: not a number on Jan 1 HE 1–3$/);
  const nested = runCheck(
    { ...ready(), formula: 'x1 / (x2 - 1000)' },
    { A: planes.A, B: { ...planeOf(1, 1000), unit: 'MW' } },
  );
  assert.match(
    nested.blanks[0],
    /^8,760 blank: divided by zero \(x2 - 1000 is 0 on Jan 1 HE 1–3\)$/,
  );
});

ok('values keep four significant figures at every magnitude', () => {
  const rows = (fill) => {
    const planes = { A: { ...planeOf(1, fill), unit: 'MW' }, B: { ...planeOf(1, 1), unit: 'MW' } };
    return rowAt({ ...ready(), formula: 'x1 + x2 - 1' }, planes, 0);
  };
  assert.deepEqual(rows(0.0004567).values, ['0.0004567', '1']);
  assert.deepEqual(rows(1234567).values, ['1,235,000', '1']);
  assert.deepEqual(rows(-1234.5678).values, ['-1,235', '1']);
  assert.equal(rows(0.5).values[0], '0.5');
  assert.equal(
    workedText(
      { ...ready(), formula: 'x1 * 1' },
      { A: { ...planeOf(1, 0.0004567), unit: 'MW' }, B: board().B },
      0,
    ),
    'x1 0.0004567 MW * 1 = 0.0004567 %',
  );
});

ok("under a TOU filter the check says the engine's refusal, not a sample", async () => {
  const { calculationLine } = await import('../src/calc/engine.ts');
  const { createSeriesBuffers } = await import('../src/series/model.ts');
  const calc = createCalculationStore().add(
    calcDef('Share', [{ series: series({ entity: 'A' }) }, { series: series({ entity: 'B' }) }], {
      formula: parseFormula('x1 / x2 * 100', 2).tree,
    }),
  );
  const made = engineOf(board()).draft(calc);
  for (const label of ['OnPeak', 'OffPeak']) {
    const filters = { ...NO_FILTERS, tou: new Set([label]) };
    const view = runCheck(ready(), board(), filters);
    const line = calculationLine(
      calc,
      made.result,
      filters,
      createSeriesBuffers(8784),
      { name: 'n', detail: 'd', color: '#000', dashed: false },
      false,
    );
    assert.equal(view.state, 'refused', label);
    assert.equal(view.lead, line.refusal, 'the same sentence the drawn line gives');
    assert.match(view.lead, /^A Calculation has no TOU hours/);
    assert.equal(view.hours, undefined);
  }
});

ok(
  'the editor labels a gone Case undefined, so a row names the Case the operand saved',
  async () => {
    const { loadedCaseLabel } = await import('../src/calc/ui/editor.ts');
    const label = loadedCaseLabel([{ id: 'case-1' }], (id) => `Label ${id}`);
    assert.equal(label('case-1'), 'Label case-1');
    assert.equal(label('case-9'), undefined, 'a Case that is gone answers undefined');
    const draft = addOperand(newDraft(), {
      series: series({ caseId: 'case-9', caseName: 'SAMPLE_Old' }),
    });
    const [row] = seriesRows(
      draft,
      createCalculationStore(),
      label,
      () => undefined,
      (kind) => kind,
    );
    assert.equal(row.where, 'SAMPLE_Old (no longer loaded) · generator');
  },
);

for (const [name, fn] of checks) {
  await fn();
  console.log(`ok - ${name}`);
}
console.log(`${checks.length} checks passed`);
