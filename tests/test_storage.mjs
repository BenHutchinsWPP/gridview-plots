// tests/test_storage.mjs — the v3 envelope end to end IN MEMORY:
// `buildManifest`, bytes laid out as the writers do, `casesFromManifest`.
//
//   * Cubes and PRESENCE bitmaps round-trip byte for byte (a lost presence
//     bit turns absent data into a plausible number).
//   * The top-level `groupings` mapping survives.
//   * An unknown table kind is skipped with a warning, its cube bytes still
//     consumed so later tables stay aligned.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import './test_loader.mjs';
import { AREAS } from './test_fixtures.mjs';

const coverageRegistry = await import('../src/tables/registry.ts');
const { restoreBundle, readBundleFile } = await import('../src/storage/store.ts');
const { buildManifest, casesFromManifest, BUNDLE_VERSION, SUBTRACTING_VERSION } =
  await import('../src/storage/envelope.ts');
const { migrateManifest } = await import('../src/storage/legacy.ts');
const { CaseStore, caseLabel, rowsOfKind, slotKey } = await import('../src/model/case-model.ts');
const { restorePins, rowIdOf, savePins } = await import('../src/ui/browse-model.ts');
const { pinnedConstraint } = await import('../src/ui/browse-model.ts');
const { retargetPercent } = await import('../src/ui/browse-retarget.ts');
const { pinMembers } = await import('../src/app/pin-members.ts');
const { createCalculationStore, calculationRef } = await import('../src/calc/model.ts');
const { saveCalculations, restoreCalculations } = await import('../src/calc/envelope.ts');
const { parseFormula } = await import('../src/calc/expr.ts');
const { resolveDraws } = await import('../src/app/draw.ts');
const { createSeriesPool } = await import('../src/series/pool.ts');
const { buildInterfaceTab } = await import('../src/tables/interface/ui/browse.ts');
const { buildAreaTab } = await import('../src/tables/area/ui/browse.ts');
const { allAreas, setAxis, setGroupings, exportGroupings, coefficientsOfGroup } =
  await import('../src/tables/area/groupings.ts');
const { readSessionReference } = await import('../src/session/reference.ts');
const { createLimitsStore } = await import('../src/limits/store.ts');
const { restoreCaseLimits, serializeLimits } = await import('../src/limits/envelope.ts');
const { createInventory, LIMITS_COLUMN, SHARED_LIMITS_INPUT, NOT_RECORDED } =
  await import('../src/inventory/store.ts');
const { buildLookup, parseLookupCsv } = await import('../src/lookups/parse.ts');

const HOURS = 8784;
/** A v3 (or legacy) bundle's plane: Feb 29 dropped, Mar 1 at 1416. */
const PRE_SLOT_HOURS = 8760;
const FEB_29 = 59 * 24;

let passed = 0;
function check(label, fn) {
  fn();
  passed++;
  console.log(`ok - ${label}`);
}

/** A slot table as a v3 or legacy bundle saved it: Feb 29 cut out of every
 * plane (one per presence byte), the TOU array and `hoursPresent`. */
function preSlot(table) {
  const cut = (from, planes) => {
    const out = new from.constructor(planes * PRE_SLOT_HOURS);
    for (let plane = 0; plane < planes; plane++) {
      const row = from.subarray(plane * HOURS, (plane + 1) * HOURS);
      out.set(row.subarray(0, FEB_29), plane * PRE_SLOT_HOURS);
      out.set(row.subarray(FEB_29 + 24), plane * PRE_SLOT_HOURS + FEB_29);
    }
    return out;
  };
  return {
    ...table,
    cube: cut(table.cube, table.presence.length),
    tou: cut(table.tou, 1),
    hoursPresent: table.hoursPresent && cut(table.hoursPresent, 1),
  };
}

/** What `preSlot(table)` restores to: `table` with its Feb 29 blank. */
function feb29Blank(table) {
  const blank = (from, planes, fill) => {
    const out = from.slice();
    for (let plane = 0; plane < planes; plane++) {
      out.fill(fill, plane * HOURS + FEB_29, plane * HOURS + FEB_29 + 24);
    }
    return out;
  };
  return {
    ...table,
    cube: blank(table.cube, table.presence.length, NaN),
    tou: blank(table.tou, 1, 0xff),
    hoursPresent: table.hoursPresent && blank(table.hoursPresent, 1, 0),
  };
}

/** For the async `readBundleFile` checks, awaited in order. */
async function checkAsync(label, fn) {
  await fn();
  passed++;
  console.log(`ok - ${label}`);
}

// ------------------------------------------------------------- fixtures

/** Raw bytes of a typed array, for byte-for-byte comparison. Float32Array
 * cannot be compared value-wise: an absent plane is NaN-filled, and
 * `NaN !== NaN`, so a value comparison would either throw or pass vacuously. */
function bytesOf(view) {
  return Buffer.from(view.buffer, view.byteOffset, view.byteLength);
}

/** A synthetic Area table: 3 areas x 2 metrics x 8784 h, with the second
 * metric of the last area ABSENT -- NaN in the cube, 0 in the bitmap. That is
 * the plane whose presence byte must come back as 0. */
function areaTable(areas = ['AREA01', 'AREA02', 'AREA03']) {
  const metrics = ['Load (MWh)', 'Gen (MWh)'];
  const planes = areas.length * metrics.length;
  const cube = new Float32Array(planes * HOURS);
  const presence = new Uint8Array(planes);
  for (let plane = 0; plane < planes; plane++) {
    const absent = plane === planes - 1;
    presence[plane] = absent ? 0 : 1;
    for (let hour = 0; hour < HOURS; hour++) {
      cube[plane * HOURS + hour] = absent ? NaN : plane * 1000 + (hour % 97) * 0.5;
    }
  }
  const tou = new Uint8Array(HOURS);
  for (let hour = 0; hour < HOURS; hour++) tou[hour] = hour % 3;
  // A HALF year, as a date-split export gives: the first 4,344 hours only.
  const hoursPresent = new Uint8Array(HOURS);
  hoursPresent.fill(1, 0, 4344);
  return {
    cube,
    areas: areas.slice(),
    metrics,
    presence,
    tou,
    hoursPresent,
    sourceColumns: [...metrics, 'Emissions (ton)'],
    firstYear: 2032,
    numYears: 1,
  };
}

/** A synthetic Interface table: 2 interfaces x 8784 h, the second absent. */
function interfaceTable(quantity, unit) {
  const interfaces = ['PATH_A', 'PATH_B'];
  const cube = new Float32Array(interfaces.length * HOURS);
  const presence = new Uint8Array(interfaces.length);
  for (let iface = 0; iface < interfaces.length; iface++) {
    const absent = iface === 1;
    presence[iface] = absent ? 0 : 1;
    for (let hour = 0; hour < HOURS; hour++) {
      cube[iface * HOURS + hour] = absent ? NaN : -1 * (hour % 41);
    }
  }
  const tou = new Uint8Array(HOURS);
  for (let hour = 0; hour < HOURS; hour++) tou[hour] = hour % 2;
  const hoursPresent = new Uint8Array(HOURS).fill(1);
  return {
    cube,
    interfaces: interfaces.slice(),
    presence,
    tou,
    hoursPresent,
    sourceColumns: [...interfaces, 'PATH_C'],
    firstYear: 2032,
    numYears: 1,
    quantity,
    unit,
  };
}

const AREA_SLOT = { kind: 'area' };
const FLOW_SLOT = { kind: 'interface', variant: 'Power Flow (MW)' };
const COST_SLOT = { kind: 'interface', variant: 'Congestion Cost ($)' };

/** One Case holding an Area table and TWO Interface tables of different
 * quantities -- the shape the v3 envelope exists to carry. */
function studyCase(id = 'case-1', name = 'Base Case') {
  const tables = new Map();
  for (const [key, data] of [
    [AREA_SLOT, areaTable()],
    [FLOW_SLOT, interfaceTable('Power Flow (MW)', 'MW')],
    [COST_SLOT, interfaceTable('Congestion Cost ($)', '$')],
  ]) {
    tables.set(slotKey(key), { key, data });
  }
  return { id, name, tables };
}

const GROUPINGS_CSV = 'Name,Grouping\nAREA01,Zone 1\nAREA02,Zone 1\nAREA03,Zone 2\n';

/** The disk layout as the writers produce it: cube chunks in manifest order,
 * re-sliced into one ArrayBuffer per case by `cases[].cubeBytes` (all the
 * OPFS worker can slice by). */
function toCaseBlocks(manifest, cubes) {
  const all = Buffer.concat(
    cubes.map((chunk) => Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)),
  );
  let offset = 0;
  return manifest.cases.map((entry) => {
    const block = all.subarray(offset, offset + entry.cubeBytes);
    offset += entry.cubeBytes;
    // Copied into a standalone ArrayBuffer, as a real read would produce.
    return block.buffer.slice(block.byteOffset, block.byteOffset + block.byteLength);
  });
}

/** Full save -> JSON -> load round trip. The JSON.parse/stringify is not
 * decoration: it is what proves every manifest field is JSON-safe, which is
 * where a raw Uint8Array bitmap would silently become `{"0":1,"1":0,...}`. */
function roundTrip(
  cases,
  groupings,
  lookups = new Map(),
  selections = [],
  layout = ['time', 'duration', 'box', 'stacked'],
  drawerHeight = null,
) {
  const { manifest, cubes } = buildManifest(cases, {
    groupings,
    lookups,
    selections,
    layout,
    drawerHeight,
  });
  const wire = JSON.parse(JSON.stringify(manifest));
  const blocks = toCaseBlocks(wire, cubes);
  return {
    manifest,
    wire,
    restored: casesFromManifest(wire, blocks),
    bundle: restoreBundle(wire, blocks),
  };
}

// ------------------------------------------------- the multi-table envelope

check('v3 manifest holds every table of every Case, keyed by slot', () => {
  const { manifest } = buildManifest([studyCase()], { groupings: GROUPINGS_CSV });
  assert.equal(manifest.version, 4);
  assert.equal(BUNDLE_VERSION, 4);
  assert.equal(manifest.cases.length, 1);

  const entry = manifest.cases[0];
  assert.equal(entry.id, 'case-1');
  assert.equal(entry.name, 'Base Case');
  assert.deepEqual(Object.keys(entry.tables).sort(), [
    'area ',
    'interface Congestion Cost ($)',
    'interface Power Flow (MW)',
  ]);
  assert.equal(entry.tables['area '].kind, 'area');
  assert.equal(entry.tables['area '].variant, undefined);
  assert.equal(entry.tables['interface Power Flow (MW)'].variant, 'Power Flow (MW)');

  // The cube never enters the JSON, and the per-case byte count is the sum of
  // its tables' -- the OPFS reader slices the blob by that field.
  const tables = Object.values(entry.tables);
  assert.ok(tables.every((table) => !('cube' in table)));
  assert.equal(
    entry.cubeBytes,
    tables.reduce((sum, table) => sum + table.cubeBytes, 0),
  );
  assert.equal(entry.tables['area '].cubeBytes, 3 * 2 * HOURS * 4);
  // v4 names the year span beside `year`, which it still writes.
  for (const table of tables) {
    assert.equal(table.year, 2032);
    assert.equal(table.firstYear, 2032);
    assert.equal(table.numYears, 1);
  }
});

check('a Case with an Area and an Interface table round-trips both, cube bytes intact', () => {
  const original = studyCase();
  const { restored } = roundTrip([original], GROUPINGS_CSV);

  assert.deepEqual(restored.warnings, []);
  assert.equal(restored.cases.length, 1);
  const back = restored.cases[0];
  assert.equal(back.id, 'case-1');
  assert.equal(back.name, 'Base Case');
  assert.equal(back.tables.size, 3);

  for (const [slot, entry] of original.tables) {
    const table = back.tables.get(slot);
    assert.ok(table, `slot "${slot}" survived the round trip`);
    assert.deepEqual(table.key, entry.key);
    // Byte-for-byte, NaN planes included: a cube compared value-wise would
    // pass vacuously wherever data is absent.
    assert.ok(
      bytesOf(table.data.cube).equals(bytesOf(entry.data.cube)),
      `slot "${slot}" cube bytes are identical`,
    );
    assert.equal(table.data.cube.length, entry.data.cube.length);
  }

  // Kind-specific fields, carried opaquely by storage.ts through each kind's
  // own serialize/deserialize.
  const area = back.tables.get(slotKey(AREA_SLOT)).data;
  assert.deepEqual(area.areas, original.tables.get(slotKey(AREA_SLOT)).data.areas);
  assert.deepEqual(area.metrics, ['Load (MWh)', 'Gen (MWh)']);
  assert.deepEqual(area.sourceColumns, ['Load (MWh)', 'Gen (MWh)', 'Emissions (ton)']);
  assert.deepEqual([area.firstYear, area.numYears], [2032, 1]);

  const flow = back.tables.get(slotKey(FLOW_SLOT)).data;
  assert.deepEqual(flow.interfaces, ['PATH_A', 'PATH_B']);
  assert.equal(flow.quantity, 'Power Flow (MW)');
  assert.equal(flow.unit, 'MW');
  // two Interface tables in ONE Case, told apart by the slot variant.
  assert.equal(back.tables.get(slotKey(COST_SLOT)).data.quantity, 'Congestion Cost ($)');
});

check(
  'the per-hour coverage record round-trips, and a legacy bundle comes back UNKNOWN not empty',
  () => {
    const original = studyCase();
    const { restored } = roundTrip([original], GROUPINGS_CSV);
    const back = restored.cases[0];

    for (const [slot, entry] of original.tables) {
      const table = back.tables.get(slot);
      assert.ok(
        table.data.hoursPresent instanceof Uint8Array,
        `slot "${slot}" hoursPresent is bytes`,
      );
      assert.ok(
        bytesOf(table.data.hoursPresent).equals(bytesOf(entry.data.hoursPresent)),
        `slot "${slot}" coverage record is byte-for-byte identical`,
      );
    }
    // The half-year Area table is still a half year after a save/load. A record
    // that came back full would let a later append bring hours the table already
    // holds -- and would report a half year as a whole one.
    const area = back.tables.get(slotKey(AREA_SLOT)).data;
    assert.equal(
      area.hoursPresent.reduce((n, h) => n + h, 0),
      4344,
    );

    // A bundle written before the record existed carries no `hoursPresent`.
    // That is UNKNOWN coverage -- undefined -- and must never decode as an
    // all-zero year, which reads as a table covering no hours at all.
    const legacy = studyCase();
    for (const entry of legacy.tables.values()) delete entry.data.hoursPresent;
    const { restored: old } = roundTrip([legacy], GROUPINGS_CSV);
    for (const entry of old.cases[0].tables.values()) {
      assert.equal(entry.data.hoursPresent, undefined, 'no record means unknown, not zero hours');
    }
  },
);

