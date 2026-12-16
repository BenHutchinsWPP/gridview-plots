// tests/test_pin_members.mjs — which members a narrowed group pin draws.
//
// A bucket pinned under a filter is the LIVE bucket narrowed by the filters
// it was pinned under, each tested where it was chosen. Asserted here on
// `pinMembers(...).members`, never a drawn total, over a host the test
// supplies, with pins frozen by the drawer's own `carryFilterContext`:
//
//   * A unit the live bucket gains joins when it passes, and not otherwise.
//   * A filter is tested on the variable, "% of range" and hours it was
//     chosen on, never the pin's current ones; members match by entity.
//   * A Case-column filter is never tested again.
//   * A filter that cannot be tested draws the saved members and says why;
//     only a pin with no saved filter at all draws the whole bucket.
//   * Under a Condition only a filter that depends on the hours is frozen to
//     the pin's members, and the pin says so; an attribute filter stays live.
//   * `passing` is cached until the host's revision moves, keyed on the
//     hours among the rest.

import assert from 'node:assert/strict';
import './test_loader.mjs';

const { pinMembers, PIN_MISSING } = await import('../src/app/pin-members.ts');
const {
  carryFilterContext,
  keptRowKeys,
  browseJoinKey,
  pinnedConstraint,
  restorePins,
  savePins,
  visibleRows,
  withRowId,
} = await import('../src/ui/browse-model.ts');
const { pinFilters } = await import('../src/app/draw.ts');
const { filtersKey, filtersLabel } = await import('../src/app/browse-scope.ts');
const { SLOT_MONTH_STARTS, SLOT_MONTH_LENGTHS } = await import('../src/model/calendar.ts');

let passed = 0;
const ok = (name, body) => {
  body();
  passed++;
  console.log(`ok - ${name}`);
};

const EVERY = {
  years: null,
  dates: null,
  hoursOfDay: null,
  daysOfWeek: null,
  seasons: null,
  tou: null,
};
const JULY = {
  ...EVERY,
  dates: [{ start: SLOT_MONTH_STARTS[6], end: SLOT_MONTH_STARTS[6] + SLOT_MONTH_LENGTHS[6] - 1 }],
};
const ENERGY = 'Energy (MWh)';
const LOAD = 'Load (MW)';
const BUCKET = 'Unrecognised';
const GROUP_BY = 'Fuel Type (Cleaned)';

/** Every fact the fake host answers from. `max` is keyed by
 * variable|perUnit|hours; a unit missing from a key has no row there. */
function world() {
  return {
    cases: new Map([
      ['c1', { name: 'SAMPLE_CASE_A', label: 'SAMPLE_CASE_A', variables: [ENERGY, LOAD] }],
      ['c2', { name: 'SAMPLE_CASE_B', label: 'SAMPLE_CASE_B', variables: [ENERGY, LOAD] }],
    ]),
    columns: new Set(['stat.max', 'list.Area Name', 'list.Generator Groups', 'case']),
    max: {
      [`${ENERGY}|false|*`]: { SAMPLE_GEN_1: 1000, SAMPLE_GEN_2: 100, SAMPLE_GEN_3: 10 },
      [`${ENERGY}|false|july`]: { SAMPLE_GEN_1: 400, SAMPLE_GEN_2: 100, SAMPLE_GEN_3: 10 },
      [`${ENERGY}|true|*`]: { SAMPLE_GEN_1: 0.2, SAMPLE_GEN_2: 0.9, SAMPLE_GEN_3: 0.6 },
      [`${LOAD}|false|*`]: { SAMPLE_GEN_1: 5, SAMPLE_GEN_2: 900, SAMPLE_GEN_3: 700 },
    },
    attrs: {
      'list.Area Name': {
        SAMPLE_GEN_1: 'SAMPLE_AREA_1',
        SAMPLE_GEN_2: 'SAMPLE_AREA_2',
        SAMPLE_GEN_3: 'SAMPLE_AREA_1',
      },
      'list.Generator Groups': {
        SAMPLE_GEN_1: 'SAMPLE_GG',
        SAMPLE_GEN_2: '',
        SAMPLE_GEN_3: '',
      },
    },
    buckets: new Map([
      [`generator|${BUCKET}`, ['SAMPLE_GEN_1', 'SAMPLE_GEN_2', 'SAMPLE_GEN_3']],
      ['bus|SAMPLE_ZONE_N', [101, 102, 103]],
    ]),
    busMax: { 101: 800, 102: 20, 103: 650 },
    /** Cases whose span holds no July hour. */
    noJuly: new Set(),
  };
}

