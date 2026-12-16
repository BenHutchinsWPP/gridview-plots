// tests/test_condition_filter.mjs — the hour filter holding one Condition.
//
//   * **Masks** against a per-hour oracle written here from `Date.UTC`, never
//     the module's own calendar: one-year, leap, multi-year, uncovered-year
//     and no-stated-year Conditions, alone and with every other filter.
//   * **A line no hour of which is kept is refused with the reason**, for each
//     kind and a Calculation, through a real pane, a tab's notes and an hourly
//     file. A Condition the other filters empty behaves as they do alone.
//   * **`filtersNow` is one object while nothing moved**, and another after
//     every way the kept hours, the name or the Case label can move; the
//     drawer's signature moves with it.
//   * **With none chosen nothing changes**: one `f=` row id and one
//     `filtersKey` are pinned as the literals they were before the field.
//   * **The root resolves everywhere and clears the choice before a restore
//     renders**, asserted on its text, since `main.ts` cannot load in Node.
//
// Run:  node tests/test_condition_filter.mjs

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import './test_loader.mjs';
import './test_fixtures_uplot.mjs';
import { installFakeDom, paneElements, frameOf } from './test_fixtures_dom.mjs';

installFakeDom();
const { createPane } = await import('../src/ui/panes/pane.ts');
const { createTimeAdapter } = await import('../src/ui/panes/line.ts');
const {
  buildCalendar,
  buildMask,
  conditionRefusal,
  YEAR_SLOT_HOURS: H,
  YEARLESS,
} = await import('../src/model/calendar.ts');
const { createFiltersNow } = await import('../src/app/condition-filter.ts');
const { chosenHoursOf, createBrowseScopes, filtersKey, filtersLabel, filtersOfChosen, identityOf } =
  await import('../src/app/browse-scope.ts');
const { createBrowseWiring } = await import('../src/app/browse-wiring.ts');
const { createCalculations } = await import('../src/app/calculations.ts');
const { createCalcOperands } = await import('../src/app/calc-operands.ts');
const { createCaseViews } = await import('../src/app/case-views.ts');
const { resolveDraw, tableOfKind } = await import('../src/app/draw.ts');
const { exportHourly } = await import('../src/app/hourly-export.ts');
const { computeFrame, datesClearedOf, drawContextOf, figureFilters, lineSourceOf } =
  await import('../src/app/render-frame.ts');
const { createCalculationEngine, NO_FILTERS } = await import('../src/calc/engine.ts');
const { calculationRef, createCalculationStore } = await import('../src/calc/model.ts');
const { parseFormula } = await import('../src/calc/expr.ts');
const { CaseStore } = await import('../src/model/case-model.ts');
const { createRankMemo } = await import('../src/kernels.ts');
const { createScratchPool, createSeriesPool } = await import('../src/series/pool.ts');
const { withoutEmptyRows, withRowId } = await import('../src/ui/browse-model.ts');

const checks = [];
const ok = (name, fn) => checks.push([name, fn]);

// ------------------------------------------------------------------ oracle

const MONTH_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const DAYS = MONTH_DAYS.flatMap((n, m) => Array.from({ length: n }, (_, d) => [m, d + 1]));
/** Slot hour `s` of `year` as a real date, or null for a date it lacks. */
function dateOf(year, s) {
  const day = Math.floor(s / 24);
  const [month, dom] = DAYS[day];
  const date = new Date(Date.UTC(year, month, dom));
  if (date.getUTCMonth() !== month) return null;
  const season = ['Winter', 'Spring', 'Summer', 'Fall'][Math.floor(((month + 1) % 12) / 3)];
  return { day, month, dom, he: (s % 24) + 1, dow: (date.getUTCDay() + 6) % 7, season };
}
const isFeb29 = (s) => s >= 59 * 24 && s < 60 * 24;

/** Whether one hour passes the filters other than the Condition. */
function passesRail(rail, year, s, onPeak) {
  const at = dateOf(year, s);
  if (at === null) return false;
  if (rail.years && !rail.years.has(year)) return false;
  if (rail.dates && !rail.dates.some((run) => at.day >= run.start && at.day <= run.end))
    return false;
  if (rail.hoursOfDay && !rail.hoursOfDay.has(at.he)) return false;
  if (rail.daysOfWeek && !rail.daysOfWeek.has(at.dow)) return false;
  if (rail.seasons && !rail.seasons.has(at.season)) return false;
  return !(rail.tou && !rail.tou.has(onPeak ? 'OnPeak' : 'OffPeak'));
}

