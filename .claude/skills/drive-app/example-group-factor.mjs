// .claude/skills/drive-app/example-group-factor.mjs
//
// Worked example: a group member counted Subtracted in every kind's editor,
// through the tab, a pin, a saved CSV, a drop, a bundle save and restore, and
// an older bundle that must read exactly as it did, and a pinned bucket that
// stays the live bucket narrowed by its frozen filters through a list change,
// a Case switch, an hour filter and a restore. Exits 1 when a check fails.
// See SKILL.md.
import { readFileSync, writeFileSync } from 'node:fs';
import {
  chromium,
  open,
  loadGroupStudy,
  loadCaseFiles,
  tab,
  pinRow,
  editGroup,
  makeGroup,
  markMember,
  memberMarks,
  tabRows,
  variables,
  notes,
  dropMembership,
  selectedRows,
  manifestOf,
  idle,
  S,
} from './drive.mjs';

// An older build's bundle, its Selected rows and four editor CSVs, copied
// into `$GV_WORK/old` (or named by GV_OLD) before this build ever re-saves them.
const OLD = process.env.GV_OLD ?? `${S}/old`;
let failed = 0;
function check(label, actual, expected) {
  const same = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${same ? 'ok  ' : 'FAIL'} ${label}: ${JSON.stringify(actual)}`);
  if (!same) {
    failed++;
    console.log(`     expected ${JSON.stringify(expected)}`);
  }
}
function checkTrue(label, ok, detail = '') {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? `: ${detail}` : ''}`);
  if (!ok) failed++;
}
const num = (text) => Number(String(text).replace(/[,%]/g, ''));
const averageOf = (rows, pattern, caseName = 'SAMPLE_Summer') =>
  rows.find((r) => r.Case === caseName && pattern.test(r.Entity ?? Object.values(r).join(' | ')))
    ?.Average;
const tabAverage = async (page, tabName, group) => {
  const rows = await tabRows(page, tabName);
  const row = rows.find(
    (r) => r.Case === 'SAMPLE_Summer' && Object.values(r).some((v) => v === group),
  );
  return row?.Average;
};
async function saveBundle(page, path) {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Save', exact: true }).click(),
  ]);
  await download.saveAs(path);
}
async function saveCsv(page, path) {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: /Save CSV/ }).click(),
  ]);
  await download.saveAs(path);
  return readFileSync(path, 'utf8');
}
const closeEditor = async (page) => {
  const modal = page.locator('.modal-backdrop');
  await modal
    .getByRole('button', { name: /Cancel|Close/ })
    .first()
    .click();
  await modal.waitFor({ state: 'detached' });
};
/** Open a kind's editor, select `group`, return its marks, close it. */
async function marksOf(page, tabName, group) {
  await tab(page, tabName);
  await page.getByRole('button', { name: /Edit group/ }).click();
  const modal = page.locator('.modal-backdrop');
  await modal
    .locator('.groups-list')
    .nth(0)
    .locator('.groups-item', { hasText: group })
    .first()
    .click();
  const marks = await memberMarks(modal);
  return { modal, marks };
}

const WITHHELD =
  'Area Groups does not offer "Avg LMP Weighted by Load ($/MWh)": a group subtracts an area, and a mean weighted by a negative Load (MWh) is not a $/MWh.';
const WEIGHTED = 'Avg LMP Weighted by Load ($/MWh)';
const browser = await chromium.launch({ args: ['--no-sandbox'] });
const bundle = `${S}/group-factor.gvmb`;