const hoursTag = (hours) => (filtersKey(hours) === filtersKey(EVERY) ? '*' : 'july');

/** A cell as the chosen view's ungrouped tab shows it. */
function cellOf(w, view, key, entity) {
  const c = [...w.cases.values()].find((entry) => entry.name === view.caseName);
  if (key === 'case') return c.label;
  if (key.startsWith('list.')) return w.attrs[key][entity] ?? null;
  if (typeof entity === 'number') return w.busMax[entity] ?? null;
  return w.max[`${view.variable}|${view.perUnit}|${hoursTag(view.hours)}`]?.[entity] ?? null;
}

/** One column of `entities` under `view`, as a tab holds it. */
function columnFor(w, view, key, entities) {
  const ratio = key === 'stat.max' && view.perUnit;
  return {
    key,
    label: key === 'stat.max' ? 'Max' : key === 'case' ? 'Case' : key.slice(5),
    kind: key === 'stat.max' ? 'number' : 'text',
    computed: key === 'stat.max',
    ...(ratio ? { cellClass: 'ratio' } : {}),
    value: (row) => cellOf(w, view, key, entities[row]),
  };
}

function host(w) {
  let rev = 0;
  const calls = [];
  return {
    calls,
    bump: () => rev++,
    revision: () => String(rev),
    caseName: (caseId) => w.cases.get(caseId)?.name,
    liveMembers: (ref) => w.buckets.get(`${ref.kind}|${ref.groupValue}`) ?? [],
    passing(view, key, filter, entities) {
      calls.push({ view, key, filter, entities: [...entities] });
      const c = [...w.cases.values()].find((entry) => entry.name === view.caseName);
      if (!c) return { missing: PIN_MISSING.case };
      if (!c.variables.includes(view.variable)) return { missing: PIN_MISSING.variable };
      if (!w.columns.has(key)) return { missing: PIN_MISSING.column };
      if (hoursTag(view.hours) === 'july' && w.noJuly.has(c.name)) {
        return { missing: PIN_MISSING.hours };
      }
      // The real filter semantics, over a one-column tab.
      const tab = {
        id: 't',
        label: 't',
        notes: [],
        rows: entities.map((entity) => ({ id: String(entity) })),
        columns: [columnFor(w, view, key, entities)],
      };
      const kept = visibleRows(tab, { sort: null, filters: new Map([[key, filter]]) });
      return new Set([...kept].map((row) => entities[row]));
    },
  };
}

/** A pin as the drawer freezes it: the bucket row of a grouped build under
 * `filters`, over the `shown` hours, its members the keep-set's. */