check('presence and TOU bitmaps round-trip byte-for-byte, absent planes still absent', () => {
  const original = studyCase();
  const { restored } = roundTrip([original], GROUPINGS_CSV);
  const back = restored.cases[0];

  for (const [slot, entry] of original.tables) {
    const table = back.tables.get(slot);
    assert.ok(
      bytesOf(table.data.presence).equals(bytesOf(entry.data.presence)),
      `slot "${slot}" presence bitmap is byte-for-byte identical`,
    );
    assert.ok(bytesOf(table.data.tou).equals(bytesOf(entry.data.tou)), `slot "${slot}" TOU bitmap`);
    assert.ok(table.data.presence instanceof Uint8Array);
  }

  // The specific planes that matter: the absent ones must still read 0, and
  // the present ones 1. A bitmap that came back all-1s would make every
  // kernel read a NaN plane as real data.
  const area = back.tables.get(slotKey(AREA_SLOT)).data;
  assert.equal(area.presence.length, area.areas.length * area.metrics.length);
  assert.equal(area.presence[area.presence.length - 1], 0, 'the absent (area, metric) plane');
  assert.equal(area.presence[0], 1);
  assert.ok(Number.isNaN(area.cube[(area.presence.length - 1) * HOURS]), 'absent plane is NaN');

  const flow = back.tables.get(slotKey(FLOW_SLOT)).data;
  assert.deepEqual([...flow.presence], [1, 0]);
  assert.ok(Number.isNaN(flow.cube[HOURS]), 'the absent interface plane is NaN');
});

// -------------------------------------------------------------- groupings

check('a non-empty top-level groupings string round-trips unchanged', () => {
  const { manifest, wire, bundle } = roundTrip([studyCase()], GROUPINGS_CSV);
  // Top-level, not per-table and not per-kind: the mapping is global to the
  // area axis, and no table entry carries a copy of it. Losing it means a
  // restored study is plotted against whatever mapping happens to be loaded.
  assert.equal(manifest.groupings, GROUPINGS_CSV);
  assert.equal(wire.groupings, GROUPINGS_CSV);
  for (const table of Object.values(wire.cases[0].tables)) {
    assert.ok(!('groupings' in table));
  }
  assert.equal(bundle.groupings, GROUPINGS_CSV, 'restored through the shared load path');
  assert.deepEqual(bundle.warnings, []);
  // `restoredCases` is the whole of what a restore hands back -- one Case,
  // all three of its tables. No Area-only view exists beside it.
  assert.equal(bundle.restoredCases.length, 1);
  assert.equal(bundle.restoredCases[0].name, 'Base Case');
  assert.equal(bundle.restoredCases[0].tables.size, 3);
  assert.equal(bundle.cases, undefined, 'the lossy single-table view is gone, not hidden');
});

check('a signed groupings map round-trips through a bundle and is adopted with its signs', () => {
  const signed =
    'Name,Grouping,Sign\nSAMPLE_AREA_1,SAMPLE_ZONE_N,added\nSAMPLE_AREA_2,SAMPLE_ZONE_N,subtracted\n';
  const { bundle } = roundTrip([studyCase()], signed);
  assert.equal(bundle.groupings, signed);
  assert.deepEqual(bundle.warnings, []);
  setGroupings(bundle.groupings);
  assert.deepEqual(
    [...coefficientsOfGroup('SAMPLE_ZONE_N')],
    [
      ['SAMPLE_AREA_1', 1],
      ['SAMPLE_AREA_2', -1],
    ],
  );
  // What a save writes from that map is the CSV the bundle carried.
  assert.equal(exportGroupings(), signed);
  setGroupings(GROUPINGS_CSV);
  assert.equal(exportGroupings(), GROUPINGS_CSV, 'a map that subtracts nothing writes two columns');
});

// A build before the member factor reads a subtracted member as added and
// refuses any version above 4, so a bundle that subtracts is version 5 and
// every other bundle stays 4, readable by it.
check('a bundle is version 5 only when an Area, Generator or Bus group subtracts', () => {
  assert.equal(SUBTRACTING_VERSION, 5);
  const signed =
    'Name,Grouping,Sign\nSAMPLE_AREA_1,SAMPLE_ZONE_N,added\nSAMPLE_AREA_2,SAMPLE_ZONE_N,subtracted\n';
  const allAdded =
    'Name,Grouping,Sign\nSAMPLE_AREA_1,SAMPLE_ZONE_N,added\nSAMPLE_AREA_2,SAMPLE_ZONE_N,added\n';
  const versionOf = (contents) => buildManifest([studyCase()], contents).manifest.version;
  assert.equal(versionOf({ groupings: GROUPINGS_CSV }), BUNDLE_VERSION);
  assert.equal(versionOf({ groupings: allAdded }), BUNDLE_VERSION, 'a Sign column of all added');
  assert.equal(versionOf({ groupings: signed }), SUBTRACTING_VERSION);
  const generator = {
    mapping: { key: { by: 'name', nameColumn: 'Name' }, groupColumn: 'Grouping' },
    members: [['SAMPLE_GG', ['SAMPLE_GEN_1', 'SAMPLE_GEN_2']]],
    unresolved: [{ group: 'SAMPLE_GG', busId: '90009', unitId: '1', reason: 'SAMPLE_ no unit' }],
  };
  const bus = {
    mapping: { key: { by: 'id', idColumn: 'BusID' }, groupColumn: 'Grouping' },
    members: [['SAMPLE_BG', [90001, 90002]]],
    unresolved: [{ group: 'SAMPLE_BG', name: 'SAMPLE_BUS_X', reason: 'SAMPLE_ no bus' }],
  };
  assert.equal(versionOf({ generatorGroups: generator, busGroups: bus }), BUNDLE_VERSION);
  assert.equal(
    versionOf({ generatorGroups: { ...generator, reversed: [['SAMPLE_GG', []]] } }),
    BUNDLE_VERSION,
    'an empty reversed list subtracts nothing',
  );
  assert.equal(
    versionOf({ generatorGroups: { ...generator, reversed: [['SAMPLE_GG', ['SAMPLE_GEN_2']]] } }),
    SUBTRACTING_VERSION,
  );
  assert.equal(
    versionOf({ busGroups: { ...bus, reversed: [['SAMPLE_BG', [90002]]] } }),
    SUBTRACTING_VERSION,
  );
  assert.equal(
    versionOf({
      busGroups: { ...bus, unresolved: [{ ...bus.unresolved[0], direction: 'reversed' }] },
    }),
    SUBTRACTING_VERSION,
    'a subtracted kept row subtracts once a list resolves it',
  );
  // And this build reads a version 5 bundle back, signs and all.
  const { wire, bundle } = roundTrip([studyCase()], signed);
  assert.equal(wire.version, SUBTRACTING_VERSION);
  assert.equal(bundle.groupings, signed);
  assert.deepEqual(bundle.warnings, []);
  assert.deepEqual(migrateManifest(wire, []).warnings, [], 'no migration note for a 5');
});

check('an absent groupings mapping restores as null, not as an empty string', () => {
  const { manifest, wire, bundle } = roundTrip([studyCase()], null);
  assert.equal('groupings' in manifest, false);
  assert.equal(bundle.groupings, null);
  assert.equal(wire.groupings ?? null, null);
});

check('the mapping currently loaded reaches the bundle, stated rather than defaulted', () => {
  // `buildManifest` reads no session store: the caller says what goes in the
  // bundle, and `readSessionReference()` is how it says "whatever is loaded".
  const { manifest } = buildManifest([studyCase()], readSessionReference(createLimitsStore()));
  assert.equal(typeof manifest.groupings, 'string');
  assert.ok(manifest.groupings.startsWith('Name,Grouping'));

  // And the other direction, which is the half that was untestable: an
  // explicit empty session writes no mapping, whatever is loaded.
  assert.equal('groupings' in buildManifest([studyCase()], {}).manifest, false);
});

// ------------------------------------------------- v3 bundles: Feb 29 inserted
//
// A v3 table entry has no `numYears` and 8,760 hours per plane. Restoring it
// inserts a blank Feb 29 INSIDE every plane; padding the end would hand
// Feb 29 Mar 1's hours and put every later hour a day off.

/** A one-quantity wide table of any kind: `planes` entities, values
 * distinct per plane and hour so a misplaced hour shows. */
function oneQuantityTable(axisField, axis, quantity) {
  const cube = new Float32Array(axis.length * HOURS);
  for (let i = 0; i < cube.length; i++) cube[i] = (i % HOURS) + 0.25 * Math.floor(i / HOURS);
  const tou = new Uint8Array(HOURS);
  for (let hour = 0; hour < HOURS; hour++) tou[hour] = (hour >> 3) % 2;
  return {
    cube,
    [axisField]: axis,
    presence: new Uint8Array(axis.length).fill(1),
    tou,
    hoursPresent: new Uint8Array(HOURS).fill(1),
    sourceColumns: [...axis],
    firstYear: 2031,
    numYears: 1,
    quantity,
  };
}

const V3_TABLES = () => [
  [AREA_SLOT, areaTable()],
  [FLOW_SLOT, interfaceTable('Power Flow (MW)', 'MW')],
  [
    { kind: 'bus', variant: 'LMP ($/MWh)' },
    { ...oneQuantityTable('buses', Int32Array.from([10001, 10002]), 'LMP'), names: ['A', 'B'] },
  ],
  [
    { kind: 'generator', variant: 'Generation (MWh)' },
    oneQuantityTable('generators', ['UNIT_1', 'UNIT_2', 'UNIT_3'], 'Generation'),
  ],
];

/** A v3 bundle as an older build wrote it, from slot tables: each cut to
 * 8,760 hours, `firstYear`/`numYears` absent, version 3. */
function v3Bundle(slotTables) {
  const tables = new Map(
    slotTables.map(([key, data]) => [slotKey(key), { key, data: preSlot(data) }]),
  );
  const { manifest, cubes } = buildManifest([{ id: 'old', name: 'Old Case', tables }], {});
  const wire = JSON.parse(JSON.stringify(manifest));
  wire.version = 3;
  for (const table of Object.values(wire.cases[0].tables)) {
    delete table.firstYear;
    delete table.numYears;
  }
  return { wire, blocks: toCaseBlocks(wire, cubes) };
}

check('a v3 bundle of every kind restores with a NaN Feb 29 inside every plane', () => {
  const slotTables = V3_TABLES();
  const { wire, blocks } = v3Bundle(slotTables);
  const before = JSON.stringify(wire);
  const migrated = migrateManifest(wire, blocks);
  assert.match(migrated.warnings[0], /version-3 \(Feb 29 not kept\) bundle to version 4/);
  const bundle = restoreBundle(migrated.manifest, migrated.cubes, migrated.warnings);
  assert.equal(JSON.stringify(wire), before, 'the v3 manifest itself is left as it was');

  const back = bundle.restoredCases[0];
  for (const [key, original] of slotTables) {
    const kind = key.kind;
    const data = back.tables.get(slotKey(key)).data;
    const planes = original.presence.length;
    assert.equal(data.cube.length, planes * HOURS, `${kind}: every plane on the slot`);
    if (kind === 'area') assert.ok(planes >= 4 && original.metrics.length >= 2);
    const saved = preSlot(original).cube;
    for (let plane = 0; plane < planes; plane++) {
      const at = plane * HOURS;
      // Before Feb 29 unchanged; NaN through Feb 29; Mar 1 one day on.
      assert.ok(
        bytesOf(data.cube.subarray(at, at + FEB_29)).equals(
          bytesOf(saved.subarray(plane * PRE_SLOT_HOURS, plane * PRE_SLOT_HOURS + FEB_29)),
        ),
        `${kind} plane ${plane}: hours before Feb 29 unchanged`,
      );
      for (let hour = FEB_29; hour < FEB_29 + 24; hour++) {
        assert.ok(Number.isNaN(data.cube[at + hour]), `${kind} plane ${plane} hour ${hour} NaN`);
      }
      assert.ok(
        Object.is(data.cube[at + 1440], saved[plane * PRE_SLOT_HOURS + 1416]),
        `${kind} plane ${plane}: Mar 1 moved from 1416 to 1440`,
      );
    }
    const expected = feb29Blank(original);
    assert.ok(bytesOf(data.cube).equals(bytesOf(expected.cube)), `${kind}: whole cube`);
    assert.ok(bytesOf(data.tou).equals(bytesOf(expected.tou)), `${kind}: TOU 0xff on Feb 29`);
    assert.ok(
      bytesOf(data.hoursPresent).equals(bytesOf(expected.hoursPresent)),
      `${kind}: hoursPresent 0 on Feb 29`,
    );
    assert.equal(data.tou[FEB_29], 0xff);
    assert.equal(data.hoursPresent[FEB_29 + 23], 0);
    assert.deepEqual([data.firstYear, data.numYears], [original.firstYear, 1]);
  }

  // The next save writes v4, never v3.
  const again = buildManifest([{ id: 'old', name: 'Old Case', tables: back.tables }], {}).manifest;
  assert.equal(again.version, 4);
  for (const table of Object.values(again.cases[0].tables)) {
    assert.deepEqual([table.year, table.firstYear, table.numYears], [table.year, table.year, 1]);
  }
});

check('a v3 table saved without hoursPresent restores with none, not a year of absence', () => {
  const [key, table] = V3_TABLES()[3];
  const { wire, blocks } = v3Bundle([[key, { ...table, hoursPresent: undefined }]]);
  const data = casesFromManifest(wire, blocks).cases[0].tables.get(slotKey(key)).data;
  assert.equal(data.hoursPresent, undefined);
  assert.equal(data.cube.length, 3 * HOURS);
});

check('a v3 table whose cube is already on the slot is refused, not read a day off', () => {
  const { manifest, cubes } = buildManifest([studyCase()], {});
  const wire = JSON.parse(JSON.stringify(manifest));
  wire.version = 3;
  for (const table of Object.values(wire.cases[0].tables)) delete table.numYears;
  assert.throws(
    () => casesFromManifest(wire, toCaseBlocks(wire, cubes)),
    /expected .*8760 h per plane, saved before Feb 29 was kept/,
  );
});

// ------------------------------------------------- a span of years

const SPAN_FIRST = 2035;
const SPAN_YEARS = 3;

/** A table of `planes` planes over 2035-2037, laid out
 * `(plane × numYears + yearOff) × 8784 + slotHour`, every value naming its
 * plane, year and hour so a value at the wrong offset shows. */
function spanTable(planes, fields) {
  const cube = new Float32Array(planes * SPAN_YEARS * HOURS);
  for (let plane = 0; plane < planes; plane++) {
    for (let y = 0; y < SPAN_YEARS; y++) {
      for (let hour = 0; hour < HOURS; hour++) {
        cube[(plane * SPAN_YEARS + y) * HOURS + hour] = plane * 100000 + y * 10000 + hour;
      }
    }
  }
  const tou = new Uint8Array(SPAN_YEARS * HOURS);
  for (let hour = 0; hour < tou.length; hour++) tou[hour] = (hour + Math.floor(hour / HOURS)) % 3;
  // The middle year half covered.
  const hoursPresent = new Uint8Array(SPAN_YEARS * HOURS).fill(1);
  hoursPresent.fill(0, HOURS + 4344, 2 * HOURS);
  return {
    cube,
    presence: new Uint8Array(planes).fill(1),
    tou,
    hoursPresent,
    firstYear: SPAN_FIRST,
    numYears: SPAN_YEARS,
    ...fields,
  };
}