// ---- session 1: build, mark, pin, save
{
  const { page } = await open(browser);
  await loadGroupStudy(page);
  await loadCaseFiles(page, ['SAMPLE_CASEA_AreaLong_WithLoad.csv'], 'SAMPLE_Long');

  // 1. Area: SAMPLE_AREA_2 subtracted from SAMPLE_ZONE_N
  await tab(page, 'Area Groups');
  checkTrue(
    '1 weighted mean offered before any subtraction',
    (await variables(page)).includes(WEIGHTED),
  );
  let areaMarks;
  await editGroup(page, 'Area Groups', { group: 'SAMPLE_ZONE_N' }, async (modal) => {
    check('1 editor starts Added', await memberMarks(modal), {
      SAMPLE_AREA_1: 'Added',
      SAMPLE_AREA_2: 'Added',
    });
    check('1 mark flips', await markMember(modal, 'SAMPLE_AREA_2'), 'Subtracted');
    areaMarks = await memberMarks(modal);
    await page.screenshot({ path: `${S}/g6-1-area-editor.png` });
  });
  check('1 area marks', areaMarks, { SAMPLE_AREA_1: 'Added', SAMPLE_AREA_2: 'Subtracted' });
  check('1 tab Average', num(await tabAverage(page, 'Area Groups', 'SAMPLE_ZONE_N')), 900);
  await tab(page, 'Area Groups');
  await pinRow(page, 'SAMPLE_Summer', 'SAMPLE_ZONE_N');
  check('1 pinned Average', num(averageOf(await selectedRows(page), /SAMPLE_ZONE_N/)), 900);
  // Save CSV from the editor, drop it back in
  await tab(page, 'Area Groups');
  await page.getByRole('button', { name: /Edit group/ }).click();
  const areaCsv = await saveCsv(page, `${S}/g6-area.csv`);
  await closeEditor(page);
  const lines = areaCsv.trim().split(/\r?\n/);
  check('1 csv header', lines[0], 'Name,Grouping,Sign');
  check('1 csv subtracted cells', lines.filter((l) => l.endsWith(',subtracted')).length, 1);
  checkTrue(
    '1 csv subtracted row is SAMPLE_AREA_2',
    lines.includes('SAMPLE_AREA_2,SAMPLE_ZONE_N,subtracted'),
  );
  await dropMembership(page, `${S}/g6-area.csv`);
  check('1 dropped csv Average', num(await tabAverage(page, 'Area Groups', 'SAMPLE_ZONE_N')), 900);

  // 2. Withheld
  await tab(page, 'Area Groups');
  checkTrue(
    '2 weighted mean withheld from the dropdown',
    !(await variables(page)).includes(WEIGHTED),
  );
  checkTrue(
    '2 notes line carries the withheld sentence',
    (await notes(page)).includes(WITHHELD),
    await notes(page),
  );
  await page.screenshot({ path: `${S}/g6-2-withheld.png` });
  await editGroup(page, 'Area Groups', { group: 'SAMPLE_ZONE_N' }, (modal) =>
    markMember(modal, 'SAMPLE_AREA_2'),
  );
  checkTrue('2 weighted mean returns when un-marked', (await variables(page)).includes(WEIGHTED));
  await editGroup(page, 'Area Groups', { group: 'SAMPLE_ZONE_N' }, (modal) =>
    markMember(modal, 'SAMPLE_AREA_2'),
  );
  checkTrue('2 withheld again when re-marked', !(await variables(page)).includes(WEIGHTED));
  check('2 re-marked Average', num(await tabAverage(page, 'Area Groups', 'SAMPLE_ZONE_N')), 900);

  // 3. Generator
  await editGroup(
    page,
    'Generator Groups',
    { group: 'SAMPLE_NET', create: true, add: ['SAMPLE_GEN_1', 'SAMPLE_GEN_2', 'SAMPLE_GEN_3'] },
    async (modal) => {
      check('3 mark flips', await markMember(modal, 'SAMPLE_GEN_3'), 'Subtracted');
      await page.screenshot({ path: `${S}/g6-3-generator-editor.png` });
    },
  );
  check('3 NET tab Average', num(await tabAverage(page, 'Generator Groups', 'SAMPLE_NET')), 1090);
  await editGroup(
    page,
    'Generator Groups',
    { group: 'SAMPLE_NEG', create: true, add: ['SAMPLE_GEN_1'] },
    (modal) => markMember(modal, 'SAMPLE_GEN_1'),
  );
  await tab(page, 'Generator Groups');
  await page.locator('#browse-per-unit').click();
  await pinRow(page, 'SAMPLE_Summer', 'SAMPLE_NET');
  const netRows = await selectedRows(page);
  const net = netRows.find((r) => /SAMPLE_NET/.test(r.Entity) && r.Average.endsWith('%'));
  checkTrue(
    '3 NET pinned % of range (the Selected tab rounds to a whole percent)',
    net !== undefined && Math.round(27.26) === num(net.Average),
    JSON.stringify(net),
  );
  const perUnitRows = await tabRows(page, 'Generator Groups');
  checkTrue(
    '3 NEG not listed under % of range',
    !perUnitRows.some((r) => Object.values(r).includes('SAMPLE_NEG')),
    JSON.stringify(perUnitRows.map((r) => Object.values(r)[1])),
  );
  const negNote = await notes(page);
  checkTrue(
    '3 NEG refusal sentence',
    /"SAMPLE_NEG" has no positive summed cap: its added units' PSSEMaxCap\(MW\) less its subtracted units' PSSEMinCap\(MW\) is [-−]?1 MW, so it has no % of range\./.test(
      negNote,
    ),
    negNote,
  );
  await page.screenshot({ path: `${S}/g6-3-neg-refused.png` });
  await page.locator('#browse-per-unit').click();

  // 4. Bus and Interface
  await editGroup(
    page,
    'Bus Groups',
    { group: 'SAMPLE_BG', create: true, add: ['90001', '90002'] },
    async (modal) => {
      check('4 mark flips', await markMember(modal, '90002'), 'Subtracted');
      await page.screenshot({ path: `${S}/g6-4-bus-editor.png` });
    },
  );
  check('4 bus tab Average', num(await tabAverage(page, 'Bus Groups', 'SAMPLE_BG')), 900);
  await tab(page, 'Bus Groups');
  await pinRow(page, 'SAMPLE_Summer', 'SAMPLE_BG');
  await makeGroup(page, 'SAMPLE_B', 2);
  check(
    '4 interface tab Average',
    num(await tabAverage(page, 'Interface Groups', 'SAMPLE_B')),
    133,
  );
  await tab(page, 'Interface Groups');
  await pinRow(page, 'SAMPLE_Summer', 'SAMPLE_B');
  const before = await selectedRows(page);
  console.log('before save', JSON.stringify(before));
  await page.screenshot({ path: `${S}/g6-4-selected.png` });

  // 5. Save
  await saveBundle(page, bundle);
  const man = await manifestOf(bundle);
  checkTrue(
    '5 groupings carry a Sign column',
    /^Name,Grouping,Sign\n/.test(man.groupings) && /,subtracted\n/.test(man.groupings),
    JSON.stringify(man.groupings),
  );
  check('5 generatorGroups reversed', man.generatorGroups.reversed, [
    ['SAMPLE_NET', ['SAMPLE_GEN_3']],
    ['SAMPLE_NEG', ['SAMPLE_GEN_1']],
  ]);
  check('5 busGroups reversed', man.busGroups.reversed, [['SAMPLE_BG', [90002]]]);
  writeFileSync(`${S}/g6-before.json`, JSON.stringify(before));
}