function freeze(w, { caseId = 'c1', variable = ENERGY, perUnit = false, filters, shown = EVERY }) {
  const caseName = w.cases.get(caseId).name;
  const view = { caseName, variable, perUnit, hours: shown };
  const entities = w.buckets.get(`generator|${BUCKET}`);
  const slotKey = `generator ${variable}`;
  const unit = perUnit ? '%' : variable.match(/\((.*)\)/)[1];
  const base = {
    id: 'generator',
    label: 'Generator',
    notes: [],
    rows: entities.map((entity) =>
      withRowId({ kind: 'generator', caseId, slotKey, entity, variable, unit, axisIndex: 0 }),
    ),
    columns: [...w.columns].map((key) => columnFor(w, view, key, entities)),
  };
  const tabView = { sort: null, filters: new Map(Object.entries(filters)) };
  const keep = keptRowKeys(base, tabView);
  const members = entities.filter((entity) => keep.has(browseJoinKey(caseId, slotKey, entity)));
  const grouped = {
    id: 'generator',
    label: 'Generator',
    notes: [],
    columns: [],
    rows: [
      withRowId({
        kind: 'generator',
        caseId,
        slotKey,
        entity: BUCKET,
        label: `${BUCKET} (${members.length} units)`,
        variable,
        unit,
        axisIndex: -1,
        groupBy: GROUP_BY,
        groupValue: BUCKET,
        members,
        perUnit,
      }),
    ],
  };
  const names = { nameOf: (id) => w.cases.get(id)?.name };
  return carryFilterContext(grouped, base, tabView, shown, names).rows[0];
}

/** The pin moved to another variable, Case or unit, as a switch rewrites it. */
const moved = (pin, fields) => withRowId({ ...pin, ...fields });
const toLoad = (pin) =>
  moved(pin, { variable: LOAD, unit: 'MW', slotKey: `generator ${LOAD}`, perUnit: false });

const atLeast = (min) => ({ kind: 'range', min, max: null });
const members = (pin, h) => pinMembers(pin, h).members;

ok('a pin frozen under Max ≥ 50 holds the units that passed, re-derived', () => {
  const w = world();
  const pin = freeze(w, { filters: { 'stat.max': atLeast(50) } });
  assert.deepEqual(pin.members, ['SAMPLE_GEN_1', 'SAMPLE_GEN_2']);
  const result = pinMembers(pin, host(w));
  assert.deepEqual(result, { members: ['SAMPLE_GEN_1', 'SAMPLE_GEN_2'] });
});

ok('a unit the live bucket gains joins when it passes the frozen filter, and not otherwise', () => {
  const w = world();
  const pin = freeze(w, { filters: { 'stat.max': atLeast(50) } });
  const h = host(w);
  assert.deepEqual(members(pin, h), ['SAMPLE_GEN_1', 'SAMPLE_GEN_2']);
  w.buckets.get(`generator|${BUCKET}`).push('SAMPLE_GEN_4', 'SAMPLE_GEN_5');
  Object.assign(w.max[`${ENERGY}|false|*`], { SAMPLE_GEN_4: 600, SAMPLE_GEN_5: 5 });
  h.bump();
  assert.deepEqual(members(pin, h), ['SAMPLE_GEN_1', 'SAMPLE_GEN_2', 'SAMPLE_GEN_4']);
  assert.deepEqual(pin.members, ['SAMPLE_GEN_1', 'SAMPLE_GEN_2'], 'the ref is never rewritten');
});

ok('a pin switched to another variable is still tested on the variable it was chosen on', () => {
  const w = world();
  const pin = freeze(w, { filters: { 'stat.max': atLeast(50) } });
  const h = host(w);
  const onLoad = toLoad(pin);
  assert.deepEqual(members(onLoad, h), ['SAMPLE_GEN_1', 'SAMPLE_GEN_2']);
  assert.deepEqual(
    h.calls.map((call) => call.view.variable),
    [ENERGY],
    'asked on Energy, where Load would pass _2 and _3',
  );
});

ok('a pin chosen in MW keeps its members in "% of range"; one chosen in % is tested in %', () => {
  const w = world();
  const inMw = freeze(w, { filters: { 'stat.max': atLeast(500) } });
  const h = host(w);
  const asPercent = moved(inMw, { perUnit: true, unit: '%' });
  assert.deepEqual(members(asPercent, h), ['SAMPLE_GEN_1']);
  assert.equal(h.calls.at(-1).view.perUnit, false);

  const inPercent = freeze(w, { perUnit: true, filters: { 'stat.max': atLeast(50) } });
  assert.equal(inPercent.filterContext[0].chosenOn.perUnit, true, 'the stamp says %');
  assert.deepEqual(inPercent.members, ['SAMPLE_GEN_2', 'SAMPLE_GEN_3']);
  const backToMw = moved(inPercent, { perUnit: false, unit: 'MWh' });
  assert.deepEqual(members(backToMw, h), ['SAMPLE_GEN_2', 'SAMPLE_GEN_3']);
  assert.equal(h.calls.at(-1).view.perUnit, true);
});

