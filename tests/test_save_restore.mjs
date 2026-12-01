// tests/test_save_restore.mjs — save and both restore paths, through
// `createSaveRestore` and a fake host.
//
// The Case store and the limits store are the real ones, so what a restore
// leaves behind is read off them. Everything else the host does is recorded
// in one list, so each ordering rule is an index comparison: a restore builds
// before it removes, display names land before the view repaints, and the
// inventory is reconciled after every input it reconciles against.
//
// Run: node tests/test_save_restore.mjs

import assert from 'node:assert/strict';
import './test_loader.mjs';

const { createSaveRestore } = await import('../src/app/save-restore.ts');
const { CaseStore } = await import('../src/model/case-model.ts');
const { createLimitsStore } = await import('../src/limits/store.ts');
const { buildManifest } = await import('../src/storage/envelope.ts');
const { restoreBundle } = await import('../src/storage/store.ts');
const { createCaseViews } = await import('../src/app/case-views.ts');
const { createCalculationStore } = await import('../src/calc/model.ts');
const { restoreCalculations, saveCalculations } = await import('../src/calc/envelope.ts');

let passed = 0;
async function check(label, fn) {
  await fn();
  passed++;
  console.log(`ok - ${label}`);
}

const KINDS = ['area', 'bus', 'generator', 'interface'];
const AREA = { kind: 'area' };
const FLOW = { kind: 'interface', variant: 'Power Flow (MW)' };

/** A limits table naming one path, told apart by its value. */
function limitTable(source, value) {
  return {
    source,
    byInterface: new Map([['SAMPLE_P01', { max: new Float32Array(12).fill(value) }]]),
  };
}

/** A restored Case holding the given slots; the data is a label, since the
 * store never looks inside a table. */
function savedCase(name, slots, displayName) {
  const tables = new Map(
    slots.map((key) => [JSON.stringify(key), { key, data: `${name}:${key.kind}` }]),
  );
  return { id: `saved-${name}`, name, tables, ...(displayName ? { displayName } : {}) };
}

/** A bundle as the storage readers hand it over. */
function bundle(restoredCases, extra = {}) {
  return {
    restoredCases,
    warnings: ['SAMPLE warning: a kind this build skips.'],
    pins: [],
    groupings: null,
    generatorGroups: null,
    busGroups: null,
    interfaceGroups: null,
    lookups: new Map(),
    limits: { shared: undefined, byIndex: new Map(), dropped: 0 },
    inventory: { records: [] },
    calculations: [],
    ...extra,
  };
}