// ---- 5. Restore twice, each in a fresh context
const before = JSON.parse(readFileSync(`${S}/g6-before.json`, 'utf8'));
for (const round of [1, 2]) {
  const { page } = await open(browser);
  await page.setInputFiles('#file-input', [bundle]);
  await idle(page);
  const rows = await selectedRows(page);
  check(`5 restore ${round} selectedRows`, rows, before);
  check(
    `5 restore ${round} area tab Average`,
    num(await tabAverage(page, 'Area Groups', 'SAMPLE_ZONE_N')),
    900,
  );
  check(
    `5 restore ${round} bus tab Average`,
    num(await tabAverage(page, 'Bus Groups', 'SAMPLE_BG')),
    900,
  );
  check(
    `5 restore ${round} generator NET tab Average`,
    num(await tabAverage(page, 'Generator Groups', 'SAMPLE_NET')),
    1090,
  );
  const marks = [];
  for (const [t, g] of [
    ['Area Groups', 'SAMPLE_ZONE_N'],
    ['Generator Groups', 'SAMPLE_NET'],
    ['Generator Groups', 'SAMPLE_NEG'],
    ['Bus Groups', 'SAMPLE_BG'],
    ['Interface Groups', 'SAMPLE_B'],
  ]) {
    const { marks: m } = await marksOf(page, t, g);
    marks.push([g, m]);
    await closeEditor(page);
  }
  check(`5 restore ${round} editor marks`, marks, [
    ['SAMPLE_ZONE_N', { SAMPLE_AREA_1: 'Added', SAMPLE_AREA_2: 'Subtracted' }],
    ['SAMPLE_NET', { SAMPLE_GEN_1: 'Added', SAMPLE_GEN_2: 'Added', SAMPLE_GEN_3: 'Subtracted' }],
    ['SAMPLE_NEG', { SAMPLE_GEN_1: 'Subtracted' }],
    ['SAMPLE_BG', { 90001: 'Added', 90002: 'Subtracted' }],
    ['SAMPLE_B', { SAMPLE_P01: 'forward', SAMPLE_P02: 'forward', SAMPLE_P03: 'reversed' }],
  ]);
  if (round === 1) {
    await page.screenshot({ path: `${S}/g6-5-restore-selected.png` });
    // 5b. Apply each editor untouched: still subtracted
    for (const [t, g] of [
      ['Area Groups', 'SAMPLE_ZONE_N'],
      ['Bus Groups', 'SAMPLE_BG'],
      ['Generator Groups', 'SAMPLE_NET'],
    ]) {
      await editGroup(page, t, { group: g });
    }
    check(
      '5b untouched apply, area',
      num(await tabAverage(page, 'Area Groups', 'SAMPLE_ZONE_N')),
      900,
    );
    check('5b untouched apply, bus', num(await tabAverage(page, 'Bus Groups', 'SAMPLE_BG')), 900);
    check(
      '5b untouched apply, generator',
      num(await tabAverage(page, 'Generator Groups', 'SAMPLE_NET')),
      1090,
    );
  }
}