ok(
  'a Case-column filter is never tested again: a Case switch and a rename keep the members',
  () => {
    const w = world();
    const pin = freeze(w, {
      filters: { case: { kind: 'values', values: ['SAMPLE_CASE_A'] }, 'stat.max': atLeast(50) },
    });
    const h = host(w);
    assert.deepEqual(members(moved(pin, { caseId: 'c2' }), h), ['SAMPLE_GEN_1', 'SAMPLE_GEN_2']);
    w.cases.get('c1').label = 'SAMPLE_CASE_A 2036';
    h.bump();
    assert.deepEqual(members(pin, h), ['SAMPLE_GEN_1', 'SAMPLE_GEN_2'], 'renamed in Contents');
    assert.ok(
      h.calls.every((call) => call.key !== 'case'),
      'the Case filter is never asked',
    );
  },
);

ok('a missing Case, variable or column draws the saved members and says which', () => {
  const said = (what) =>
    `Max ≥ 50 was chosen in SAMPLE_CASE_A on ${ENERGY}, and ${what} is not loaded: ` +
    'drawn with the members it was pinned with.';
  const saved = ['SAMPLE_GEN_1', 'SAMPLE_GEN_2'];

  let w = world();
  let pin = freeze(w, { filters: { 'stat.max': atLeast(50) } });
  w.cases.delete('c1');
  assert.deepEqual(pinMembers(pin, host(w)), {
    members: saved,
    fallback: said('the Case'),
    entry: 0,
  });

  w = world();
  pin = freeze(w, { filters: { 'stat.max': atLeast(50) } });
  w.cases.get('c1').variables = [LOAD];
  assert.deepEqual(pinMembers(pin, host(w)), {
    members: saved,
    fallback: said('the variable'),
    entry: 0,
  });

  w = world();
  pin = freeze(w, { filters: { 'stat.max': atLeast(50) } });
  w.columns.delete('stat.max');
  assert.deepEqual(pinMembers(pin, host(w)), {
    members: saved,
    fallback: said('the Max column'),
    entry: 0,
  });
});

ok('an unreadable saved filter draws the saved members; no saved filter draws the bucket', () => {
  const w = world();
  const pin = freeze(w, { filters: { 'stat.max': atLeast(50) } });
  const broken = { ...pin, filterContext: [{ ...pin.filterContext[0], filter: null }] };
  assert.deepEqual(pinMembers(broken, host(w)), {
    members: ['SAMPLE_GEN_1', 'SAMPLE_GEN_2'],
    fallback:
      "Max ≥ 50: this pin's saved filter could not be read: " +
      'drawn with the members it was pinned with.',
    entry: 0,
  });
  // One entry without a filter beside one with is a broken file, not an
  // older one: it never widens the pin.
  const half = {
    ...pin,
    filterContext: [
      pin.filterContext[0],
      { key: 'list.Area Name', label: 'Area Name', constraint: 'is X' },
    ],
  };
  assert.ok('fallback' in pinMembers(half, host(w)));

  const older = {
    ...pin,
    filterContext: [{ key: 'stat.max', label: 'Max', constraint: '≥ 50' }],
  };
  assert.deepEqual(pinMembers(older, host(w)), {
    live: true,
    unsaved: 'Max ≥ 50: this pin was saved without its filter, so it draws the whole group.',
  });
  assert.equal(pinMembers({ ...pin, filterContext: [] }, host(w)), undefined, 'not narrowed');
  assert.equal(pinMembers({ ...pin, groupBy: undefined }, host(w)), undefined, 'not a group');
});