const SPAN_TABLES = () => [
  [
    AREA_SLOT,
    spanTable(4, {
      areas: ['AREA01', 'AREA02'],
      metrics: ['Load (MWh)', 'Gen (MWh)'],
      sourceColumns: ['Load (MWh)', 'Gen (MWh)'],
    }),
  ],
  [
    FLOW_SLOT,
    spanTable(2, {
      interfaces: ['PATH_A', 'PATH_B'],
      sourceColumns: ['PATH_A', 'PATH_B'],
      quantity: 'Power Flow (MW)',
      unit: 'MW',
    }),
  ],
  [
    { kind: 'bus', variant: 'LMP ($/MWh)' },
    spanTable(2, {
      buses: Int32Array.from([10001, 10002]),
      names: ['A', 'B'],
      sourceColumns: [10001, 10002],
      quantity: 'LMP ($/MWh)',
    }),
  ],
  [
    { kind: 'generator', variant: 'Generation (MWh)' },
    spanTable(3, {
      generators: ['UNIT_1', 'UNIT_2', 'UNIT_3'],
      sourceColumns: ['UNIT_1', 'UNIT_2', 'UNIT_3'],
      quantity: 'Generation (MWh)',
    }),
  ],
];

check('a three-year table of every kind round-trips with its span and every year in place', () => {
  const slotTables = SPAN_TABLES();
  const tables = new Map(slotTables.map(([key, data]) => [slotKey(key), { key, data }]));
  const { wire, restored } = roundTrip([{ id: 'span', name: 'Span Case', tables }]);
  assert.deepEqual(restored.warnings, []);
  const back = restored.cases[0];
  for (const [key, original] of slotTables) {
    const kind = key.kind;
    const planes = original.presence.length;
    const written = wire.cases[0].tables[slotKey(key)];
    // v4 writes the span and still writes `year`, its first year.
    assert.deepEqual(
      [written.year, written.firstYear, written.numYears],
      [SPAN_FIRST, SPAN_FIRST, SPAN_YEARS],
      `${kind}: written fields`,
    );
    assert.equal(written.cubeBytes, planes * SPAN_YEARS * HOURS * 4, `${kind}: cube bytes`);

    const data = back.tables.get(slotKey(key)).data;
    assert.deepEqual([data.firstYear, data.numYears], [SPAN_FIRST, SPAN_YEARS], `${kind}: span`);
    assert.equal(data.cube.length, planes * SPAN_YEARS * HOURS);
    assert.ok(bytesOf(data.cube).equals(bytesOf(original.cube)), `${kind}: cube bytes`);
    assert.ok(bytesOf(data.tou).equals(bytesOf(original.tou)), `${kind}: TOU bytes`);
    assert.ok(
      bytesOf(data.hoursPresent).equals(bytesOf(original.hoursPresent)),
      `${kind}: hoursPresent bytes`,
    );
    for (let plane = 0; plane < planes; plane++) {
      for (let y = 0; y < SPAN_YEARS; y++) {
        for (const hour of [0, FEB_29, 1440, HOURS - 1]) {
          assert.equal(
            data.cube[(plane * SPAN_YEARS + y) * HOURS + hour],
            plane * 100000 + y * 10000 + hour,
            `${kind} plane ${plane} year ${SPAN_FIRST + y} hour ${hour}`,
          );
        }
      }
    }
  }
});

check('a v4 entry whose span disagrees with its cube or hours is refused', () => {
  const [key, table] = SPAN_TABLES()[3];
  const tables = new Map([[slotKey(key), { key, data: table }]]);
  const { manifest, cubes } = buildManifest([{ id: 'span', name: 'Span Case', tables }], {});
  const claim = (numYears) => {
    const wire = JSON.parse(JSON.stringify(manifest));
    wire.cases[0].tables[slotKey(key)].numYears = numYears;
    return () => casesFromManifest(wire, toCaseBlocks(wire, cubes));
  };
  assert.throws(claim(2), /TOU array is 26352 values, expected 17568 \(2 years × 8784 h\)/);
  assert.throws(claim(0), /a whole number of years/);
  const shortCube = (() => {
    const one = { ...table, cube: table.cube.subarray(0, 3 * 2 * HOURS) };
    const built = buildManifest(
      [{ id: 'span', name: 'Span Case', tables: new Map([[slotKey(key), { key, data: one }]]) }],
      {},
    );
    const wire = JSON.parse(JSON.stringify(built.manifest));
    return () => casesFromManifest(wire, toCaseBlocks(wire, built.cubes));
  })();
  assert.throws(shortCube, /expected 79056 \(3 generators × 3 years × 8784 h\)/);
});

// ------------------------------------------------- unknown table kinds

check('an unknown table kind is skipped with a warning and the rest still loads', () => {
  const original = studyCase();
  const { manifest, cubes } = buildManifest([original], { groupings: GROUPINGS_CSV });
  const wire = JSON.parse(JSON.stringify(manifest));

  // An unknown kind ('zone') BETWEEN two known tables, so skipping must
  // consume its cube bytes.
  const busBytes = 64;
  const rebuilt = {};
  for (const [slot, table] of Object.entries(wire.cases[0].tables)) {
    rebuilt[slot] = table;
    if (slot === 'area ') {
      rebuilt['zone '] = { kind: 'zone', cubeBytes: busBytes, zones: ['Z1'], year: 2032 };
    }
  }
  wire.cases[0].tables = rebuilt;
  wire.cases[0].cubeBytes += busBytes;

  const blocks = (() => {
    const chunks = cubes.map((chunk) =>
      Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength),
    );
    // The unknown table's bytes sit right after the Area cube, matching its
    // position in the manifest.
    chunks.splice(1, 0, Buffer.alloc(busBytes, 0x5a));
    const all = Buffer.concat(chunks);
    return [all.buffer.slice(all.byteOffset, all.byteOffset + all.byteLength)];
  })();

  const restored = casesFromManifest(wire, blocks);
  assert.equal(restored.warnings.length, 1);
  assert.match(restored.warnings[0], /zone/);
  assert.match(restored.warnings[0], /Base Case/);

  const back = restored.cases[0];
  assert.equal(back.tables.size, 3, 'the three known tables still loaded');
  assert.equal(back.tables.has('bus '), false, 'the unknown kind was dropped, not guessed at');
  // The proof the skipped bytes were consumed: the tables that follow it in
  // the manifest still hold their own cubes.
  for (const [slot, entry] of original.tables) {
    assert.ok(
      bytesOf(back.tables.get(slot).data.cube).equals(bytesOf(entry.data.cube)),
      `slot "${slot}" is still aligned after the skipped table`,
    );
  }
});

// ------------------------------------------------------------- refusals

check('a version newer than this build is refused by name, never parsed', () => {
  const { manifest, cubes } = buildManifest([studyCase()], { groupings: GROUPINGS_CSV });
  const wire = JSON.parse(JSON.stringify(manifest));
  const blocks = toCaseBlocks(wire, cubes);
  wire.version = 6;
  assert.throws(() => casesFromManifest(wire, blocks), /version 6.*version 5.*Upgrade the app/);
  assert.throws(() => migrateManifest(wire, blocks), /version 6.*version 5.*Upgrade the app/);
});

check('an older (legacy) version is refused here — migration happens earlier, not a guess', () => {
  const { manifest, cubes } = buildManifest([studyCase()], { groupings: GROUPINGS_CSV });
  const wire = JSON.parse(JSON.stringify(manifest));
  const blocks = toCaseBlocks(wire, cubes);
  wire.version = 1;
  assert.throws(() => casesFromManifest(wire, blocks), /version 1/);
});

check('a case whose tables do not add up to its cubeBytes is refused', () => {
  const { manifest, cubes } = buildManifest([studyCase()], { groupings: GROUPINGS_CSV });
  const wire = JSON.parse(JSON.stringify(manifest));
  const blocks = toCaseBlocks(wire, cubes);
  wire.cases[0].tables['area '].cubeBytes -= 4;
  assert.throws(() => casesFromManifest(wire, blocks), /cube bytes|expected/i);
});

check('a truncated cube is refused rather than restored at the wrong shape', () => {
  const original = {
    ...studyCase(),
    tables: new Map([[slotKey(AREA_SLOT), { key: AREA_SLOT, data: areaTable() }]]),
  };
  const { manifest, cubes } = buildManifest([original], {});
  const wire = JSON.parse(JSON.stringify(manifest));
  // Claim one metric fewer than the cube actually holds: the size check is
  // what stops a plausible, silently mis-indexed restore.
  wire.cases[0].tables['area '].metrics = ['Load (MWh)'];
  assert.throws(() => casesFromManifest(wire, toCaseBlocks(wire, cubes)), /expected/);
});

// ------------------------------------------------ the empty-area-list entry

check('an Area entry with an EMPTY area list restores onto the global axis', () => {
  // A legacy entry with no areas falls back to the loaded axis, resolved
  // before the cube is measured.
  const table = areaTable(allAreas());
  const one = {
    id: 'legacy',
    name: 'Legacy Case',
    tables: new Map([[slotKey(AREA_SLOT), { key: AREA_SLOT, data: table }]]),
  };
  const { manifest, cubes } = buildManifest([one], {});
  const wire = JSON.parse(JSON.stringify(manifest));
  wire.cases[0].tables['area '].areas = [];

  const restored = casesFromManifest(wire, toCaseBlocks(wire, cubes));
  const back = restored.cases[0].tables.get(slotKey(AREA_SLOT)).data;
  assert.deepEqual(back.areas, AREAS);
  assert.equal(back.cube.length, AREAS.length * 2 * HOURS);
  assert.ok(bytesOf(back.presence).equals(bytesOf(table.presence)));
});

// ------------------------------------------------- legacy migration
//
// GVAP (v1) and GVIP (v2) fixtures in the legacy apps' exact manifest shape:
// one flat entry per case, no `tables` map, bitmaps as bare base64.
// `migrateManifest` is driven directly (it keys on version alone); the magic
// refusals go through `readBundleFile` over real bytes.

/** A legacy `GVAP` case entry, matching `LegacyAreaManifestCase` in
 * src/storage/legacy.ts exactly. `overrides` lets one field (e.g. `areas`) diverge
 * from the table it was built from, for the empty-areas fixture. */
function legacyAreaCase(name, table, overrides = {}) {
  return {
    name,
    year: table.firstYear,
    metrics: table.metrics,
    sourceColumns: table.sourceColumns,
    areas: table.areas,
    presence: Buffer.from(table.presence).toString('base64'),
    tou: Buffer.from(table.tou).toString('base64'),
    cubeBytes: table.cube.byteLength,
    ...overrides,
  };
}

/** A legacy `GVIP` case entry, matching `LegacyInterfaceManifestCase` in
 * src/storage/legacy.ts exactly. */
function legacyInterfaceCase(name, table) {
  return {
    name,
    year: table.firstYear,
    interfaces: table.interfaces,
    sourceColumns: table.sourceColumns,
    quantity: table.quantity,
    unit: table.unit,
    presence: Buffer.from(table.presence).toString('base64'),
    tou: Buffer.from(table.tou).toString('base64'),
    cubeBytes: table.cube.byteLength,
  };
}

/** One case's cube as a standalone ArrayBuffer, the shape `casesFromManifest`
 * takes -- a legacy case holds exactly one table, so its whole cube block
 * IS that table's cube. */
function cubeBuffer(view) {
  return view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength);
}

/** `migrateManifest`'s user-facing note, reproduced (not exported) and
 * asserted verbatim. */
function migratedNote(version, what) {
  return (
    `Migrated a version-${version} (${what}) bundle to version ${BUNDLE_VERSION} as it loaded. ` +
    `The original was left untouched — save again to keep this study in the current format.`
  );
}

/** `[magic][uint32 LE manifest length][manifest JSON][cube bytes]`, with any
 * magic, for the refusal checks. */
function bundleFileBytes(magic, manifestObj, cubeChunks = []) {
  const manifestJson = Buffer.from(JSON.stringify(manifestObj));
  const header = Buffer.alloc(magic.length + 4);
  header.write(magic, 0, 'ascii');
  header.writeUInt32LE(manifestJson.byteLength, magic.length);
  return Buffer.concat([header, manifestJson, ...cubeChunks]);
}

check('a legacy GVAP manifest with a populated areas array migrates to v3 and restores', () => {
  const slotTable = areaTable();
  const table = preSlot(slotTable);
  const expected = feb29Blank(slotTable);
  const raw = { version: 1, cases: [legacyAreaCase('Legacy Base Case', table)] };

  const migrated = migrateManifest(raw, [cubeBuffer(table.cube)]);
  assert.deepEqual(
    migrated.warnings,
    [migratedNote(1, 'Area-only')],
    'the user-facing migration notice',
  );
  assert.equal(migrated.manifest.version, 3, 'a v3 manifest, put on the slot per table');
  assert.equal('groupings' in migrated.manifest, false, 'no groupings field on this fixture');
  assert.equal(migrated.manifest.cases.length, 1);

  const entry = migrated.manifest.cases[0];
  assert.equal(entry.name, 'Legacy Base Case');
  assert.equal(entry.cubeBytes, table.cube.byteLength, "case cubeBytes is its one table's");
  assert.deepEqual(Object.keys(entry.tables), [slotKey(AREA_SLOT)]);
  const manifestTable = entry.tables[slotKey(AREA_SLOT)];
  assert.equal(manifestTable.kind, 'area');
  assert.equal(manifestTable.variant, undefined);
  assert.equal(manifestTable.cubeBytes, table.cube.byteLength);
  assert.deepEqual(manifestTable.areas, table.areas);

  const restored = casesFromManifest(migrated.manifest, migrated.cubes);
  assert.deepEqual(restored.warnings, []);
  assert.equal(restored.cases.length, 1);
  const back = restored.cases[0].tables.get(slotKey(AREA_SLOT)).data;
  assert.deepEqual(back.areas, table.areas);
  assert.deepEqual(back.metrics, table.metrics);
  assert.ok(bytesOf(back.cube).equals(bytesOf(expected.cube)), 'cube on the slot, Feb 29 NaN');
  assert.ok(bytesOf(back.presence).equals(bytesOf(table.presence)), 'presence bitmap intact');
  assert.ok(bytesOf(back.tou).equals(bytesOf(expected.tou)), 'TOU on the slot, Feb 29 0xff');
});

check(
  'a legacy GVAP manifest with an EMPTY areas array migrates and restores onto allAreas() ' +
    '(the fallback a populated-areas fixture alone cannot prove)',
  () => {
    // The table's cube/presence are sized for the FULL axis -- only the
    // legacy JSON's `areas` list is empty, exactly the v1 shape whose
    // `entry.areas.length === 0` triggers deserializeAreaTable's fallback.
    const table = preSlot(areaTable(allAreas()));
    const raw = {
      version: 1,
      cases: [legacyAreaCase('Legacy Empty-Areas Case', table, { areas: [] })],
    };

    const migrated = migrateManifest(raw, [cubeBuffer(table.cube)]);
    assert.deepEqual(migrated.warnings, [migratedNote(1, 'Area-only')]);
    assert.deepEqual(migrated.manifest.cases[0].tables[slotKey(AREA_SLOT)].areas, []);

    const restored = casesFromManifest(migrated.manifest, migrated.cubes);
    assert.deepEqual(restored.warnings, []);
    const back = restored.cases[0].tables.get(slotKey(AREA_SLOT)).data;
    assert.deepEqual(back.areas, AREAS, 'fell back to the global axis, not an empty one');
    assert.equal(back.cube.length, AREAS.length * table.metrics.length * HOURS);
    assert.ok(
      bytesOf(back.presence).equals(bytesOf(table.presence)),
      'presence bitmap still intact',
    );
  },
);