/** A loaded study, a fake host over it and the list of what the host did. */
function setup({
  read,
  load,
  download,
  save,
  attachThrowsOn,
  throwIn = [],
  contents,
  onAdopt,
  onRestoreView,
  onAdoptLookups,
} = {}) {
  const store = new CaseStore();
  const calcStore = createCalculationStore();
  const old = store.createCase('SAMPLE_old');
  store.attachTable(old.id, AREA, 'old:area');
  const limits = createLimitsStore();
  limits.setCaseLimits(old.id, limitTable('old.csv', 1));
  const calls = [];
  const said = new Map();
  /** A host step the test makes throw, as a bug or a bad block would. */
  const fail = (step) => {
    if (throwIn.includes(step)) throw new Error(`SAMPLE ${step} failed`);
  };

  const cases = {
    listCases: () => store.listCases(),
    createCase: (name) => {
      calls.push(`createCase ${name}`);
      return store.createCase(name);
    },
    attachTable: (id, key, data, opts) => {
      if (attachThrowsOn !== undefined && data === attachThrowsOn) throw new Error('SAMPLE slot');
      store.attachTable(id, key, data, opts);
    },
    removeCase: (id) => {
      calls.push(`removeCase ${id}`);
      store.removeCase(id);
    },
    setDisplayName: (id, text) => {
      calls.push(`setDisplayName ${text}`);
      store.setDisplayName(id, text);
    },
  };
  const host = {
    cases,
    limits: {
      dropCaseLimits: (id) => limits.dropCaseLimits(id),
      adoptLimits: (shared, byCase) => {
        calls.push('adoptLimits');
        fail('adoptLimits');
        limits.adoptLimits(shared, byCase);
      },
      caseLimits: () => limits.caseLimits(),
    },
    inventory: {
      restore: (saved, context) => {
        calls.push({ restore: context });
        fail('restore');
      },
      logRefused: (files, reason) => calls.push(`logRefused ${reason}`),
      logRefusedSource: (source, reason) => calls.push(`logRefusedSource ${source}: ${reason}`),
    },
    storage: {
      downloadBundle: async (loaded, progress, contents) => {
        calls.push({ download: loaded, contents });
        if (download) return download();
        return 'SAMPLE.gvmb';
      },
      saveBundle: async (loaded, progress, contents) => {
        calls.push({ save: loaded, contents });
        if (save) save();
      },
      readBundleFile: async () => read(),
      loadBundle: async () => load(),
    },
    say: (channel, lines) => said.set(channel, [...lines]),
    setBusy: (message) => calls.push(`busy ${message}`),
    render: () => calls.push('render'),
    closeContents: () => calls.push('closeContents'),
    dropCaseBuffers: (id) => calls.push(`dropCaseBuffers ${id}`),
    contents: () => {
      calls.push('contents');
      return contents ? contents() : { layout: ['time'] };
    },
    restoreView: (loaded, made) => {
      calls.push({ restoreView: made });
      fail('restoreView');
      onRestoreView?.(loaded, made);
      return restoreCalculations(loaded.calculations ?? [], made, calcStore, KINDS).warnings;
    },
    adoptGroups: (loaded, named, taken) => {
      calls.push('adoptGroups');
      taken.add('groups:area');
      fail('adoptGroups');
      onAdopt?.(loaded);
      return [`groups from ${named.inline}`];
    },
    adoptLookups: () => {
      calls.push('adoptLookups');
      fail('adoptLookups');
      onAdoptLookups?.();
    },
    lookupSources: () => ['SAMPLE_list.csv'],
  };
  for (const kind of ['area', 'interface', 'bus', 'generator']) said.set(kind, [`${kind} account`]);
  said.set('session', ['earlier session note']);
  return { store, old, limits, calcStore, calls, said, flow: createSaveRestore(host) };
}

const index = (calls, match) =>
  calls.findIndex((call) => (typeof match === 'string' ? call === match : match(call)));
const file = (name) => ({ name });

// ------------------------------------------------------------------- save

await check('save refuses a study with no table, and writes nothing', async () => {
  const { store, old, calls, said, flow } = setup();
  store.detachTable(old.id, AREA);
  await flow.saveAll();
  assert.deepEqual(said.get('session'), ['Nothing to save yet — drop a CSV export first.']);
  assert.equal(
    index(calls, (call) => call.download || call.save),
    -1,
    'no writer ran',
  );
});

await check('save hands both writers every Case, reads its contents once', async () => {
  const { store, calls, said, flow } = setup();
  // An Interface-only Case: a save that kept only Area tables would leave it
  // out of the .gvmb and OPFS.
  const flowOnly = store.createCase('SAMPLE_flow_only');
  store.attachTable(flowOnly.id, FLOW, 'flow');
  await flow.saveAll();
  const download = calls.find((call) => call.download);
  const save = calls.find((call) => call.save);
  assert.equal(download.download.length, 2, 'the file gets both Cases');
  assert.equal(save.save.length, 2, 'and so does origin-private storage');
  assert.equal(download.contents, save.contents, 'one read of the contents serves both');
  assert.equal(calls.filter((call) => call === 'contents').length, 1);
  assert.ok(index(calls, (call) => call.download) < index(calls, (call) => call.save));
  assert.match(said.get('session')[0], /^Saved 2 case\(s\) \(2 table\(s\)\) to SAMPLE\.gvmb/);
  assert.equal(calls.at(-1), 'busy null', 'and the busy line ends');
});

await check('a cancelled save says so, and ends the busy line', async () => {
  const { calls, said, flow } = setup({
    download: () => {
      throw new DOMException('cancelled', 'AbortError');
    },
  });
  await flow.saveAll();
  assert.deepEqual(said.get('session'), ['Save cancelled.']);
  assert.equal(
    index(calls, (call) => call.save),
    -1,
    'the second writer never ran',
  );
  assert.equal(calls.at(-1), 'busy null');
});

