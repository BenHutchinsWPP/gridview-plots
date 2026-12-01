// tests/test_draw.mjs — the buffer a pinned row draws into, per kind.
//
// `src/app/draw.ts` hands every drawn line a reused buffer from a pool, and
// the line's `values` are a VIEW of it. So the pool key is an identity: two
// pins that build the same key share one buffer, the second resolve
// overwrites the first, and the pane shows two lines with the second one's
// numbers under both names. Nothing is thrown and both lines look plausible,
// which is why it is asserted here by value and not left to a reader.
//
// The properties:
//
//   * **Two groups of one slot are two buffers.** A group row's `entity` is
//     its NAME. Bus keyed on `Number(entity)`, which is NaN for every group,
//     so every Bus group pinned from one table drew the last one resolved.
//   * **A group is not the path it is named after.** Interface keyed on the
//     bare name, so a group called `P01` and path `P01` were one buffer.
//   * **The same group under two filters is two buffers.** A narrowed group
//     carries its frozen members, and the pin id already separates it from
//     the unfiltered one; the buffer key has to as well.
//   * **Two metrics of one Area are two buffers.** One Area slot holds every
//     metric, so the slot does not separate them and the quantity must.
//   * **A unit drawn as % of range beside itself in MW is two buffers.**
//   * **An export borrows no drawn buffer.** The hourly download resolves
//     through the same draw into a one-set pool, writes the drawn numbers,
//     and leaves the drawn pool's keys and contents where they were.
//   * **No kind builds a key.** The four above were each one kind's hand-built
//     key forgetting a term; `resolveDraw` now builds it once from the ref, and
//     the text check at the bottom keeps a per-kind resolver from naming one.
//
// Run:  node tests/test_draw.mjs

import assert from 'node:assert/strict';
import './test_loader.mjs';

const { YEAR_SLOT_HOURS: H } = await import('../src/model/calendar.ts');
const { resolveDraws } = await import('../src/app/draw.ts');
const { createSeriesPool } = await import('../src/series/pool.ts');
const { readFileSync } = await import('node:fs');
const { rowKeyOf } = await import('../src/model/case-model.ts');
const { BUS_GROUP_BY, clearBusGroups, setBusMembership } =
  await import('../src/tables/bus/groups.ts');
const { INTERFACE_GROUP_BY, clearInterfaceGroups, setInterfaceMembership } =
  await import('../src/tables/interface/groups.ts');

function ok(label) {
  console.log(`ok - ${label}`);
}

const NO_FILTERS = {
  years: null,
  dates: null,
  hoursOfDay: null,
  daysOfWeek: null,
  seasons: null,
  tou: null,
};

/** One plane per entity, each a constant, so a line's first hour names it. */
function planes(count, levels) {
  const cube = new Float32Array(count * H);
  levels.forEach((level, index) => cube.fill(level, index * H, (index + 1) * H));
  return { cube, presence: new Uint8Array(count).fill(1) };
}

function context(rows) {
  return {
    filters: NO_FILTERS,
    caseLabel: rows.caseLabel ?? (() => 'Winter'),
    areaCases: () => rows.area ?? [],
    interfaceRows: () => rows.interface ?? [],
    busRows: () => rows.bus ?? [],
    generatorRows: () => rows.generator ?? [],
    busNames: () => new Map(),
    busKv: () => null,
    interfaceRange: rows.interfaceRange ?? (() => ({})),
    narrowedMembers: rows.narrowedMembers ?? (() => undefined),
    lines: createSeriesPool(),
  };
}

const row = (slotKey, data) => ({
  key: rowKeyOf('case-1', slotKey),
  caseId: 'case-1',
  slotKey,
  label: 'Winter',
  data,
});

const pin = (ref) => ({ ref, color: '#000', dashed: false });

{
  const bus = {
    ...planes(3, [10, 20, 50]),
    buses: Int32Array.from([101, 102, 103]),
    names: ['ALDER', 'BIRCH', 'CEDAR'],
    tou: new Uint8Array(H),
    sourceColumns: [101, 102, 103],
    firstYear: 2035,
    numYears: 1,
    quantity: 'Unserved Load (MWh)',
  };
  setBusMembership(
    new Map([
      ['West', [101, 102]],
      ['East', [103]],
    ]),
  );
  const group = (name) => ({
    id: `case-1 | bus | ${BUS_GROUP_BY}=${name}`,
    kind: 'bus',
    caseId: 'case-1',
    slotKey: 'bus',
    entity: name,
    variable: bus.quantity,
    unit: 'MWh',
    axisIndex: -1,
    groupBy: BUS_GROUP_BY,
    groupValue: name,
  });
  const [west, east] = resolveDraws(context({ bus: [row('bus', bus)] }), [
    pin(group('West')),
    pin(group('East')),
  ]);
  assert.notEqual(west.values, east.values, 'two bus groups never share a buffer');
  assert.equal(west.values[0], 30, 'West is 10 + 20, not whichever group resolved last');
  assert.equal(east.values[0], 50);
  ok('two bus groups pinned from one table draw their own numbers');
  // A figure is frozen when exported, so its key counts the members the line
  // summed; the pin's own label cannot (an unfiltered group is live).
  assert.equal(west.facets.figureSubject, `${BUS_GROUP_BY} = West (2 buses)`);
  assert.equal(east.facets.figureSubject, `${BUS_GROUP_BY} = East (1 bus)`);
  assert.ok(!/buses/.test(west.detail), 'the drawn label names no count');
  ok('a bus group’s figure key counts the buses it summed, and its label does not');
  clearBusGroups();
}

{
  const iface = {
    ...planes(2, [100, 7]),
    interfaces: ['P01', 'P02'],
    tou: new Uint8Array(H),
    sourceColumns: ['P01', 'P02'],
    firstYear: 2035,
    numYears: 1,
    quantity: 'Power Flow (MW)',
    unit: 'MW',
  };
  setInterfaceMembership(
    new Map([
      [
        'P01',
        [
          { name: 'P01', direction: 'forward' },
          { name: 'P02', direction: 'forward' },
        ],
      ],
    ]),
  );
  const base = {
    kind: 'interface',
    caseId: 'case-1',
    slotKey: 'interface:Power Flow (MW)',
    variable: iface.quantity,
    unit: 'MW',
    axisIndex: -1,
  };
  const path = { ...base, id: 'path', entity: 'P01' };
  const group = {
    ...base,
    id: 'group',
    entity: 'P01',
    groupBy: INTERFACE_GROUP_BY,
    groupValue: 'P01',
  };
  const narrowed = { ...group, id: 'group-narrowed', members: ['P02'] };
  const [onePath, whole, part] = resolveDraws(context({ interface: [row(base.slotKey, iface)] }), [
    pin(path),
    pin(group),
    pin(narrowed),
  ]);
  assert.equal(onePath.values[0], 100, 'the path is its own plane');
  assert.equal(whole.values[0], 107, 'the group named after it is the sum of both');
  assert.equal(part.values[0], 7, 'and the same group narrowed to P02 is P02 alone');
  assert.equal(new Set([onePath.values, whole.values, part.values]).size, 3);
  ok('an interface group is neither the path it is named after nor itself under a filter');
  assert.equal(whole.facets.figureSubject, 'P01', 'a boundary is its group name alone');
  assert.equal(part.facets.figureSubject, 'P01', 'narrowed too: no count, no column');
  assert.equal(onePath.facets.figureSubject, undefined, 'a path keeps its subject');
  ok('an interface group’s figure key is the name its author gave it');

  // % of range: a path asks for its own limits in its own Case and year; a
  // group asks for each member's, and divides by their sum.
  const asked = [];
  const ranged = context({
    interface: [row(base.slotKey, iface)],
    interfaceRange: (caseId, name, year) => {
      asked.push([caseId, name, year]);
      return { upper: name === 'P01' ? 200 : 14 };
    },
  });
  const [pathPct, groupPct, partPct] = resolveDraws(ranged, [
    pin({ ...path, id: 'path-pct', perUnit: true }),
    pin({ ...group, id: 'group-pct', perUnit: true }),
    pin({ ...narrowed, id: 'narrowed-pct', perUnit: true }),
  ]);
  assert.deepEqual(asked.slice(0, 3), [
    ['case-1', 'P01', 2035],
    ['case-1', 'P01', 2035],
    ['case-1', 'P02', 2035],
  ]);
  assert.equal(pathPct.values[0], 50, '100 over its limit of 200');
  assert.ok(pathPct.detail.endsWith('% of limit'), pathPct.detail);
  assert.ok(Math.abs(groupPct.values[0] - (107 / 214) * 100) < 1e-3, `${groupPct.values[0]}`);
  assert.ok(groupPct.detail.endsWith('% of summed limits'), groupPct.detail);
  assert.equal(partPct.values[0], 50, 'the frozen member alone: 7 over its 14');
  ok('a pinned path draws as a % of its limit, and a group as a % of its summed limits');

  // A member with no limit: the group has none, and says it used its peak.
  const unrated = context({
    interface: [row(base.slotKey, iface)],
    interfaceRange: (_caseId, name) => (name === 'P01' ? { upper: 200 } : {}),
  });
  const [peakPct] = resolveDraws(unrated, [pin({ ...group, id: 'group-peak', perUnit: true })]);
  assert.equal(peakPct.values[0], 100);
  assert.ok(peakPct.detail.endsWith('% of peak'), peakPct.detail);
  ok('a group with an unrated member divides by its peak, and the label says so');
  clearInterfaceGroups();
}