check(
  'a legacy GVIP manifest migrates: name becomes the Case name, quantity becomes the slot variant',
  () => {
    const slotTable = interfaceTable('Power Flow (MW)', 'MW');
    const table = preSlot(slotTable);
    const expected = feb29Blank(slotTable);
    const raw = { version: 2, cases: [legacyInterfaceCase('Legacy Interface Case', table)] };

    const migrated = migrateManifest(raw, [cubeBuffer(table.cube)]);
    assert.deepEqual(migrated.warnings, [migratedNote(2, 'Interface-only')]);
    assert.equal(migrated.manifest.version, 3);
    assert.equal('groupings' in migrated.manifest, false, 'GVIP never carried a groupings mapping');
    const entry = migrated.manifest.cases[0];
    assert.equal(entry.name, 'Legacy Interface Case');
    const slot = slotKey(FLOW_SLOT);
    assert.deepEqual(Object.keys(entry.tables), [slot]);
    assert.equal(entry.tables[slot].kind, 'interface');
    assert.equal(entry.tables[slot].variant, 'Power Flow (MW)');

    // Through `restoreBundle`, what the app consumes: a correct migration is
    // worthless if the restore then drops the table.
    const bundle = restoreBundle(migrated.manifest, migrated.cubes, migrated.warnings);
    assert.deepEqual(
      bundle.warnings,
      [migratedNote(2, 'Interface-only')],
      'the migration notice reaches the caller alongside the restored study',
    );
    assert.equal(bundle.restoredCases.length, 1, 'an Interface-only bundle restores its Case');
    const restoredCase = bundle.restoredCases[0];
    assert.equal(restoredCase.name, 'Legacy Interface Case');
    assert.deepEqual([...restoredCase.tables.keys()], [slot], 'and its one Interface slot');

    const back = restoredCase.tables.get(slot).data;
    assert.equal(back.quantity, 'Power Flow (MW)');
    assert.equal(back.unit, 'MW');
    assert.deepEqual(back.interfaces, table.interfaces);
    assert.ok(bytesOf(back.cube).equals(bytesOf(expected.cube)));
    assert.ok(bytesOf(back.presence).equals(bytesOf(table.presence)), 'presence bitmap intact');
    assert.ok(bytesOf(back.tou).equals(bytesOf(expected.tou)), 'TOU array on the slot');
  },
);

check(
  "a legacy GVAP manifest's groupings string survives migration into the v3 top-level field",
  () => {
    const table = preSlot(areaTable());
    const raw = {
      version: 1,
      groupings: GROUPINGS_CSV,
      cases: [legacyAreaCase('Case With Groupings', table)],
    };

    const migrated = migrateManifest(raw, [cubeBuffer(table.cube)]);
    assert.equal(migrated.manifest.groupings, GROUPINGS_CSV);

    const bundle = restoreBundle(migrated.manifest, migrated.cubes, migrated.warnings);
    assert.equal(
      bundle.groupings,
      GROUPINGS_CSV,
      'restored through the shared load path, not just the manifest',
    );
    assert.equal(bundle.restoredCases.length, 1);
    assert.equal(
      bundle.restoredCases[0].tables.get(slotKey(AREA_SLOT)).key.kind,
      'area',
      'and the migrated Area table with it',
    );
    assert.deepEqual(
      bundle.warnings,
      [migratedNote(1, 'Area-only')],
      'the migration notice reaches the caller alongside the restored study',
    );
  },
);

await checkAsync(
  'a manifest whose declared version disagrees with its magic is refused, not guessed at',
  async () => {
    // GVAP is always v1; a 4 is an unknown shape (`assertMagicVersion`, file
    // path only).
    const table = areaTable();
    const raw = { version: 4, cases: [legacyAreaCase('Future Case', table)] };
    const file = new File([bundleFileBytes('GVAP', raw)], 'future-case.gvmb');
    await assert.rejects(
      () => readBundleFile(file),
      /claims magic "GVAP" with version 4.*reads GVAP as version 1/s,
    );
  },
);

await checkAsync('an unknown magic is refused, never guessed at', async () => {
  const file = new File([bundleFileBytes('GVXX', { version: 1, cases: [] })], 'unknown-magic.gvmb');
  await assert.rejects(() => readBundleFile(file), /unknown-magic\.gvmb is not a GridView bundle/);
});

check('four-slot chart layout round-trips intact with bundle', () => {
  const original = studyCase();
  const customLayout = ['duration', 'time', 'stacked', 'box'];
  const { bundle, wire } = roundTrip([original], GROUPINGS_CSV, new Map(), [], customLayout);
  assert.deepEqual(wire.layout, customLayout);
  assert.deepEqual(bundle.layout, customLayout);
});

check('each pane’s box dimension round-trips, and an older bundle carries none', () => {
  // 'year' is wire format: renaming it orphans every pane saved by year.
  const dims = ['case', 'year', 'season', 'area'];
  const { manifest, cubes } = buildManifest([studyCase()], { boxDims: dims });
  const wire = JSON.parse(JSON.stringify(manifest));
  assert.deepEqual(wire.boxDims, dims);
  assert.deepEqual(restoreBundle(wire, toCaseBlocks(wire, cubes)).boxDims, dims);
  const { wire: older, bundle } = roundTrip([studyCase()], GROUPINGS_CSV);
  assert.equal(older.boxDims, undefined, 'no field is written when none is given');
  assert.equal(bundle.boxDims, undefined, 'and the restore starts every pane by Case');
  // A name this build does not know is carried, never a refused bundle: the
  // root starts that pane by Case (`BOX_DIMS`).
  const unknown = ['week', 'year', 'case', 'month'];
  const later = JSON.parse(
    JSON.stringify(buildManifest([studyCase()], { boxDims: unknown }).manifest),
  );
  assert.deepEqual(restoreBundle(later, toCaseBlocks(later, cubes)).boxDims, unknown);
});

check('each pane’s interval settings round-trip, and an older bundle carries none', () => {
  const intervals = [
    { length: 'week', colour: 'month', mean: false, band: true },
    { length: 'day', colour: 'weekday', mean: true, band: false },
    { length: 'month', colour: 'time', mean: true, band: true },
    { length: 'day', colour: 'time', mean: true, band: false },
  ];
  const { manifest, cubes } = buildManifest([studyCase()], { intervals });
  const wire = JSON.parse(JSON.stringify(manifest));
  assert.deepEqual(wire.intervals, intervals);
  assert.deepEqual(restoreBundle(wire, toCaseBlocks(wire, cubes)).intervals, intervals);
  const { wire: older, bundle } = roundTrip([studyCase()], GROUPINGS_CSV);
  assert.equal(older.intervals, undefined, 'no field is written when none is given');
  assert.equal(bundle.intervals, undefined, 'and the restore starts interval panes on defaults');
  const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
  assert.match(main, /intervals: charts\.intervals\(\)/, 'a save writes them');
  assert.match(main, /charts\.setIntervals\(loaded\.intervals\)/, 'a restore adopts them');
});

check('each pane’s "overlay years" round-trips, and an older bundle carries none', () => {
  // `overlayYears`, one boolean per pane, is wire format: renaming it unticks
  // every saved overlay.
  const overlayYears = [true, false, false, true];
  const { manifest, cubes } = buildManifest([studyCase()], { overlayYears });
  const wire = JSON.parse(JSON.stringify(manifest));
  assert.deepEqual(wire.overlayYears, overlayYears);
  assert.deepEqual(restoreBundle(wire, toCaseBlocks(wire, cubes)).overlayYears, overlayYears);
  const { wire: older, bundle } = roundTrip([studyCase()], GROUPINGS_CSV);
  assert.ok(!('overlayYears' in older), 'no field is written when none is given');
  assert.equal(bundle.overlayYears, undefined, 'and the restore leaves every pane unticked');
  const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
  assert.match(main, /overlayYears: charts\.overlayYears\(\)/, 'a save writes them');
  assert.match(main, /charts\.setOverlayYears\(loaded\.overlayYears\)/, 'a restore adopts them');
  const charts = readFileSync(new URL('../src/ui/charts.ts', import.meta.url), 'utf8');
  assert.match(
    charts,
    /\.overlayYears\.checked = saved\?\.\[i\] === true;/,
    'a pane with none saved, or anything but true, is unticked',
  );
});

check(
  'each pane’s box "violin" round-trips, written as overlayYears is, with no version bump',
  () => {
    // `violins`, one boolean per pane, is wire format: renaming it unticks
    // every saved violin.
    const violins = [false, false, true, false];
    const { manifest, cubes } = buildManifest([studyCase()], { violins });
    const wire = JSON.parse(JSON.stringify(manifest));
    assert.deepEqual(wire.violins, violins);
    assert.equal(wire.version, 4, 'the bundle version is unchanged');
    assert.deepEqual(restoreBundle(wire, toCaseBlocks(wire, cubes)).violins, violins);
    const none = buildManifest([studyCase()], { violins: [false, false, false, false] }).manifest;
    assert.deepEqual(
      none.violins,
      [false, false, false, false],
      'all false is written, as overlayYears',
    );
    const { wire: older, bundle } = roundTrip([studyCase()], GROUPINGS_CSV);
    assert.ok(!('violins' in older), 'no field is written when none is given');
    assert.equal(bundle.violins, undefined, 'and the restore leaves every pane unticked');
    const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
    assert.match(main, /violins: charts\.violins\(\)/, 'a save writes them');
    assert.match(main, /charts\.setViolins\(loaded\.violins\)/, 'a restore adopts them');
    const charts = readFileSync(new URL('../src/ui/charts.ts', import.meta.url), 'utf8');
    assert.match(
      charts,
      /\.violin\.checked = saved\?\.\[i\] === true;/,
      'a pane with none saved, or anything but true, is unticked',
    );
  },
);

check(
  'each pane’s X-Y "colour on" round-trips, and a bundle colouring nothing carries none',
  () => {
    // `xyColours`, one string per pane, is wire format, its values too
    // (`XY_COLOUR_BY`, and `series:` before a full label): renaming one
    // uncolours every pane saved on it.
    const xyColours = ['season', 'none', 'series:Case 1 · LMP', 'hourOfDay'];
    const { manifest, cubes } = buildManifest([studyCase()], { xyColours });
    const wire = JSON.parse(JSON.stringify(manifest));
    assert.deepEqual(wire.xyColours, xyColours);
    assert.deepEqual(restoreBundle(wire, toCaseBlocks(wire, cubes)).xyColours, xyColours);
    const none = buildManifest([studyCase()], { xyColours: ['none', 'none', 'none', 'none'] });
    assert.ok(!('xyColours' in none.manifest), 'no field when no pane colours anything');
    const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
    assert.match(main, /xyColours: charts\.xyColours\(\)/, 'a save writes them');
    assert.match(main, /charts\.setXyColours\(loaded\.xyColours\)/, 'a restore adopts them');
    const charts = readFileSync(new URL('../src/ui/charts.ts', import.meta.url), 'utf8');
    assert.match(
      charts,
      /dataset\.want = knownColourBy\(value\) \? value : 'none';/,
      'a value this build does not know colours nothing rather than refusing the bundle',
    );
  },
);

check('the drawer’s dragged height round-trips, and a detent bundle carries none', () => {
  const original = studyCase();
  const dragged = roundTrip([original], GROUPINGS_CSV, new Map(), [], undefined, 611);
  assert.equal(dragged.wire.drawerHeight, 611);
  assert.equal(dragged.bundle.drawerHeight, 611);
  // A height that resets on reload is worse than the detents it replaces, so
  // the field must be ABSENT when the drawer sat on a detent -- a null written
  // as JSON would come back as null and read as a height of zero.
  const onDetent = roundTrip([original], GROUPINGS_CSV);
  assert.ok(!('drawerHeight' in onDetent.wire), 'the manifest omits the field entirely');
  assert.equal(onDetent.bundle.drawerHeight, undefined);
});

// ------------------------------------------------------- interface limits

check(
  'the interface limits ride the envelope beside the groupings, and cost no version bump',
  () => {
    const limit = (source, value) => ({
      source,
      byInterface: new Map([['PATH_A', { max: new Float32Array(12).fill(value) }]]),
    });
    const { manifest, cubes } = buildManifest([studyCase()], {
      limits: {
        shared: limit('shared.csv', 100),
        cases: new Map([['case-1', limit('mine.csv', 250)]]),
      },
    });
    assert.equal(
      manifest.version,
      BUNDLE_VERSION,
      'an optional field is not a new envelope version',
    );
    const wire = JSON.parse(JSON.stringify(manifest));
    const bundle = restoreBundle(wire, toCaseBlocks(wire, cubes));
    assert.equal(bundle.limits.shared.source, 'shared.csv');
    assert.equal(bundle.limits.shared.byInterface.get('PATH_A').max[0], 100);
    // Keyed by the Case's index in the bundle, which main.ts resolves against
    // the Cases the restore made -- see the checks at the end of this file.
    assert.equal(bundle.limits.byIndex.get(0).source, 'mine.csv');
  },
);

check('a bundle written before limits existed loads with none, and is not an error', () => {
  const { manifest, cubes } = buildManifest([studyCase()], {});
  assert.ok(!('limits' in manifest), 'a session with no limits writes no field');
  const wire = JSON.parse(JSON.stringify(manifest));
  const bundle = restoreBundle(wire, toCaseBlocks(wire, cubes));
  assert.equal(bundle.limits.shared, undefined);
  assert.equal(bundle.limits.byIndex.size, 0);
});

// ---------------------------------------------- pins against the bundle
//
// Last, because the group pin sets the session's groupings and axis.

setAxis(['AREA01', 'AREA02', 'AREA03']);
setGroupings(GROUPINGS_CSV);

/** Three pins: an Area entity, an Interface path, and a filtered group whose
 * frozen members only the bundle remembers. */
function pinsOn(caseId) {
  const refs = [
    {
      kind: 'area',
      slotKey: 'area ',
      entity: 'AREA01',
      variable: 'Load (MWh)',
      unit: 'MWh',
      axisIndex: 0,
    },
    {
      kind: 'interface',
      slotKey: slotKey(FLOW_SLOT),
      entity: 'PATH_A',
      variable: 'Power Flow (MW)',
      unit: 'MW',
      axisIndex: 0,
    },
    {
      kind: 'area',
      slotKey: 'area ',
      entity: 'Zone 1',
      label: 'Zone 1 (1 area)',
      variable: 'Load (MWh)',
      unit: 'MWh',
      axisIndex: -1,
      groupBy: 'Group',
      groupValue: 'Zone 1',
      members: ['AREA01'],
      filterContext: [{ key: 'entity', label: 'Area', constraint: 'contains 01' }],
    },
  ];
  return refs.map((ref, i) => {
    const full = { ...ref, caseId };
    return { ref: { ...full, id: rowIdOf(full) }, color: `#00000${i}` };
  });
}