await check('a browser copy that fails after the file is written says both', async () => {
  const { calls, said, flow } = setup({
    save: () => {
      throw new Error('Wrote 10 of 20 bytes; the browser storage is SAMPLE full.');
    },
  });
  await flow.saveAll();
  assert.deepEqual(said.get('session'), [
    'Saved 1 case(s) (1 table(s)) to SAMPLE.gvmb. Could not also keep a copy in this browser: ' +
      'Wrote 10 of 20 bytes; the browser storage is SAMPLE full. Load… here will not have ' +
      'this save; drop the .gvmb file in to restore it.',
  ]);
  assert.equal(calls.at(-1), 'busy null');
});

await check('a file that fails to write is a failed save', async () => {
  const { calls, said, flow } = setup({
    download: () => {
      throw new Error('SAMPLE disk error');
    },
  });
  await flow.saveAll();
  assert.deepEqual(said.get('session'), ['Save failed: SAMPLE disk error']);
  assert.equal(
    index(calls, (call) => call.save),
    -1,
    'the browser copy is not attempted',
  );
});

// ------------------------------------------------------------ restore

await check('a bundle with no readable table is refused, the study untouched', async () => {
  const empty = bundle([savedCase('SAMPLE_empty', [])]);
  for (const path of ['file', 'load']) {
    const { store, old, calls, said, flow } = setup({ read: () => empty, load: () => empty });
    const notes =
      path === 'file'
        ? await flow.restoreBundleFile(file('SAMPLE.gvmb'))
        : (await flow.loadAll(), said.get('session'));
    assert.deepEqual(
      store.listCases().map((entry) => entry.id),
      [old.id],
      `${path}: the loaded study is left as it was`,
    );
    assert.match(notes[0], /carried no table this build can read/, path);
    assert.ok(notes.includes(empty.warnings[0]), `${path}: the warnings are said even so`);
    assert.ok(
      index(calls, (call) => typeof call === 'string' && call.startsWith('logRefused')) >= 0,
      `${path}: the refusal is logged`,
    );
    assert.equal(
      index(calls, (call) => call.restoreView),
      -1,
      `${path}: nothing is adopted`,
    );
    assert.equal(said.get('area')[0], 'area account', `${path}: no kind channel is cleared`);
  }
});

await check('a restore builds every Case before it removes one, with every slot', async () => {
  const saved = bundle([
    savedCase('SAMPLE_a', [AREA, FLOW]),
    savedCase('SAMPLE_b', [FLOW], 'SAMPLE shown'),
  ]);
  const { store, old, limits, calls, flow } = setup({ read: () => saved });
  const notes = await flow.restoreBundleFile(file('SAMPLE.gvmb'));
  assert.equal(notes[0], 'Restored 2 case(s) from SAMPLE.gvmb.');
  assert.ok(notes.includes(saved.warnings[0]), 'the warnings are said');
  assert.ok(
    index(calls, 'createCase SAMPLE_b') < index(calls, `removeCase ${old.id}`),
    'the old Case goes only once every new one exists',
  );
  const now = store.listCases();
  assert.deepEqual(
    now.map((entry) => [entry.name, [...entry.tables.values()].map((t) => t.data)]),
    [
      ['SAMPLE_a', ['SAMPLE_a:area', 'SAMPLE_a:interface']],
      ['SAMPLE_b', ['SAMPLE_b:interface']],
    ],
    'every slot of every saved Case is attached, not only Area',
  );
  assert.equal(now[1].displayName, 'SAMPLE shown', 'a saved display name is adopted');
  assert.equal(limits.caseLimits().has(old.id), false, "the old Case's limits go with it");
  assert.ok(index(calls, `dropCaseBuffers ${old.id}`) >= 0, 'and so do its drawn buffers');
});

await check('a restore that throws part-way rolls back and keeps the study', async () => {
  const saved = bundle([savedCase('SAMPLE_a', [AREA]), savedCase('SAMPLE_b', [AREA])]);
  const { store, old, said, flow } = setup({ read: () => saved, attachThrowsOn: 'SAMPLE_b:area' });
  const notes = await flow.restoreBundleFile(file('SAMPLE.gvmb'));
  assert.deepEqual(notes, ['SAMPLE.gvmb: SAMPLE slot']);
  assert.deepEqual(
    store.listCases().map((entry) => entry.id),
    [old.id],
    'the half-built Cases are removed and the loaded one kept',
  );
  assert.equal(said.get('area')[0], 'area account', 'no kind channel is cleared');
});