// ---- 5b. Drop paths: each call site passes the pane's answer on
{
  const { page } = await open(browser);
  await loadGroupStudy(page);
  const signedArea =
    'Name,Grouping,Sign\nSAMPLE_AREA_1,SAMPLE_ZONE_N,added\nSAMPLE_AREA_2,SAMPLE_ZONE_N,subtracted\nSAMPLE_AREA_3,SAMPLE_ZONE_S,added\n';
  writeFileSync(`${S}/g6-area-signed.csv`, signedArea);
  // The pane's "no direction column" overrides a Sign header: every member +1
  await dropMembership(page, `${S}/g6-area-signed.csv`, { entity: 'area', noDirection: true });
  check(
    '5b area drop, pane says no direction',
    num(await tabAverage(page, 'Area Groups', 'SAMPLE_ZONE_N')),
    1100,
  );
  await dropMembership(page, `${S}/g6-area-signed.csv`, { entity: 'area', direction: 'Sign' });
  check(
    '5b area drop, pane picks Sign',
    num(await tabAverage(page, 'Area Groups', 'SAMPLE_ZONE_N')),
    900,
  );
  writeFileSync(
    `${S}/g6-bus-signed.csv`,
    'BusID,Grouping,Sign\n90001,SAMPLE_BG,added\n90002,SAMPLE_BG,subtracted\n',
  );
  await dropMembership(page, `${S}/g6-bus-signed.csv`, { entity: 'bus', direction: 'Sign' });
  check('5b signed bus drop', num(await tabAverage(page, 'Bus Groups', 'SAMPLE_BG')), 900);
  // A column named Factor is picked in the pane the generator editor's Load CSV opens
  writeFileSync(
    `${S}/g6-generator-factor.csv`,
    'Name,Grouping,Factor\nSAMPLE_GEN_1,SAMPLE_GG,added\nSAMPLE_GEN_2,SAMPLE_GG,subtracted\n',
  );
  await tab(page, 'Generator Groups');
  await page.getByRole('button', { name: /Edit group/ }).click();
  const editor = page.locator('.modal-backdrop');
  const chooser = page.waitForEvent('filechooser');
  await editor.getByRole('button', { name: /Load CSV/ }).click();
  await (await chooser).setFiles(`${S}/g6-generator-factor.csv`);
  const pane = page.locator('.modal-backdrop').last();
  await pane.locator('input[name=mapping-direction][value=column]').check();
  await pane
    .locator('.mapping-row')
    .filter({ hasText: 'Direction column' })
    .locator('select:visible')
    .selectOption('Factor');
  await pane.getByRole('button', { name: 'Load', exact: true }).click();
  await page
    .locator('.modal-backdrop .groups-list')
    .nth(0)
    .locator('.groups-item', { hasText: 'SAMPLE_GG' })
    .first()
    .click();
  check('5b generator Factor column marks', await memberMarks(page.locator('.modal-backdrop')), {
    SAMPLE_GEN_1: 'Added',
    SAMPLE_GEN_2: 'Subtracted',
  });
  await page.locator('.modal-backdrop .btn-primary').click();
  await page.locator('.modal-backdrop').waitFor({ state: 'detached' });
  await idle(page);
  check(
    '5b generator Factor column Average',
    num(await tabAverage(page, 'Generator Groups', 'SAMPLE_GG')),
    900,
  );
  await page.screenshot({ path: `${S}/g6-5b-drops.png` });
}

