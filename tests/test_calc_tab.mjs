// tests/test_calc_tab.mjs — the Calculations tab and the root half behind it.
//
//   * Rows and ids are K1's; a refused Calculation keeps its row, blank
//     statistics and a Check cell; Hours is shown; "% of range" rows are
//     ratios peaking at 1.
//   * The notes, the signature, `keepsEmptyRows` and the row actions.
//   * Delete: the store's refusal goes to the notice and removes nothing; a
//     removal unpins both pin variants, forgets the plane and says so.
//   * `refreshPins` keeps a pin's id and colour, rewrites what it shows, and
//     says `rescaled` only for a unit change.
//   * The CSV `# Cases:` line of the tab reads `(none)`; the tab is kept or
//     dropped by `collectBrowseTabs` as its scope says.
//
// Run:  node tests/test_calc_tab.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import './test_loader.mjs';

const { createCalculations, anyCaseHoldsTable } = await import('../src/app/calculations.ts');
const { buildCalculationTab, calculationTabSignature, EMPTY_NOTE, NO_CASES_NOTE, CHECK_NOTE } =
  await import('../src/calc/ui/tab.ts');
const { createCalculationEngine, NO_FILTERS } = await import('../src/calc/engine.ts');
const { createCalculationStore, calculationRef } = await import('../src/calc/model.ts');
const { parseFormula } = await import('../src/calc/expr.ts');
const { CALC_KIND, CALC_TAB_ID } = await import('../src/calc/ids.ts');
const { collectBrowseTabs } = await import('../src/app/browse-tabs.ts');
const { browseDescriptor } = await import('../src/ui/browse-csv.ts');
const { withoutEmptyRows, visibleRows } = await import('../src/ui/browse-model.ts');
const { YEAR_SLOT_HOURS: H } = await import('../src/model/calendar.ts');

const checks = [];
const ok = (name, fn) => checks.push([name, fn]);