await check('a restore clears every kind channel, and not session', async () => {
  const saved = bundle([savedCase('SAMPLE_a', [AREA])]);
  const { said, flow } = setup({ read: () => saved });
  await flow.restoreBundleFile(file('SAMPLE.gvmb'));
  for (const kind of ['area', 'interface', 'bus', 'generator']) {
    assert.deepEqual(said.get(kind), [], `${kind}: an account of Cases that are gone`);
  }
  assert.deepEqual(said.get('session'), ['earlier session note'], 'the caller writes session');
});

await check('both restore paths adopt one session, in one order, by the Cases made', async () => {
  const saved = () =>
    bundle([savedCase('SAMPLE_a', [AREA]), savedCase('SAMPLE_b', [FLOW], 'SAMPLE shown')], {
      // Pinned to the SECOND Case only, so a restore by the saved id or from
      // the wrong end is caught.
      limits: {
        shared: undefined,
        byIndex: new Map([[1, limitTable('own.csv', 250)]]),
        dropped: 1,
      },
      lookups: new Map([['buslist', { rowCount: 3, entity: 'bus' }]]),
    });
  const orders = [];
  for (const path of ['file', 'load']) {
    const { store, limits, calls, said, flow } = setup({ read: saved, load: saved });
    const notes =
      path === 'file'
        ? await flow.restoreBundleFile(file('SAMPLE.gvmb'))
        : (await flow.loadAll(), said.get('session'));
    const made = store.listCases();
    assert.equal(limits.limitFor(made[1].id, 'SAMPLE_P01')?.max[0], 250, `${path}: by index`);
    assert.equal(limits.limitFor(made[0].id, 'SAMPLE_P01'), undefined, path);
    assert.ok(
      notes.some((line) => /limits pinned to 1 case\(s\)\. 1 case-specific limit table/.test(line)),
      `${path}: the dropped limit table is said`,
    );
    assert.ok(
      notes.some((line) => /3 bus row\(s\), from SAMPLE_list\.csv/.test(line)),
      path,
    );
    const restore = calls.find((call) => call.restore).restore;
    assert.deepEqual(
      restore.made.map((entry) => entry.id),
      made.map((entry) => entry.id),
      `${path}: the inventory is re-keyed onto the Cases made`,
    );
    assert.ok(restore.adopted.has('groups:area'), `${path}: an input the groups took is adopted`);
    assert.ok(restore.adopted.has('buslist'), `${path}: a carried list is adopted`);
    orders.push(
      calls
        .filter((call) =>
          typeof call === 'object'
            ? call.restoreView || call.restore
            : /^(setDisplayName|adopt)/.test(call),
        )
        .map((call) => (typeof call === 'object' ? Object.keys(call)[0] : call.split(' ')[0])),
    );
  }
  assert.deepEqual(orders[0], [
    'setDisplayName',
    'restoreView',
    'adoptGroups',
    'adoptLookups',
    'adoptLimits',
    'restore',
  ]);
  assert.deepEqual(orders[1], orders[0], 'Load… adopts exactly what a dropped bundle does');
});

await check("both restore paths hand the host the bundle's groupings CSV unchanged", async () => {
  const signed =
    'Name,Grouping,Sign\nSAMPLE_AREA_1,SAMPLE_ZONE_N,added\nSAMPLE_AREA_2,SAMPLE_ZONE_N,subtracted\n';
  const saved = () => bundle([savedCase('SAMPLE_a', [AREA])], { groupings: signed });
  for (const path of ['file', 'load']) {
    let handed;
    const { flow } = setup({
      read: saved,
      load: saved,
      onAdopt: (loaded) => (handed = loaded.groupings),
    });
    if (path === 'file') await flow.restoreBundleFile(file('SAMPLE.gvmb'));
    else await flow.loadAll();
    assert.equal(handed, signed, `${path}: the CSV reaches the host as saved`);
  }
});