ok(
  'one host answers pins of one bucket and filter chosen on two variables, or in % and MW, apart',
  () => {
    const w = world();
    const h = host(w);
    const onEnergy = freeze(w, { filters: { 'stat.max': atLeast(50) } });
    const onLoad = freeze(w, { variable: LOAD, filters: { 'stat.max': atLeast(50) } });
    assert.deepEqual(members(onEnergy, h), ['SAMPLE_GEN_1', 'SAMPLE_GEN_2']);
    assert.deepEqual(members(onLoad, h), ['SAMPLE_GEN_2', 'SAMPLE_GEN_3']);
    const inPercent = freeze(w, { perUnit: true, filters: { 'stat.max': atLeast(50) } });
    assert.deepEqual(members(inPercent, h), ['SAMPLE_GEN_2', 'SAMPLE_GEN_3']);
  },
);

ok('a second ask under an unchanged revision calls neither liveMembers nor passing', () => {
  const w = world();
  const h = host(w);
  const counted = {
    ...h,
    liveCalls: 0,
    liveMembers(ref) {
      counted.liveCalls++;
      return h.liveMembers(ref);
    },
  };
  const pin = freeze(w, { filters: { 'stat.max': atLeast(50) } });
  assert.deepEqual(members(pin, counted), ['SAMPLE_GEN_1', 'SAMPLE_GEN_2']);
  const asked = h.calls.length;
  assert.equal(counted.liveCalls, 1);
  assert.deepEqual(members(pin, counted), ['SAMPLE_GEN_1', 'SAMPLE_GEN_2']);
  assert.equal(counted.liveCalls, 1, 'the bucket is not scanned again');
  assert.equal(h.calls.length, asked, 'nor is passing asked again');
  // A bucket that grows is a new revision in the app (a table, list or map moved).
  w.buckets.get(`generator|${BUCKET}`).push('SAMPLE_GEN_4');
  w.max[`${ENERGY}|false|*`].SAMPLE_GEN_4 = 600;
  h.bump();
  assert.deepEqual(members(pin, counted), ['SAMPLE_GEN_1', 'SAMPLE_GEN_2', 'SAMPLE_GEN_4']);
  assert.equal(counted.liveCalls, 2);
});

ok('an emptied bucket draws nothing, never its saved members, and asks nothing', () => {
  const w = world();
  const h = host(w);
  const pin = freeze(w, { filters: { 'stat.max': atLeast(50) } });
  w.buckets.set(`generator|${BUCKET}`, []);
  h.bump();
  const before = h.calls.length;
  assert.deepEqual(pinMembers(pin, h), { members: [] });
  assert.equal(h.calls.length, before, 'passing is not asked of an empty bucket');
});

ok('a bucket whose column is not loaded falls back to the saved members, never to nothing', () => {
  const w = world();
  const h = host(w);
  const pin = freeze(w, { filters: { 'stat.max': atLeast(50) } });
  const noList = { ...h, liveMembers: () => ({ missing: 'GeneratorList' }) };
  const result = pinMembers(pin, noList);
  assert.deepEqual(result.members, ['SAMPLE_GEN_1', 'SAMPLE_GEN_2']);
  assert.match(
    result.fallback,
    /GeneratorList is not loaded: drawn with the members it was pinned with/,
  );
  assert.equal(result.entry, 0, 'about the first filter that narrows the bucket');
});

ok('a fallback names the entry it is about, beside entries that were tested', () => {
  const w = world();
  const pin = freeze(w, {
    filters: {
      'stat.max': atLeast(50),
      'list.Area Name': { kind: 'values', values: ['SAMPLE_AREA_1'] },
    },
  });
  w.columns.delete('list.Area Name');
  const result = pinMembers(pin, host(w));
  const at = pin.filterContext.findIndex((entry) => entry.key === 'list.Area Name');
  assert.equal(result.entry, at);
  assert.match(result.fallback, /Area Name/);
});