{
  // % of range over a two-year span: the monthly limits repeat in each year,
  // so every year is divided by its limit. P01 is 100 in year one and 300 in
  // year two; P02 7 and 21. Year one alone would read 50% in both years.
  const { rangeLimitsOf } = await import('../src/limits/draw.ts');
  const YEARS = 2;
  const cube = new Float32Array(2 * YEARS * H);
  [
    [100, 300],
    [7, 21],
  ].forEach((levels, index) =>
    levels.forEach((level, year) =>
      cube.fill(level, (index * YEARS + year) * H, (index * YEARS + year + 1) * H),
    ),
  );
  const iface = {
    cube,
    presence: new Uint8Array(2).fill(1),
    interfaces: ['P01', 'P02'],
    tou: new Uint8Array(YEARS * H),
    sourceColumns: ['P01', 'P02'],
    firstYear: 2035,
    numYears: YEARS,
    quantity: 'Power Flow (MW)',
    unit: 'MW',
  };
  setInterfaceMembership(
    new Map([
      [
        'Both',
        [
          { name: 'P01', direction: 'forward' },
          { name: 'P02', direction: 'forward' },
        ],
      ],
    ]),
  );
  const monthly = (value) => ({ max: new Float32Array(12).fill(value) });
  const limits = { P01: monthly(200), P02: monthly(14) };
  const asked = [];
  const ranged = context({
    interface: [row('interface:Power Flow (MW)', iface)],
    interfaceRange: (_caseId, name, year, numYears) => {
      asked.push([name, year, numYears]);
      return rangeLimitsOf(limits[name], year, numYears);
    },
  });
  const base = {
    kind: 'interface',
    caseId: 'case-1',
    slotKey: 'interface:Power Flow (MW)',
    variable: iface.quantity,
    unit: 'MW',
    axisIndex: -1,
    perUnit: true,
  };
  const [pathPct, groupPct] = resolveDraws(ranged, [
    pin({ ...base, id: 'span-path', entity: 'P01' }),
    pin({
      ...base,
      id: 'span-group',
      entity: 'Both',
      groupBy: INTERFACE_GROUP_BY,
      groupValue: 'Both',
    }),
  ]);
  assert.deepEqual(asked[0], ['P01', 2035, YEARS], 'the limits span the table');
  assert.equal(pathPct.values.length, YEARS * H);
  assert.equal(pathPct.values[5], 50, 'year one: 100 over 200');
  assert.equal(pathPct.values[H + 5], 150, 'year two: 300 over the same 200');
  assert.ok(pathPct.detail.endsWith('% of limit'), pathPct.detail);
  assert.ok(Math.abs(groupPct.values[5] - 50) < 1e-3, 'year one: 107 over 214');
  assert.ok(Math.abs(groupPct.values[H + 5] - 150) < 1e-3, 'year two: 321 over 214');
  assert.ok(groupPct.detail.endsWith('% of summed limits'), groupPct.detail);
  ok('a two-year path and group draw as a % of their limits in every year');
  clearInterfaceGroups();
}

{
  // One Area slot, two metrics of one area: plane (area 0, metric m).
  const area = {
    ...planes(2, [300, 120]),
    areas: ['SAMPLE_NORTH'],
    metrics: ['Generation (MWh)', 'Load (MWh)'],
    presence: new Uint8Array(2).fill(1),
    tou: new Uint8Array(H),
    sourceColumns: [],
    firstYear: 2035,
    numYears: 1,
  };
  const owner = { id: 'case-1', name: 'Winter', color: '#000', data: area };
  const metric = (variable) => ({
    id: `case-1 | area  | SAMPLE_NORTH | ${variable}`,
    kind: 'area',
    caseId: 'case-1',
    slotKey: 'area ',
    entity: 'SAMPLE_NORTH',
    variable,
    unit: 'MWh',
    axisIndex: 0,
  });
  const [gen, load] = resolveDraws(context({ area: [owner] }), [
    pin(metric('Generation (MWh)')),
    pin(metric('Load (MWh)')),
  ]);
  assert.notEqual(gen.values, load.values, 'two metrics of one area never share a buffer');
  assert.equal(gen.values[0], 300);
  assert.equal(load.values[0], 120);
  ok('two metrics of one area pinned from one slot draw their own numbers');
}

{
  // A two-year Area and Bus line: the drawn values and stats are the whole
  // span, year two differing from year one.
  const twoYears = (count, byYear) => {
    const cube = new Float32Array(count * 2 * H);
    byYear.forEach((levels, index) =>
      levels.forEach((level, year) =>
        cube.fill(level, (index * 2 + year) * H, (index * 2 + year + 1) * H),
      ),
    );
    return { cube, presence: new Uint8Array(count).fill(1) };
  };
  const area = {
    ...twoYears(2, [
      [300, 500],
      [120, 140],
    ]),
    areas: ['SAMPLE_NORTH'],
    metrics: ['Generation (MWh)', 'Load (MWh)'],
    tou: new Uint8Array(2 * H),
    sourceColumns: [],
    firstYear: 2036,
    numYears: 2,
  };
  const bus = {
    ...twoYears(1, [[10, 30]]),
    buses: Int32Array.from([101]),
    names: ['ALDER'],
    tou: new Uint8Array(2 * H),
    sourceColumns: [101],
    firstYear: 2036,
    numYears: 2,
    quantity: 'Unserved Load (MWh)',
  };
  const [load, alder] = resolveDraws(
    context({
      area: [{ id: 'case-1', name: 'Winter', color: '#000', data: area }],
      bus: [row('bus', bus)],
    }),
    [
      pin({
        id: 'span-load',
        kind: 'area',
        caseId: 'case-1',
        slotKey: 'area ',
        entity: 'SAMPLE_NORTH',
        variable: 'Load (MWh)',
        unit: 'MWh',
        axisIndex: 0,
      }),
      pin({
        id: 'span-bus',
        kind: 'bus',
        caseId: 'case-1',
        slotKey: 'bus',
        entity: '101',
        variable: bus.quantity,
        unit: 'MWh',
        axisIndex: 0,
      }),
    ],
  );
  assert.equal(load.values.length, 2 * H);
  assert.equal(load.values[H + 5], 140, "the Load plane's second year");
  assert.equal(load.stats.max, 140);
  assert.equal(alder.values[2 * H - 1], 30);
  const real = (10 * H + 30 * (H - 24)) / (2 * H - 24);
  assert.ok(Math.abs(alder.stats.mean - real) < 1e-9, 'the mean of every real hour');
  ok('a two-year Area and Bus line draw and summarise every year');
}