await check('a step that fails after the swap is said, and the restore still lands', async () => {
  const saved = () =>
    bundle([savedCase('SAMPLE_a', [AREA])], {
      generatorGroups: new Map(),
      lookups: new Map([['buslist', { rowCount: 3, entity: 'bus' }]]),
      limits: { shared: limitTable('shared.csv', 9), byIndex: new Map(), dropped: 0 },
    });
  for (const path of ['file', 'load']) {
    const { store, old, calls, said, flow } = setup({
      read: saved,
      load: saved,
      throwIn: ['restoreView', 'adoptGroups', 'adoptLookups'],
    });
    const notes =
      path === 'file'
        ? await flow.restoreBundleFile(file('SAMPLE.gvmb'))
        : (await flow.loadAll(), said.get('session'));
    assert.deepEqual(
      store.listCases().map((entry) => entry.name),
      ['SAMPLE_a'],
      `${path}: the old Case is gone, so the restore is not called refused`,
    );
    assert.ok(!store.listCases().some((entry) => entry.id === old.id), path);
    assert.equal(
      index(calls, (call) => typeof call === 'string' && call.startsWith('logRefused')),
      -1,
      `${path}: nothing is logged refused`,
    );
    for (const failed of ['restoreView', 'adoptGroups', 'adoptLookups']) {
      assert.ok(
        notes.some((line) => line.includes(`SAMPLE ${failed} failed`)),
        `${path}: ${failed} is said`,
      );
    }
    assert.ok(
      notes.some((line) => /carried shared limits from shared\.csv/.test(line)),
      `${path}: the steps after a failure still run`,
    );
    const restore = calls.find((call) => call.restore)?.restore;
    assert.ok(restore, `${path}: the inventory is still reconciled`);
    assert.ok(restore.adopted.has('groups:area'), `${path}: what the groups took before failing`);
    assert.ok(!restore.adopted.has('groups:generator'), `${path}: not what they did not`);
    assert.ok(!restore.adopted.has('buslist'), `${path}: a list that failed is not adopted`);
    assert.ok(restore.adopted.has('limits (shared)'), `${path}: the limits that landed are`);
  }
});

await check('an inventory that fails to reconcile is said, and the restore stands', async () => {
  const saved = bundle([savedCase('SAMPLE_a', [AREA])]);
  const { store, calls, flow } = setup({ read: () => saved, throwIn: ['restore'] });
  const notes = await flow.restoreBundleFile(file('SAMPLE.gvmb'));
  assert.equal(notes[0], 'Restored 1 case(s) from SAMPLE.gvmb.');
  assert.ok(notes.some((line) => line.includes('SAMPLE restore failed')));
  assert.deepEqual(
    store.listCases().map((entry) => entry.name),
    ['SAMPLE_a'],
  );
  assert.equal(
    index(calls, (call) => typeof call === 'string' && call.startsWith('logRefused')),
    -1,
  );
});

await check('Load… closes the Contents panel first, and logs a bundle it refuses', async () => {
  const { calls, flow } = setup({
    load: () => {
      throw new Error('SAMPLE stale version');
    },
  });
  await assert.rejects(flow.loadAll(), /SAMPLE stale version/, 'the caller hears the failure');
  assert.equal(calls[0], 'closeContents');
  assert.equal(calls[1], 'busy Loading…');
  assert.ok(calls.includes('logRefusedSource origin-private storage: SAMPLE stale version'));
  assert.equal(calls.at(-1), 'busy null');
});