// ------------------------------------------------------------------- study

const LOAD = 'Load (MWh)';
const rail = (over = {}) => {
  const { condition: _none, ...choices } = NO_FILTERS;
  return Object.freeze({ ...choices, ...over });
};
/** The tested series, in slot hours from the first year's start: irregular, so
 * a shift by a day or a year cannot agree by luck. */
const wave = (h) => (h * 7919 + Math.floor(h / H) * 13) % 101;

const table = (firstYear, numYears, valueAt, extra) => {
  const cube = new Float32Array(numYears * H);
  for (let h = 0; h < cube.length; h++) {
    const year = firstYear + Math.floor(h / H);
    cube[h] = dateOf(year, h % H) === null ? NaN : valueAt(h);
  }
  return {
    cube,
    presence: new Uint8Array(1).fill(1),
    tou: new Uint8Array(numYears * H),
    sourceColumns: [],
    firstYear,
    numYears,
    ...extra,
  };
};
const KINDS = ['area', 'bus', 'generator', 'interface'];
const QUANTITY = {
  area: LOAD,
  bus: 'Load (MW)',
  generator: 'Generation (MW)',
  interface: 'Power Flow (MW)',
};
const ENTITY = {
  area: 'SAMPLE_NORTH',
  bus: 101,
  generator: 'SAMPLE_GEN_1',
  interface: 'SAMPLE_PATH',
};
const AXIS = {
  area: { areas: [ENTITY.area], metrics: [LOAD] },
  bus: { buses: Int32Array.from([101]), names: ['SAMPLE_BUS'], quantity: QUANTITY.bus },
  generator: { generators: [ENTITY.generator], quantity: QUANTITY.generator },
  interface: { interfaces: [ENTITY.interface], quantity: QUANTITY.interface, unit: 'MW' },
};

/** The root's wiring over invented Cases: the real stores, engine, draw,
 * drawer wiring and `filtersNow`, joined as `main.ts` joins them. */