/** Resolve pins against the Cases in `store`, as the chart does. */
function drawPins(store, pins) {
  const areaCases = () =>
    rowsOfKind(store, 'area', (owner) => owner.name).map((row) => ({
      id: row.caseId,
      name: row.label,
      color: '#000',
      data: row.data,
    }));
  return resolveDraws(
    {
      filters: {
        years: null,
        dates: null,
        hoursOfDay: null,
        daysOfWeek: null,
        seasons: null,
        tou: null,
      },
      caseLabel: (caseId) => caseLabel(store.listCases().find((entry) => entry.id === caseId)),
      areaCases,
      interfaceRows: () => rowsOfKind(store, 'interface', (owner) => owner.name),
      busRows: () => [],
      generatorRows: () => [],
      busNames: () => new Map(),
      busKv: () => null,
      narrowedMembers: () => undefined,
      lines: createSeriesPool(),
    },
    pins.map((pin) => ({ ref: pin.ref, color: pin.color, dashed: false })),
  );
}

/** What `adoptRestoredCases` in src/app/save-restore.ts does, minus the host: one fresh Case
 * per restored case, in bundle order. */
function adopt(store, restored) {
  return restored.map((entry) => {
    const made = store.createCase(entry.name);
    for (const table of entry.tables.values()) store.attachTable(made.id, table.key, table.data);
    return { id: made.id, name: made.name };
  });
}

/** The ids the live tabs list for one restored Case -- what the Selected tab
 * matches a pin against to read its stats from the tab. */
function liveIds(store, caseId) {
  const mask = new Uint8Array(HOURS).fill(1);
  const owner = store.listCases().find((entry) => entry.id === caseId);
  const at = (slot) => ({
    caseId,
    caseName: owner.name,
    caseLabel: caseLabel(owner),
    slotKey: slot,
    data: owner.tables.get(slot).data,
    mask,
  });
  const ids = new Set();
  for (const row of buildInterfaceTab({ tables: [at(slotKey(FLOW_SLOT))], areas: null }).rows) {
    ids.add(row.id);
  }
  const areaInput = { tables: [at('area ')], variable: 'Load (MWh)', areas: null };
  for (const row of buildAreaTab(areaInput).rows) ids.add(row.id);
  // The group pin froze its members under a filter saved only as text, so it
  // draws the whole live group and takes that group's row id.
  const groups = { ...areaInput, isGroupTab: true };
  for (const row of buildAreaTab({ ...groups, groupBy: 'Group' }).rows) {
    ids.add(row.id);
  }
  return ids;
}

check('a bundle stores pins against its own case list, never a live Case id', () => {
  const selections = pinsOn('case-1');
  const { bundle, wire } = roundTrip([studyCase()], GROUPINGS_CSV, new Map(), selections);
  assert.equal(wire.selections, undefined, 'the id-keyed field is read, never written');
  assert.equal(wire.pins.length, 3);
  assert.ok(
    !JSON.stringify(wire.pins).includes('case-1'),
    'no saved pin carries the id its Case had when it was saved',
  );
  for (const pin of wire.pins) {
    assert.equal(pin.case, 0, 'each names its Case by index into the manifest');
    for (const rebuilt of ['id', 'caseId', 'caseName']) assert.ok(!(rebuilt in pin.ref), rebuilt);
  }
  assert.deepEqual(wire.pins[2].ref.members, ['AREA01'], 'a frozen member set survives');
  assert.deepEqual(wire.pins[2].ref.filterContext, selections[2].ref.filterContext);
  assert.deepEqual(bundle.pins, wire.pins);
});

check('one bundle restored twice into one session: every pin draws, and is in scope', () => {
  const { bundle } = roundTrip([studyCase()], GROUPINGS_CSV, new Map(), pinsOn('case-1'));
  const store = new CaseStore();
  for (const round of [1, 2]) {
    const made = adopt(store, bundle.restoredCases);
    const pins = restorePins(bundle.pins, made);
    assert.equal(pins.length, 3, `restore ${round}: no pin is lost`);
    const inScope = liveIds(store, made[0].id);
    for (const pin of pins) {
      assert.equal(pin.ref.caseId, made[0].id, `restore ${round}: the pin names this restore`);
      assert.ok(inScope.has(pin.ref.id), `restore ${round}: ${pin.ref.id} is a live row id`);
    }
    const drawn = drawPins(store, pins);
    assert.equal(drawn.length, 3, `restore ${round}: every pin resolves to a drawn line`);
    for (const line of drawn) {
      assert.ok(Number.isFinite(line.values[0]), `restore ${round}: ${line.detail} has values`);
    }
  }
  assert.equal(store.listCases().length, 2, 'two restores, two Cases, each with its own pins');
});

check('a bundle saved with id-keyed selections still restores its pins', () => {
  // The shape every bundle written before `pins` carries: the Case id at save
  // time, and a row id spliced from it in the legacy per-kind format.
  const { manifest, cubes } = buildManifest([studyCase('case-legacy', 'Old Study')], {
    groupings: GROUPINGS_CSV,
  });
  const legacy = pinsOn('case-legacy', 'Old Study').map((entry) => ({
    ...entry,
    ref: { ...entry.ref, id: `case-legacy | ${entry.ref.slotKey} | ${entry.ref.entity}` },
  }));
  legacy.push({ ...legacy[0], ref: { ...legacy[0].ref, caseId: 'case-not-in-bundle' } });
  const wire = JSON.parse(JSON.stringify({ ...manifest, selections: legacy }));
  const bundle = restoreBundle(wire, toCaseBlocks(wire, cubes));
  assert.equal(bundle.pins.length, 3, 'a pin whose Case the bundle does not carry is dropped');
  const store = new CaseStore();
  const made = adopt(store, bundle.restoredCases);
  const pins = restorePins(bundle.pins, made);
  const inScope = liveIds(store, made[0].id);
  for (const pin of pins) {
    assert.ok(inScope.has(pin.ref.id), `${pin.ref.id} is rebuilt, not spliced`);
  }
  assert.equal(drawPins(store, pins).length, 3, 'and every one draws');
});

check('crafted legacy selections restore without throwing and land no pin', () => {
  const { manifest, cubes } = buildManifest([studyCase('case-legacy', 'Old Study')], {
    groupings: GROUPINGS_CSV,
  });
  for (const selections of [5, [null], [{ ref: null }], [{ color: 'x' }], [{ ref: [] }]]) {
    const wire = JSON.parse(JSON.stringify({ ...manifest, selections }));
    delete wire.pins;
    const bundle = restoreBundle(wire, toCaseBlocks(wire, cubes));
    assert.deepEqual(bundle.pins, []);
  }
});

// ---------------------------------------- a narrowed pin's saved filters
//
// A narrowed group pin saves each filter it was pinned under as data, with
// what it was chosen on. A bundle is untrusted input: a filter or stamp this
// build could not have written restores as `filter: null`, which draws the
// saved members, and never throws.

/** A narrowed generator pin as this build saves it. */
function narrowedPin() {
  return {
    case: 0,
    ref: {
      kind: 'generator',
      slotKey: 'generator Energy (MWh)',
      entity: 'Unrecognised',
      label: 'Unrecognised',
      variable: 'Energy (MWh)',
      unit: 'MWh',
      axisIndex: -1,
      groupBy: 'Fuel Type (Cleaned)',
      groupValue: 'Unrecognised',
      members: ['SAMPLE_GEN_1', 'SAMPLE_GEN_2'],
      perUnit: false,
      filterContext: [
        {
          key: 'stat.max',
          label: 'Max',
          constraint: '≥ 500',
          filter: { kind: 'range', min: 500, max: null },
          chosenOn: {
            variable: 'Energy (MWh)',
            unit: 'MWh',
            case: 'SAMPLE_CASE_A',
            perUnit: true,
            hours: {
              years: [2035, 2036],
              dates: [
                [0, 30],
                [182, 212],
              ],
              hoursOfDay: [7, 8, 24],
              daysOfWeek: [0, 6],
              seasons: ['Summer', 'Winter'],
              tou: ['OnPeak'],
            },
          },
        },
        {
          key: 'list.FuelType',
          label: 'FuelType',
          constraint: 'is Gas',
          filter: { kind: 'values', values: ['Gas', ''] },
        },
        {
          key: 'entity',
          label: 'Name',
          constraint: 'contains SAMPLE',
          filter: { kind: 'text', text: 'SAMPLE' },
        },
      ],
    },
    color: '#7f8c8d',
  };
}
const ONE_CASE = [{ id: 'case-x', name: 'SAMPLE_CASE_A' }];

check('a narrowed pin, its filters, stamps and hours, round-trips byte for byte', () => {
  const wire = JSON.stringify([narrowedPin()]);
  const restored = restorePins(JSON.parse(wire), ONE_CASE);
  assert.equal(JSON.stringify(savePins(restored, ['case-x'])), wire);
  assert.match(restored[0].ref.id, /\| f=/);
});

const MALFORMED = [
  ['an unknown filter kind', (entry) => (entry.filter = { kind: 'regex', text: 'x' })],
  ['a text filter of a number', (entry) => (entry.filter = { kind: 'text', text: 5 })],
  ['ticks that are a string', (entry) => (entry.filter = { kind: 'values', values: 'abc' })],
  ['a bound that is an object', (entry) => (entry.filter = { kind: 'range', min: {}, max: null })],
  ['a range missing a bound', (entry) => (entry.filter = { kind: 'range', min: 5 })],
  ['a filter with a stray key', (entry) => (entry.filter = { ...entry.filter, also: 1 })],
  ['a filter of null', (entry) => (entry.filter = null)],
  ['a Case that is not a string', (entry) => (entry.chosenOn.case = 3)],
  ['perUnit that is not true', (entry) => (entry.chosenOn.perUnit = 'yes')],
  ['a variable that is not a string', (entry) => (entry.chosenOn.variable = null)],
  ['hour 25', (entry) => (entry.chosenOn.hours.hoursOfDay = [25])],
  ['a run that ends before it starts', (entry) => (entry.chosenOn.hours.dates = [[5, 2]])],
  ['a day past the slot', (entry) => (entry.chosenOn.hours.dates = [[0, 366]])],
  ['no seasons', (entry) => (entry.chosenOn.hours.seasons = [])],
  ['an unknown season', (entry) => (entry.chosenOn.hours.seasons = ['Monsoon'])],
  ['an unknown TOU', (entry) => (entry.chosenOn.hours.tou = ['Shoulder'])],
  ['day of week 7', (entry) => (entry.chosenOn.hours.daysOfWeek = [7])],
  ['a year that is not an integer', (entry) => (entry.chosenOn.hours.years = [2035.5])],
  ['an unknown hours key', (entry) => (entry.chosenOn.hours.months = [6])],
  ['hours that are a string', (entry) => (entry.chosenOn.hours = 'July')],
];
for (const [what, damage] of MALFORMED) {
  check(`a saved filter with ${what} restores as filter: null, keyed on its members`, () => {
    const pin = narrowedPin();
    damage(pin.ref.filterContext[0]);
    const [restored] = restorePins(JSON.parse(JSON.stringify([pin])), ONE_CASE);
    assert.equal(restored.ref.filterContext[0].filter, null);
    assert.deepEqual(restored.ref.filterContext.slice(1), pin.ref.filterContext.slice(1));
    assert.match(restored.ref.id, /\| m=/, 'a broken filter never takes the live row id');
  });
}

/** A host that answers every filter by keeping SAMPLE_GEN_1, so a pin that
 * re-derived would say so; and a percent switch over the pin's own table,
 * the Selected tab's path through `stamped()`. */
const PIN_HOST = {
  passing: () => new Set(['SAMPLE_GEN_1']),
  liveMembers: () => ['SAMPLE_GEN_1', 'SAMPLE_GEN_2', 'SAMPLE_GEN_3'],
  caseName: () => 'SAMPLE_CASE_A',
  revision: () => '0',
};
const PERCENT_KINDS = {
  generator: {
    rows: [{ caseId: 'case-x', slotKey: 'generator Energy (MWh)', data: {} }],
    subjectIn: () => ({ axisIndex: -1 }),
    unitOf: () => 'MWh',
    combines: () => true,
  },
};
const CASE_NAMES = { nameOf: () => 'SAMPLE_CASE_A', labelOfName: (name) => name };
const EVERY_HOUR = {
  years: null,
  dates: null,
  hoursOfDay: null,
  daysOfWeek: null,
  seasons: null,
  tou: null,
};

/** Every reader a restored pin meets on screen; none may throw. */
function readOnScreen(ref) {
  for (const entry of ref.filterContext ?? []) {
    pinnedConstraint(entry, ref, CASE_NAMES);
    pinnedConstraint(entry, ref, CASE_NAMES, EVERY_HOUR);
  }
  retargetPercent([{ ref, color: '#000' }], true, PERCENT_KINDS);
  return pinMembers(ref, PIN_HOST);
}

for (const context of ['abc', 5, {}, ['x'], [null], [null, 7]]) {
  check(
    `a filter context of ${JSON.stringify(context)} restores, reads on screen, never widens`,
    () => {
      const pin = narrowedPin();
      pin.ref.filterContext = context;
      let restored;
      assert.doesNotThrow(() => {
        [restored] = restorePins(JSON.parse(JSON.stringify([pin])), ONE_CASE);
      });
      const ref = restored.ref;
      if (Array.isArray(context)) {
        assert.equal(ref.filterContext.length, context.length);
        for (const entry of ref.filterContext) {
          assert.equal(typeof entry, 'object');
          assert.equal(entry.filter, null, 'an entry that is not an object cannot be tested');
        }
      } else {
        assert.equal(ref.filterContext, undefined, 'a context that is not a list is dropped');
      }
      let drawn;
      assert.doesNotThrow(() => (drawn = readOnScreen(ref)));
      assert.ok(!drawn || !('live' in drawn), 'never the whole bucket');
      if (drawn) assert.deepEqual(drawn.members, pin.ref.members, 'the stored members');
      assert.match(ref.id, /\| m=/);
    },
  );
}

for (const members of [5, {}, 'SAMPLE_GEN_1', [{}]]) {
  check(
    `saved members of ${JSON.stringify(members)} restore as none, never the whole group`,
    () => {
      const pin = narrowedPin();
      pin.ref.members = members;
      let restored;
      assert.doesNotThrow(() => {
        [restored] = restorePins(JSON.parse(JSON.stringify([pin])), ONE_CASE);
      });
      assert.deepEqual(restored.ref.members, []);
      assert.deepEqual(readOnScreen(restored.ref), {
        members: [],
        fallback:
          "Max ≥ 500: this pin's saved filter could not be read: " +
          'drawn with the members it was pinned with.',
        entry: 0,
      });
      // A ref that skipped the restore is checked again where it is drawn.
      const raw = {
        ...pin.ref,
        caseId: 'case-x',
        filterContext: [{ ...pin.ref.filterContext[0], filter: null }],
      };
      assert.deepEqual(pinMembers(raw, PIN_HOST).members, []);
    },
  );
}