await check('a Case spanning three years keeps its span through both restore paths', async () => {
  const HOURS = 8784;
  const GEN = { kind: 'generator', variant: 'Generation (MWh)' };
  const cube = new Float32Array(2 * 3 * HOURS);
  for (let i = 0; i < cube.length; i++) cube[i] = i;
  const table = {
    cube,
    generators: ['SAMPLE_G1', 'SAMPLE_G2'],
    presence: new Uint8Array(2).fill(1),
    tou: new Uint8Array(3 * HOURS),
    hoursPresent: new Uint8Array(3 * HOURS).fill(1),
    sourceColumns: ['SAMPLE_G1', 'SAMPLE_G2'],
    firstYear: 2035,
    numYears: 3,
    quantity: 'Generation (MWh)',
  };
  const tables = new Map([[JSON.stringify(GEN), { key: GEN, data: table }]]);
  const { manifest, cubes } = buildManifest([{ id: 'span', name: 'SAMPLE_span', tables }], {});
  const wire = JSON.parse(JSON.stringify(manifest));
  const all = Buffer.concat(cubes.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)));
  const saved = restoreBundle(wire, [
    all.buffer.slice(all.byteOffset, all.byteOffset + all.length),
  ]);
  for (const path of ['file', 'load']) {
    const { store, flow } = setup({ read: () => saved, load: () => saved });
    if (path === 'file') await flow.restoreBundleFile(file('SAMPLE.gvmb'));
    else await flow.loadAll();
    const [restored] = store.listCases();
    assert.equal(restored.name, 'SAMPLE_span', path);
    const data = [...restored.tables.values()][0].data;
    assert.deepEqual([data.firstYear, data.numYears], [2035, 3], `${path}: the table's span`);
    assert.ok(
      Buffer.from(data.cube.buffer, data.cube.byteOffset, data.cube.byteLength).equals(
        Buffer.from(cube.buffer),
      ),
      `${path}: every year's hours`,
    );
    const views = createCaseViews(store);
    assert.deepEqual(views.spanOfCase(restored.id), { firstYear: 2035, numYears: 3 }, path);
    assert.deepEqual(views.loadedYears(), [2035, 2036, 2037], `${path}: every year of the span`);
  }
});

// ------------------------------------------------------------ Calculations

const savedCalc = (name, caseIndex) => ({
  name,
  unit: 'MW',
  temporal: 'MEAN',
  operands: [
    {
      case: caseIndex,
      caseName: 'SAMPLE_b',
      kind: 'interface',
      slotKey: 'interface Power Flow (MW)',
      variable: 'Power Flow (MW)',
      unit: 'MW',
      entity: 'SAMPLE_P01',
    },
  ],
  formula: { v: 1, tree: { op: '*', a: { x: 1 }, b: { n: 2 } } },
});
const { readSavedCalculations } = await import('../src/calc/envelope.ts');

await check('both restore paths adopt Calculations onto the Cases made, by index', async () => {
  const saved = () =>
    bundle([savedCase('SAMPLE_a', [AREA]), savedCase('SAMPLE_b', [FLOW])], {
      calculations: readSavedCalculations([savedCalc('Doubled', 1)]).entries,
    });
  for (const path of ['file', 'load']) {
    const { store, calcStore, flow } = setup({ read: saved, load: saved });
    if (path === 'file') await flow.restoreBundleFile(file('SAMPLE.gvmb'));
    else await flow.loadAll();
    const made = store.listCases();
    assert.equal(calcStore.list().length, 1, path);
    assert.equal(calcStore.list()[0].operands[0].series.caseId, made[1].id, `${path}: by index`);
  }
});

await check('a bundle with no calculations empties the store on both paths', async () => {
  const saved = () => bundle([savedCase('SAMPLE_a', [AREA])], { calculations: [] });
  for (const path of ['file', 'load']) {
    const { calcStore, flow } = setup({ read: saved, load: saved });
    calcStore.adopt(1, () => [
      { name: 'Old', unit: '', temporal: 'MEAN', operands: [], formula: { x: 1 } },
    ]);
    assert.equal(calcStore.list().length, 1, path);
    if (path === 'file') await flow.restoreBundleFile(file('SAMPLE.gvmb'));
    else await flow.loadAll();
    assert.deepEqual(calcStore.list(), [], path);
  }
});

await check('a restore warning from the view reaches the notes on both paths', async () => {
  const saved = () =>
    bundle([savedCase('SAMPLE_a', [AREA])], {
      calculations: readSavedCalculations([
        {
          ...savedCalc('Odd', 0),
          operands: [{ ...savedCalc('x', 0).operands[0], kind: 'turbine' }],
        },
      ]).entries,
    });
  const mentions = (lines) => lines.some((line) => /“Odd”.*“turbine”/.test(line));
  const { flow: byFile } = setup({ read: saved });
  assert.ok(mentions(await byFile.restoreBundleFile(file('SAMPLE.gvmb'))), 'file');
  const { flow: byLoad, said } = setup({ load: saved });
  await byLoad.loadAll();
  assert.ok(mentions(said.get('session')), 'load');
});