function study(cases = [['Base', 2030, 1]]) {
  const store = new CaseStore();
  const views = createCaseViews(store);
  const ids = {};
  const attach = (name, kind, firstYear, numYears, valueAt = wave) =>
    store.attachTable(
      ids[name],
      { kind, variant: kind === 'area' ? '' : QUANTITY[kind] },
      table(firstYear, numYears, valueAt, AXIS[kind]),
      { replace: true },
    );
  for (const [name, firstYear, numYears] of cases) {
    ids[name] = store.createCase(name).id;
    for (const kind of KINDS) attach(name, kind, firstYear, numYears);
  }
  const state = { rail: rail(), id: null, pinned: [], notices: [], results: 0 };
  const calcs = createCalculationStore();
  const engine = createCalculationEngine({
    store: calcs,
    ...createCalcOperands({
      resolve: (draw) => resolveDraw(operands, draw),
      kinds: KINDS,
      tableOf: (kind, caseId, key) => tableOfKind(operands, kind, caseId, key),
      spanOfCase: views.spanOfCase,
      groupsRev: () => '0',
      lookups: () => new Map(),
      identityOf,
    }),
    hasCase: views.hasCase,
    caseNamed: views.caseNamed,
    caseLabel: views.caseLabel,
  });
  const source = {
    ...views,
    busKv: () => null,
    interfaceRange: () => ({}),
    narrowedMembers: () => undefined,
    calculation(id) {
      const calc = calcs.get(id);
      const result = calc && engine.result(id);
      return calc && result ? { calc, result } : undefined;
    },
  };
  const operands = drawContextOf(source, () => NO_FILTERS, createScratchPool());
  const filtersNow = createFiltersNow({
    store: calcs,
    engine: {
      result(id) {
        state.results++;
        return engine.result(id);
      },
    },
    caseLabel: views.caseLabel,
    filters: () => state.rail,
    conditionId: () => state.id,
  });
  const context = drawContextOf(source, filtersNow, createSeriesPool());
  const overview = drawContextOf(source, datesClearedOf(filtersNow), createSeriesPool());
  const calculations = createCalculations({
    store: calcs,
    engine,
    hasCases: () => true,
    filters: filtersNow,
    conditionId: () => state.id,
    pinned: () => state.pinned,
    replacePins: (entries) => (state.pinned = [...entries]),
    notice: (text) => state.notices.push(text),
    say: () => {},
    render: () => {},
    openEditor: () => {},
  });
  const caseIds = () => store.listCases().map((entry) => entry.id);
  const query = () => ({
    cases: caseIds(),
    boxDims: ['case', 'case', 'case', 'case'],
    filters: filtersNow(),
  });
  const wiring = createBrowseWiring({
    views,
    browse: createBrowseScopes(),
    scratch: new Float32Array(H),
    ranks: createRankMemo(),
    query,
    pinRevision: () => '0',
    areaMemberships: () => new Map(),
    generatorMemberships: () => new Map(),
    busMemberships: () => new Map(),
    lookupFor: () => undefined,
    interfaceRange: () => ({}),
    pinned: () => state.pinned,
    calculations: () => calcs.list(),
    calculationTab: () => calculations.declareTab(),
  });
  const s = {
    store,
    views,
    ids,
    state,
    calcs,
    engine,
    context,
    calculations,
    filtersNow,
    attach,
    operand: (name, kind = 'area') => ({
      series: {
        caseId: ids[name],
        caseName: name,
        kind,
        slotKey: views[`${kind}Rows`]().find((row) => row.caseId === ids[name]).slotKey,
        variable: QUANTITY[kind],
        unit: kind === 'area' ? 'MWh' : 'MW',
        entity: ENTITY[kind],
      },
    }),
    def: (name, text, ops) => ({
      name,
      unit: 'true/false',
      temporal: 'SUM',
      operands: ops,
      formula: parseFormula(text, 26).tree,
    }),
    /** Add a Condition and turn it on. */
    choose(name, text, ops = [s.operand('Base')]) {
      const calc = calcs.add(s.def(name, text, ops));
      state.id = calc.id;
      return calc;
    },
    ref: (name, kind) =>
      withRowId({ ...s.operand(name, kind).series, caseName: undefined, axisIndex: 0 }),
    calcRef: (calc) => calculationRef(calc, 0, false),
    draw: (ref) => resolveDraw(context, { ref, color: '#000000', dashed: false }),
    frame: (refs) =>
      computeFrame({
        query: query(),
        cap: () => null,
        draws: refs.map((ref) => ({ ref, color: '#000000', dashed: false })),
        pinnedIds: refs.map((ref) => ref.id),
        notes: [],
        hasCases: true,
        drawn: lineSourceOf(context),
        overview: lineSourceOf(overview),
        limitLines: () => [],
        spanOfCase: views.spanOfCase,
        boxScratch: (hours) => new Float32Array(hours),
        declareTabs: wiring.declareTabs,
        freshness: {
          lookups: new Map(),
          groupingsRev: 0,
          generatorGroupsRev: 0,
          busGroupsRev: 0,
          interfaceGroupsRev: 0,
          calculations: calcs.rev(),
          limits: { shared: undefined, cases: new Map() },
          // As `freshnessNow` in main.ts builds it.
          loaded: views
            .caseChoices()
            .map((entry) => `${entry.id}=${entry.name}=${entry.label}`)
            .join(','),
        },
        activeTabId: 'area',
      }),
    /** A tab as the drawer holds it. */
    tab: (id) =>
      withoutEmptyRows(
        wiring
          .declareTabs()
          .find((entry) => entry.id === id)
          .build(null, false),
      ),
  };
  return s;
}

const maskOf = (filters, firstYear, numYears, tou = new Uint8Array(numYears * H)) =>
  buildMask(filters, buildCalendar(firstYear, numYears), tou);

// ------------------------------------------------------------------- masks

const RAILS = {
  none: {},
  dates: { dates: [{ start: 50, end: 70 }] },
  'hour and day': { hoursOfDay: new Set([1, 7, 24]), daysOfWeek: new Set([0, 5]) },
  'season and TOU': { seasons: new Set(['Winter']), tou: new Set(['OnPeak']) },
  years: { years: new Set([2031, 2036]) },
};

/** Every table span under every rail filter, against the oracle; `keptAt` is
 * the year a table's year reads in the Condition, or null for none. */