ok('the view carries the pin\u2019s kind, and the cache tells two kinds apart', () => {
  const w = world();
  const h = host(w);
  const pin = freeze(w, { filters: { 'stat.max': atLeast(50) } });
  members(pin, h);
  assert.ok(h.calls.every((call) => call.view.kind === 'generator'));
  w.buckets.set(`bus|${BUCKET}`, w.buckets.get(`generator|${BUCKET}`));
  const asBus = withRowId({ ...pin, kind: 'bus' });
  members(asBus, h);
  assert.equal(h.calls.at(-1).view.kind, 'bus', 'asked again, not answered from the generator');
});

ok('a bound that is not finite is frozen as filter: null, never as unbounded', () => {
  const w = world();
  for (const bound of [Infinity, NaN]) {
    const pin = freeze(w, { filters: { 'stat.max': { kind: 'range', min: bound, max: null } } });
    assert.equal(pin.filterContext[0].filter, null, `a ${bound} bound`);
    assert.ok('fallback' in pinMembers(pin, host(w)), 'drawn from its stored members');
  }
});

ok('a sentence names the Case by its label now, and a list attribute names no variable', () => {
  const w = world();
  const pin = freeze(w, {
    filters: {
      'stat.max': atLeast(50),
      'list.Area Name': { kind: 'values', values: ['SAMPLE_AREA_1'] },
    },
  });
  const labels = { labelOfName: (name) => `${name} (renamed)` };
  w.columns.delete('stat.max');
  assert.equal(
    pinMembers(pin, host(w), labels).fallback,
    `Max ≥ 50 was chosen in SAMPLE_CASE_A (renamed) on ${ENERGY}, and the Max column is not ` +
      'loaded: drawn with the members it was pinned with.',
  );
  w.columns.add('stat.max');
  w.columns.delete('list.Area Name');
  assert.equal(
    pinMembers(pin, host(w), labels).fallback,
    'Area Name is SAMPLE_AREA_1 was chosen in SAMPLE_CASE_A (renamed), and the ' +
      'Area Name column is not loaded: drawn with the members it was pinned with.',
  );
});

ok('a Bus bucket is matched by its numeric ids', () => {
  const w = world();
  const pin = withRowId({
    kind: 'bus',
    caseId: 'c1',
    slotKey: 'bus Load (MW)',
    entity: 'SAMPLE_ZONE_N',
    variable: LOAD,
    unit: 'MW',
    axisIndex: -1,
    groupBy: 'Zone',
    groupValue: 'SAMPLE_ZONE_N',
    members: [101],
    filterContext: [
      {
        key: 'stat.max',
        label: 'Max',
        constraint: '≥ 500',
        filter: atLeast(500),
        chosenOn: { variable: LOAD, unit: 'MW', case: 'SAMPLE_CASE_A' },
      },
    ],
  });
  assert.deepEqual(members(pin, host(w)), [101, 103]);
});

ok(
  'a membership-column filter re-derives when the host revision moves, and is held until it does',
  () => {
    const w = world();
    const pin = freeze(w, {
      filters: { 'list.Generator Groups': { kind: 'values', values: ['SAMPLE_GG'] } },
    });
    assert.equal(pin.filterContext[0].chosenOn, undefined, 'a list attribute is not stamped');
    const h = host(w);
    assert.deepEqual(members(pin, h), ['SAMPLE_GEN_1']);
    w.attrs['list.Generator Groups'].SAMPLE_GEN_3 = 'SAMPLE_GG';
    assert.deepEqual(members(pin, h), ['SAMPLE_GEN_1'], 'cached: the revision has not moved');
    h.bump();
    assert.deepEqual(members(pin, h), ['SAMPLE_GEN_1', 'SAMPLE_GEN_3']);
  },
);

ok('a pin frozen under July is tested over July, whatever hours are shown now', () => {
  const w = world();
  const pin = freeze(w, { filters: { 'stat.max': atLeast(500) }, shown: JULY });
  assert.deepEqual(pin.members, [], 'no unit reaches 500 in July');
  const h = host(w);
  assert.deepEqual(members(pin, h), []);
  assert.equal(filtersKey(h.calls[0].view.hours), filtersKey(JULY));
});