check('an older narrowed pin (members, text-only filters) restores as the live bucket', () => {
  // As a build before saved filters wrote it.
  const older = {
    case: 0,
    ref: {
      kind: 'generator',
      slotKey: 'generator Energy (MWh)',
      entity: 'Unrecognised',
      label: 'Unrecognised (1 unit)',
      variable: 'Energy (MWh)',
      unit: 'MWh',
      axisIndex: -1,
      groupBy: 'Fuel Type (Cleaned)',
      groupValue: 'Unrecognised',
      members: ['SAMPLE_GEN_1'],
      perUnit: false,
      filterContext: [{ key: 'stat.max', label: 'Max', constraint: '≥ 500' }],
    },
    color: '#7f8c8d',
  };
  const [restored] = restorePins(JSON.parse(JSON.stringify([older])), ONE_CASE);
  assert.equal(restored.ref.label, 'Unrecognised');
  assert.doesNotMatch(restored.ref.id, /[mf]=/);
  const { members, filterContext, ...bucket } = restored.ref;
  assert.equal(restored.ref.id, rowIdOf(bucket), 'the live bucket row’s id');
  assert.deepEqual(restored.ref.members, ['SAMPLE_GEN_1'], 'its members stay as saved');
  assert.deepEqual(filterContext, older.ref.filterContext);
});

// ---------------------------------------- Calculations against the bundle

const KINDS = ['area', 'bus', 'generator', 'interface'];
const areaOperand = (caseId, extra) => ({
  caseId,
  caseName: 'Base Case',
  kind: 'area',
  slotKey: 'area ',
  variable: 'Load (MWh)',
  unit: 'MWh',
  entity: 'AREA01',
  ...extra,
});

/** Two chained Calculations, one with a group operand, on `case-1`. */
function calcStudy(caseId = 'case-1') {
  const store = createCalculationStore();
  const first = store.add({
    name: 'Zone ratio',
    unit: '',
    temporal: 'MEAN',
    operands: [
      { series: areaOperand(caseId) },
      {
        series: areaOperand(caseId, {
          entity: 'Zone 1',
          label: 'Zone 1',
          groupBy: 'Group',
          groupValue: 'Zone 1',
        }),
      },
    ],
    formula: parseFormula('x1 / x2', 2).tree,
  });
  const second = store.add({
    name: 'Twice',
    unit: '',
    temporal: 'MEAN',
    operands: [{ calculation: first.id }],
    formula: parseFormula('2 * x1', 1).tree,
  });
  return { store, first, second };
}

/** The same study as a manifest fragment, written out by hand. */
const EXPECTED_CALCULATIONS = [
  {
    name: 'Zone ratio',
    unit: '',
    temporal: 'MEAN',
    operands: [
      {
        case: 0,
        caseName: 'Base Case',
        kind: 'area',
        slotKey: 'area ',
        variable: 'Load (MWh)',
        unit: 'MWh',
        entity: 'AREA01',
      },
      {
        case: 0,
        caseName: 'Base Case',
        kind: 'area',
        slotKey: 'area ',
        variable: 'Load (MWh)',
        unit: 'MWh',
        entity: 'Zone 1',
        label: 'Zone 1',
        groupBy: 'Group',
        groupValue: 'Zone 1',
      },
    ],
    formula: { v: 1, tree: { op: '/', a: { x: 1 }, b: { x: 2 } } },
  },
  {
    name: 'Twice',
    unit: '',
    temporal: 'MEAN',
    operands: [{ calculation: 0 }],
    formula: { v: 1, tree: { op: '*', a: { n: 2 }, b: { x: 1 } } },
  },
];

function calcRoundTrip(extra = {}, entries = undefined) {
  const { store, first, second } = calcStudy();
  const saved = saveCalculations(store.list(), ['case-1']);
  const caseRef = pinsOn('case-1');
  const selections = [
    caseRef[0],
    { ref: calculationRef(second, 1, false), color: '#00000a' },
    caseRef[1],
    { ref: calculationRef(first, 0, true), color: '#00000b' },
  ];
  const { manifest, cubes } = buildManifest([studyCase()], {
    groupings: GROUPINGS_CSV,
    selections,
    calculations: {
      entries: entries ?? saved.entries,
      calcIds: store.list().map((calc) => calc.id),
      warnings: saved.warnings,
    },
  });
  const wire = JSON.parse(JSON.stringify({ ...manifest, ...extra }));
  return { wire, bundle: restoreBundle(wire, toCaseBlocks(wire, cubes)) };
}

check('a bundle writes Calculations by index, matching a hand-written fragment', () => {
  const { wire } = calcRoundTrip();
  assert.deepEqual(wire.calculations, EXPECTED_CALCULATIONS);
  assert.ok(!JSON.stringify(wire.calculations).includes('case-1'), 'no live Case id');
  assert.ok(!JSON.stringify(wire.calculations).includes('calc-'), 'no live Calculation id');
  assert.deepEqual(
    wire.pins.map((pin) => pin.color),
    ['#000000', '#00000a', '#000001', '#00000b'],
  );
  assert.deepEqual(wire.pins[1], { calculation: 1, color: '#00000a' });
  assert.deepEqual(wire.pins[3], { calculation: 0, perUnit: true, color: '#00000b' });
  assert.equal(wire.pins[0].case, 0);
  assert.equal(wire.version, BUNDLE_VERSION, 'no version bump');
});

check('Calculations restore chained on the remapped Cases, with their pins in order', () => {
  const { wire, bundle } = calcRoundTrip();
  assert.deepEqual(bundle.warnings, []);
  assert.equal(bundle.calculations.length, 2);
  const store = new CaseStore();
  store.createCase('SAMPLE_other');
  const made = adopt(store, bundle.restoredCases);
  assert.notEqual(made[0].id, 'case-1', 'the restore minted a fresh id');
  const calcStore = createCalculationStore();
  const restored = restoreCalculations(bundle.calculations, made, calcStore, KINDS);
  assert.deepEqual(restored.warnings, []);
  const [first, second] = calcStore.list();
  assert.equal(first.operands[0].series.caseId, made[0].id);
  assert.equal(first.operands[1].series.caseId, made[0].id);
  assert.equal(first.operands[1].series.groupValue, 'Zone 1');
  assert.equal(first.operands[1].series.members, undefined, 'a group operand carries no members');
  assert.deepEqual(second.operands, [{ calculation: first.id }]);
  assert.deepEqual(first.formula, EXPECTED_CALCULATIONS[0].formula.tree);
  assert.deepEqual(second.formula, EXPECTED_CALCULATIONS[1].formula.tree);
  const pins = restorePins(wire.pins, made, (i, pu) => {
    const calc = calcStore.list()[i];
    return calc && calculationRef(calc, i, pu);
  });
  assert.deepEqual(
    pins.map((pin) => pin.color),
    ['#000000', '#00000a', '#000001', '#00000b'],
  );
  assert.deepEqual(pins.map((pin) => pin.ref.id).slice(1, 2), [`calculation ${second.id}`]);
  assert.equal(pins[3].ref.id, `calculation ${first.id} | p.u.`);
  assert.equal(pins[3].ref.perUnit, true);
  assert.equal(pins[0].ref.caseId, made[0].id);
});

check('a manifest with no calculations restores none and says nothing', () => {
  const { bundle } = roundTrip([studyCase()], GROUPINGS_CSV);
  assert.deepEqual(bundle.calculations, []);
  assert.deepEqual(bundle.warnings, []);
  const { wire } = roundTrip([studyCase()], GROUPINGS_CSV);
  assert.equal('calculations' in wire, false, 'and writes no empty key');
});

check('an unreadable entry keeps its index: the pin after it lands, and a warning is said', () => {
  const entries = [
    { name: 'From a newer build', operands: '?', formula: { v: 9, tree: {} } },
    EXPECTED_CALCULATIONS[1],
  ];
  const { wire, bundle } = calcRoundTrip({}, entries);
  assert.equal(bundle.calculations.length, 2);
  assert.ok(bundle.calculations[0].problem);
  assert.equal(bundle.calculations[1].problem, undefined);
  assert.equal(bundle.warnings.length, 1);
  assert.match(bundle.warnings[0], /^Calculation “From a newer build” could not be read: /);
  const store = new CaseStore();
  const made = adopt(store, bundle.restoredCases);
  const calcStore = createCalculationStore();
  restoreCalculations(bundle.calculations, made, calcStore, KINDS);
  const pins = restorePins(wire.pins, made, (i, pu) => {
    const calc = calcStore.list()[i];
    return calc && calculationRef(calc, i, pu);
  });
  assert.ok(
    pins.some((pin) => pin.ref.id === 'calculation calc-2'),
    'the pin on entry 2 lands',
  );
  assert.equal(pins.length, 4, 'and the pin on entry 1 does too');
});

check('an operand with case -1 restores broken, keeping its Case name', () => {
  const entries = [
    {
      ...EXPECTED_CALCULATIONS[0],
      operands: EXPECTED_CALCULATIONS[0].operands.map((one) => ({ ...one, case: -1 })),
    },
  ];
  const { bundle } = calcRoundTrip({}, entries);
  assert.deepEqual(bundle.warnings, []);
  const store = new CaseStore();
  const made = adopt(store, bundle.restoredCases);
  const calcStore = createCalculationStore();
  restoreCalculations(bundle.calculations, made, calcStore, KINDS);
  const op = calcStore.list()[0].operands[0].series;
  assert.equal(op.caseId, '');
  assert.equal(op.caseName, 'Base Case');
});

check('a manifest whose calculations is not a list restores none, with a warning', () => {
  const { bundle } = calcRoundTrip({ calculations: 'x' });
  assert.deepEqual(bundle.calculations, []);
  assert.equal(bundle.warnings.length, 1);
  assert.equal(bundle.pins.length, 4, 'the pins are still carried');
});

// ------------------------------------ per-Case limits against the bundle
//
// Saved against the case INDEX, as pins are.

/** A one-path limits table whose max is `value` in every month. */
function limitTable(source, value) {
  return {
    source,
    byInterface: new Map([['PATH_A', { max: new Float32Array(12).fill(value) }]]),
  };
}

/** Two Cases, and limits pinned to the SECOND only, so a restore that
 * resolved by position from the wrong end, or by the saved id, is caught. */
function limitedStudy() {
  const cases = [studyCase('case-1', 'Base Case'), studyCase('case-2', 'High Load')];
  const { manifest, cubes } = buildManifest(cases, {
    limits: { shared: undefined, cases: new Map([['case-2', limitTable('own.csv', 250)]]) },
  });
  const wire = JSON.parse(JSON.stringify(manifest));
  return { wire, bundle: restoreBundle(wire, toCaseBlocks(wire, cubes)) };
}

check('a bundle stores per-Case limits against its own case list, never a live Case id', () => {
  const { wire, bundle } = limitedStudy();
  assert.equal(wire.limits.cases, undefined, 'the id-keyed field is read, never written');
  assert.ok(
    !JSON.stringify(wire.limits).includes('case-2'),
    'no saved limits table carries the id its Case had when it was saved',
  );
  assert.deepEqual(
    wire.limits.byCase.map((entry) => entry.case),
    [1],
    'the table names its Case by index into the manifest',
  );
  assert.equal(bundle.limits.byIndex.get(1).source, 'own.csv');
  assert.equal(bundle.limits.dropped, 0);
});

check('one bundle restored twice into one session: per-Case limits land on each restore', () => {
  const { bundle } = limitedStudy();
  const store = new CaseStore();
  const limits = createLimitsStore();
  for (const round of [1, 2]) {
    const made = adopt(store, bundle.restoredCases);
    limits.adoptLimits(bundle.limits.shared, restoreCaseLimits(bundle.limits.byIndex, made));
    assert.equal(
      limits.limitFor(made[1].id, 'PATH_A')?.max[0],
      250,
      `restore ${round}: the Case the limits were saved against draws them`,
    );
    assert.equal(
      limits.limitFor(made[0].id, 'PATH_A'),
      undefined,
      `restore ${round}: its sibling, which had none, draws none`,
    );
  }
});

check('a bundle saved with id-keyed limits still restores them', () => {
  // The shape every bundle written before `byCase` carries: the Case id at
  // save time, which is that Case's id in the same manifest.
  const { manifest, cubes } = buildManifest([studyCase('case-legacy', 'Old Study')], {});
  const wire = JSON.parse(
    JSON.stringify({
      ...manifest,
      limits: {
        cases: {
          'case-legacy': serializeLimits(limitTable('old.csv', 175)),
          'case-not-in-bundle': serializeLimits(limitTable('stray.csv', 1)),
        },
      },
    }),
  );
  const bundle = restoreBundle(wire, toCaseBlocks(wire, cubes));
  assert.equal(bundle.limits.dropped, 1, 'a table whose Case the bundle lacks is counted');
  const store = new CaseStore();
  const made = adopt(store, bundle.restoredCases);
  const limits = createLimitsStore();
  limits.adoptLimits(bundle.limits.shared, restoreCaseLimits(bundle.limits.byIndex, made));
  assert.equal(limits.limitFor(made[0].id, 'PATH_A')?.max[0], 175);
  assert.equal(limits.limitFor('case-legacy', 'PATH_A'), undefined, 'never the saved id');
});

// That both restore paths adopt one session, in one order, and that a refused
// bundle adopts nothing, is behaviour in tests/test_save_restore.mjs.

// ------------------------------------------ Case display names
//
// On the Case's own manifest entry, so by Case index; adopted onto the Cases
// a restore made, after the old ones are gone.

check('a display name round-trips on its Case entry, and an older bundle has none', () => {
  const shown = { ...studyCase('case-2', 'SAMPLE_run_v3_FINAL'), displayName: 'Peak' };
  const { wire, bundle } = roundTrip([studyCase(), shown], GROUPINGS_CSV);
  assert.equal(wire.version, BUNDLE_VERSION, 'the bundle version is unchanged');
  assert.ok(!('displayName' in wire.cases[0]), 'a Case with none writes none');
  assert.equal(wire.cases[1].displayName, 'Peak', 'written on its own Case entry');
  assert.equal(bundle.restoredCases[1].displayName, 'Peak');
  assert.equal(bundle.restoredCases[0].displayName, undefined);

  // Adopted as main.ts does, into a session whose old Case read "Peak".
  const store = new CaseStore();
  const old = store.createCase('Peak');
  store.removeCase(old.id);
  const made = adopt(store, bundle.restoredCases);
  bundle.restoredCases.forEach((entry, i) => {
    if (entry.displayName !== undefined) store.setDisplayName(made[i].id, entry.displayName);
  });
  const [first, second] = made.map((entry) => store.listCases().find((c) => c.id === entry.id));
  assert.equal(caseLabel(first), 'Base Case', 'no display name shows the name');
  assert.equal(caseLabel(second), 'Peak');
  assert.equal(second.name, 'SAMPLE_run_v3_FINAL', 'the name drops join on is kept');

  const older = JSON.parse(JSON.stringify(wire));
  delete older.cases[1].displayName;
  const { cases } = casesFromManifest(
    older,
    toCaseBlocks(older, buildManifest([studyCase(), shown]).cubes),
  );
  assert.ok(
    cases.every((entry) => entry.displayName === undefined),
    'an older bundle shows every Case by its name',
  );
});