function againstOracle(s, spans, keptAt) {
  const condYear = s.filtersNow().condition.span.firstYear;
  for (const [firstYear, numYears] of spans) {
    const tou = Uint8Array.from({ length: numYears * H }, (_, h) => (h % 5 === 0 ? 1 : 0));
    for (const [label, over] of Object.entries(RAILS)) {
      s.state.rail = rail(over);
      const mask = maskOf(s.filtersNow(), firstYear, numYears, tou);
      let wrong = -1;
      for (let h = 0; h < mask.length && wrong < 0; h++) {
        const year = firstYear + Math.floor(h / H);
        const slot = h % H;
        const from = keptAt(year);
        const keeps =
          from !== null &&
          !isFeb29(slot) &&
          dateOf(year, slot) !== null &&
          wave((from - condYear) * H + slot) > 60;
        const want = keeps && passesRail(s.state.rail, year, slot, tou[h] === 1) ? 1 : 0;
        if (mask[h] !== want) wrong = h;
      }
      assert.equal(wrong, -1, `${firstYear}+${numYears}, rail ${label}: first wrong hour`);
    }
  }
  s.state.rail = rail();
}

ok('a one-year Condition keeps its dates in every year, with every other filter', () => {
  const s = study();
  s.choose('Hot', 'x1 > 60');
  const spans = [
    [2030, 1],
    [2035, 1],
    [2036, 1],
    [2030, 3],
  ];
  againstOracle(s, spans, () => 2030);
  assert.ok(maskOf(s.filtersNow(), 2030, 1).includes(1), 'and it keeps some');
});

ok('a leap-year Condition never keeps Feb 29, in a leap year or another', () => {
  const s = study([['Base', 2036, 1]]);
  s.choose('Hot', 'x1 >= 0');
  const mask = maskOf(s.filtersNow(), 2036, 1);
  assert.equal(
    mask.reduce((a, b) => a + b, 0),
    8760,
  );
  assert.equal(mask.subarray(59 * 24, 60 * 24).includes(1), false);
  const t = study([['Base', 2036, 1]]);
  t.choose('Hot', 'x1 > 60');
  againstOracle(
    t,
    [
      [2036, 1],
      [2035, 2],
    ],
    () => 2036,
  );
});

ok('a multi-year Condition uses each year it covers and keeps nothing in another', () => {
  const s = study([['Base', 2030, 3]]);
  s.choose('Hot', 'x1 > 60');
  const spans = [
    [2030, 3],
    [2031, 1],
    [2032, 3],
    [2028, 4],
    [2036, 1],
  ];
  againstOracle(s, spans, (year) => (year >= 2030 && year <= 2032 ? year : null));
  assert.equal(maskOf(s.filtersNow(), 2036, 1).includes(1), false);
});

ok('a Condition with no stated year applies by date', () => {
  const s = study();
  const plane = Float32Array.from({ length: H }, (_, h) => (wave(h) > 60 ? 1 : 0));
  const calc = s.choose('Hot', 'x1 > 60');
  const now = createFiltersNow({
    store: s.calcs,
    engine: {
      result: () => ({
        ok: true,
        key: 't1',
        plane: plane.fill(NaN, 59 * 24, 60 * 24),
        span: YEARLESS,
        unit: '',
        operandSpans: [YEARLESS],
        warnings: [],
      }),
    },
    caseLabel: s.views.caseLabel,
    filters: () => s.state.rail,
    conditionId: () => calc.id,
  });
  assert.equal(now().condition.testedOn, 'Base', 'no year is claimed');
  againstOracle({ state: s.state, filtersNow: now }, [[2035, 2]], () => YEARLESS.firstYear);
});

ok('no Condition, and a literal without the field, mask alike', () => {
  const { condition: _none, ...older } = NO_FILTERS;
  assert.deepEqual(maskOf(older, 2036, 1), maskOf(NO_FILTERS, 2036, 1));
  assert.equal(filtersKey(older), filtersKey(NO_FILTERS));
  assert.equal(filtersLabel(older), 'all hours');
});

// ------------------------------------------------------------ refused lines

/** The text a real pane shows over its body for one frame. */
function paneSays(frame) {
  const elements = paneElements();
  const pane = createPane(0, elements, {}, { time: createTimeAdapter }, 'time');
  pane.render(frameOf(frame.series, frame.charts));
  return elements.body.querySelectorAll('.pane-banner-refusal').map((node) => node.textContent);
}
async function hourlyFile(s, refs, layout) {
  const parts = await exportHourly(
    {
      resolve: s.draw,
      caseLabel: s.views.caseLabel,
      caseNames: s.views.caseNames,
      filters: s.filtersNow(),
      narrowedMembers: () => undefined,
      spanOfRow: (ref) => (ref.caseId ? s.views.spanOfCase(ref.caseId) : YEARLESS),
      progress: () => {},
      nextFrame: async () => {},
      confirm: async () => true,
    },
    { layout, refs, descriptor: [], notes: [] },
  );
  return parts.join('');
}