const op = (entity) => ({
  series: {
    caseId: 'case-1',
    caseName: 'SAMPLE_Summer',
    kind: 'bus',
    slotKey: 'bus LMP',
    variable: 'LMP ($/MWh)',
    unit: '$/MWh',
    entity,
    label: `bus ${entity}`,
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
const UNREADABLE = {
  name: 'Old',
  unit: '',
  temporal: 'MEAN',
  operands: [],
  formula: null,
  problem: 'made by a newer build (formula version 2)',
  raw: { v: 2 },
};

/** A session of fake tables (a ramp for bus 1, a constant for bus 2, nothing
 * for bus 3) under a real store and engine, and a host that records what the
 * root would be asked to do. */
function session(build = (d) => d) {
  const state = {
    pins: [],
    calls: [],
    notices: [],
    said: [],
    forgot: [],
    editor: [],
    cases: true,
    filters: NO_FILTERS,
  };
  const tables = new Map([
    [1, Float32Array.from({ length: H }, (_, h) => 10 + (h % 100))],
    [2, new Float32Array(H).fill(4)],
    // Two years: a longer plane than the others, so a scratch grown for it
    // has a stale tail when a one-year row is drawn after it.
    [5, Float32Array.from({ length: 2 * H }, (_, h) => 1 + (h % 7))],
  ]);
  const store = createCalculationStore();
  const real = createCalculationEngine({
    store,
    resolveOperand(operand) {
      const values = tables.get(operand.entity);
      return values
        ? {
            values,
            span: { firstYear: 2036, numYears: values.length / H },
            unit: operand.unit,
            warnings: [],
          }
        : null;
    },
    operandKey: (operand) => (tables.has(operand.entity) ? 'in' : 'gone'),
    hasCase: () => true,
    caseNamed: () => true,
    caseLabel: () => 'SAMPLE_Summer',
  });
  const engine = {
    ...real,
    forget(id) {
      state.forgot.push(id);
      real.forget(id);
    },
  };
  const host = {
    store,
    engine,
    hasCases: () => state.cases,
    filters: () => state.filters,
    conditionId: () => null,
    pinned: () => state.pins,
    replacePins(entries, rescaled) {
      state.calls.push({ ids: entries.map((e) => e.ref.id), rescaled });
      state.pins = [...entries];
    },
    notice: (text) => state.notices.push(text),
    say: (lines) => state.said.push([...lines]),
    render: () => state.calls.push('render'),
    openEditor: (request) => state.editor.push(request),
  };
  build(store);
  return { state, store, engine, tables, api: createCalculations(host), host };
}

/** Spread (ok), Gap (x2 is bus 3, not loaded: refused), Old (unreadable). */
function study() {
  const s = session();
  s.store.adopt(3, () => [
    def('Spread', 'x1 - x2', [op(1), op(2)]),
    def('Gap', 'x1 + x2', [op(1), op(3)]),
    UNREADABLE,
  ]);
  return s;
}

const build = (s, perUnit = false) => s.api.declareTab().build(null, perUnit);
const col = (tab, key) => tab.columns.find((c) => c.key === key);
const column = (tab, key, row) => col(tab, key).value(row);

ok('rows and ids are K1: one per Calculation, id without name or unit', () => {
  const s = study();
  for (const perUnit of [false, true]) {
    const tab = build(s, perUnit);
    assert.equal(tab.id, CALC_TAB_ID);
    assert.equal(tab.rows.length, 3);
    s.store.list().forEach((calc, i) => {
      const row = tab.rows[i];
      assert.deepEqual(row, calculationRef(calc, i, perUnit));
      assert.equal(row.kind, CALC_KIND);
      assert.equal(row.caseId, '');
      assert.equal(row.id, `calculation ${calc.id}${perUnit ? ' | p.u.' : ''}`);
      assert.equal(row.axisIndex, i);
    });
  }
  assert.equal(column(build(s), 'entity', 0), 'Spread', 'Name');
  assert.equal(column(build(s), 'calc.formula', 0), 'x1 - x2');
  assert.equal(column(build(s), 'calc.years', 0), '2036');
});

ok('no column is groupable, and there is no Case column', () => {
  const tab = build(study());
  assert.deepEqual(
    tab.columns.filter((c) => c.groupable),
    [],
  );
  assert.equal(
    tab.columns.some((c) => c.key === 'case'),
    false,
  );
  assert.equal(col(tab, 'calc.unit').category, true);
});

ok('a refused Calculation keeps its row, blank statistics and its reason in Check', () => {
  const s = study();
  const tab = build(s);
  assert.equal(tab.rows.length, 3, 'nothing is dropped');
  const check = col(tab, 'calc.check');
  assert.ok(check, 'a Check column while some row is refused');
  assert.equal(check.value(0), '');
  assert.match(check.value(1), /^Cannot be drawn\. x2 \(/);
  assert.equal(column(tab, 'stat.max', 1), null);
  assert.equal(column(tab, 'stat.n', 1), null);
  assert.equal(column(tab, 'calc.years', 1), '');
  assert.equal(typeof column(tab, 'stat.max', 0), 'number');
  assert.ok(tab.notes.includes(CHECK_NOTE));

  const clean = session();
  clean.store.adopt(1, () => [def('Spread', 'x1 - x2', [op(1), op(2)])]);
  const cleanTab = build(clean);
  assert.equal(col(cleanTab, 'calc.check'), undefined, 'no Check column when none is refused');
  assert.equal(cleanTab.notes.includes(CHECK_NOTE), false);
});

ok('Hours is shown, the signed counts stay hidden', () => {
  const tab = build(study());
  assert.notEqual(col(tab, 'stat.n').defaultHidden, true);
  assert.equal(col(tab, 'stat.nPos').defaultHidden, true);
  // Feb 29 is nowhere in a Calculation: 8,760 of the slot's 8,784.
  assert.equal(column(tab, 'stat.n', 0), 8760);
});

ok('"% of range" rows are ratios peaking at 1', () => {
  const s = study();
  const tab = build(s, true);
  assert.equal(tab.rows[0].unit, '%');
  assert.equal(tab.rows[0].perUnit, true);
  assert.ok(Math.abs(column(tab, 'stat.max', 0) - 1) < 1e-6, String(column(tab, 'stat.max', 0)));
  assert.ok(column(tab, 'stat.min', 0) >= 0);
  const plain = build(s, false);
  assert.ok(column(plain, 'stat.max', 0) > 1, 'absolute values are not divided');
  assert.equal(col(tab, 'stat.max').cellClass, 'ratio');
  assert.equal(column(tab, 'stat.n', 0), 8760, 'a count is never a ratio');
  assert.ok(column(tab, 'stat.mean', 0) <= 1);
});

ok('the hour filters reach the statistics, and a TOU filter blanks them with a note', () => {
  const s = study();
  s.state.filters = { ...NO_FILTERS, hoursOfDay: new Set([1]) };
  assert.equal(column(build(s), 'stat.n', 0), 365);
  s.state.filters = { ...NO_FILTERS, tou: new Set(['OnPeak']) };
  const tab = build(s);
  assert.equal(column(tab, 'stat.max', 0), null);
  assert.ok(tab.notes.some((note) => /TOU/.test(note)));
});

ok('the three notes, and New calculation… only with a Case', () => {
  const empty = session();
  assert.deepEqual(build(empty).notes, [EMPTY_NOTE]);
  assert.deepEqual(build(empty).actions, [{ id: 'new', label: 'New calculation…' }]);
  empty.state.cases = false;
  const none = build(empty);
  assert.deepEqual(none.notes, [NO_CASES_NOTE]);
  assert.equal(none.actions, undefined);
  assert.match(EMPTY_NOTE, /^No Calculations yet\./);
  assert.match(NO_CASES_NOTE, /^No Cases loaded\./);
});

ok('keepsEmptyRows: the hours filter does not drop a refused row', () => {
  const s = study();
  s.state.filters = { ...NO_FILTERS, hoursOfDay: new Set([1]) };
  const tab = build(s);
  assert.equal(tab.keepsEmptyRows, true);
  assert.equal(withoutEmptyRows(tab), tab);
  assert.equal(visibleRows(tab, { sort: null, filters: new Map() }).length, 3);
});

ok('row actions: Edit, Fix x{k} for the first broken series, Delete only if unreadable', () => {
  const tab = build(study());
  assert.deepEqual(
    tab.rowActions(0).map((a) => [a.id, a.label]),
    [
      ['edit', 'Edit…'],
      ['delete', 'Delete'],
    ],
  );
  assert.deepEqual(
    tab.rowActions(1).map((a) => [a.id, a.label]),
    [
      ['fix:2', 'Fix x2…'],
      ['delete', 'Delete'],
    ],
  );
  assert.deepEqual(
    tab.rowActions(2).map((a) => a.id),
    ['delete'],
  );
  assert.equal(column(tab, 'calc.formula', 2), '');
  assert.equal(
    column(tab, 'calc.check', 2),
    'Could not be read: made by a newer build (formula version 2). It is kept as saved.',
  );
  assert.equal(column(tab, 'stat.max', 2), null);
});

ok('statsOf is asked once per row however many stat columns read it; null is blank', () => {
  const s = study();
  const calls = [];
  const input = {
    calcs: s.store.list(),
    results: (id) => s.engine.result(id),
    filters: NO_FILTERS,
    perUnit: false,
    hasCases: true,
    statsOf(id) {
      calls.push(id);
      return id === 'calc-1' ? null : { n: 5, mean: 1, min: 0, max: 2, sd: 1, p25: 0, p75: 1 };
    },
  };
  const tab = buildCalculationTab(input);
  for (const c of tab.columns) for (let row = 0; row < tab.rows.length; row++) c.value(row);
  for (const c of tab.columns) c.value(0);
  assert.deepEqual(calls, ['calc-1'], 'asked once; the refused calc-2 and unreadable row never');
  assert.equal(column(tab, 'stat.max', 0), null, 'a null is blank');
  // An ok row with stats is asked exactly once.
  const two = session();
  two.store.adopt(2, () => [def('A', 'x1', [op(1)]), def('B', 'x2', [op(1), op(2)])]);
  const asked = [];
  const tab2 = buildCalculationTab({
    ...input,
    calcs: two.store.list(),
    results: (id) => two.engine.result(id),
    statsOf(id) {
      asked.push(id);
      return { n: 5, mean: 1, min: 0, max: 2, sd: 1, p25: 0, p75: 1 };
    },
  });
  for (const c of tab2.columns) for (let row = 0; row < 2; row++) c.value(row);
  assert.deepEqual(asked, ['calc-1', 'calc-2']);
});

ok('a one-year row drawn after a two-year one reads its own hours, not the scratch tail', () => {
  const s = session();
  s.store.adopt(2, () => [def('Long', 'x1', [op(5)]), def('Short', 'x1', [op(2)])]);
  const tab = build(s);
  assert.equal(column(tab, 'stat.n', 0), 2 * 8760);
  assert.equal(column(tab, 'stat.n', 1), 8760);
  assert.equal(column(tab, 'stat.min', 1), 4);
  assert.equal(column(tab, 'stat.mean', 1), 4);
});

ok('Fix opens on the first of two broken series, and the TOU note needs a Calculation', () => {
  const s = session();
  s.store.adopt(1, () => [def('Both', 'x1 + x2', [op(3), op(4)])]);
  const tab = build(s);
  assert.deepEqual(
    tab.rowActions(0).map((a) => a.id),
    ['fix:1', 'delete'],
  );
  const none = session();
  none.state.filters = { ...NO_FILTERS, tou: new Set(['OnPeak']) };
  assert.deepEqual(build(none).notes, [EMPTY_NOTE]);
});

ok('a Case that holds no table does not bring the tab up', () => {
  const empty = { tables: new Map() };
  const full = { tables: new Map([['bus LMP', {}]]) };
  assert.equal(anyCaseHoldsTable([]), false);
  assert.equal(anyCaseHoldsTable([empty]), false);
  assert.equal(anyCaseHoldsTable([empty, full]), true);
  const s = session();
  s.state.cases = anyCaseHoldsTable([empty]);
  assert.deepEqual(
    collectBrowseTabs([s.api.declareTab()], {}, '').tabs.map((t) => t.id),
    [],
  );
  s.state.cases = anyCaseHoldsTable([full]);
  assert.deepEqual(
    collectBrowseTabs([s.api.declareTab()], {}, '').tabs.map((t) => t.id),
    [CALC_TAB_ID],
  );
  const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
  assert.ok(main.includes('hasCases: () => anyCaseHoldsTable(caseStore.listCases())'));
});

ok('a name with markup reaches the row unchanged', () => {
  const s = session();
  s.store.adopt(1, () => [def('<b>x</b>', 'x1', [op(1)])]);
  const tab = build(s);
  assert.equal(tab.rows[0].label, '<b>x</b>');
  assert.equal(column(tab, 'entity', 0), '<b>x</b>');
});

ok(
  'the signature moves with a result key, filters, a name or the Cases, and holds otherwise',
  () => {
    const s = study();
    const inputOf = (over = {}) => ({
      calcs: s.store.list(),
      results: (id) => s.engine.result(id),
      filters: NO_FILTERS,
      perUnit: false,
      hasCases: true,
      statsOf: () => null,
      ...over,
    });
    const base = calculationTabSignature(inputOf());
    assert.equal(calculationTabSignature(inputOf()), base, 'holds');
    const key = (id) => s.engine.result(id)?.key;
    assert.notEqual(
      calculationTabSignature(
        inputOf({ results: (id) => ({ ...s.engine.result(id), key: key(id) + '!' }) }),
      ),
      base,
      'a result key',
    );
    assert.notEqual(
      calculationTabSignature(inputOf({ filters: { ...NO_FILTERS, hoursOfDay: new Set([3]) } })),
      base,
      'filters',
    );
    assert.notEqual(calculationTabSignature(inputOf({ hasCases: false })), base, 'Cases');
    const renamed = inputOf({
      calcs: s.store.list().map((c, i) => (i === 0 ? { ...c, name: 'Other' } : c)),
    });
    assert.notEqual(calculationTabSignature(renamed), base, 'a name');
  },
);

ok('delete refused: the reason goes to the notice and nothing is removed', () => {
  const s = session();
  s.store.adopt(2, (idAt) => [def('Base', 'x1', [op(1)]), def('Top', 'x1', [calcOp(idAt(0))])]);
  s.state.pins = [{ ref: calculationRef(s.store.get('calc-1'), 0, false), color: '#111' }];
  const tab = build(s);
  s.api.act('delete', tab.rows[0]);
  assert.equal(s.state.notices.length, 1);
  assert.match(s.state.notices[0], /^Base cannot be deleted\. Used by: Top \(as x1\)/);
  assert.equal(s.store.list().length, 2);
  assert.deepEqual(s.state.calls, [], 'no pin moved, no render');
  assert.deepEqual(s.state.forgot, []);
  assert.deepEqual(s.state.said, []);
});

ok('delete removes the Calculation, both pin variants, its plane, and says so', () => {
  const s = session();
  s.store.adopt(2, () => [def('Gone', 'x1', [op(1)]), def('Kept', 'x1', [op(2)])]);
  const [gone, kept] = s.store.list();
  const caseRef = { ...calculationRef(kept, 1, false), id: 'case-1 | bus LMP | 1' };
  s.state.pins = [
    { ref: calculationRef(gone, 0, false), color: '#111' },
    { ref: calculationRef(gone, 0, true), color: '#222' },
    { ref: calculationRef(kept, 1, false), color: '#333' },
    { ref: { ...caseRef, kind: 'bus', caseId: 'case-1', slotKey: 'bus LMP' }, color: '#444' },
  ];
  s.engine.result('calc-1');
  s.api.act('delete', s.state.pins[0].ref);
  assert.deepEqual(
    s.store.list().map((c) => c.name),
    ['Kept'],
  );
  assert.deepEqual(s.state.forgot, ['calc-1']);
  assert.deepEqual(
    s.state.pins.map((e) => e.color),
    ['#333', '#444'],
    'the Calculation own pins are gone, the others stay',
  );
  assert.deepEqual(s.state.said, [['Deleted Gone.']]);
  assert.equal(s.state.calls.at(-1), 'render');
  assert.equal(s.state.calls[0].rescaled, false);
  assert.equal(s.state.pins[0].ref.axisIndex, 0, 'the one left moved up and its pin follows');
  assert.deepEqual(s.state.notices, []);
});

ok('new, edit and fix open the editor with their request', () => {
  const s = study();
  const tab = build(s);
  s.api.act('new');
  s.api.act('edit', tab.rows[0]);
  s.api.act('fix:2', tab.rows[1]);
  assert.deepEqual(s.state.editor, [{}, { id: 'calc-1' }, { id: 'calc-2', focus: 2 }]);
});

ok('refreshPins after a rename keeps the id and colour, changes the label, rescaled false', () => {
  const s = session();
  s.store.adopt(1, () => [def('Old name', 'x1', [op(1)])]);
  const calc = s.store.get('calc-1');
  s.state.pins = [
    { ref: calculationRef(calc, 0, false), color: '#abc' },
    { ref: calculationRef(calc, 0, true), color: '#def' },
  ];
  s.store.replace('calc-1', def('New name', 'x1', [op(1)]));
  s.api.refreshPins();
  assert.equal(s.state.calls.length, 1);
  assert.equal(s.state.calls[0].rescaled, false);
  assert.deepEqual(s.state.calls[0].ids, ['calculation calc-1', 'calculation calc-1 | p.u.']);
  assert.deepEqual(
    s.state.pins.map((e) => [e.ref.label, e.color]),
    [
      ['New name', '#abc'],
      ['New name', '#def'],
    ],
  );
});

ok(
  'refreshPins after a unit change is rescaled; unchanged and no Calculation pins is silent',
  () => {
    const s = session();
    s.store.adopt(1, () => [def('A', 'x1', [op(1)])]);
    s.state.pins = [{ ref: calculationRef(s.store.get('calc-1'), 0, false), color: '#abc' }];
    s.api.refreshPins();
    assert.deepEqual(s.state.calls, [], 'nothing changed, nothing replaced');
    s.store.replace('calc-1', def('A', 'x1', [op(1)], { unit: 'GW' }));
    s.api.refreshPins();
    assert.equal(s.state.calls.length, 1);
    assert.equal(s.state.calls[0].rescaled, true);
    assert.equal(s.state.pins[0].ref.unit, 'GW');
    assert.equal(s.state.pins[0].ref.variable, 'GW');
    // A "% of range" pin shows % whatever the unit: no rescale for it.
    const pu = session();
    pu.store.adopt(1, () => [def('A', 'x1', [op(1)])]);
    pu.state.pins = [{ ref: calculationRef(pu.store.get('calc-1'), 0, true), color: '#abc' }];
    pu.store.replace('calc-1', def('B', 'x1', [op(1)], { unit: 'GW' }));
    pu.api.refreshPins();
    assert.equal(pu.state.calls[0].rescaled, false);
    assert.equal(pu.state.pins[0].ref.unit, '%');
  },
);

ok('refreshPins drops the pins of a Calculation that is gone and keeps the rest', () => {
  const s = session();
  s.store.adopt(1, () => [def('A', 'x1', [op(1)])]);
  const caseRow = {
    id: 'case-1 | bus LMP | 1',
    kind: 'bus',
    caseId: 'case-1',
    slotKey: 'bus LMP',
    entity: 1,
    variable: 'LMP',
    unit: '$',
    axisIndex: 0,
  };
  s.state.pins = [
    { ref: calculationRef(s.store.get('calc-1'), 0, false), color: '#abc' },
    { ref: caseRow, color: '#def' },
  ];
  s.store.adopt(0, () => []);
  s.api.refreshPins();
  assert.deepEqual(s.state.calls, [{ ids: ['case-1 | bus LMP | 1'], rescaled: false }]);
});

ok('the CSV Cases line of the tab reads (none), never a Case no longer loaded', () => {
  const tab = build(study());
  const lines = browseDescriptor(
    tab,
    { sort: null, filters: new Map() },
    {
      hourFilter: 'all hours',
      variable: '',
      caseLabel: () => 'a Case no longer loaded',
    },
  );
  assert.equal(lines[0], '# Cases: (none)');
  assert.equal(lines[1], '# Variable: MW', "a ratio Calculation's blank unit is not a variable");
});

ok('a tab of only unitless Calculations writes # Variable: (none), never an empty value', () => {
  const s = session();
  s.store.adopt(1, () => [def('Ratio', 'x1', [op(1)], { unit: '' })]);
  const tab = build(s);
  const lines = browseDescriptor(
    tab,
    { sort: null, filters: new Map() },
    { hourFilter: 'all hours', variable: '', caseLabel: () => '' },
  );
  assert.equal(lines[1], '# Variable: (none)');
});

ok(
  'collectBrowseTabs keeps the tab with Cases only, or Calculations only, and drops neither',
  () => {
    const shared = {};
    const kept = (s) => collectBrowseTabs([s.api.declareTab()], shared, '').tabs.map((t) => t.id);
    const withCases = session();
    assert.deepEqual(kept(withCases), [CALC_TAB_ID]);
    const tab = collectBrowseTabs([withCases.api.declareTab()], shared, '').tabs[0];
    assert.deepEqual(tab.build().notes, [EMPTY_NOTE]);
    assert.deepEqual(tab.build().actions, [{ id: 'new', label: 'New calculation…' }]);
    assert.equal(tab.offersRange, true);

    const neither = session();
    neither.state.cases = false;
    assert.deepEqual(kept(neither), []);
    assert.equal(collectBrowseTabs([neither.api.declareTab()], shared, '').activeId, '');

    const calcsOnly = study();
    calcsOnly.state.cases = false;
    assert.deepEqual(kept(calcsOnly), [CALC_TAB_ID]);
    assert.deepEqual(calcsOnly.api.declareTab().scope.variables, []);
  },
);

ok(
  "the wiring routes the tab's buttons and its rows' buttons to the Calculations half only",
  async () => {
    const { createBrowseWiring } = await import('../src/app/browse-wiring.ts');
    const seen = [];
    const wiring = createBrowseWiring({ actCalculation: (id, ref) => seen.push([id, ref?.id]) });
    const ref = { id: 'calculation calc-1' };
    wiring.handlers.onAction(CALC_TAB_ID, 'new', []);
    wiring.handlers.onRowAction(CALC_TAB_ID, 'delete', ref);
    wiring.handlers.onRowAction('bus', 'delete', ref);
    assert.deepEqual(seen, [
      ['new', undefined],
      ['delete', 'calculation calc-1'],
    ]);
  },
);

ok(
  'the root hands the store revision to freshness, the tab after Interface, and the drawer hides an empty Variable field',
  async () => {
    const { readFileSync } = await import('node:fs');
    const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
    const frame = read('../src/app/render-frame.ts');
    assert.ok(
      frame.includes('calculations: freshness.calculations'),
      'frame passes the revision on',
    );
    assert.ok(read('../src/main.ts').includes('calculations: calcStore.rev()'));
    const wiring = read('../src/app/browse-wiring.ts');
    assert.ok(
      /declareInterfaceTabs\([^)]*\),\s*host\.calculationTab\(\),\s*\]/.test(wiring),
      'the tab is declared after Interface',
    );
    assert.ok(
      read('../src/ui/browse-drawer.ts').includes(
        'variableField.hidden = onSelected || shown.variables.length === 0',
      ),
    );
  },
);

let failed = 0;
for (const [name, fn] of checks) {
  try {
    await fn();
    console.log(`ok - ${name}`);
  } catch (error) {
    failed++;
    console.log(`not ok - ${name}\n${error.stack}`);
  }
}
if (failed) process.exit(1);
console.log(`${checks.length} checks passed`);