// ------------------------------------------ the Contents inventory
//
// Saved against the case INDEX, as pins and per-Case limits are, and taken up
// by `Inventory.restore` against the Cases the restore made.

const sampleFile = (name, size = 10) => new File(['x'.repeat(size)], name, { lastModified: 1 });
const wideSource = (file) => ({
  file,
  shape: 'W',
  counts: { of: 'entities', kept: 1, inSource: 2 },
});
const INV_COLUMNS = [
  { kind: 'area', label: 'Area', enables: 'a' },
  { kind: 'interface', label: 'Interface', enables: 'i' },
  {
    kind: LIMITS_COLUMN,
    label: 'Limits',
    enables: 'l',
    fallback: { input: SHARED_LIMITS_INPUT, label: 'shared' },
  },
];
const INV_ROWS = [
  { input: 'buslist', label: 'BusList', enables: 'b' },
  { input: 'generatorlist', label: 'GeneratorList', enables: 'g' },
  { input: SHARED_LIMITS_INPUT, label: 'Limits (shared)', enables: 's' },
];

/** What `adoptInventory` in src/app/save-restore.ts hands `restore` for a slot. */
function presentIn(store, limits) {
  return (caseId, slot) =>
    slot.kind === LIMITS_COLUMN
      ? limits.caseLimits().has(caseId)
      : (store
          .listCases()
          .find((entry) => entry.id === caseId)
          ?.tables.has(slotKey(slot)) ?? false);
}

/** The pivot as text, one row per Case: each cell's lines joined by `|`. */
function pivotText(inventory, cases) {
  const view = inventory.pivot(
    cases.map((entry) => ({ ...entry, color: '#000' })),
    INV_COLUMNS,
  );
  return view.rows.map((row) =>
    row.cells.map((cell) =>
      cell.lines.length === 0
        ? (cell.fallback ?? '—')
        : cell.lines
            .map(
              (line) =>
                `${line.variant ? `${line.variant}: ` : ''}${line.files.map((f) => f.name ?? NOT_RECORDED).join(' + ')}`,
            )
            .join(' | '),
    ),
  );
}

/** A two-Case session whose SECOND Case holds the recorded tables and its own
 * limits, with a BusList and an About note. */
function inventoriedStudy() {
  const cases = [studyCase('case-1', 'Base Case'), studyCase('case-2', 'High Load')];
  const inventory = createInventory(() => 5);
  inventory.recordTable('case-2', AREA_SLOT, [wideSource(sampleFile('SAMPLE_area.csv'))]);
  // Replaced, so the Log holds an event that names a Case and slot.
  inventory.recordTable('case-2', FLOW_SLOT, [wideSource(sampleFile('SAMPLE_flow_old.csv'))]);
  inventory.recordTable('case-2', FLOW_SLOT, [
    wideSource(sampleFile('SAMPLE_flow_h1.csv')),
    wideSource(sampleFile('SAMPLE_flow_h2.csv')),
  ]);
  inventory.recordCaseFile('case-2', LIMITS_COLUMN, sampleFile('SAMPLE_own_limits.csv'), 'Limits');
  inventory.recordSessionInput('buslist', [sampleFile('SAMPLE_buses.csv')], 'BusList');
  inventory.setAbout('SAMPLE note: made for the round-trip check.');
  const { manifest, cubes } = buildManifest(cases, {
    limits: {
      shared: undefined,
      cases: new Map([['case-2', limitTable('SAMPLE_own_limits.csv', 9)]]),
    },
    inventory: inventory.snapshot(),
  });
  const wire = JSON.parse(JSON.stringify(manifest));
  return { wire, bundle: restoreBundle(wire, toCaseBlocks(wire, cubes)) };
}

check('a bundle stores its inventory against its own case list, never a live Case id', () => {
  const { wire, bundle } = inventoriedStudy();
  assert.equal(wire.version, BUNDLE_VERSION, 'an optional field is not a new envelope version');
  const text = JSON.stringify(wire.inventory);
  assert.ok(!text.includes('case-2') && !text.includes('case-1'), 'no live Case id is written');
  assert.deepEqual(
    [...new Set(wire.inventory.slots.map((entry) => entry.case))],
    [1],
    'every slot names its Case by index into the manifest',
  );
  const onCase = wire.inventory.log.filter((event) => event.slot !== undefined);
  assert.ok(onCase.length > 0 && onCase.every((event) => event.case === 1), 'and every Log event');
  assert.equal(wire.inventory.about, 'SAMPLE note: made for the round-trip check.');
  assert.deepEqual(bundle.inventory, wire.inventory, 'restoreBundle reads it back whole');
});

check('one bundle restored twice: the inventory lands on each restore’s own Cases', () => {
  const { bundle } = inventoriedStudy();
  const store = new CaseStore();
  const limits = createLimitsStore();
  const inventory = createInventory(() => 7);
  for (const round of [1, 2]) {
    const made = adopt(store, bundle.restoredCases);
    limits.adoptLimits(bundle.limits.shared, restoreCaseLimits(bundle.limits.byIndex, made));
    inventory.restore(bundle.inventory, {
      made,
      present: presentIn(store, limits),
      adopted: new Set(['buslist', SHARED_LIMITS_INPUT]),
      source: sampleFile('SAMPLE_bundle.gvmb'),
    });
    assert.deepEqual(
      pivotText(inventory, made),
      [
        ['—', '—', '—'],
        [
          'SAMPLE_area.csv',
          'Power Flow (MW): SAMPLE_flow_h1.csv + SAMPLE_flow_h2.csv',
          'SAMPLE_own_limits.csv',
        ],
      ],
      `restore ${round}: the pivot reads back the same, on the Case it was saved on`,
    );
    const strip = inventory.strip(INV_ROWS);
    assert.deepEqual(
      strip.map((row) => row.files.map((f) => f.name)),
      [['SAMPLE_buses.csv'], [], []],
    );
    assert.equal(inventory.about(), 'SAMPLE note: made for the round-trip check.');
    const log = inventory.log({ cases: made, columns: INV_COLUMNS, rows: INV_ROWS });
    const last = log[log.length - 1];
    assert.equal(last.event, 'restored');
    assert.deepEqual(
      last.files.map((f) => f.name),
      ['SAMPLE_bundle.gvmb'],
    );
    assert.equal(
      log.filter((line) => line.event === 'restored').length,
      1,
      `restore ${round}: the Log is the bundle's, not appended to the last restore's`,
    );
    assert.ok(
      log.some((line) => line.where === 'High Load · Interface: Power Flow (MW)'),
      'a saved event names the Case the restore made',
    );
  }
  // Saved again, the restored inventory writes the same index-keyed entries.
  const cases = store.listCases().slice(-2);
  const again = buildManifest(cases, { inventory: inventory.snapshot() }).manifest.inventory;
  assert.deepEqual(
    again.slots.map((entry) => [entry.case, entry.slot.kind]),
    bundle.inventory.slots.map((entry) => [entry.case, entry.slot.kind]),
  );
});

check('a sparse bundle replaces only the session rows it carried and the restore adopted', () => {
  const { bundle } = inventoriedStudy();
  const store = new CaseStore();
  const limits = createLimitsStore();
  const inventory = createInventory(() => 7);
  inventory.recordSessionInput('buslist', [sampleFile('SAMPLE_old_buses.csv')], 'BusList');
  inventory.recordSessionInput('generatorlist', [sampleFile('SAMPLE_units.csv')], 'GeneratorList');
  inventory.recordSessionInput(SHARED_LIMITS_INPUT, [sampleFile('SAMPLE_shared.csv')], 'Limits');
  const made = adopt(store, bundle.restoredCases);
  inventory.restore(bundle.inventory, {
    made,
    present: presentIn(store, limits),
    // The bundle carried a BusList and no GeneratorList or limits.
    adopted: new Set(['buslist']),
    source: 'origin-private storage',
  });
  assert.deepEqual(
    inventory.strip(INV_ROWS).map((row) => row.files.map((f) => f.name)),
    [['SAMPLE_buses.csv'], ['SAMPLE_units.csv'], ['SAMPLE_shared.csv']],
    'the GeneratorList and shared limits the bundle did not carry keep their rows',
  );
  const log = inventory.log({ cases: made, columns: INV_COLUMNS, rows: INV_ROWS });
  const restored = log.find((line) => line.event === 'restored');
  assert.equal(restored.reason, 'from origin-private storage');
});

check('a limits block with no shared table clears the shared row, as it clears the store', () => {
  const { bundle } = inventoriedStudy();
  const store = new CaseStore();
  const limits = createLimitsStore();
  const inventory = createInventory(() => 7);
  inventory.recordSessionInput(SHARED_LIMITS_INPUT, [sampleFile('SAMPLE_shared.csv')], 'Limits');
  const made = adopt(store, bundle.restoredCases);
  limits.adoptLimits(bundle.limits.shared, restoreCaseLimits(bundle.limits.byIndex, made));
  inventory.restore(bundle.inventory, {
    made,
    present: presentIn(store, limits),
    adopted: new Set(['buslist', SHARED_LIMITS_INPUT]),
    source: 'origin-private storage',
  });
  assert.equal(limits.sharedLimits(), undefined);
  assert.deepEqual(inventory.strip(INV_ROWS)[2].files, [], 'the row says what the store holds');
});

check('a refused restore leaves the inventory as it was, and logs the refusal', () => {
  const inventory = createInventory(() => 7);
  inventory.recordTable('live', AREA_SLOT, [wideSource(sampleFile('SAMPLE_live.csv'))]);
  inventory.setAbout('SAMPLE live note');
  const cases = [{ id: 'live', name: 'Live' }];
  const before = pivotText(inventory, cases);
  // What both restore paths in main.ts do when no table was readable: log,
  // and never reach `restore` (asserted on main.ts below).
  inventory.logRefused([sampleFile('SAMPLE_empty.gvmb')], 'carried no table this build can read');
  inventory.logRefusedSource('origin-private storage', 'a stale blob');
  assert.deepEqual(pivotText(inventory, cases), before);
  assert.equal(inventory.about(), 'SAMPLE live note');
  const log = inventory.log({ cases, columns: INV_COLUMNS, rows: INV_ROWS });
  assert.deepEqual(
    log.map((line) => [line.event, line.files.map((f) => f.name).join()]),
    [
      ['loaded', 'SAMPLE_live.csv'],
      ['refused', 'SAMPLE_empty.gvmb'],
      ['refused', 'origin-private storage'],
    ],
  );
});

check('a table this build cannot read reconciles to `dropped at restore`', () => {
  const cases = [studyCase('case-1', 'Base Case')];
  const inventory = createInventory(() => 5);
  inventory.recordTable('case-1', AREA_SLOT, [wideSource(sampleFile('SAMPLE_area.csv'))]);
  inventory.recordTable('case-1', { kind: 'zone' }, [wideSource(sampleFile('SAMPLE_zone.csv'))]);
  const { manifest, cubes } = buildManifest(cases, { inventory: inventory.snapshot() });
  const wire = JSON.parse(JSON.stringify(manifest));
  // A kind another build wrote: its table rides in the manifest and its cube
  // bytes after the last table, and this build drops it on read.
  const zoneBytes = 64;
  wire.cases[0].tables['zone '] = { kind: 'zone', cubeBytes: zoneBytes, year: 2032 };
  wire.cases[0].cubeBytes += zoneBytes;
  const blocks = toCaseBlocks(wire, [...cubes, new Uint8Array(zoneBytes)]);
  const bundle = restoreBundle(wire, blocks);
  assert.ok(bundle.warnings.some((warning) => /zone/.test(warning)));

  const store = new CaseStore();
  const restored = createInventory(() => 7);
  const made = adopt(store, bundle.restoredCases);
  restored.restore(bundle.inventory, {
    made,
    present: presentIn(store, createLimitsStore()),
    adopted: new Set(),
    source: 'origin-private storage',
  });
  assert.deepEqual(pivotText(restored, made), [['SAMPLE_area.csv', '—', '—']]);
  const log = restored.log({ cases: made, columns: INV_COLUMNS, rows: INV_ROWS });
  const dropped = log.filter((line) => line.event === 'dropped at restore');
  assert.deepEqual(
    dropped.map((line) => [line.files.map((f) => f.name).join(), line.where]),
    [['SAMPLE_zone.csv', 'Base Case · zone']],
  );
  assert.ok(log.indexOf(dropped[0]) > log.findIndex((line) => line.event === 'restored'));
});

// ---------------------------- old bundles: the inventory reconstructed
//
// A bundle saved before the inventory existed still fills the panel, from
// what it holds, with every table's filename "not recorded".

const SAMPLE_BUSLIST = [
  'BUS_GENERAL,,',
  'BusID,Name,LoadArea',
  '90001,SAMPLE_B1,SAMPLE_AREA_1',
  '90002,SAMPLE_B2,SAMPLE_AREA_1',
].join('\n');

/** Restore `bundle` into a fresh session the way main.ts does, with every
 * session input it carried adopted. */
function restoreInto(bundle, adopted) {
  const store = new CaseStore();
  const limits = createLimitsStore();
  const inventory = createInventory(() => 7);
  const made = adopt(store, bundle.restoredCases);
  limits.adoptLimits(bundle.limits.shared, restoreCaseLimits(bundle.limits.byIndex, made));
  inventory.restore(bundle.inventory, {
    made,
    present: presentIn(store, limits),
    adopted: new Set(adopted),
    source: 'origin-private storage',
  });
  return { store, inventory, made };
}

check('a bundle with no inventory reconstructs its Cases, slots, counts and session rows', () => {
  const busList = buildLookup(parseLookupCsv(SAMPLE_BUSLIST, 'SAMPLE_buses.csv').rows);
  const cases = [studyCase('case-1', 'Base Case'), studyCase('case-2', 'High Load')];
  const { manifest, cubes } = buildManifest(cases, {
    groupings: GROUPINGS_CSV,
    lookups: new Map([['buslist', busList]]),
    limits: {
      shared: limitTable('SAMPLE_shared_limits.csv', 100),
      cases: new Map([['case-2', limitTable('SAMPLE_own_limits.csv', 250)]]),
    },
  });
  assert.equal('inventory' in manifest, false, 'the fixture is an old bundle');
  const wire = JSON.parse(JSON.stringify(manifest));
  const bundle = restoreBundle(wire, toCaseBlocks(wire, cubes));
  const { inventory, made } = restoreInto(bundle, ['buslist', SHARED_LIMITS_INPUT, 'groups:area']);

  const notRecorded = (variant) => `${variant}: ${NOT_RECORDED}`;
  const flowAndCost = [notRecorded('Congestion Cost ($)'), notRecorded('Power Flow (MW)')].join(
    ' | ',
  );
  assert.deepEqual(pivotText(inventory, made), [
    [NOT_RECORDED, flowAndCost, 'shared'],
    [NOT_RECORDED, flowAndCost, 'SAMPLE_own_limits.csv'],
  ]);
  const strip = inventory.strip([
    ...INV_ROWS,
    { input: 'groups:area', label: 'Area groups', enables: 'g' },
  ]);
  assert.deepEqual(
    strip.map((row) => row.files.map((file) => file.name ?? NOT_RECORDED)),
    [['SAMPLE_buses.csv'], [], ['SAMPLE_shared_limits.csv'], [NOT_RECORDED]],
    'a list names its own sources, the limits their source, and a group map no file',
  );

  const view = inventory.pivot(
    made.map((entry) => ({ ...entry, color: '#000' })),
    INV_COLUMNS,
  );
  const area = inventory.detail(view.rows[0].cells[0].lines[0].files[0].id);
  const field = (label) => area.fields.find((entry) => entry.label === label)?.value;
  assert.equal(field('File'), NOT_RECORDED);
  assert.equal(field('Kind'), 'area');
  assert.equal(field('Metrics'), '2 kept of 3 in the file', 'counts from the kind’s own fields');
  assert.match(field('Recorded'), /rebuilt/, 'a reconstructed record says so');
  const flow = inventory.detail(view.rows[1].cells[1].lines[1].files[0].id);
  assert.equal(
    flow.fields.find((entry) => entry.label === 'Entities')?.value,
    '2 kept of 3 in the file',
  );
  assert.equal(inventory.about(), '');
});