ok('one bucket and filter over July and over every hour are two answers from one host', () => {
  const w = world();
  const h = host(w);
  const overJuly = freeze(w, { filters: { 'stat.max': atLeast(500) }, shown: JULY });
  const overAll = freeze(w, { filters: { 'stat.max': atLeast(500) } });
  assert.deepEqual(members(overJuly, h), []);
  assert.deepEqual(members(overAll, h), ['SAMPLE_GEN_1']);
  assert.notEqual(overJuly.id, overAll.id, 'and two pins');
});

ok('chosen hours the Case no longer holds draw the saved members and say so', () => {
  const w = world();
  const pin = freeze(w, { filters: { 'stat.max': atLeast(50) }, shown: JULY });
  w.noJuly.add('SAMPLE_CASE_A');
  assert.deepEqual(pinMembers(pin, host(w)), {
    members: ['SAMPLE_GEN_1', 'SAMPLE_GEN_2'],
    fallback:
      `Max ≥ 50 was chosen in SAMPLE_CASE_A over ${filtersLabel(JULY)}, ` +
      'and SAMPLE_CASE_A has none of those hours: drawn with the members it was pinned with.',
    entry: 0,
  });
});

ok('a narrowing by a list attribute alone, pinned under July, is tested over every hour', () => {
  const w = world();
  const pin = freeze(w, {
    filters: { 'list.Area Name': { kind: 'values', values: ['SAMPLE_AREA_1'] } },
    shown: JULY,
  });
  const h = host(w);
  assert.deepEqual(members(pin, h), ['SAMPLE_GEN_1', 'SAMPLE_GEN_3']);
  assert.equal(filtersKey(h.calls[0].view.hours), filtersKey(EVERY));
  assert.equal(h.calls[0].view.caseName, 'SAMPLE_CASE_A', 'in the pin’s own Case');
});

// ------------------------------------------------------- under a Condition

const HOT = {
  ...EVERY,
  condition: {
    id: 'calc-1',
    name: 'Hot',
    testedOn: 'SAMPLE_CASE_A 2030',
    span: { firstYear: 2030, numYears: 1 },
    keep: new Uint8Array(8784).fill(1),
    key: 't1',
  },
};
const AREA_1 = { kind: 'values', values: ['SAMPLE_AREA_1'] };
const FROZEN = 'was chosen under Condition Hot: drawn with the members it was pinned with.';
const NAMES = { nameOf: () => 'SAMPLE_CASE_A', labelOfName: (name) => name };

ok('a stat filter pinned under a Condition freezes the pin; an attribute beside it stays', () => {
  const w = world();
  const filters = { 'list.Area Name': AREA_1, 'stat.max': atLeast(50) };
  const pin = freeze(w, { filters, shown: HOT });
  const entry = (key) => pin.filterContext.find((one) => one.key === key);
  assert.equal(entry('stat.max').filter, null);
  assert.equal(entry('stat.max').condition, 'Hot');
  assert.equal(entry('stat.max').chosenOn.hours, undefined, 'the Condition is in no saved hours');
  assert.deepEqual(entry('list.Area Name').filter, AREA_1);
  assert.equal('condition' in entry('list.Area Name'), false);
  assert.match(pin.id, /\| m=/);
  // The bucket grows by a unit that passes both: a frozen pin does not take it.
  w.buckets.get(`generator|${BUCKET}`).push('SAMPLE_GEN_4');
  w.max[`${ENERGY}|false|*`].SAMPLE_GEN_4 = 600;
  w.attrs['list.Area Name'].SAMPLE_GEN_4 = 'SAMPLE_AREA_1';
  const result = pinMembers(pin, host(w));
  assert.deepEqual(result, {
    members: ['SAMPLE_GEN_1'],
    fallback: `Max ≥ 50 ${FROZEN}`,
    entry: pin.filterContext.findIndex((one) => one.key === 'stat.max'),
  });
});