await check('a save warning joins the note of every outcome that wrote the file', async () => {
  const warn = 'Calculation “Mystery” is kept as saved, but a Case or Calculation was removed.';
  const contents = () => ({
    layout: ['time'],
    calculations: { entries: [], calcIds: [], warnings: [warn] },
  });
  const ok = setup({ contents });
  await ok.flow.saveAll();
  assert.equal(ok.said.get('session').at(-1), warn, 'saved both places');
  const partial = setup({
    contents,
    save: () => {
      throw new Error('SAMPLE quota');
    },
  });
  await partial.flow.saveAll();
  assert.equal(partial.said.get('session').at(-1), warn, 'saved to the file only');
  const cancelled = setup({
    contents,
    download: () => {
      throw new DOMException('cancelled', 'AbortError');
    },
  });
  await cancelled.flow.saveAll();
  assert.deepEqual(cancelled.said.get('session'), ['Save cancelled.'], 'nothing was written');
  const clean = setup();
  await clean.flow.saveAll();
  assert.equal(clean.said.get('session').length, 1, 'no warning, no extra line');
});

await check('an unreadable Calculation is written back as saved by the same save', async () => {
  const raw = {
    ...savedCalc('Newer', 0),
    formula: { v: 3, tree: { fn: 'log', args: [{ x: 1 }] } },
  };
  const { store, calcStore, flow, calls } = setup({
    read: () =>
      bundle([savedCase('SAMPLE_a', [AREA])], {
        calculations: readSavedCalculations([raw]).entries,
      }),
    contents: () => ({
      calculations: saveCalculations(
        calcStore.list(),
        store.listCases().map((c) => c.id),
      ),
    }),
  });
  await flow.restoreBundleFile(file('SAMPLE.gvmb'));
  await flow.saveAll();
  const saved = calls.find((call) => call.download).contents.calculations;
  assert.deepEqual(saved.entries, [raw]);
});