/** Every reader of every kind and a Calculation says `why` and draws nothing. */
async function allRefuse(s, name, why) {
  const other = s.calcs.add(s.def(`Flow ${name}`, 'x1 + 1', [s.operand(name, 'interface')]));
  const refs = [...KINDS.map((kind) => s.ref(name, kind)), s.calcRef(other)];
  for (const ref of refs) {
    const line = s.draw(ref);
    assert.equal(line.values, null, `${ref.kind} draws nothing`);
    assert.equal(line.refusal, why, ref.kind);
    assert.deepEqual(paneSays(s.frame([ref])), [why], `the ${ref.kind} pane`);
    for (const layout of ['wide', 'long']) {
      assert.ok(
        (await hourlyFile(s, [ref], layout)).includes(`# Refused: ${why} (1 series`),
        `${ref.kind}, ${layout}`,
      );
    }
  }
  for (const id of [...KINDS, 'calculations']) {
    const real = id === 'calculations' ? s.calculations.declareTab().id : id;
    const tab = s.tab(real);
    assert.equal(tab.notes.filter((note) => note === why).length, 1, `the ${id} tab`);
  }
}

ok('a refused Condition refuses every line with its reason, and keeps no hour', async () => {
  const s = study();
  s.choose('Hot', 'x1 + 1');
  const { refusal, keep } = s.filtersNow().condition;
  assert.ok(refusal);
  assert.equal(keep.includes(1), false);
  assert.equal(maskOf(s.filtersNow(), 2030, 1).includes(1), false, 'never every hour');
  await allRefuse(s, 'Base', `Condition Hot: ${refusal}`);
  for (const kind of KINDS) assert.equal(s.tab(kind).rows.length, 0);
});

ok('a Condition whose Case is removed refuses the lines of the others', () => {
  const s = study([
    ['Base', 2030, 1],
    ['High', 2035, 1],
  ]);
  s.choose('Hot', 'x1 > 60');
  const before = s.filtersNow();
  assert.notEqual(s.draw(s.ref('High', 'bus')).values, null);
  s.store.removeCase(s.ids.Base);
  assert.notEqual(s.filtersNow(), before);
  assert.match(
    s.draw(s.ref('High', 'bus')).refusal,
    /^Condition Hot: .*its Case was removed; pick it again\.$/,
  );
});

ok('an edit upstream that leaves a side no longer true/false refuses, naming it', () => {
  const s = study();
  const hot = s.calcs.add(s.def('Hot', 'x1 > 60', [s.operand('Base')]));
  s.choose('Both', 'x1 and x2 > 5', [{ calculation: hot.id }, s.operand('Base', 'interface')]);
  assert.equal(s.filtersNow().condition.refusal, undefined);
  s.calcs.replace(hot.id, s.def('Hot', 'x1', [s.operand('Base')]));
  assert.match(s.draw(s.ref('Base', 'area')).refusal, /^Condition Both: .*Hot/);
  assert.equal(maskOf(s.filtersNow(), 2030, 1).includes(1), false);
});

ok('true in no hour says so, with what it was tested on', async () => {
  const s = study();
  s.choose('Hot', 'x1 > 50000');
  await allRefuse(s, 'Base', 'Hot is true in no hour (tested on Base 2030).');
});

ok('a Condition with no hour to test says that, not that it is never true', async () => {
  // Two series that never have a value in the same hour.
  const s = study([
    ['Base', 2030, 2],
    ['Odd', 2030, 2],
    ['Mid', 2031, 1],
  ]);
  s.attach('Base', 'area', 2030, 2, (h) => (h % 2 === 0 ? 100 : NaN));
  s.attach('Odd', 'area', 2030, 2, (h) => (h % 2 === 1 ? 100 : NaN));
  s.choose('Both', 'x1 > 60 and x2 > 60', [s.operand('Base'), s.operand('Odd')]);
  assert.equal(
    s.draw(s.ref('Base', 'area')).refusal,
    'Both has no data to test (tested on Base 2030–2031 and Odd 2030–2031).',
  );
  // Data in the first year only: the second has none, and one false hour there
  // is an hour tested.
  s.attach('Base', 'area', 2030, 2, (h) => (h < H ? 100 : NaN));
  s.choose('Hot', 'x1 > 60');
  assert.match(s.draw(s.ref('Mid', 'bus')).refusal, /^Hot has no data to test in 2031 /);
  s.attach('Base', 'area', 2030, 2, (h) => (h < H ? 100 : h === H ? 1 : NaN));
  assert.match(s.draw(s.ref('Mid', 'bus')).refusal, /^Hot is true in no hour of 2031 /);
});