ok('an attribute filter alone under a Condition keeps its id and stays live', () => {
  const w = world();
  const filters = { 'list.Area Name': AREA_1 };
  const pin = freeze(w, { filters, shown: HOT });
  assert.equal(pin.id, freeze(w, { filters }).id, 'the id it has with no Condition on');
  assert.match(pin.id, /\| f=/);
  w.buckets.get(`generator|${BUCKET}`).push('SAMPLE_GEN_4');
  w.attrs['list.Area Name'].SAMPLE_GEN_4 = 'SAMPLE_AREA_1';
  assert.deepEqual(members(pin, host(w)), ['SAMPLE_GEN_1', 'SAMPLE_GEN_3', 'SAMPLE_GEN_4']);
});

ok('two stat filters under a Condition both say it, and neither claims all hours', () => {
  const w = world();
  // The Hours column is stamped like a stat, so it is frozen like one.
  w.columns.add('stat.n');
  const pin = freeze(w, { filters: { 'stat.max': atLeast(50) }, shown: HOT });
  const [max] = pin.filterContext;
  const two = { ...pin, filterContext: [max, { ...max, key: 'stat.n', label: 'Hours' }] };
  const told = (shown) => pinFilters(two, pinMembers(two, host(w)), NAMES, shown);
  assert.deepEqual(told(HOT), [
    { label: `Max ≥ 50 ${FROZEN}`, constraint: '' },
    { label: 'Hours', constraint: '≥ 50 (chosen under Condition Hot)' },
  ]);
  assert.equal(
    told(JULY)[1].constraint,
    '≥ 50 (chosen over all hours, under Condition Hot)',
    'the other hours still differ from the ones shown',
  );
  const frozen = freeze(w, {
    filters: { 'stat.max': atLeast(50), 'stat.n': atLeast(0) },
    shown: HOT,
  });
  for (const entry of frozen.filterContext) {
    assert.equal(entry.filter, null, entry.key);
    assert.equal(entry.condition, 'Hot', entry.key);
  }
});

ok('a restore then a save keeps `condition`; anything but text is ignored', () => {
  const w = world();
  const pin = freeze(w, { filters: { 'stat.max': atLeast(50) }, shown: HOT });
  const trip = (ref) => {
    const saved = JSON.parse(JSON.stringify(savePins([{ ref, color: '#123456' }], ['c1'])));
    const restored = restorePins(saved, [{ id: 'c1', name: 'SAMPLE_CASE_A' }]);
    assert.deepEqual(JSON.parse(JSON.stringify(savePins(restored, ['c1']))), saved);
    return restored[0].ref;
  };
  const back = trip(pin);
  assert.equal(back.id, pin.id);
  assert.equal(back.filterContext[0].condition, 'Hot');
  assert.equal(pinMembers(back, host(w)).fallback, `Max ≥ 50 ${FROZEN}`);
  for (const bad of [7, null, {}, ['Hot'], true]) {
    const odd = trip({ ...pin, filterContext: [{ ...pin.filterContext[0], condition: bad }] });
    assert.match(pinMembers(odd, host(w)).fallback, /saved filter could not be read/);
    assert.doesNotMatch(pinnedConstraint(odd.filterContext[0], odd, NAMES, HOT), /Condition/);
  }
});

ok('a pin frozen with no Condition does not move when one is turned on', () => {
  const w = world();
  const pin = freeze(w, { filters: { 'stat.max': atLeast(50) } });
  assert.deepEqual(pinMembers(pin, host(w)), { members: ['SAMPLE_GEN_1', 'SAMPLE_GEN_2'] });
  assert.equal(
    pinnedConstraint(pin.filterContext[0], pin, NAMES, HOT),
    '≥ 50 (chosen over all hours)',
  );
});

console.log(`\n${passed} checks passed.`);
