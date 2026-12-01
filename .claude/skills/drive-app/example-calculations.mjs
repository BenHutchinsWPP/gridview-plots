// .claude/skills/drive-app/example-calculations.mjs
//
// Worked example for Calculations: define, chain, pin, save, restore twice in
// fresh contexts, refuse a delete, download, plus a hostile name, a
// hand-edited bundle and a multi-year Case. Prints every check; exits 1 when
// any fails. See SKILL.md.
import { readFileSync, writeFileSync } from 'node:fs';
import {
  chromium,
  open,
  loadGroupStudy,
  loadCaseFiles,
  tab,
  pinRow,
  selectedRows,
  newCalculation,
  calculationRows,
  manifestOf,
  idle,
  S,
} from './drive.mjs';

let failed = 0;
function check(label, ok, seen) {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${ok ? '' : ` (seen: ${JSON.stringify(seen)})`}`);
}
const browser = await chromium.launch({ args: ['--no-sandbox'] });
const gen = (object) => ({
  case: 'SAMPLE_Summer',
  table: 'Generator',
  object,
  variable: 'Energy (MWh)',
});
const RATIO = 'ratio, no unit';
async function save(page, file) {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Save' }).click(),
  ]);
  await download.saveAs(file);
}
async function hourlyWide(page) {
  await page.locator('#browse-download').click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('[data-download=wide]').click(),
  ]);
  const path = `${S}/calc-wide-${Date.now()}.csv`;
  await download.saveAs(path);
  return readFileSync(path, 'utf8');
}
const headerLine = (csv) => csv.split('\n').find((l) => l.startsWith('Month,Day,HE'));
const notes = (page) => page.locator('#browse-notes').innerText();
const byName = (rows, name) => rows.find((r) => r.Entity === name || r.Name === name);

// ---- session 1: define, chain, pin, save
const bundle = `${S}/calc.gvmb`;
{
  const { page } = await open(browser);
  await loadGroupStudy(page);
  await newCalculation(page, {
    name: 'Ratio',
    unit: RATIO,
    picks: [gen('SAMPLE_GEN_1'), gen('SAMPLE_GEN_2')],
    formula: 'x1 / x2',
  });
  await newCalculation(page, {
    name: 'Double',
    unit: RATIO,
    picks: [{ calculation: 'Ratio' }],
    formula: 'x1 * 2',
  });
  const rows = await calculationRows(page);
  check(
    'Calculations tab lists Ratio 10 and Double 20',
    rows.length === 2 &&
      rows[0].Name === 'Ratio' &&
      rows[0].Average === '10' &&
      rows[1].Name === 'Double' &&
      rows[1].Average === '20',
    rows,
  );
  await tab(page, 'Calculations');
  await pinRow(page, 'Ratio');
  await pinRow(page, 'Double');
  await tab(page, 'Generator');
  await pinRow(page, 'SAMPLE_GEN_1');
  const sel = await selectedRows(page);
  const r = byName(sel, 'Ratio');
  const d = byName(sel, 'Double');
  check(
    'Selected: Ratio Drawn yes, Average 10, Case Calculation',
    r?.Drawn === 'yes' && r.Average === '10' && r.Case === 'Calculation',
    r,
  );
  check(
    'Selected: Double Drawn yes, Average 20, Case Calculation',
    d?.Drawn === 'yes' && d.Average === '20' && d.Case === 'Calculation',
    d,
  );
  check(
    'Selected: generator row kept beside them',
    sel.length === 3 && byName(sel, 'SAMPLE_GEN_1')?.Case === 'SAMPLE_Summer',
    sel,
  );
  const drawer = await page.locator('#browse-drawer').innerText();
  check(
    'Case switch line says "leaves out 2 Calculations"',
    drawer.includes('leaves out 2 Calculations'),
    drawer.split('\n').filter((l) => /leaves/.test(l)),
  );
  await page.screenshot({ path: `${S}/calc-1-pinned.png` });
  await save(page, bundle);
  const m = await manifestOf(bundle);
  check(
    'manifest: two calculations, operands by index',
    m.calculations?.length === 2 &&
      m.calculations[0].operands.every(
        (o) => o.case === 0 && o.entity?.startsWith('SAMPLE_GEN_'),
      ) &&
      JSON.stringify(m.calculations[1].operands) === '[{"calculation":0}]',
    m.calculations,
  );
  check(
    'manifest: pins name Calculations by index',
    m.pins?.some((p) => p.calculation === 0) && m.pins?.some((p) => p.calculation === 1),
    m.pins,
  );
  await page.close();
}

// ---- restore: one fresh context dropping twice, then another fresh context
async function restored(page, label) {
  const sel = await selectedRows(page);
  const r = byName(sel, 'Ratio');
  const d = byName(sel, 'Double');
  check(
    `${label}: Selected holds Ratio 10 and Double 20, Drawn yes`,
    sel.length === 3 &&
      r?.Drawn === 'yes' &&
      r.Average === '10' &&
      r.Case === 'Calculation' &&
      d?.Drawn === 'yes' &&
      d.Average === '20' &&
      d.Case === 'Calculation',
    sel,
  );
  const rows = await calculationRows(page);
  check(
    `${label}: both ticks on the Calculations tab`,
    rows.length === 2 && rows.every((x) => x.pinned),
    rows,
  );
  await tab(page, 'Generator');
  const box = page
    .locator('#browse-drawer .browse-row')
    .filter({ hasText: 'SAMPLE_GEN_1' })
    .first()
    .locator('input[type=checkbox]');
  check(`${label}: generator tick on the Generator tab`, await box.isChecked(), null);
}
{
  const { context, page } = await open(browser);
  for (const round of [1, 2]) {
    await page.setInputFiles('#file-input', [bundle]);
    await idle(page);
    await restored(page, `restore ${round} (fresh context A)`);
    await page.screenshot({ path: `${S}/calc-restore-A${round}.png` });
  }
  await context.close();
}
{
  const { page } = await open(browser);
  await page.setInputFiles('#file-input', [bundle]);
  await idle(page);
  await restored(page, 'restore 3 (fresh context B)');
  await page.screenshot({ path: `${S}/calc-restore-B.png` });

  // hourly wide download of the Calculations tab
  await tab(page, 'Calculations');
  const csv = await hourlyWide(page);
  const header = headerLine(csv);
  check(
    'wide download header has Ratio [] and Double []',
    header === 'Month,Day,HE,HourOfYear,Ratio [],Double []',
    header,
  );
  check('download names no "a Case no longer loaded"', !csv.includes('no longer loaded'), null);

  // delete refusal, then in order
  await page.getByRole('button', { name: 'Delete' }).first().click();
  const refusal = await notes(page);
  check(
    'Delete on Ratio is refused, naming Double',
    /Ratio cannot be deleted/.test(refusal) && refusal.includes('Double'),
    refusal,
  );
  check('refused delete keeps both rows', (await calculationRows(page)).length === 2, null);
  await page.screenshot({ path: `${S}/calc-delete-refused.png` });
  await page.getByRole('button', { name: 'Delete' }).nth(1).click();
  let rows = await calculationRows(page);
  check('Delete Double succeeds', rows.length === 1 && rows[0].Name === 'Ratio', rows);
  await page.getByRole('button', { name: 'Delete' }).first().click();
  rows = await calculationRows(page);
  check('Delete Ratio succeeds', rows.length === 0, rows);
  const sel = await selectedRows(page);
  check(
    'both Calculation pins went with them; the generator pin stays',
    sel.length === 1 && sel[0].Entity === 'SAMPLE_GEN_1',
    sel,
  );
  await page.screenshot({ path: `${S}/calc-deleted.png` });
  await page.close();
}

// ---- a hostile name stays text through save and restore
const HOSTILE = 'SAMPLE_<img src=x onerror="window.__gvXss=1">';
const hostileBundle = `${S}/calc-xss.gvmb`;
{
  const { page } = await open(browser);
  await loadGroupStudy(page);
  await newCalculation(page, {
    name: HOSTILE,
    unit: 'MWh',
    picks: [gen('SAMPLE_GEN_1')],
    formula: 'x1',
  });
  await tab(page, 'Calculations');
  await pinRow(page, 'SAMPLE_');
  await save(page, hostileBundle);
  await page.close();
}
{
  const { page } = await open(browser);
  await page.setInputFiles('#file-input', [hostileBundle]);
  await idle(page);
  const sel = await selectedRows(page);
  const onSelected = sel.some((r) => r.Entity === HOSTILE);
  const selImgs = await page.locator('#browse-drawer img').count();
  const calc = await calculationRows(page);
  const onTab = calc.some((r) => r.Name === HOSTILE);
  const tabImgs = await page.locator('#browse-drawer img').count();
  check('hostile name shown as text on Selected and Calculations tabs', onSelected && onTab, {
    sel,
    calc,
  });
  check('no element made from the name', selImgs === 0 && tabImgs === 0, { selImgs, tabImgs });
  check(
    'window.__gvXss is undefined',
    (await page.evaluate(() => window.__gvXss)) === undefined,
    null,
  );
  await page.screenshot({ path: `${S}/calc-xss.png` });
  await page.close();
}

// ---- a hand-edited bundle: formula version 2 restores as unreadable
const editedBundle = `${S}/calc-v2.gvmb`;
let editedEntry;
{
  const bytes = readFileSync(bundle);
  const length = bytes.readUInt32LE(4);
  const manifest = JSON.parse(bytes.subarray(8, 8 + length).toString('utf8'));
  manifest.calculations[0].formula.v = 2;
  editedEntry = JSON.stringify(manifest.calculations[0]);
  const json = Buffer.from(JSON.stringify(manifest), 'utf8');
  const head = Buffer.from(bytes.subarray(0, 8));
  head.writeUInt32LE(json.length, 4);
  writeFileSync(editedBundle, Buffer.concat([head, json, bytes.subarray(8 + length)]));
}
{
  const { page } = await open(browser);
  await page.setInputFiles('#file-input', [editedBundle]);
  await idle(page);
  const rows = await calculationRows(page);
  const ratio = rows.find((r) => r.Name === 'Ratio');
  check(
    'v2 Ratio is listed as unreadable with Delete only',
    ratio !== undefined &&
      /Could not be read/.test(ratio.Check ?? '') &&
      JSON.stringify(ratio.actions) === '["Delete"]',
    rows,
  );
  await page.screenshot({ path: `${S}/calc-unreadable.png` });
  const resaved = `${S}/calc-v2-resaved.gvmb`;
  await save(page, resaved);
  const m = await manifestOf(resaved);
  check(
    're-save holds the unreadable entry byte for byte',
    m.calculations?.some((c) => JSON.stringify(c) === editedEntry),
    m.calculations,
  );
  await page.close();
}

// ---- a multi-year Case: the wide download's headers end in each year
{
  const { page } = await open(browser);
  await loadCaseFiles(page, ['SAMPLE_CASEM_InterfaceFlow.csv'], 'SAMPLE_Span');
  await newCalculation(page, {
    name: 'Span',
    unit: 'MW',
    picks: [
      {
        case: 'SAMPLE_Span',
        table: 'Interface',
        object: 'SAMPLE_P01',
        variable: 'Power Flow (MW)',
      },
    ],
    formula: 'x1 * 2',
  });
  await tab(page, 'Calculations');
  await pinRow(page, 'Span');
  const rows = await calculationRows(page);
  check('multi-year Calculation spans 2035–2037', rows[0]?.Years === '2035–2037', rows);
  const header = headerLine(await hourlyWide(page));
  check(
    'multi-year wide headers end in each year',
    header === 'Month,Day,HE,HourOfYear,Span [MW] 2035,Span [MW] 2036,Span [MW] 2037',
    header,
  );
  await page.screenshot({ path: `${S}/calc-multiyear.png` });
  await page.close();
}

await browser.close();
console.log(failed === 0 ? 'ALL CHECKS PASSED' : `${failed} CHECK(S) FAILED`);
process.exit(failed === 0 ? 0 : 1);