check('an old bundle whose area mapping is a bare header reconstructs no groups row', () => {
  const { manifest, cubes } = buildManifest([studyCase('case-1', 'Base Case')], {
    groupings: 'Name,Grouping\n',
  });
  const wire = JSON.parse(JSON.stringify(manifest));
  const bundle = restoreBundle(wire, toCaseBlocks(wire, cubes));
  assert.deepEqual(
    bundle.inventory.session.map((entry) => entry.input),
    [],
    'every save writes the mapping, so a header alone names no file',
  );
});

check('a legacy-migrated bundle reconstructs too', () => {
  const table = preSlot(areaTable());
  const raw = { version: 1, cases: [legacyAreaCase('Legacy Base Case', table)] };
  const migrated = migrateManifest(raw, [cubeBuffer(table.cube)]);
  const bundle = restoreBundle(migrated.manifest, migrated.cubes, migrated.warnings);
  const { inventory, made } = restoreInto(bundle, []);
  assert.deepEqual(pivotText(inventory, made), [[NOT_RECORDED, '—', '—']]);
  const log = inventory.log({ cases: made, columns: INV_COLUMNS, rows: INV_ROWS });
  assert.deepEqual(
    log.map((line) => line.event),
    ['restored'],
    'an old bundle has no Log of its own',
  );
});

check('saving after a reconstructing restore writes an ordinary inventory', () => {
  const cases = [studyCase('case-1', 'Base Case')];
  const { manifest, cubes } = buildManifest(cases, {
    limits: { shared: limitTable('SAMPLE_shared_limits.csv', 100), cases: new Map() },
  });
  const wire = JSON.parse(JSON.stringify(manifest));
  const { store, inventory } = restoreInto(restoreBundle(wire, toCaseBlocks(wire, cubes)), [
    SHARED_LIMITS_INPUT,
  ]);
  const again = JSON.parse(
    JSON.stringify(buildManifest(store.listCases(), { inventory: inventory.snapshot() }).manifest),
  );
  assert.ok(again.inventory, 'the next save carries an inventory');
  assert.ok(
    again.inventory.records.every((record) => !('reconstructed' in record)),
    'with no reconstruction flag: its entries are ordinary ones now',
  );
  assert.deepEqual(again.inventory.slots.map((entry) => entry.slot.kind).sort(), [
    'area',
    'interface',
    'interface',
  ]);
  assert.equal(
    again.inventory.records.filter((record) => record.name === null).length,
    3,
    'a table filename that was never recorded stays unrecorded, never guessed',
  );
  // Restored from the new bundle, it reads the same, and is not rebuilt again.
  const bundle = restoreBundle(again, toCaseBlocks(again, buildManifest(store.listCases()).cubes));
  assert.deepEqual(bundle.inventory.slots.length, 3);
  assert.equal(bundle.inventory.log.length, 1, 'the restore it came from is in its Log');
});

await checkAsync('each kind names the manifest field its group map is saved under', async () => {
  const { GROUPS_FIELDS } = await import('../src/tables/registry.ts');
  const saved = { mapping: {}, members: [] };
  const { manifest } = buildManifest([studyCase()], {
    groupings: GROUPINGS_CSV,
    generatorGroups: saved,
    busGroups: saved,
    interfaceGroups: saved,
  });
  for (const [kind, field] of Object.entries(GROUPS_FIELDS)) {
    // A misspelt field would reconstruct no groups row, silently.
    assert.ok(field in manifest, `${kind}: ${field} is written`);
  }
  assert.equal(new Set(Object.values(GROUPS_FIELDS)).size, Object.keys(GROUPS_FIELDS).length);
});

check('per-cell ownership survives the bundle before another drop, for every kind', () => {
  const sparse = (kind, name, hour, value) => {
    const cube = new Float32Array(HOURS).fill(NaN);
    cube[hour] = value;
    const tou = new Uint8Array(HOURS).fill(0xff);
    tou[hour] = 1;
    const hoursPresent = new Uint8Array(HOURS);
    hoursPresent[hour] = 1;
    const data = {
      cube,
      tou,
      hoursPresent,
      presence: new Uint8Array([1]),
      firstYear: 2035,
      numYears: 1,
      sourceColumns: [name],
    };
    if (kind === 'area') return { ...data, areas: ['SAMPLE_AREA'], metrics: [name] };
    if (kind === 'bus')
      return {
        ...data,
        buses: Int32Array.of(name === 'A' ? 1 : 2),
        names: [name],
        sourceColumns: [name === 'A' ? 1 : 2],
        quantity: 'Load (MW)',
      };
    if (kind === 'generator') return { ...data, generators: [name], quantity: 'Energy (MWh)' };
    return { ...data, interfaces: [name], quantity: 'Power Flow (MW)', unit: 'MW' };
  };
  for (const kind of ['area', 'bus', 'generator', 'interface']) {
    const append = coverageRegistry.appendTableOf(kind);
    const joined = append(sparse(kind, 'A', 0, NaN), sparse(kind, 'B', 1, 20)).table;
    const store = new CaseStore();
    const owner = store.createCase(`SAMPLE_${kind}`);
    const key = { kind };
    store.attachTable(owner.id, key, joined);
    const loaded = roundTrip(store.listCases(), GROUPINGS_CSV).restored.cases[0].tables.get(
      slotKey(key),
    ).data;
    assert.deepEqual(loaded.cellCoverage, joined.cellCoverage, `${kind}: packed ownership bytes`);
    const result = append(loaded, sparse(kind, 'A', 1, 30));
    assert.equal(result.table.cube[1], 30, `${kind}: later drop supplies the missing cell`);
    assert.equal(result.table.cube[HOURS + 1], 20);
    assert.equal(result.wrote, 1);
    const blank = append(result.table, sparse(kind, 'A', 0, 999));
    assert.ok(
      Number.isNaN(blank.table.cube[0]),
      `${kind}: explicit blank still wins after restore`,
    );
    const codec = coverageRegistry.tableKindEntry(kind);
    const { fields, cube } = codec.serialize(joined);
    assert.throws(
      () => codec.deserialize({ ...fields, cellCoverage: new Uint8Array(1) }, cube.buffer.slice(0)),
      /cell coverage/,
    );
    delete fields.cellCoverage;
    const legacy = codec.deserialize(fields, cube.buffer.slice(0));
    assert.equal(legacy.cellCoverage, undefined);
    assert.ok(
      Number.isNaN(append(legacy, sparse(kind, 'A', 1, 30)).table.cube[1]),
      'unknown legacy blanks remain authoritative',
    );
  }
});

// ---------------------------------------- the factor on Generator and Bus groups

const FACTOR_KINDS = {
  generator: {
    field: 'generatorGroups',
    mod: await import('../src/tables/generator/groups.ts'),
    adopt: 'adoptGeneratorGroups',
    exportFn: 'exportGeneratorGroups',
    clear: 'clearGeneratorGroups',
    // The shape an older build wrote: members bare, no `reversed`.
    old: {
      mapping: { key: { by: 'name', nameColumn: 'Name' }, groupColumn: 'Grouping' },
      members: [['SAMPLE_GG', ['SAMPLE_GEN_1', 'SAMPLE_GEN_2']]],
      unresolved: [{ group: 'SAMPLE_GG', busId: '90009', unitId: '1', reason: 'SAMPLE_ no unit' }],
    },
    keys: ['SAMPLE_GEN_1', 'SAMPLE_GEN_2'],
    notMember: 'SAMPLE_GEN_9',
    wrongType: 7,
  },
  bus: {
    field: 'busGroups',
    mod: await import('../src/tables/bus/groups.ts'),
    adopt: 'adoptBusGroups',
    exportFn: 'exportBusGroups',
    clear: 'clearBusGroups',
    old: {
      mapping: { key: { by: 'id', idColumn: 'BusID' }, groupColumn: 'Grouping' },
      members: [['SAMPLE_BG', [90001, 90002]]],
      unresolved: [{ group: 'SAMPLE_BG', name: 'SAMPLE_BUS_X', reason: 'SAMPLE_ no bus' }],
    },
    keys: [90001, 90002],
    notMember: 90009,
    wrongType: '90001',
  },
};

function restoreFactorField(field, value) {
  const { manifest } = buildManifest([], {});
  const wire = JSON.parse(JSON.stringify(manifest));
  wire[field] = JSON.parse(JSON.stringify(value));
  return restoreBundle(wire, []);
}

for (const [kind, spec] of Object.entries(FACTOR_KINDS)) {
  const { mod } = spec;
  const group = spec.old.members[0][0];
  const [first, second] = spec.keys;

  check(
    `${kind}: a bundle from before the factor restores every member +1 and saves as it was`,
    () => {
      mod[spec.clear]();
      const bundle = restoreFactorField(spec.field, spec.old);
      assert.deepEqual(bundle.warnings, []);
      mod[spec.adopt](bundle[spec.field]);
      assert.deepEqual(
        [...mod.coefficientsOfGroup(group)],
        [
          [first, 1],
          [second, 1],
        ],
      );
      const again = mod[spec.exportFn]();
      assert.deepEqual(again, spec.old);
      assert.equal('reversed' in again, false, 'nothing subtracts, so no field is written');
      assert.equal('directionColumn' in again.mapping, false);
      assert.equal(JSON.stringify(again), JSON.stringify(spec.old), 'byte for byte');
      mod[spec.clear]();
    },
  );

  check(`${kind}: a subtracted member and a subtracted kept row round-trip`, () => {
    mod[spec.clear]();
    const saved = JSON.parse(JSON.stringify(spec.old));
    saved.reversed = [[group, [second]]];
    saved.unresolved[0].direction = 'reversed';
    const bundle = restoreFactorField(spec.field, saved);
    assert.deepEqual(bundle.warnings, []);
    mod[spec.adopt](bundle[spec.field]);
    assert.deepEqual(
      [...mod.coefficientsOfGroup(group)],
      [
        [first, 1],
        [second, -1],
      ],
    );
    const again = mod[spec.exportFn]();
    assert.deepEqual(again, saved);
    assert.deepEqual(again.members, spec.old.members, '`members` keeps its shape');
    mod[spec.clear]();
  });

  const refusals = [
    [
      'a reversed member the group lacks',
      (saved) => (saved.reversed = [[group, [spec.notMember]]]),
      /is not in group/,
    ],
    [
      'a reversed group the map lacks',
      (saved) => (saved.reversed = [['SAMPLE_NO_GROUP', [first]]]),
      /is not in group/,
    ],
    [
      'a key of the wrong type',
      (saved) => (saved.reversed = [[group, [spec.wrongType]]]),
      /saved reversed member/,
    ],
    [
      'a reversed field that is not a list',
      (saved) => (saved.reversed = {}),
      /reversed member list/,
    ],
    [
      'a group listed twice in reversed',
      (saved) =>
        (saved.reversed = [
          [group, [spec.keys[0]]],
          [group, [spec.keys[1]]],
        ]),
      /listed twice/,
    ],
    [
      'a kept row direction of "forward"',
      (saved) => (saved.unresolved[0].direction = 'forward'),
      /direction other than/,
    ],
  ];
  for (const [what, damage, message] of refusals) {
    check(`${kind}: ${what} refuses the field with a warning, and the rest restores`, () => {
      const saved = JSON.parse(JSON.stringify(spec.old));
      damage(saved);
      const bundle = restoreFactorField(spec.field, saved);
      assert.equal(bundle[spec.field], null);
      assert.equal(bundle.warnings.length, 1);
      assert.match(bundle.warnings[0], message);
    });
  }
}

check('a crafted saved pin is refused with one counted line, never landed without a Case', () => {
  const ref = { kind: 'area', slotKey: 'area ', entity: 'North', variable: 'Load', unit: 'MW' };
  const good = { case: 0, color: '#111', ref };
  const bad = [
    ...['__proto__', 'length', 'constructor', '0', 0.5].map((c) => ({ ...good, case: c })),
    { case: 0, color: '#111' },
    { ...good, ref: [] },
    { ...good, color: 5 },
    { case: 0, ref },
    { calculation: 0, color: 7 },
    { ...good, ref: { ...ref, kind: 'calculation' } },
    ...[
      ['kind', 5],
      ['slotKey', null],
      ['variable', { toString: 1, valueOf: 1 }],
      ['unit', ['MW']],
      ['entity', { toString: 1, valueOf: 1 }],
      ['entity', Number.NaN],
      ['entity', null],
      ['label', 5],
      ['groupBy', { toString: 1, valueOf: 1 }],
      ['groupValue', 5],
    ].map(([field, value]) => ({ ...good, ref: { ...ref, [field]: value } })),
    { ...good, ref: { ...ref, groupBy: 'Case', groupValue: 'a', label: 5 } },
  ];
  const made = [{ id: 'case-a' }];
  const said = [];
  const back = restorePins([good, ...bad], made, () => undefined, said);
  assert.equal(back.length, 1);
  assert.equal(back[0].ref.caseId, 'case-a');
  assert.deepEqual(said, [`${bad.length} saved pins could not be read and were left out.`]);
  // A bus id stays a number, and a pin with optional strings present is valid.
  const valid = restorePins(
    [
      {
        ...good,
        ref: { ...ref, entity: 10002, label: 'X (10002)', groupBy: 'g', groupValue: 'v' },
      },
    ],
    made,
  );
  assert.equal(valid.length, 1);
  // An index past the made Cases, and a Calculation that did not restore, are
  // silent drops, not unreadable pins.
  const silent = [];
  assert.deepEqual(
    restorePins(
      [
        { ...good, case: 5 },
        { ...good, case: -1 },
        { calculation: 9, color: '#111' },
      ],
      made,
      () => undefined,
      silent,
    ),
    [],
  );
  assert.deepEqual(silent, []);
  const one = [];
  restorePins([5], made, () => undefined, one);
  assert.deepEqual(one, ['1 saved pin could not be read and was left out.']);
  for (const pins of [5, {}]) {
    const line = [];
    assert.deepEqual(
      restorePins(pins, made, () => undefined, line),
      [],
    );
    assert.equal(line.length, 1);
  }
});

console.log(`\n${passed} checks passed.`);