ok('years it does not cover, and covered years it is true in no hour of, are named', async () => {
  const s = study([
    ['Base', 2030, 3],
    ['Late', 2035, 1],
    ['Mid', 2031, 1],
    ['Edge', 2032, 2],
  ]);
  s.attach('Base', 'area', 2030, 3, (h) => (h < H ? 100 : 1));
  s.choose('Hot', 'x1 > 60');
  const tested = '(tested on Base 2030–2032).';
  assert.equal(
    s.draw(s.ref('Mid', 'bus')).refusal,
    `Hot is true in no hour of 2031 ${tested}`,
    'covered, and false there',
  );
  assert.equal(
    s.draw(s.ref('Edge', 'bus')).refusal,
    'Hot is true in no hour of 2032 (tested on Base 2030–2032), and does not cover the other years.',
  );
  assert.notEqual(s.draw(s.ref('Base', 'bus')).values, null, 'the Case it was tested on draws');
  // One tab over Cases of different years says each reason once.
  const tab = s.tab('bus');
  assert.deepEqual(
    tab.rows.map((row) => row.caseId),
    [s.ids.Base],
  );
  assert.deepEqual(
    tab.notes.filter((note) => note.startsWith('Hot ')),
    [
      `Hot does not cover 2035 ${tested}`,
      `Hot is true in no hour of 2031 ${tested}`,
      'Hot is true in no hour of 2032 (tested on Base 2030–2032), and does not cover the other years.',
    ].sort((a, b) => order(s, a) - order(s, b)),
  );
  await allRefuse(s, 'Late', `Hot does not cover 2035 ${tested}`);
});
/** A note's place by the Case it is about, in the tab's own table order. */
function order(s, note) {
  const name = note.includes('2035') ? 'Late' : note.includes('of 2031') ? 'Mid' : 'Edge';
  return s.views.busRows().findIndex((row) => row.caseId === s.ids[name]);
}

ok('other filters that remove every kept hour behave as they do alone', () => {
  const s = study();
  s.attach('Base', 'area', 2030, 1, (h) => (h < 24 ? 100 : 1));
  s.choose('Hot', 'x1 > 60');
  s.state.rail = rail({ dates: [{ start: 200, end: 210 }] });
  const line = s.draw(s.ref('Base', 'bus'));
  assert.equal(line.refusal, undefined);
  assert.notEqual(line.values, null);
  assert.equal(line.n, 0);
  assert.deepEqual(
    s.tab('bus').notes.filter((note) => note.includes('Hot')),
    [],
  );
});

ok("a kind's own refusal and a Calculation's own come before the Condition's", () => {
  const s = study();
  s.choose('Hot', 'x1 > 50000');
  const gone = s.calcs.add(s.def('Gone', 'x1 + 1', [s.operand('Base', 'bus')]));
  s.calcs.replace(gone.id, {
    ...s.def('Gone', 'x1 + 1', [s.operand('Base', 'bus')]),
    operands: [{ series: { ...s.operand('Base', 'bus').series, caseId: 'none' } }],
  });
  assert.match(s.draw(s.calcRef(gone)).refusal, /^Cannot be drawn\./);
  const missing = withRowId({ ...s.ref('Base', 'bus'), entity: 999 });
  assert.doesNotMatch(s.draw(missing).refusal, /Hot/);
});

ok('a drawn line under a Condition holds exactly its hours', () => {
  const s = study();
  s.choose('Hot', 'x1 > 60');
  for (const kind of KINDS) {
    const line = s.draw(s.ref('Base', kind));
    let want = 0;
    for (let h = 0; h < H; h++) {
      const keeps = dateOf(2030, h) !== null && wave(h) > 60;
      if (keeps) want++;
      assert.equal(Number.isNaN(line.values[h]), !keeps, `${kind} hour ${h}`);
    }
    assert.equal(line.n, want);
  }
});

// -------------------------------------------------------------------- memo