{
  const gen = {
    ...planes(1, [40]),
    generators: ['SAMPLE_UNIT_1'],
    tou: new Uint8Array(H),
    sourceColumns: ['SAMPLE_UNIT_1'],
    firstYear: 2035,
    numYears: 1,
    quantity: 'Generation (MW)',
  };
  const slotKey = 'generator Generation (MW)';
  const unit = (perUnit) => ({
    id: `case-1 | ${slotKey} | SAMPLE_UNIT_1${perUnit ? ' | p.u.' : ''}`,
    kind: 'generator',
    caseId: 'case-1',
    slotKey,
    entity: 'SAMPLE_UNIT_1',
    variable: gen.quantity,
    unit: 'MW',
    axisIndex: 0,
    ...(perUnit ? { perUnit: true } : {}),
  });
  const [absolute, perUnit] = resolveDraws(context({ generator: [row(slotKey, gen)] }), [
    pin(unit(false)),
    pin(unit(true)),
  ]);
  assert.notEqual(absolute.values, perUnit.values, 'MW and % of range never share a buffer');
  assert.equal(absolute.values[0], 40, 'the MW line is the unit in MW');
  assert.equal(perUnit.values[0], 100, 'and the % of range line is it over its own peak');
  assert.equal(perUnit.unit, '%');
  assert.ok(perUnit.detail.endsWith('% of peak'), perUnit.detail);
  ok('one generator drawn as % of range beside itself in MW draws two series, named by divisor');
}