// ---- 6. The older bundle
{
  const { page } = await open(browser);
  const old = JSON.parse(readFileSync(`${OLD}/old-groups.json`, 'utf8'));
  await page.setInputFiles('#file-input', [`${OLD}/old-groups.gvmb`]);
  await idle(page);
  // The narrowed Fuel Type pin reads differently by design; section 7 checks it.
  const notFuel = (rows) => rows.filter((r) => !/Fuel Type/.test(r.Entity));
  check(
    '6 older bundle selectedRows',
    notFuel(await selectedRows(page)),
    notFuel(old.selectedRows),
  );
  await page.screenshot({ path: `${S}/g6-6-older-bundle.png` });
  await saveBundle(page, `${S}/g6-resaved.gvmb`);
  const man = await manifestOf(`${S}/g6-resaved.gvmb`);
  for (const key of ['groupings', 'generatorGroups', 'busGroups', 'interfaceGroups'])
    check(`6 resaved ${key} equals the older`, man[key], old[key]);
  // Each editor's Save CSV is byte-identical to the older build's
  for (const [t, file] of [
    ['Area Groups', 'area-Groupings.csv'],
    ['Generator Groups', 'generator-GeneratorGroups.csv'],
    ['Bus Groups', 'bus-BusGroups.csv'],
    ['Interface Groups', 'interface-InterfaceGroups.csv'],
  ]) {
    const was = readFileSync(`${OLD}/csv/${file}`, 'utf8');
    const csvPath = `${OLD}/csv/${file}`;
    // Loading the file then saving it again: Area's Load CSV closes the editor.
    await tab(page, t);
    await page.getByRole('button', { name: /Edit group/ }).click();
    const modal = page.locator('.modal-backdrop');
    const chooser = page.waitForEvent('filechooser');
    await modal.getByRole('button', { name: /Load CSV/ }).click();
    await (await chooser).setFiles(csvPath);
    if (t === 'Area Groups') {
      await modal.waitFor({ state: 'detached' });
      await idle(page);
      await page.getByRole('button', { name: /Edit group/ }).click();
    } else {
      // The other kinds ask which columns mean what; the file's own header
      // preselects them.
      await page
        .locator('.modal-backdrop')
        .last()
        .getByRole('button', { name: 'Load', exact: true })
        .click();
    }
    const again = await saveCsv(page, `${S}/g6-${file}`);
    check(`6 ${t} Save CSV after Load CSV`, again, was);
    await closeEditor(page);
  }
}
// ---- 7. A narrowed pin: the live bucket narrowed by its frozen filters
{
  const shot = (page, name) => page.screenshot({ path: `${S}/g8c-${name}.png` });
  // The Selected tab's Filters cell, which selectedRows leaves out.
  const filterCells = async (page) => {
    await tab(page, 'Selected');
    await page.waitForFunction(() => !document.querySelector('#browse-drawer [data-loading]'));
    return page.evaluate(() => {
      const heads = [...document.querySelectorAll('#browse-drawer .tabulator-col')].map((th) =>
        th.innerText
          .trim()
          .split('\n')[0]
          .replace(/[▾▲▼\s]+$/, '')
          .trim(),
      );
      const at = heads.indexOf('Filters');
      return [...document.querySelectorAll('#browse-drawer .browse-row')].map(
        (tr) => tr.querySelectorAll('.tabulator-cell')[at]?.innerText.trim() ?? '',
      );
    });
  };
  const settle = (page) =>
    page.waitForFunction(() => !document.querySelector('#browse-drawer [data-loading]'));
  const fuelTab = async (page) => {
    await tab(page, 'Generator');
    // The button's title says what a click does: it reads "Group by" until grouped.
    const by = page.locator('.browse-groupby[title^="Group by Fuel Type"]');
    if ((await by.count()) > 0) await by.click();
    await settle(page);
  };
  /** Set (or clear, with null) a stat column's lower bound on the open tab. */
  const statMin = async (page, stat, min) => {
    await page
      .locator('#browse-drawer .tabulator-col', { hasText: new RegExp(`^${stat}`) })
      .locator('.browse-col-filter-btn')
      .click();
    const box = page.getByPlaceholder('min');
    await box.fill(min === null ? '' : String(min));
    await page.keyboard.press('Enter');
    await settle(page);
  };
  const tabRow = (page, text) =>
    page
      .locator('#browse-drawer .browse-row')
      .filter({ hasText: 'SAMPLE_Summer' })
      .filter({ hasText: text });
  const ticked = async (page, text) => {
    const row = tabRow(page, text);
    return (await row.count()) === 0
      ? 'no row'
      : await row.first().locator('input[type=checkbox]').isChecked();
  };
  const season = (page, name) =>
    page.locator('[data-el="season-chips"]').getByText(name, { exact: true }).click();
  const unrecognised = (rows) => rows.find((r) => /Unrecognised/.test(r.Entity));
  const solar = (rows) => rows.find((r) => /Solar/.test(r.Entity));
  const DATA = `${S}/data`;
  // Four units of one Case, invented here because make-sample-data.mjs has no
  // list whose fuels move: 1 and 3 are Unrecognised, 2 is in no list until
  // the second one, 4 is Solar and 800 in Summer, 400 otherwise (so a bound
  // on its Min holds over Summer only). Winter doubles every level.
  const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  for (const [file, scale] of [
    ['SAMPLE_CASEG_GenEnergy.csv', 1],
    ['SAMPLE_CASEH_GenEnergy.csv', 2],
  ]) {
    const out = [
      "Generator Hourly 'Energy (MWh)' Data for Year 2035",
      '',
      '(From the first hour of 1/1/2035 to the last hour of 12/31/2035. Column identifier -- GeneratorName)',
      '',
      'Date, Hour, TOU,SAMPLE_GEN_1,SAMPLE_GEN_2,SAMPLE_GEN_3,SAMPLE_GEN_4',
    ];
    for (let m = 1; m <= 12; m++)
      for (let d = 1; d <= MONTH_DAYS[m - 1]; d++)
        for (let h = 1; h <= 24; h++) {
          const levels = [1000, 600, 100, m >= 6 && m <= 8 ? 800 : 400].map((v) => v * scale);
          out.push(`${m}/${d}/2035,${h},${h % 2 ? 'OffPeak' : 'OnPeak'},${levels.join(',')}`);
        }
    writeFileSync(`${DATA}/${file}`, out.join('\r\n') + '\r\n');
  }
  const unitList = (file, subtypes) =>
    writeFileSync(
      `${DATA}/${file}`,
      [
        'GENERATORLIST',
        'SYNTHETIC DATA -- invented for an app check',
        'GeneratorKey,Name,Bus ID,Bus Name,Bus KV,Unit ID,Generator TypeID,SubType,Long ID,Long Name,ServiceStatus,Commission Date,Retirement Date,DevStatus,Area Name,Region Name,PSSEMinCap(MW),PSSEMaxCap(MW),',
        ...Object.entries(subtypes).map(
          ([k, sub]) =>
            `${k},SAMPLE_GEN_${k},9000${k},SAMPLE_BUS_${k},230,1,SAMPLE_TYPE_1,${sub},SAMPLE_LID_${k},SAMPLE Plant ${k},YES,#2020-01-15#,,SAMPLE_DEV_1,SAMPLE_AREA_1,SAMPLE_REGION_1,1,2000,`,
        ),
      ].join('\r\n') + '\r\n',
    );
  // A later list keeps the first list's rows and adds the keys it lacks.
  unitList('SAMPLE_GeneratorList_Fuel1.csv', {
    1: 'SAMPLE_SUBTYPE_1',
    3: 'SAMPLE_SUBTYPE_1',
    4: 'Solar',
  });
  unitList('SAMPLE_GeneratorList_Fuel2.csv', {
    1: 'SAMPLE_SUBTYPE_1',
    2: 'SAMPLE_SUBTYPE_1',
    3: 'SAMPLE_SUBTYPE_1',
    4: 'Solar',
  });

  // 7.1 An older bundle's narrowed pin draws the whole live bucket
  {
    const { page } = await open(browser);
    const old = JSON.parse(readFileSync(`${OLD}/old-groups.json`, 'utf8'));
    await page.setInputFiles('#file-input', [`${OLD}/old-groups.gvmb`]);
    await idle(page);
    const rows = await selectedRows(page);
    const cells = await filterCells(page);
    const at = rows.findIndex((r) => /Fuel Type/.test(r.Entity));
    check('7.1 older narrowed pin reads the whole bucket, no count', rows[at], {
      Case: 'SAMPLE_Summer',
      Kind: 'generator',
      Entity: 'Fuel Type (Cleaned) = Unrecognised',
      Drawn: 'yes',
      Average: '1,110',
    });
    checkTrue(
      '7.1 older pin Filters cell carries the unsaved sentence',
      /this pin was saved without its filter, so it draws the whole group/.test(cells[at]),
      cells[at],
    );
    check(
      '7.1 every other pin equals the older build',
      rows.filter((_, i) => i !== at),
      old.selectedRows.filter((r) => !/Fuel Type/.test(r.Entity)),
    );
    await shot(page, '7-1-older-narrowed-pin');
    await fuelTab(page);
    check(
      '7.1 the unnarrowed bucket row is ticked (same id)',
      await ticked(page, 'Unrecognised'),
      true,
    );
    await shot(page, '7-1-older-tab-row-ticked');
    await page.context().close();
  }

  // 7.2 The new build: filters travel with the pin
  {
    const { page } = await open(browser);
    await page.setInputFiles('#file-input', [`${DATA}/SAMPLE_GeneratorList_Fuel1.csv`]);
    await idle(page);
    await loadCaseFiles(page, ['SAMPLE_CASEG_GenEnergy.csv'], 'SAMPLE_Summer');
    await fuelTab(page);
    await statMin(page, 'Max', 500);
    await pinRow(page, 'Unrecognised');
    let rows = await selectedRows(page);
    check(
      '7.2 pinned Unrecognised under Max >= 500',
      [unrecognised(rows).Entity, unrecognised(rows).Average],
      ['Fuel Type (Cleaned) = Unrecognised', '1,000'],
    );
    await shot(page, '7-2-pinned-under-max-500');
    // Moving the tab's filter moves nothing on the pin
    await fuelTab(page);
    await statMin(page, 'Max', 50);
    check(
      '7.2 tab under Max >= 50 shows both units',
      num(
        (await tabRows(page, 'Generator')).find((r) =>
          /Unrecognised/.test(r['Fuel Type (Cleaned)']),
        ).Average,
      ),
      1100,
    );
    check(
      '7.2 the pin stays 1,000 under Max >= 50',
      unrecognised(await selectedRows(page)).Average,
      '1,000',
    );
    await fuelTab(page);
    check(
      '7.2 the tab row under Max >= 50 is not the pin',
      await ticked(page, 'Unrecognised'),
      false,
    );
    await shot(page, '7-2-tab-at-max-50');
    await fuelTab(page);
    await statMin(page, 'Max', 500);
    check(
      '7.2 back at Max >= 500 the tab row is ticked again',
      await ticked(page, 'Unrecognised'),
      true,
    );
    // A new list moves the pin: unit 2 (Max 600), absent from the first list, joins Unrecognised
    await page.setInputFiles('#file-input', [`${DATA}/SAMPLE_GeneratorList_Fuel2.csv`]);
    await idle(page);
    await fuelTab(page);
    check(
      '7.2 gain: the pin grows to the new member',
      unrecognised(await selectedRows(page)).Average,
      '1,600',
    );
    check(
      '7.2 gain: the tab row under the same filter is ticked',
      await ticked(page, 'Unrecognised'),
      true,
    );
    check(
      '7.2 gain: one pin, one line',
      (await selectedRows(page)).filter((r) => /Unrecognised/.test(r.Entity)).length,
      1,
    );
    await shot(page, '7-2-gain-after-new-list');

    // A Case-column filter is never re-applied: the pin names its Case
    await loadCaseFiles(page, ['SAMPLE_CASEH_GenEnergy.csv'], 'SAMPLE_Winter');
    await fuelTab(page);
    await page
      .locator('[data-el="slicer-pane"] label', { hasText: 'SAMPLE_Summer' })
      .locator('input[type=checkbox]')
      .check();
    await settle(page);
    await pinRow(page, 'SAMPLE_Summer', 'Unrecognised');
    await shot(page, '7-2-case-slicer-pinned');
    // The second pin, made under the Case slicer, is the one switched
    const rowsNow = await selectedRows(page);
    check(
      '7.2 two pins of Unrecognised, one per set of filters',
      rowsNow.filter((r) => /Unrecognised/.test(r.Entity)).map((r) => r.Average),
      ['1,600', '1,600'],
    );
    const second = page.locator('#browse-drawer .browse-row').nth(1);
    await second.locator('select').first().selectOption('SAMPLE_Winter');
    await idle(page);
    await settle(page);
    const switched = await selectedRows(page);
    check(
      '7.2 the switched pin keeps its members in the other Case',
      switched.map((r) => [r.Case, r.Average]),
      [
        ['SAMPLE_Summer', '1,600'],
        ['SAMPLE_Winter', '3,200'],
      ],
    );
    await shot(page, '7-2-case-switched');
    // Release the slicer
    await fuelTab(page);
    await page
      .locator('[data-el="slicer-pane"] .btn, [data-el="slicer-pane"] button', { hasText: 'Clear' })
      .first()
      .click();
    await settle(page);

    // Hours: Solar is 800 in Summer and 400 otherwise, so "Min >= 500" holds only over Summer
    await fuelTab(page);
    await statMin(page, 'Max', null);
    await statMin(page, 'Min', 500);
    check(
      '7.2 over every hour no Solar row passes Min >= 500',
      await ticked(page, 'Solar'),
      'no row',
    );
    await season(page, 'Summer');
    await settle(page);
    check('7.2 over Summer the Solar row passes', await ticked(page, 'Solar'), false);
    await pinRow(page, 'SAMPLE_Summer', 'Solar');
    let hrows = await selectedRows(page);
    check('7.2 Solar pinned over Summer', solar(hrows).Average, '800');
    const summerCell = (await filterCells(page)).find((c) => /Min/.test(c));
    await season(page, 'Summer');
    await settle(page);
    hrows = await selectedRows(page);
    const clearedCell = (await filterCells(page)).find((c) => /Min/.test(c));
    checkTrue(
      '7.2 hours cleared: the pin still draws its unit (value over all hours)',
      num(solar(hrows).Average) > 400 && num(solar(hrows).Average) < 800,
      solar(hrows).Average,
    );
    checkTrue(
      '7.2 hours cleared: the Filters cell names the hours it was chosen over',
      /chosen.*Summer/.test(clearedCell) && !/chosen.*Summer/.test(summerCell),
      `${summerCell} -> ${clearedCell}`,
    );
    await fuelTab(page);
    check(
      '7.2 hours cleared: the tab row is gone, so not ticked',
      await ticked(page, 'Solar'),
      'no row',
    );
    await shot(page, '7-2-hours-cleared');
    await season(page, 'Summer');
    await settle(page);
    check('7.2 hours set again: the tab row is ticked', await ticked(page, 'Solar'), true);
    await shot(page, '7-2-hours-set-again');
    await season(page, 'Summer');
    await settle(page);
    await statMin(page, 'Min', null);
    await fuelTab(page);
    await saveBundle(page, `${S}/g8c.gvmb`);
    writeFileSync(
      `${S}/g8c-before.json`,
      JSON.stringify({ rows: await selectedRows(page), cells: await filterCells(page) }),
    );
    await page.context().close();
  }

  // 7.3 Save, restore in a fresh context: the same values and Filters cells
  {
    const was = JSON.parse(readFileSync(`${S}/g8c-before.json`, 'utf8'));
    const { page } = await open(browser);
    await page.setInputFiles('#file-input', [`${S}/g8c.gvmb`]);
    await idle(page);
    check('7.3 restored Selected rows', await selectedRows(page), was.rows);
    check('7.3 restored Filters cells', await filterCells(page), was.cells);
    await shot(page, '7-3-restored-selected');
    await fuelTab(page);
    await statMin(page, 'Max', 500);
    check(
      '7.3 restored: the tab row under Max >= 500 is ticked',
      await ticked(page, 'Unrecognised'),
      true,
    );
    await statMin(page, 'Max', null);
    await statMin(page, 'Min', 500);
    check(
      '7.3 restored: the Summer pin is unticked until its hours are set',
      await ticked(page, 'Solar'),
      'no row',
    );
    await season(page, 'Summer');
    await settle(page);
    check(
      '7.3 restored: the tab row is ticked again over Summer',
      await ticked(page, 'Solar'),
      true,
    );
    await shot(page, '7-3-restored-tab-over-summer');
    await page.context().close();
  }

  // 7.4 Timing: ten hour-filter moves, with and without one narrowed pin, on
  // the generator-width perf rung (`node scripts/make-perf-data.mjs --rung
  // wide-4900 --out <dir>`, its file passed as GV_PERF). Not a pass/fail on its own: a median with
  // the pin above twice the median without means the pin re-derives per move.
  const perfFile = process.env.GV_PERF;
  if (!perfFile) console.log('skip 7.4 timing: GV_PERF names no perf file');
  else {
    const fuels = ['SAMPLE_SUBTYPE_1', 'Solar', 'Wind', 'Nuclear', 'Coal'];
    const list = [
      'GENERATORLIST',
      'SYNTHETIC DATA -- invented for an app check',
      'GeneratorKey,Name,Bus ID,Bus Name,Bus KV,Unit ID,Generator TypeID,SubType,Long ID,Long Name,ServiceStatus,Commission Date,Retirement Date,DevStatus,Area Name,Region Name,PSSEMinCap(MW),PSSEMaxCap(MW),',
    ];
    for (let k = 1; k <= 4900; k++) {
      const n = String(k).padStart(5, '0');
      list.push(
        `${k},SAMPLE_GENERATOR_${n},${100000 + k},SAMPLE_BUS_${n},230,1,SAMPLE_TYPE_1,${fuels[k % 5]},SAMPLE_LID_${k},SAMPLE Plant ${k},YES,#2020-01-15#,,SAMPLE_DEV_1,SAMPLE_AREA_${k % 7},SAMPLE_REGION_1,1,2000,`,
      );
    }
    writeFileSync(`${S}/data/SAMPLE_GeneratorList_Perf.csv`, list.join('\r\n') + '\r\n');
    const median = (xs) => [...xs].sort((a, b) => a - b)[(xs.length - 1) >> 1];
    // One move: press the Winter chip (it commits on pointerdown), then wait
    // for three frames and the drawer's rows. The clock starts at the press.
    const move = async (page) => {
      await page.evaluate(() =>
        document.addEventListener('pointerdown', () => (window.gvT0 = performance.now()), {
          capture: true,
          once: true,
        }),
      );
      await page.locator('[data-el="season-chips"]').getByText('Winter', { exact: true }).click();
      return page.evaluate(async () => {
        for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r));
        while (
          document.querySelector('#browse-drawer [data-loading]') ||
          document.body.classList.contains('is-busy')
        )
          await new Promise((r) => requestAnimationFrame(r));
        return performance.now() - window.gvT0;
      });
    };
    // `pin`: 'none', 'narrowed' (pinned under Max >= bound) or 'plain' (the same
    // bucket pinned with no filter, which costs what any group line costs).
    const arm = async (pin) => {
      const { page } = await open(browser);
      await page.setInputFiles('#file-input', [`${DATA}/SAMPLE_GeneratorList_Perf.csv`]);
      await idle(page);
      await page.setInputFiles('#file-input', [perfFile]);
      await page.getByText('Assign each file individually').click();
      const input = page.getByLabel(`Case for ${perfFile.split('/').pop()}`, { exact: true });
      await input.fill('SAMPLE_Perf');
      await input.press('Tab');
      await page.getByRole('button', { name: 'Load everything' }).click();
      await idle(page);
      await fuelTab(page);
      if (pin === 'plain') await pinRow(page, 'Unrecognised');
      await fuelTab(page);
      await statMin(page, 'Max', 99950000);
      const units = (await tabRows(page, 'Generator')).find((r) =>
        /Unrecognised/.test(r['Fuel Type (Cleaned)']),
      ).Units;
      if (pin === 'narrowed') await pinRow(page, 'Unrecognised');
      await fuelTab(page);
      await move(page);
      await move(page); // warm-up pair: back to every hour
      const times = [];
      for (let i = 0; i < 10; i++) times.push(Math.round(await move(page)));
      await shot(page, `7-4-perf-${pin}-pin`);
      await page.context().close();
      return { units, times };
    };
    const out = {};
    for (const round of [1, 2]) {
      for (const pin of ['none', 'narrowed', 'plain']) {
        const r = await arm(pin);
        out[`${pin} pin, run ${round}`] = {
          units: r.units,
          times: r.times,
          median: median(r.times),
        };
      }
    }
    for (const [k, v] of Object.entries(out))
      console.log(
        `timing ${k}: median ${v.median} ms, ${v.units} units kept, moves ${v.times.join(' ')}`,
      );
    writeFileSync(`${S}/g8c-timing.json`, JSON.stringify(out, null, 1));
    const a = out['none pin, run 1'].median,
      bb = out['narrowed pin, run 1'].median;
    checkTrue(
      '7.4 the median with the pin is under twice the median without',
      bb <= 2 * a,
      `${bb} ms with, ${a} ms without`,
    );
  }
}
await browser.close();
console.log(failed === 0 ? 'ALL CHECKS PASSED' : `${failed} CHECK(S) FAILED`);
process.exit(failed === 0 ? 0 : 1);