ok('filtersNow is one object while nothing moved, and asks no engine with none on', () => {
  const s = study();
  const none = s.filtersNow();
  assert.equal(s.filtersNow(), none);
  assert.equal(none.condition, null);
  assert.ok(Object.isFrozen(none));
  assert.equal(s.state.results, 0, 'no Condition costs no engine call');
  s.choose('Hot', 'x1 > 60');
  const on = s.filtersNow();
  assert.notEqual(on, none);
  assert.equal(s.filtersNow(), on);
  const overview = datesClearedOf(s.filtersNow);
  assert.equal(overview(), overview(), 'so a year overview holds one object too');
  assert.equal(overview().condition, on.condition);
});

ok('filtersNow moves with the choice, the rail, the store, the hours and a Case label', () => {
  const s = study();
  const hot = s.choose('Hot', 'x1 > 60');
  const cold = s.calcs.add(s.def('Cold', 'x1 < 5', [s.operand('Base')]));
  let was = s.filtersNow();
  const signature = () => s.frame([]).browse.signature;
  let sign = signature();
  const moved = (what) => {
    const now = s.filtersNow();
    assert.notEqual(now, was, `${what} moves it`);
    assert.equal(s.filtersNow(), now, `${what}: then it holds`);
    const next = signature();
    assert.notEqual(next, sign, `${what} moves the drawer's signature`);
    [was, sign] = [now, next];
    return now.condition;
  };
  assert.equal(signature(), sign, 'the signature holds too');

  s.state.rail = rail({ hoursOfDay: new Set([7]) });
  moved('a rail filter');
  s.state.id = cold.id;
  assert.equal(moved('another Condition').name, 'Cold');
  s.state.id = hot.id;
  moved('back again');

  const before = was.condition.keep;
  s.attach('Base', 'area', 2030, 1, (h) => 100 - wave(h));
  assert.notDeepEqual(moved('a table replaced').keep, before, 'and the hours are its own');
  s.calcs.replace(hot.id, s.def('Hot', 'x1 > 90', [s.operand('Base')]));
  moved('an edited formula');
  s.calcs.replace(hot.id, s.def('Heat wave', 'x1 > 90', [s.operand('Base')]));
  assert.equal(moved('a rename').name, 'Heat wave');
  s.store.setDisplayName(s.ids.Base, 'Base v2');
  assert.equal(moved('a Case rename').testedOn, 'Base v2 2030');
  s.state.id = null;
  assert.equal(moved('clearing'), null);
});

ok('an upstream rename reaches a refusal though the result keeps its key', () => {
  const s = study();
  const num = s.calcs.add(s.def('Num', 'x1 + 1', [s.operand('Base')]));
  s.choose('Both', 'x1', [{ calculation: num.id }]);
  // The engine's key for the Condition: held still, as a rename leaves it.
  const held = { ...s.engine.result(s.state.id), key: 'held' };
  const now = createFiltersNow({
    store: s.calcs,
    engine: { result: (id) => (id === s.state.id ? held : s.engine.result(id)) },
    caseLabel: s.views.caseLabel,
    filters: () => s.state.rail,
    conditionId: () => s.state.id,
  });
  assert.match(now().condition.refusal, /Num/);
  s.calcs.replace(num.id, s.def('Renamed', 'x1 + 1', [s.operand('Base')]));
  assert.match(now().condition.refusal, /Renamed/);
});

ok('a refused Condition is reworded by a Case rename, and names no year', () => {
  const s = study([
    ['Base', 2030, 1],
    ['High', 2030, 1],
  ]);
  const up = s.calcs.add(s.def('Up', 'x1 > 60', [s.operand('High')]));
  const gone = { series: { ...s.operand('Base').series, caseId: 'none', caseName: 'Gone' } };
  s.choose('Both', 'x1 and x2 > 5', [{ calculation: up.id }, gone]);
  const first = s.filtersNow();
  assert.ok(first.condition.refusal);
  assert.equal(first.condition.testedOn, 'High and a Case no longer loaded');
  assert.equal(s.filtersNow(), first);
  s.store.setDisplayName(s.ids.High, 'High v2');
  assert.equal(s.filtersNow().condition.testedOn, 'High v2 and a Case no longer loaded');
});

ok('a chosen id the store does not hold keeps nothing and says why', () => {
  const s = study();
  s.state.id = 'calc-99';
  const now = s.filtersNow();
  assert.equal(s.filtersNow(), now);
  assert.equal(maskOf(now, 2030, 1).includes(1), false);
  assert.match(s.draw(s.ref('Base', 'area')).refusal, /no longer here/);
});