await check(
  'a narrowed pin restored before its list arrives is repaired when the list lands',
  async () => {
    const { createBrowseWiring } = await import('../src/app/browse-wiring.ts');
    const { createBrowseScopes } = await import('../src/app/browse-scope.ts');
    const { buildGeneratorTab } = await import('../src/tables/generator/ui/browse.ts');
    const { buildLookup } = await import('../src/lookups/parse.ts');
    const { savePins, restorePins, carryFilterContext, keptRowKeys, withoutEmptyRows } =
      await import('../src/ui/browse-model.ts');
    const { resolveDraws } = await import('../src/app/draw.ts');
    const { createSeriesPool } = await import('../src/series/pool.ts');
    const { YEAR_SLOT_HOURS: H } = await import('../src/model/calendar.ts');

    const EVERY_HOUR = {
      years: null,
      dates: null,
      hoursOfDay: null,
      daysOfWeek: null,
      seasons: null,
      tou: null,
    };
    const NAMES = ['SAMPLE_G1', 'SAMPLE_G2', 'SAMPLE_G3', 'SAMPLE_G4'];
    const QUANTITY = 'Generation (MWh)';
    const table = () => {
      const cube = new Float32Array(NAMES.length * H);
      [1, 2, 4, 8].forEach((level, i) => cube.fill(level, i * H, (i + 1) * H));
      return {
        cube,
        presence: new Uint8Array(NAMES.length).fill(1),
        generators: NAMES,
        tou: new Uint8Array(H),
        sourceColumns: NAMES,
        firstYear: 2035,
        numYears: 1,
        quantity: QUANTITY,
      };
    };
    const listOf = (areas) =>
      buildLookup({
        entity: 'generator',
        keyColumn: 'Name',
        columns: ['Name', 'FuelType', 'Area Name'],
        rows: new Map(NAMES.map((name, i) => [name, [name, i === 2 ? 'WIND' : 'GAS', areas[i]]])),
        sources: [],
      });
    const A1 = 'SAMPLE_AREA_1';
    const A2 = 'SAMPLE_AREA_2';

    // The pin as frozen in a study whose GAS units in SAMPLE_AREA_1 are G1, G4.
    const live = new CaseStore();
    const liveCase = live.createCase('SAMPLE_2035');
    const slot = { kind: 'generator', variant: QUANTITY };
    live.attachTable(liveCase.id, slot, table());
    const liveViews = createCaseViews(live);
    const frozenList = listOf([A1, A2, A1, A1]);
    const scope = createBrowseScopes().scope(
      liveViews.generatorRows(),
      'generator',
      [liveCase.id],
      EVERY_HOUR,
      new Map([[liveCase.id, { name: liveCase.name, label: liveCase.name }]]),
    );
    const input = { tables: scope.tables, list: frozenList, areas: null };
    const base = withoutEmptyRows(buildGeneratorTab(input));
    const view = {
      sort: null,
      filters: new Map([['list.Area Name', { kind: 'values', values: [A1] }]]),
      groupBy: 'list.FuelType',
    };
    const grouped = buildGeneratorTab({
      ...input,
      groupBy: 'list.FuelType',
      keep: keptRowKeys(base, view),
    });
    const gas = carryFilterContext(grouped, base, view, undefined, liveViews.caseNames).rows.find(
      (row) => row.groupValue === 'GAS',
    );
    assert.deepEqual(gas.members, ['SAMPLE_G1', 'SAMPLE_G4']);
    const pins = savePins([{ ref: gas, color: '#123456' }], [liveCase.id]);

    // The restore: the view (pins) first, the lists second.
    const { freshnessKey } = await import('../src/app/render-frame.ts');
    const { adoptLookups, allLookups, clearLookups, lookupFor } =
      await import('../src/lookups/store.ts');
    clearLookups();
    const seen = [];
    let wiring;
    let views;
    const drawn = (made) => {
      const ref = restorePins(pins, made)[0].ref;
      const result = wiring.pinMembers(ref);
      const [line] = resolveDraws(
        {
          filters: EVERY_HOUR,
          caseLabel: views.caseLabel,
          caseNames: views.caseNames,
          areaCases: () => [],
          interfaceRows: () => [],
          busRows: () => [],
          generatorRows: views.generatorRows,
          busNames: () => new Map(),
          busKv: () => null,
          interfaceRange: () => ({}),
          narrowedMembers: wiring.pinMembers,
          lines: createSeriesPool(),
        },
        [{ ref, color: '#000', dashed: false }],
      );
      return { result, line };
    };
    let environment;
    environment = setup({
      read: () =>
        bundle(
          [
            {
              id: 'saved-a',
              name: 'SAMPLE_2035',
              tables: new Map([[JSON.stringify(slot), { key: slot, data: table() }]]),
            },
          ],
          { pins, lookups: new Map([['generatorlist', { rowCount: 4, entity: 'generator' }]]) },
        ),
      onRestoreView: (_loaded, made) => {
        views = createCaseViews(environment.store);
        wiring = createBrowseWiring({
          views,
          browse: createBrowseScopes(),
          query: () => ({ cases: [], filters: EVERY_HOUR }),
          pinRevision: () =>
            freshnessKey({
              lookups: allLookups(),
              groupingsRev: 0,
              generatorGroupsRev: 0,
              busGroupsRev: 0,
              interfaceGroupsRev: 0,
              calculations: 0,
              limits: { shared: undefined, cases: new Map() },
            }),
          areaMemberships: () => new Map(),
          generatorMemberships: () => new Map(),
          busMemberships: () => new Map(),
          lookupFor,
          interfaceRange: () => ({}),
          calculations: () => [],
        });
        seen.push(drawn(made));
      },
      onAdoptLookups: () => {
        // The list arrives with another area for G2 and G4 than the pin saw.
        adoptLookups([['generatorlist', listOf([A1, A1, A1, A2])]]);
        seen.push(drawn(environment.store.listCases()));
      },
    });
    const noted = await environment.flow.restoreBundleFile(file('SAMPLE.gvmb'));
    assert.equal(seen.length, 2, noted.join(' | '));
    const [first, last] = seen;
    assert.deepEqual(first.result.members, ['SAMPLE_G1', 'SAMPLE_G4'], 'the saved members');
    assert.match(first.result.fallback, /GeneratorList is not loaded/, 'and why');
    assert.equal(first.result.entry, 0);
    assert.equal(first.line.values, null, 'and the bucket cannot be summed without its list');
    assert.equal(last.result.fallback, undefined);
    assert.deepEqual(last.result.members, ['SAMPLE_G1', 'SAMPLE_G2'], 'the bucket now');
    assert.equal(last.line.values[0], 3, 'G1 + G2: 1 + 2, drawn after the last step');
    clearLookups();
  },
);

console.log(`\n${passed} save/restore checks passed.`);