{
  // The shape, not only the values: the key is built in ONE place. A per-kind
  // resolver that names a key again is how the next kind forgets a term.
  const source = readFileSync(new URL('../src/app/draw.ts', import.meta.url), 'utf8');
  const calls = [...source.matchAll(/\.for\(/g)];
  assert.equal(calls.length, 1, 'draw.ts asks a pool for a buffer exactly once');
  const resolverBodies = source
    .split(/\nfunction resolve(?:Area|Interface|Bus|Generator)Draw/)
    .slice(1);
  assert.equal(resolverBodies.length, 4, 'the four kind resolvers are where this test looks');
  for (const body of resolverBodies) {
    assert.doesNotMatch(body.split('\n}\n')[0], /\.for\(|groupSubject|bufferKey/);
  }
  ok('no per-kind resolver builds or asks for its own buffer');
}

{
  // The pool holds only what the last resolve drew: cycling pins through
  // variables would otherwise keep one buffer set per step until the Case goes.
  const lines = createSeriesPool();
  const first = lines.for(H, 'a');
  lines.for(H, 'b');
  lines.sweep();
  assert.equal(lines.for(H, 'a'), first, 'a key asked for since the last sweep is kept');
  lines.sweep();
  lines.sweep();
  assert.notEqual(lines.for(H, 'a'), first, 'a key not asked for is dropped at the sweep');

  const ctx = context({});
  const stale = ctx.lines.for(H, 'stale');
  resolveDraws(ctx, []); // the render that drew it
  resolveDraws(ctx, []); // the render that did not
  assert.notEqual(ctx.lines.for(H, 'stale'), stale, 'resolving an empty set frees every buffer');
  ok('the line pool holds only what the last resolve drew');
}

{
  // A set is one plane of its table long, every year of the span. A key whose
  // table now spans another number of years gets a new set rather than one
  // read past its end, and two Cases of different spans in one draw each get
  // their own length.
  const lines = createSeriesPool();
  const one = lines.for(H, 'a');
  assert.equal(lines.for(H, 'a'), one, 'the same length reuses the set');
  const two = lines.for(2 * H, 'a');
  assert.notEqual(two, one, 'another length replaces it');
  for (const buffer of Object.values(two)) assert.equal(buffer.length, 2 * H);

  const busTable = (numYears) => ({
    cube: new Float32Array(numYears * H).fill(10),
    presence: Uint8Array.of(1),
    buses: Int32Array.of(101),
    names: ['ALDER'],
    tou: new Uint8Array(numYears * H),
    sourceColumns: [101],
    firstYear: 2035,
    numYears,
    quantity: 'Unserved Load (MWh)',
  });
  const busRow = (caseId, numYears) => ({
    key: rowKeyOf(caseId, 'bus'),
    caseId,
    slotKey: 'bus',
    label: caseId,
    data: busTable(numYears),
  });
  const ref = (caseId) => ({
    id: `${caseId} | bus | 101`,
    kind: 'bus',
    caseId,
    slotKey: 'bus',
    entity: 101,
    variable: 'Unserved Load (MWh)',
    unit: 'MWh',
    axisIndex: 0,
  });
  const [single, span] = resolveDraws(
    context({ bus: [busRow('case-1', 1), busRow('case-2', 2)] }),
    [pin(ref('case-1')), pin(ref('case-2'))],
  );
  assert.equal(single.values.length, H, 'a one-year Case draws one slot');
  assert.equal(span.values.length, 2 * H, 'a two-year Case draws both years');
  ok('a line buffer is its own table plane long, whatever span another Case has');
}

{
  // The legend reads a frozen filter the way the Selected tab does: with what
  // it was chosen on, once the pin no longer shows that.
  const { setGroupings } = await import('../src/tables/area/groupings.ts');
  setGroupings('Name,Grouping\nAREA_AV,North\nAREA_NV,North');
  const metrics = ['Load (MWh)', 'Generation (MWh)'];
  const data = {
    cube: new Float32Array(2 * 2 * H).fill(1),
    areas: ['AREA_AV', 'AREA_NV'],
    metrics,
    presence: new Uint8Array(4).fill(1),
    tou: new Uint8Array(H),
    sourceColumns: ['Name', ...metrics],
    firstYear: 2035,
    numYears: 1,
  };
  const ref = {
    id: 'north',
    kind: 'area',
    caseId: 'case-1',
    slotKey: 'area',
    entity: 'North',
    variable: 'Generation (MWh)',
    unit: 'MWh',
    axisIndex: -1,
    groupBy: 'Group',
    groupValue: 'North',
    members: ['AREA_AV', 'AREA_NV'],
    filterContext: [
      {
        key: 'stat.max',
        label: 'Max',
        constraint: '≥ 500',
        chosenOn: { variable: 'Load (MWh)', unit: 'MWh' },
      },
    ],
  };
  const [line] = resolveDraws(
    context({ area: [{ id: 'case-1', name: 'Winter', color: '#000', data }] }),
    [pin(ref)],
  );
  assert.match(line.detail, /Max ≥ 500 \(chosen on Load \(MWh\)\)/, line.detail);
  ok('the legend names what a switched pin’s filter was chosen on');
  assert.equal(line.facets.figureSubject, 'Group = North (2 areas)');
  ok('an area group’s figure key counts the areas it combined');
}

{
  // The hourly download resolves through the same draw into a pool of its
  // own. What it writes is the drawn line, hour for hour (a "% of range"
  // line as its ratio), and the drawn pool keeps its keys and contents.
  const { resolveDraw } = await import('../src/app/draw.ts');
  const { createScratchPool } = await import('../src/series/pool.ts');
  const { exportHourly } = await import('../src/app/hourly-export.ts');

  /** One plane per entity, varying by hour so a copy error shows. */
  const varying = (count, levels) => {
    const cube = new Float32Array(count * H);
    levels.forEach((level, index) => {
      for (let hour = 0; hour < H; hour++) cube[index * H + hour] = level + (hour % 24) * 1.25;
    });
    return { cube, presence: new Uint8Array(count).fill(1) };
  };
  const area = {
    ...varying(2, [300, 120]),
    areas: ['SAMPLE_NORTH'],
    metrics: ['Generation (MWh)', 'Load (MWh)'],
    presence: new Uint8Array(2).fill(1),
    tou: new Uint8Array(H),
    sourceColumns: [],
    firstYear: 2035,
    numYears: 1,
  };
  const bus = {
    ...varying(2, [10, -20]),
    buses: Int32Array.from([101, 102]),
    names: ['ALDER', 'BIRCH'],
    tou: new Uint8Array(H),
    sourceColumns: [101, 102],
    firstYear: 2035,
    numYears: 1,
    quantity: 'Unserved Load (MWh)',
  };
  const iface = {
    ...varying(1, [-40]),
    interfaces: ['P01'],
    tou: new Uint8Array(H),
    sourceColumns: ['P01'],
    firstYear: 2035,
    numYears: 1,
    quantity: 'Power Flow (MW)',
    unit: 'MW',
  };
  const gen = {
    ...varying(1, [40]),
    generators: ['SAMPLE_UNIT_1'],
    tou: new Uint8Array(H),
    sourceColumns: ['SAMPLE_UNIT_1'],
    firstYear: 2035,
    numYears: 1,
    quantity: 'Generation (MW)',
  };
  const ctx = context({
    area: [{ id: 'case-1', name: 'Winter', color: '#000', data: area }],
    bus: [row('bus', bus)],
    interface: [row('interface:Power Flow (MW)', iface)],
    generator: [row('generator Generation (MW)', gen)],
    interfaceRange: () => ({ upper: 100, lower: -80 }),
  });
  const base = { caseId: 'case-1' };
  const refs = [
    {
      ...base,
      kind: 'area',
      slotKey: 'area ',
      entity: 'SAMPLE_NORTH',
      variable: 'Load (MWh)',
      unit: 'MWh',
      axisIndex: 0,
    },
    {
      ...base,
      kind: 'bus',
      slotKey: 'bus',
      entity: 102,
      variable: bus.quantity,
      unit: 'MWh',
      axisIndex: 1,
    },
    {
      ...base,
      kind: 'interface',
      slotKey: 'interface:Power Flow (MW)',
      entity: 'P01',
      variable: iface.quantity,
      unit: 'MW',
      axisIndex: 0,
    },
    {
      ...base,
      kind: 'generator',
      slotKey: 'generator Generation (MW)',
      entity: 'SAMPLE_UNIT_1',
      variable: gen.quantity,
      unit: 'MW',
      axisIndex: 0,
    },
  ].flatMap((ref) => [
    { ...ref, id: `${ref.kind}` },
    { ...ref, id: `${ref.kind} | p.u.`, perUnit: true },
  ]);
  // A month filter, so masked hours are in play.
  ctx.filters = { ...NO_FILTERS, dates: [{ start: 0, end: 30 }] };
  const drawn = resolveDraws(
    ctx,
    refs.map((ref) => pin(ref)),
  );
  const held = drawn.map((line) => line.values);
  const copies = drawn.map((line) => line.values.slice());

  const exportCtx = { ...ctx, lines: createScratchPool() };
  const parts = await exportHourly(
    {
      resolve: (ref) => resolveDraw(exportCtx, pin(ref)),
      // Every table here states 2035: long writes no Feb 29 rows for it.
      spanOfRow: () => ({ firstYear: 2035, numYears: 1 }),
      progress: () => {},
      nextFrame: async () => {},
      confirm: async () => true,
    },
    { layout: 'long', refs, descriptor: [], notes: [] },
  );
  const lines = parts.join('').split('\n');
  const rows = lines.slice(lines.indexOf('Series,Month,Day,HE,HourOfYear,Value') + 1, -1);
  const perSeries = H - 24;
  assert.equal(rows.length, refs.length * perSeries);
  refs.forEach((ref, i) => {
    const values = drawn[i].values;
    assert.equal(drawn[i].unit, ref.perUnit ? '%' : ref.unit);
    for (let row = 0; row < perSeries; row++) {
      const hour = row < 1416 ? row : row + 24;
      const fields = rows[i * perSeries + row].split(',');
      assert.equal(Number(fields.at(-2)), hour, `${ref.id} row ${row} is slot hour ${hour}`);
      const cell = fields.at(-1);
      if (Number.isNaN(values[hour])) {
        assert.equal(cell, '', `${ref.id} hour ${hour} is masked`);
      } else if (ref.perUnit) {
        const expected = values[hour] / 100;
        assert.ok(
          Math.abs(Number(cell) - expected) <= 1e-7 * Math.max(1, Math.abs(expected)),
          `${ref.id} hour ${hour}: ${cell} vs ${expected}`,
        );
      } else {
        assert.equal(Math.fround(Number(cell)), values[hour], `${ref.id} hour ${hour}`);
      }
    }
    assert.ok(values.some((value) => Number.isNaN(value)) && values.some((v) => !Number.isNaN(v)));
  });
  ok('an exported series is the drawn one for all four kinds, and its ratio in % of range');

  drawn.forEach((line, i) => assert.deepEqual(line.values, copies[i]));
  const again = resolveDraws(
    ctx,
    refs.map((ref) => pin(ref)),
  );
  again.forEach((line, i) => assert.equal(line.values, held[i], `${refs[i].id} kept its buffer`));
  ok('an export leaves the drawn pool’s keys and contents as they were');
}

{
  // A narrowed group pin is the live bucket narrowed by the filters it was
  // pinned under, drawn from `pinMembers` over a real host built from the
  // loaded tables, by every reader: the render, the export, the legend, the
  // Selected tab's Filters cell and the switches.
  const { CaseStore } = await import('../src/model/case-model.ts');
  const { createCaseViews } = await import('../src/app/case-views.ts');
  const { createBrowseWiring } = await import('../src/app/browse-wiring.ts');
  const { createBrowseScopes } = await import('../src/app/browse-scope.ts');
  const { buildBusTab } = await import('../src/tables/bus/ui/browse.ts');
  const { exportHourly } = await import('../src/app/hourly-export.ts');
  const { carryFilterContext, keptRowKeys, withoutEmptyRows, CASE_COLUMN_KEY, withRowId } =
    await import('../src/ui/browse-model.ts');
  const { SLOT_MONTH_STARTS, SLOT_MONTH_LENGTHS } = await import('../src/model/calendar.ts');
  const { createScratchPool } = await import('../src/series/pool.ts');
  const { resolveDraw } = await import('../src/app/draw.ts');
  const { freshnessKey } = await import('../src/app/render-frame.ts');
  const { identityOf } = await import('../src/app/browse-scope.ts');
  const { allLookups, lookupFor, adoptLookups, clearLookups } =
    await import('../src/lookups/store.ts');

  const JULY = {
    ...NO_FILTERS,
    dates: [{ start: SLOT_MONTH_STARTS[6], end: SLOT_MONTH_STARTS[6] + SLOT_MONTH_LENGTHS[6] - 1 }],
  };
  /** A July hour, and a January one. */
  const JUL = SLOT_MONTH_STARTS[6] + 5;
  const LOAD = 'Unserved Load (MWh)';
  const OTHER = 'Load (MW)';

  /** Bus `ids` at `levels`, every hour; the second bus also spikes on
   * January 1, so its Max over the year passes no bound its July Max does. */
  function busTable(quantity, ids, levels, spike = true) {
    const cube = new Float32Array(ids.length * H);
    levels.forEach((level, index) => cube.fill(level, index * H, (index + 1) * H));
    if (spike) cube.fill(300, H, H + 24);
    return {
      cube,
      presence: new Uint8Array(ids.length).fill(1),
      buses: Int32Array.from(ids),
      names: ids.map((id) => `SAMPLE_BUS_${id}`),
      tou: new Uint8Array(H),
      sourceColumns: ids,
      firstYear: 2035,
      numYears: 1,
      quantity,
    };
  }

  /** An Area table with one metric, for a Case that shares it with a Bus. */
  function areaTable(metric) {
    return {
      cube: new Float32Array(H).fill(3),
      areas: ['SAMPLE_AREA_1'],
      metrics: [metric],
      presence: new Uint8Array(1).fill(1),
      tou: new Uint8Array(H),
      sourceColumns: [metric],
      firstYear: 2035,
      numYears: 1,
    };
  }

  /** What the app keys a narrowed pin's cache on, built as `main.ts` does. */
  function revisionOf(views, tag) {
    const tables = [
      ...views.areaRows(),
      ...views.generatorRows(),
      ...views.busRows(),
      ...views.interfaceRows(),
    ].map((row) => identityOf(row.data));
    const cases = views.caseChoices().map((c) => `${c.id}=${c.name}=${c.label}`);
    return freshnessKey({
      lookups: allLookups(),
      groupingsRev: 0,
      generatorGroupsRev: 0,
      busGroupsRev: 0,
      interfaceGroupsRev: 0,
      calculations: 0,
      limits: { shared: undefined, cases: new Map() },
      loaded: `${tag}\u0001${cases.join(',')}\u0001${tables.join(',')}`,
    });
  }

  function study({ quantity = LOAD, area = false } = {}) {
    clearLookups();
    const store = new CaseStore();
    const made = store.createCase('SAMPLE_2035');
    const slot = { kind: 'bus', variant: quantity };
    store.attachTable(made.id, slot, busTable(quantity, [101, 102, 103, 104], [10, 20, 50, 5]));
    if (area) store.attachTable(made.id, { kind: 'area', variant: '' }, areaTable(quantity));
    const views = createCaseViews(store);
    const state = { rail: NO_FILTERS, enabled: [made.id], tag: 'a', pinned: [] };
    const browse = createBrowseScopes();
    const wiring = createBrowseWiring({
      views,
      browse,
      query: () => ({ cases: state.enabled, filters: state.rail }),
      pinRevision: () => revisionOf(views, state.tag),
      areaMemberships: () => new Map(),
      generatorMemberships: () => new Map(),
      busMemberships: () => new Map(),
      lookupFor,
      interfaceRange: () => ({}),
      calculations: () => [],
      pinned: () => state.pinned,
    });
    const named = () =>
      new Map(views.caseChoices().map((c) => [c.id, { name: c.name, label: c.label }]));
    /** The Case bucket, narrowed by Max ≤ 25 over `shown`, as the drawer
     * freezes it. */
    function freeze(shown = JULY, caseId = made.id, filters) {
      const scope = createBrowseScopes().scope(views.busRows(), 'bus', [caseId], shown, named());
      const input = { tables: scope.tables, list: undefined, areas: null };
      const base = withoutEmptyRows(buildBusTab(input));
      const view = {
        sort: null,
        filters: filters ?? new Map([['stat.max', { kind: 'range', min: null, max: 25 }]]),
        groupBy: CASE_COLUMN_KEY,
      };
      const keep = keptRowKeys(base, view);
      const grouped = buildBusTab({ ...input, groupBy: CASE_COLUMN_KEY, keep });
      return carryFilterContext(grouped, base, view, shown, views.caseNames).rows[0];
    }
    const ctxOf = (filters = NO_FILTERS) => ({
      ...context({ bus: views.busRows(), caseLabel: views.caseLabel }),
      caseNames: views.caseNames,
      filters,
      narrowedMembers: wiring.pinMembers,
    });
    return { store, made, slot, views, state, browse, wiring, named, freeze, ctxOf };
  }

  {
    const { store, made, slot, wiring, freeze, ctxOf, state } = study();
    const narrowed = freeze();
    assert.ok(
      narrowed.id.includes('f='),
      'a filtered ref is keyed on its filters, not its members',
    );
    assert.deepEqual(narrowed.members, [101, 102, 104], 'July: the spike is outside the hours');
    assert.equal(
      narrowed.id.includes('m='),
      false,
      'its members are in no id: it draws its bucket as it is now',
    );

    // The render's context and the export's draw one set, with the rail clear
    // although the pin was chosen over July.
    const [rendered] = resolveDraws(ctxOf(), [pin(narrowed)]);
    const exported = resolveDraw({ ...ctxOf(), lines: createScratchPool() }, pin(narrowed));
    assert.equal(rendered.values[JUL], 35, '10 + 20 + 5: the three that passed over July');
    assert.deepEqual(Array.from(exported.values.slice(JUL, JUL + 1)), [35]);
    assert.equal(rendered.facets.figureSubject, `${narrowed.groupBy} = ${made.name} (3 buses)`);
    ok('two draw contexts give a narrowed pin the same members, over the hours it was chosen on');

    // A list change that adds a passing unit moves the drawn line.
    store.attachTable(
      made.id,
      slot,
      busTable(LOAD, [101, 102, 103, 104, 105], [10, 20, 50, 5, 7]),
      { replace: true },
    );
    const [grown] = resolveDraws(ctxOf(), [pin(narrowed)]);
    assert.equal(grown.values[JUL], 42, 'the new unit passes Max ≤ 25 over July, so it joins');
    assert.deepEqual(narrowed.members, [101, 102, 104], 'the ref itself is never rewritten');
    ok('a unit the bucket gains joins the drawn line when it passes the frozen filter');

    // The rail moving is not a pin moving.
    const revision = wiring.pinHost.revision();
    state.rail = JULY;
    assert.equal(wiring.pinHost.revision(), revision, 'the hour filter is not in the revision');
    state.rail = NO_FILTERS;
    ok('the revision does not move with the hour filter');
  }

  {
    // Two narrowings of one bucket with the same stored members are two
    // buffers: the buffer key carries the filters, never the members.
    const { freeze, ctxOf } = study();
    const july = freeze();
    const { hours: _hours, ...allHours } = july.filterContext[0].chosenOn;
    const yearly = withRowId({
      ...july,
      filterContext: [{ ...july.filterContext[0], chosenOn: allHours }],
    });
    assert.deepEqual(yearly.members, july.members, 'same stored members');
    assert.notEqual(yearly.id, july.id, 'the same filter over other hours is another pin');
    const [a, b] = resolveDraws(ctxOf(), [pin(july), pin(yearly)]);
    assert.notEqual(a.values, b.values, 'two f= pins of one bucket never share a buffer');
    assert.equal(a.values[JUL], 35, 'over July: the unit that spikes in January is in');
    assert.equal(b.values[JUL], 15, 'over the year: it is out');
    ok(
      'a filtered ref is keyed on its filters (f=), another narrowing of the bucket is its own line',
    );

    // The key itself: a filtered ref's subject term is its filters, a ref
    // with only a frozen member list keeps the member term.
    const keys = [];
    const spy = createSeriesPool();
    const asked = spy.for.bind(spy);
    spy.for = (hours, ...key) => {
      keys.push(key[3]);
      return asked(hours, ...key);
    };
    const listed = { ...july, id: 'listed', filterContext: undefined };
    resolveDraws({ ...ctxOf(), lines: spy }, [pin(july), pin(listed)]);
    assert.match(keys[0], /~f=/, 'a filtered ref is keyed on its filters');
    assert.doesNotMatch(keys[0], /m=/);
    assert.match(keys[1], /~m=/, 'a frozen member list with no filters is keyed on its members');
    ok('a narrowed ref’s buffer key is its filters (f=), any other frozen list its members (m=)');
  }

  {
    // The drawer's masks and variables are the root's: a build over a pin's
    // hours must leave them as the drawer holds them, and a Case switched off
    // in the drawer is still a Case the pin was chosen in.
    const { browse, wiring, freeze, named, views, made, state } = study();
    const narrowed = freeze();
    const held = browse.scope(views.busRows(), 'bus', [made.id], NO_FILTERS, named());
    const mask = Array.from(held.tables[0].mask);
    state.tag = 'b';
    const result = wiring.pinMembers(narrowed);
    assert.deepEqual(result, { members: [101, 102, 104] });
    assert.deepEqual(
      Array.from(held.tables[0].mask),
      mask,
      'the drawer’s next build still ranks over the rail’s hours',
    );
    ok('a pin’s own hours never reach the drawer’s masks');

    state.enabled = [];
    state.tag = 'c';
    assert.deepEqual(wiring.pinMembers(narrowed), { members: [101, 102, 104] });
    ok('a pin whose Case is switched off in the drawer still re-derives, and never falls back');
  }

  {
    // Every reader says the same thing about a pin it cannot test.
    const { freeze, ctxOf, wiring, views } = study();
    const narrowed = freeze();
    const broken = withRowId({
      ...narrowed,
      filterContext: narrowed.filterContext.map((entry) => ({ ...entry, filter: null })),
    });
    const sentence = /could not be read: drawn with the members it was pinned with/;
    const [line] = resolveDraws(ctxOf(), [pin(broken)]);
    assert.equal(line.values[JUL], 35, 'the saved members are drawn');
    assert.match(line.detail, sentence);
    assert.ok(line.detail.endsWith('pinned with.'), 'nothing follows the sentence');
    assert.equal(
      line.detail.match(/Max/g).length,
      1,
      'the sentence is not prefixed or appended to',
    );
    ok('a filter that cannot be read draws the saved members, and the legend says why once');

    const cell = wiring.handlers.pinFilters(broken, NO_FILTERS);
    assert.match(cell, sentence);
    assert.ok(!cell.startsWith('Max: '), 'the sentence replaces the entry’s text in the cell');
    const fine = wiring.handlers.pinFilters(narrowed, NO_FILTERS);
    assert.match(fine, /^Max: .*chosen over Dates/, fine);
    assert.equal(wiring.handlers.pinFilters(narrowed, JULY).includes('over'), false);
    ok('the Filters cell reads pinMembers: a sentence of its own, or each constraint');

    // The download of a row whose table is gone is described the same way.
    const parts = await exportHourly(
      {
        resolve: () => null,
        caseLabel: views.caseLabel,
        caseNames: views.caseNames,
        filters: NO_FILTERS,
        narrowedMembers: wiring.pinMembers,
        spanOfRow: () => ({ firstYear: 2035, numYears: 1 }),
        progress: () => {},
        nextFrame: async () => {},
        confirm: async () => true,
      },
      { layout: 'long', refs: [broken], descriptor: [], notes: [] },
    );
    assert.match(parts.join(''), sentence);
    ok('an hourly file names a narrowed pin by pinMembers, even when its table is gone');
  }

  {
    // The switches test a candidate with the members it would draw there.
    const { store, made, slot, wiring, freeze, state } = study();
    const narrowed = freeze();
    store.attachTable(
      made.id,
      slot,
      busTable(LOAD, [101, 102, 103, 104, 105], [10, 20, 50, 5, 7]),
      { replace: true },
    );
    store.attachTable(
      made.id,
      { kind: 'bus', variant: OTHER },
      busTable(OTHER, [103, 105], [1, 2], false),
    );
    state.pinned = [{ ref: narrowed, color: '#000' }];
    const { variable } = wiring.switches('sig');
    assert.deepEqual(
      variable.variables,
      [OTHER, LOAD],
      'its saved members (101, 102, 104) are not in Load (MW); the bucket it draws now is',
    );
    ok('a switch offers a variable the pin’s re-derived members have data on');
  }
}

{
  const { CaseStore } = await import('../src/model/case-model.ts');
  const { createCaseViews } = await import('../src/app/case-views.ts');
  const { createBrowseWiring } = await import('../src/app/browse-wiring.ts');
  const { createBrowseScopes, identityOf } = await import('../src/app/browse-scope.ts');
  const { buildBusTab } = await import('../src/tables/bus/ui/browse.ts');
  const { buildGeneratorTab } = await import('../src/tables/generator/ui/browse.ts');
  const { buildLookup } = await import('../src/lookups/parse.ts');
  const { exportHourly } = await import('../src/app/hourly-export.ts');
  const { freshnessKey } = await import('../src/app/render-frame.ts');
  const { allLookups, lookupFor, adoptLookups, clearLookups } =
    await import('../src/lookups/store.ts');
  const { carryFilterContext, keptRowKeys, withoutEmptyRows, CASE_COLUMN_KEY, withRowId } =
    await import('../src/ui/browse-model.ts');
  const { percentSwitch } = await import('../src/ui/browse-retarget.ts');
  const { SLOT_MONTH_STARTS, SLOT_MONTH_LENGTHS } = await import('../src/model/calendar.ts');

  const JULY = {
    ...NO_FILTERS,
    dates: [{ start: SLOT_MONTH_STARTS[6], end: SLOT_MONTH_STARTS[6] + SLOT_MONTH_LENGTHS[6] - 1 }],
  };
  const JUL = SLOT_MONTH_STARTS[6] + 5;
  const LOADED = 'Load (MWh)';

  function bus(quantity, ids, levels, mutate) {
    const cube = new Float32Array(ids.length * H);
    levels.forEach((level, index) => cube.fill(level, index * H, (index + 1) * H));
    mutate?.(cube);
    return {
      cube,
      presence: new Uint8Array(ids.length).fill(1),
      buses: Int32Array.from(ids),
      names: ids.map((id) => `SAMPLE_BUS_${id}`),
      tou: new Uint8Array(H),
      sourceColumns: ids,
      firstYear: 2035,
      numYears: 1,
      quantity,
    };
  }

  /** A wiring over `store`, with a revision built as the app builds it. */
  function wire(store) {
    const views = createCaseViews(store);
    const wiring = createBrowseWiring({
      views,
      browse: createBrowseScopes(),
      query: () => ({ cases: [], filters: NO_FILTERS }),
      pinRevision: () =>
        freshnessKey({
          lookups: allLookups(),
          groupingsRev: 0,
          generatorGroupsRev: 0,
          busGroupsRev: 0,
          interfaceGroupsRev: 0,
          calculations: 0,
          limits: { shared: undefined, cases: new Map() },
          loaded: [
            ...views.areaRows(),
            ...views.generatorRows(),
            ...views.busRows(),
            ...views.interfaceRows(),
          ]
            .map((row) => identityOf(row.data))
            .concat(views.caseChoices().map((c) => `${c.id}=${c.name}=${c.label}`))
            .join(','),
        }),
      areaMemberships: () => new Map(),
      generatorMemberships: () => new Map(),
      busMemberships: () => new Map(),
      lookupFor,
      interfaceRange: () => ({}),
      calculations: () => [],
      pinned: () => [],
    });
    const named = () =>
      new Map(views.caseChoices().map((c) => [c.id, { name: c.name, label: c.label }]));
    /** A Case bucket of Bus narrowed by `filters`, as the drawer freezes it. */
    function freeze(caseId, shown, filters) {
      const scope = createBrowseScopes().scope(views.busRows(), 'bus', [caseId], shown, named());
      const input = { tables: scope.tables, list: undefined, areas: null };
      const base = withoutEmptyRows(buildBusTab(input));
      const view = {
        sort: null,
        filters: new Map(Object.entries(filters)),
        columnOverrides: new Map(Object.keys(filters).map((key) => [key, true])),
        groupBy: CASE_COLUMN_KEY,
      };
      const grouped = buildBusTab({
        ...input,
        groupBy: CASE_COLUMN_KEY,
        keep: keptRowKeys(base, view),
      });
      return carryFilterContext(grouped, base, view, shown, views.caseNames).rows[0];
    }
    return { views, wiring, freeze };
  }
  const MAX_25 = { 'stat.max': { kind: 'range', min: null, max: 25 } };
  const area = (metric) => ({
    cube: new Float32Array(H).fill(3),
    areas: ['SAMPLE_AREA_1'],
    metrics: [metric],
    presence: new Uint8Array(1).fill(1),
    tou: new Uint8Array(H),
    sourceColumns: [metric],
    firstYear: 2035,
    numYears: 1,
  });

  {
    // An Area and a Bus table sharing one variable name, in one Case: the pin
    // is a Bus pin, and its filters are tested on the Bus tab.
    clearLookups();
    const store = new CaseStore();
    const a = store.createCase('SAMPLE_A');
    const b = store.createCase('SAMPLE_B');
    const slot = { kind: 'bus', variant: LOADED };
    store.attachTable(a.id, slot, bus(LOADED, [101, 102, 103, 104], [10, 20, 50, 5]));
    store.attachTable(a.id, { kind: 'area', variant: '' }, area(LOADED));
    store.attachTable(b.id, slot, bus(LOADED, [101, 102, 103, 104, 105], [10, 20, 50, 5, 7]));
    const { views, wiring, freeze } = wire(store);
    const pin = freeze(a.id, NO_FILTERS, MAX_25);
    assert.deepEqual(pin.members, [101, 102, 104]);
    const inB = withRowId({
      ...pin,
      caseId: b.id,
      slotKey: views.busRows().find((row) => row.caseId === b.id).slotKey,
    });
    assert.deepEqual(
      wiring.pinMembers(inB),
      { members: [101, 102, 104] },
      'tested on the Bus table of the Case it was chosen in, not on its Area table',
    );
    ok('a bus pin in a Case whose Area shares its variable is tested on the Bus tab');

    // The bucket empties (a table re-dropped with no unit carrying hours):
    // it draws nothing, never the members it was saved with.
    const empty = bus(LOADED, [101, 102], [10, 20]);
    empty.presence.fill(0);
    store.attachTable(a.id, slot, empty, { replace: true });
    assert.deepEqual(wiring.pinMembers(pin), { members: [] });
    ok('an emptied bucket draws nothing and says nothing of a column that is not loaded');

    // A switch candidate keeps the pin's id but sits in another Case: the two
    // never share an answer, whichever is asked first.
    const bOnly = bus(LOADED, [101, 104], [10, 5]);
    store.attachTable(a.id, slot, bus(LOADED, [101, 102, 103, 104], [10, 20, 50, 5]), {
      replace: true,
    });
    store.attachTable(b.id, slot, bOnly, { replace: true });
    const candidate = { ...pin, caseId: b.id, slotKey: inB.slotKey };
    const first = wiring.pinMembers(candidate);
    assert.deepEqual(first.members, [101, 104], 'the candidate in B');
    assert.deepEqual(wiring.pinMembers(pin), { members: [101, 102, 104] });
    assert.deepEqual(wiring.pinMembers(candidate).members, [101, 104]);
    ok('a candidate and its pin, one id apart in no way, do not share a cached answer');
  }

  {
    // The Case is found by its name: a display name set in Contents since is
    // what the Case shows, never what the filter was chosen in.
    clearLookups();
    const store = new CaseStore();
    const a = store.createCase('SAMPLE_A');
    store.attachTable(
      a.id,
      { kind: 'bus', variant: LOADED },
      bus(LOADED, [101, 102, 103, 104], [10, 20, 50, 5]),
    );
    const { wiring, freeze } = wire(store);
    const pin = freeze(a.id, NO_FILTERS, MAX_25);
    store.setDisplayName(a.id, 'SAMPLE shown');
    assert.deepEqual(wiring.pinMembers(pin), { members: [101, 102, 104] });
    ok('a renamed Case is still the Case a filter was chosen in');
  }

  {
    // A unit with no hours in the chosen hours is not a row there.
    clearLookups();
    const store = new CaseStore();
    const a = store.createCase('SAMPLE_A');
    const slot = { kind: 'bus', variant: LOADED };
    const julyBlank = (cube) =>
      cube.fill(
        NaN,
        2 * H + SLOT_MONTH_STARTS[6] * 24,
        2 * H + (SLOT_MONTH_STARTS[6] + SLOT_MONTH_LENGTHS[6]) * 24,
      );
    store.attachTable(a.id, slot, bus(LOADED, [101, 102, 103], [10, 20, 30], julyBlank));
    const { wiring, freeze } = wire(store);
    const pin = freeze(a.id, JULY, { 'stat.n': { kind: 'range', min: 0, max: null } });
    assert.deepEqual(pin.members, [101, 102], 'bus 103 has no July hour, so it is no row');
    assert.deepEqual(wiring.pinMembers(pin), { members: [101, 102] });
    ok('a unit with no values in the chosen hours is no row, as on the tab');

    // Hours the Case has none of.
    const away = withRowId({
      ...pin,
      filterContext: pin.filterContext.map((entry) => ({
        ...entry,
        chosenOn: { variable: LOADED, unit: 'MWh', case: 'SAMPLE_A', hours: { years: [2040] } },
      })),
    });
    const result = wiring.pinMembers(away);
    assert.match(result.fallback ?? '', /has none of those hours/);
    assert.deepEqual(result.members, [101, 102]);
    ok('hours the Case no longer has fall back with their sentence, on the real host');
  }

  {
    // A pin with two filters, one of which cannot be read: only that
    // entry's text is replaced, in every reader; no trailing space.
    clearLookups();
    const store = new CaseStore();
    const a = store.createCase('SAMPLE_A');
    store.attachTable(
      a.id,
      { kind: 'bus', variant: LOADED },
      bus(LOADED, [101, 102, 103, 104], [10, 20, 50, 5]),
    );
    const { views, wiring, freeze } = wire(store);
    const pin = freeze(a.id, NO_FILTERS, {
      ...MAX_25,
      busid: { kind: 'range', min: 100, max: null },
    });
    const at = pin.filterContext.findIndex((entry) => entry.key === 'busid');
    assert.ok(at >= 0 && pin.filterContext.length === 2);
    const half = withRowId({
      ...pin,
      filterContext: pin.filterContext.map((entry, i) =>
        i === at ? { ...entry, filter: null } : entry,
      ),
    });
    const result = wiring.pinMembers(half);
    assert.equal(result.entry, at);
    const sentence = result.fallback;
    assert.ok(sentence.endsWith('drawn with the members it was pinned with.'));
    const ctx = {
      ...context({ bus: views.busRows(), caseLabel: views.caseLabel }),
      caseNames: views.caseNames,
      narrowedMembers: wiring.pinMembers,
    };
    const [line] = resolveDraws(ctx, [{ ref: half, color: '#000', dashed: false }]);
    assert.ok(line.detail.endsWith(`; ${sentence}`), line.detail);
    assert.ok(line.detail.includes('Max'), 'the other filter is still said');
    assert.ok(!/ $/.test(line.detail), 'no trailing space');
    const cell = wiring.handlers.pinFilters(half, NO_FILTERS);
    assert.ok(cell.endsWith(`; ${sentence}`) && cell.startsWith('Max: '), cell);

    const parts = await exportHourly(
      {
        resolve: () => null,
        caseLabel: views.caseLabel,
        caseNames: views.caseNames,
        filters: NO_FILTERS,
        narrowedMembers: wiring.pinMembers,
        spanOfRow: () => ({ firstYear: 2035, numYears: 1 }),
        progress: () => {},
        nextFrame: async () => {},
        confirm: async () => true,
      },
      { layout: 'long', refs: [half], descriptor: [], notes: [] },
    );
    const header = parts[0];
    assert.ok(
      header.includes(`| Filters: Max ≤ 25; ${sentence} | Variable: Load (MWh) |`),
      'the file says the other filter and the sentence, with nothing added',
    );
    ok('a fallback replaces only its own entry in the legend, the cell and the hourly file');
  }

  {
    // A GeneratorList change moves the pin with the bucket's units unchanged.
    clearLookups();
    const store = new CaseStore();
    const a = store.createCase('SAMPLE_A');
    const names = ['SAMPLE_G1', 'SAMPLE_G2', 'SAMPLE_G3', 'SAMPLE_G4'];
    const cube = new Float32Array(4 * H);
    [1, 2, 4, 8].forEach((level, i) => cube.fill(level, i * H, (i + 1) * H));
    store.attachTable(
      a.id,
      { kind: 'generator', variant: 'Generation (MWh)' },
      {
        cube,
        presence: new Uint8Array(4).fill(1),
        generators: names,
        tou: new Uint8Array(H),
        sourceColumns: names,
        firstYear: 2035,
        numYears: 1,
        quantity: 'Generation (MWh)',
      },
    );
    const listOf = (areas) =>
      buildLookup({
        entity: 'generator',
        keyColumn: 'Name',
        columns: ['Name', 'FuelType', 'Area Name'],
        rows: new Map(names.map((n, i) => [n, [n, i === 2 ? 'WIND' : 'GAS', areas[i]]])),
        sources: [],
      });
    adoptLookups([['generatorlist', listOf(['A1', 'A2', 'A1', 'A1'])]]);
    const { views, wiring } = wire(store);
    const scope = createBrowseScopes().scope(
      views.generatorRows(),
      'generator',
      [a.id],
      NO_FILTERS,
      new Map([[a.id, { name: a.name, label: a.name }]]),
    );
    const input = { tables: scope.tables, list: lookupFor('generatorlist'), areas: null };
    const base = withoutEmptyRows(buildGeneratorTab(input));
    const view = {
      sort: null,
      filters: new Map([['list.Area Name', { kind: 'values', values: ['A1'] }]]),
      groupBy: 'list.FuelType',
    };
    const grouped = buildGeneratorTab({
      ...input,
      groupBy: 'list.FuelType',
      keep: keptRowKeys(base, view),
    });
    const gas = carryFilterContext(grouped, base, view, NO_FILTERS, views.caseNames).rows.find(
      (row) => row.groupValue === 'GAS',
    );
    assert.deepEqual(wiring.pinMembers(gas), { members: ['SAMPLE_G1', 'SAMPLE_G4'] });
    adoptLookups([['generatorlist', listOf(['A1', 'A1', 'A1', 'A2'])]]);
    assert.deepEqual(
      wiring.pinMembers(gas),
      { members: ['SAMPLE_G1', 'SAMPLE_G2'] },
      'a list that moved is not answered from the old one',
    );
    clearLookups();
    ok('a new GeneratorList moves a narrowed pin whose bucket units are the same');
  }

  {
    // Every input to the revision moves it.
    const base = {
      lookups: new Map(),
      groupingsRev: 0,
      generatorGroupsRev: 0,
      busGroupsRev: 0,
      interfaceGroupsRev: 0,
      calculations: 0,
      limits: { shared: undefined, cases: new Map() },
      loaded: 'a',
    };
    const key = freshnessKey(base);
    const moved = {
      lists: { ...base, lookups: new Map([['generatorlist', {}]]) },
      'area groups': { ...base, groupingsRev: 1 },
      'generator groups': { ...base, generatorGroupsRev: 1 },
      'bus groups': { ...base, busGroupsRev: 1 },
      'interface groups': { ...base, interfaceGroupsRev: 1 },
      'shared limits': { ...base, limits: { shared: {}, cases: new Map() } },
      'case limits': { ...base, limits: { shared: undefined, cases: new Map([['c', {}]]) } },
      'Cases and tables': { ...base, loaded: 'b' },
    };
    for (const [what, fresh] of Object.entries(moved)) {
      assert.notEqual(freshnessKey(fresh), key, `${what} move the pin revision`);
    }
    const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
    assert.match(main, /pinRevision: \(\) => freshnessKey\(freshnessNow\(\)\)/);
    assert.match(main, /freshness: freshnessNow\(\)/, 'the frame reads the same freshness');
    const frame = readFileSync(new URL('../src/app/render-frame.ts', import.meta.url), 'utf8');
    assert.match(frame, /\.\.\.freshnessTerms\(freshness\)/);
    ok('the pin revision and the drawer signature are built from one freshness');

    const drawer = readFileSync(new URL('../src/ui/browse-drawer.ts', import.meta.url), 'utf8');
    assert.match(drawer, /handlers\.pinFilters\?\.\(ref, latest\.filters\)/);
    ok('the Filters cell asks the host, with the hours the rail keeps');
  }

  {
    // A % switch asks the kind about the pin as it would draw there.
    const asked = [];
    const kind = {
      rows: [{ caseId: 'c', slotKey: 's', data: { quantity: 'Generation (MW)' } }],
      subjectIn: () => ({ axisIndex: -1 }),
      unitOf: () => 'MW',
      combines: () => true,
      narrowed: (ref) => ({ ...ref, members: ['DERIVED'] }),
      percentRefusal(ref) {
        asked.push(ref.members);
        return ref.members?.[0] === 'DERIVED' ? 'derived' : undefined;
      },
    };
    const ref = { id: 'x', kind: 'generator', caseId: 'c', slotKey: 's', members: ['SAVED'] };
    const switched = percentSwitch([{ ...ref, groupBy: 'g' }], { generator: kind });
    assert.deepEqual(asked, [['DERIVED']]);
    assert.match(switched.refusal ?? '', /derived/);
    ok('a % switch tests the narrowed pin, not the members it was saved with');
  }
}