ok('deleting the Condition that is on is refused; cleared, it goes', () => {
  const s = study();
  const hot = s.choose('Hot', 'x1 > 60');
  s.calculations.act('delete', s.calcRef(hot));
  assert.deepEqual(s.state.notices, ['It is the Conditional filter now. Clear the filter first.']);
  assert.equal(s.calcs.list().length, 1);
  s.state.id = null;
  s.calculations.act('delete', s.calcRef(hot));
  assert.equal(s.calcs.list().length, 0);
});

// ------------------------------------------------------------ key and label

ok('with none set the key, the label and a row id are what they were', () => {
  const set = {
    years: new Set([2030]),
    dates: [{ start: 0, end: 30 }],
    hoursOfDay: new Set([8, 7]),
    daysOfWeek: null,
    seasons: new Set(['Winter']),
    tou: null,
    condition: null,
  };
  assert.equal(filtersKey(set), '2030/0-30/7+8/*/Winter/*');
  assert.equal(
    filtersLabel(set),
    'Years: 2030 · Dates: Jan 1 – Jan 31 · Hour (HE): 7, 8 · Season: Winter',
  );
  const ref = withRowId({
    kind: 'generator',
    caseId: 'c1',
    slotKey: 'generator Energy (MWh)',
    entity: 'SAMPLE_FUEL',
    variable: 'Energy (MWh)',
    unit: 'MWh',
    axisIndex: -1,
    groupBy: 'Fuel',
    groupValue: 'SAMPLE_FUEL',
    members: ['SAMPLE_GEN_1'],
    filterContext: [
      {
        key: 'stat.max',
        label: 'Max',
        constraint: '≥ 50',
        filter: { kind: 'range', min: 50, max: null },
        chosenOn: {
          variable: 'Energy (MWh)',
          unit: 'MWh',
          case: 'SAMPLE_CASE_A',
          hours: { hoursOfDay: [7, 8] },
        },
      },
    ],
  });
  assert.equal(
    ref.id,
    'c1 | generator Energy (MWh) | Fuel=SAMPLE_FUEL | Energy (MWh) | f=1vhlqss8e8zqg',
  );
});

ok('a Condition adds its id and result key, and its name and Case, and no saved hour', () => {
  const s = study();
  s.state.rail = rail({ hoursOfDay: new Set([7]) });
  const without = filtersKey(s.filtersNow());
  const hot = s.choose('Hot\r\nday', 'x1 > 60');
  const now = s.filtersNow();
  assert.equal(filtersKey(now), `${without}/${hot.id}/${s.engine.result(hot.id).key}`);
  assert.equal(
    filtersLabel(now),
    'Hour (HE): 7 · Condition: Hot day (tested on Base 2030)',
    'one line, whatever a bundle named it',
  );
  assert.equal(s.frame([]).browse.hourFilter, filtersLabel(now), 'and the drawer is told it');
  assert.deepEqual(chosenHoursOf(now), { hoursOfDay: [7] });
  assert.equal(filtersOfChosen(chosenHoursOf(now)).condition, null);
  assert.equal(figureFilters(now, { wholeYear: true }).condition, now.condition);
  assert.equal(conditionRefusal(null, YEARLESS), undefined);
});

// --------------------------------------------------------------- the root

ok('the root resolves at every reader, and a restore clears the choice before it renders', () => {
  const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
  const view = main.slice(main.indexOf('function restoreView('));
  const cleared = view.indexOf('conditionId: null');
  assert.ok(cleared > 0 && cleared < view.indexOf('render()'), 'cleared before the first render');
  assert.ok(cleared < view.indexOf('restoreCalculations('), 'and before the ids are minted again');
  // The one setter carries the Condition's choice beside the filters.
  assert.match(main, /function setFilters\(\{ conditionId = query\.conditionId, \.\.\.patch \}/);
  assert.match(main, /setQuery\(\{ conditionId, filters: /);
  // tsc refuses the stored choices where resolved filters are wanted; a spread
  // with `condition: null` would pass it, so none is written here.
  assert.doesNotMatch(main, /condition: null/);
  assert.match(main, /const operandContext = drawContextOf\(drawSource, \(\) => NO_FILTERS,/);
});

ok('no bundle or OPFS writer names the rail\u2019s Condition choice', () => {
  const dir = new URL('../src/storage/', import.meta.url);
  for (const file of readdirSync(dir).filter((name) => name.endsWith('.ts'))) {
    assert.doesNotMatch(readFileSync(new URL(file, dir), 'utf8'), /conditionId/, file);
  }
});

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
