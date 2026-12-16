// tests/test_dom_contract.mjs
//
// DOM rules checked as a STATIC scan of source text. Sections are clones of
// one `<template>`, so a global by-id lookup silently wires one section's
// controls to another's charts; nothing throws, so only a scan catches it.
// Read as text because charts.ts imports uplot and CSS (and there is no
// jsdom here). The few rules that belong to a module Node can load (the
// drawer's detents, a pane's banner, the chrome's readout, the date strip's
// keys) are run against the fake DOM in tests/test_fixtures_dom.mjs instead.
//
//   (a) no global element lookup in any section/modal module
//   (b) every `data-` hook those modules query exists in the template
//   (c) exactly one persistent keydown listener, in ui/shell.ts
//   (d) every `#id` those modules resolve exists in index.html
//   (e) drawer drag couplings, and the drawer and dialog wiring below
//
// It globs `src/ui/`, `src/ui/panes/`, `src/figure/` and `src/tables/*/ui/`, so new modules are
// covered.

import './test_loader.mjs';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FakeElement,
  fakeChrome,
  frameOf,
  installFakeDom,
  paneElements,
} from './test_fixtures_dom.mjs';

installFakeDom();
const { createBrowseDetent } = await import('../src/ui/browse-detent.ts');
const { createPane } = await import('../src/ui/panes/pane.ts');
const { createChrome } = await import('../src/ui/shell.ts');
const { createDateStrip } = await import('../src/ui/date-strip.ts');
const { createFilterRail, NO_CONDITION_VIEW } = await import('../src/ui/filter-rail.ts');
const { SLOT_MONTH_LENGTHS, SLOT_MONTH_STARTS, yearsStillLoaded } =
  await import('../src/model/calendar.ts');

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (relative) => readFileSync(join(root, relative), 'utf8');

/** Every `.ts` file directly inside `directory`, or [] when it does not exist. */
function tsFilesIn(directory) {
  let entries;
  try {
    entries = readdirSync(join(root, directory));
  } catch {
    return [];
  }
  return entries
    .filter((name) => name.endsWith('.ts'))
    .map((name) => `${directory}/${name}`)
    .sort();
}

/** Every `src/tables/<kind>/ui/` directory that exists today. */
function tableUiDirectories() {
  let kinds;
  try {
    kinds = readdirSync(join(root, 'src/tables'));
  } catch {
    return [];
  }
  return kinds
    .filter((kind) => {
      try {
        return statSync(join(root, 'src/tables', kind)).isDirectory();
      } catch {
        return false;
      }
    })
    .map((kind) => `src/tables/${kind}/ui`)
    .sort();
}

const modulePaths = [
  tsFilesIn('src/ui'),
  tsFilesIn('src/ui/panes'),
  tsFilesIn('src/figure'),
  tsFilesUnder('src/calc/ui'),
  ...tableUiDirectories().map(tsFilesIn),
].flat();

// A shrinking glob is a silently disabled test, so pin the floor: the modules
// that exist today must still be scanned.
assert.ok(
  modulePaths.includes('src/ui/shell.ts') && modulePaths.includes('src/ui/dom.ts'),
  `the glob found src/ui/shell.ts and src/ui/dom.ts (found: ${modulePaths.join(', ')})`,
);
assert.ok(
  modulePaths.includes('src/figure/dialog.ts'),
  `the glob found src/figure/dialog.ts (found: ${modulePaths.join(', ')})`,
);
assert.ok(
  modulePaths.includes('src/ui/charts.ts'),
  `the glob found src/ui/charts.ts (found: ${modulePaths.join(', ')})`,
);
assert.ok(
  modulePaths.includes('src/ui/filter-rail.ts') && modulePaths.includes('src/ui/pane-focus.ts'),
  'the glob found the rail and focus mode, which resolve hooks in the section clone ' +
    `(found: ${modulePaths.join(', ')})`,
);
assert.ok(
  modulePaths.includes('src/ui/panes/pane.ts') && modulePaths.includes('src/ui/panes/box.ts'),
  `the glob reaches src/ui/panes/, where the chart panes build their DOM (found: ${modulePaths.join(', ')})`,
);
assert.ok(
  modulePaths.includes('src/ui/section.ts') &&
    modulePaths.includes('src/tables/interface/ui/picker.ts'),
  'the glob reaches the section, which resolves its hooks in the clone, and src/tables/*/ui/, ' +
    `where every kind's picker builds a modal subtree (found: ${modulePaths.join(', ')})`,
);

assert.ok(
  modulePaths.includes('src/calc/ui/editor.ts'),
  `the glob reaches src/calc/ui/, where the Calculation editor builds a modal (found: ${modulePaths.join(', ')})`,
);

const modules = modulePaths.map((path) => [path, read(path)]);

// A Calculation's name, unit, formula and an operand's Case name and label come
// from a bundle or a file, so nothing in the editor may parse a string as
// markup. The needles are banned as text, comments included.
{
  const SINKS = [
    'setHTMLUnsafe',
    'parseFromString',
    'DOMParser',
    'srcdoc',
    'innerHTML',
    'outerHTML',
    'insertAdjacentHTML',
    'document.write',
    'createContextualFragment',
  ];
  const found = [];
  for (const [path, text] of modules) {
    if (!path.startsWith('src/calc/ui/')) continue;
    for (const needle of SINKS) {
      let index = text.indexOf(needle);
      while (index >= 0) {
        found.push(`${path}:${text.slice(0, index).split('\n').length}: ${needle}`);
        index = text.indexOf(needle, index + needle.length);
      }
    }
  }
  assert.deepEqual(
    found,
    [],
    'no markup sink in src/calc/ui/: set bundle-sourced strings with textContent, value or a ' +
      'text node. Found:\n' +
      found.join('\n'),
  );
  console.log('ok - src/calc/ui/ has no markup sink');
}

// The editor takes its keys in the capture phase and stops them, as the other
// dialogs do, so a key pressed on one of its buttons never reaches the app's
// keydown owner behind the modal.
{
  const editor = read('src/calc/ui/editor.ts');
  assert.ok(
    editor.includes("document.addEventListener('keydown', onKey, true)") &&
      editor.includes("document.removeEventListener('keydown', onKey, true)"),
    'the Calculation editor adds and removes its Escape listener in the capture phase',
  );
  assert.match(
    editor,
    /backdrop\.addEventListener\('keydown', \(event\) => event\.stopPropagation\(\)\)/,
    'a key pressed inside the editor stops at its backdrop',
  );
  console.log('ok - the Calculation editor stops its keys from reaching the app');
  // A pick repaints the browser's lists, and a rebuilt list scrolls to its top,
  // so a pick far down one would leave view.
  assert.ok(
    editor.includes('const scrolled = lists.map((list) => list.scrollTop)') &&
      editor.includes('list.scrollTop = holds[i] === listHolds[i] ? scrolled[i] : 0'),
    'the series browser keeps each list where it was scrolled across a repaint',
  );
  console.log('ok - a pick in the series browser keeps its list scrolled');
}

// ------------------------------------------------------------------- (a)
//
// Global LOOKUP is banned, not the DOM (`createElement` is fine); modules
// reach elements through a handed root and `within(root, ...)`. The needles
// are banned as TEXT, comments included, so write "a global by-id lookup" in
// prose.
const BANNED = ['getElementById', 'document.querySelector', 'document.body.querySelector'];

const globalLookups = [];
for (const [path, text] of modules) {
  for (const needle of BANNED) {
    let index = text.indexOf(needle);
    while (index >= 0) {
      const line = text.slice(0, index).split('\n').length;
      globalLookups.push(`${path}:${line}: ${needle}`);
      index = text.indexOf(needle, index + needle.length);
    }
  }
}
assert.deepEqual(
  globalLookups,
  [],
  'no global element lookup in src/ui/*.ts or src/tables/*/ui/*.ts. ' +
    'Resolve inside the root the module was handed, with within(root, ...) from src/ui/dom.ts. ' +
    'The needles are banned in comments too -- write "a global by-id lookup" in prose. Found:\n' +
    globalLookups.join('\n'),
);

// ------------------------------------------------------------------- (b)
const html = read('index.html');
const templateStart = html.indexOf('<template id="section-template">');
assert.ok(templateStart >= 0, 'index.html has a <template id="section-template">');
const templateEnd = html.indexOf('</template>', templateStart);
assert.ok(templateEnd > templateStart, 'that template is closed');
const template = html.slice(templateStart, templateEnd);

/** Hooks the module QUERIES: `[data-el="x"]`, bracketed as a selector. */
const QUERIED = /\[data-(el|pane|slot)="([^"]*)"\]/g;
/** Hooks the markup DEFINES: the same attribute without the brackets. */
const DEFINES = /(?<!\[)data-(el|pane|slot)="([^"]*)"/g;

const defined = new Set();
for (const [, attribute, name] of template.matchAll(DEFINES))
  defined.add(`data-${attribute}="${name}"`);
assert.ok(defined.size > 0, 'the template defines at least one data- hook');

const missing = [];
const dynamic = [];
for (const [path, text] of modules) {
  for (const [, attribute, name] of text.matchAll(QUERIED)) {
    const hook = `data-${attribute}="${name}"`;
    // A hook assembled from a variable cannot be matched against the template,
    // so it is not allowed to exist -- spell the four panes out instead.
    if (name.includes('${')) dynamic.push(`${path}: ${hook}`);
    else if (!defined.has(hook)) missing.push(`${path}: ${hook}`);
  }
}
assert.deepEqual(
  dynamic,
  [],
  'every data- hook selector is a literal, so this test can match it against index.html. Found:\n' +
    dynamic.join('\n'),
);
assert.deepEqual(
  missing,
  [],
  "every data- hook queried by a section module exists in index.html's " +
    '<template id="section-template">. Missing:\n' +
    missing.join('\n'),
);

// Any pane can hold any chart type, so the four pane headers are one
// header with the pane number changed: a control written into one pane only
// is a chart type that works in that pane only.
{
  const headers = [1, 2, 3, 4].map((n) => {
    const at = template.indexOf(`<div data-pane="${n}" class="pane">`);
    assert.ok(at >= 0, `the template has pane ${n}`);
    const body = template.indexOf(`<div data-pane="${n}-body"`, at);
    return template
      .slice(at, body)
      .replace(new RegExp(`(-|press |pane=")${n}\\b`, 'g'), '$1N')
      .replace(/\s+/g, ' ');
  });
  for (const n of [2, 3, 4]) {
    assert.equal(headers[n - 1], headers[0], `pane ${n}'s header is pane 1's with its number`);
  }
  assert.ok(!/<option[^>]* selected/.test(headers[0]), 'the layout, not the markup, picks a type');
  console.log('ok - the four pane headers are identical but for the pane number');

  // The violin tick sits in every header, labelled, titled, and shown with
  // the box group: pane.ts lists it beside the box dimension and values.
  assert.match(
    headers[0],
    /<label class="pane-control" style="display: none;" title="[^"]+"><input type="checkbox" data-el="violin-check-N" \/> violin<\/label>/,
    'each header has a hidden violin tick with a hover title',
  );
  assert.ok(
    headers[0].indexOf('box-values-check-N') < headers[0].indexOf('violin-check-N') &&
      headers[0].indexOf('violin-check-N') < headers[0].indexOf('duration-marks-check-N'),
    'beside the box values tick',
  );
  assert.match(
    read('src/ui/panes/pane.ts'),
    /box: \[el\.boxDim\.parentElement, el\.boxValues\.parentElement, el\.violin\.parentElement\]/,
    'shown exactly when the box group is',
  );
  assert.match(read('src/ui/charts.ts'), /VIOLIN_CHECK_HOOKS\[i\]/, 'charts.ts resolves it');
  console.log('ok - each pane header carries the violin tick with the box group');

  // A header icon has no words, so its name is its aria-label and its tooltip.
  const icons = [...headers[0].matchAll(/<button[^>]*>\s*<svg[\s\S]*?<\/button>/g)].map(
    (m) => m[0],
  );
  assert.ok(icons.length >= 3, 'Download, Figure and Reset zoom are header icons');
  for (const icon of icons) {
    assert.match(
      icon,
      /^<button[^>]* aria-label="[^"]+"/,
      `a header icon has an aria-label: ${icon}`,
    );
    assert.match(icon, /^<button[^>]* title="[^"]+"/, `a header icon has a title: ${icon}`);
  }
}

// The Slicers pane is in the section clone's rail, but the drawer (global
// chrome) owns the views it shows: main.ts finds it inside the section root
// and hands it over, so no module resolves it globally.
assert.ok(defined.has('data-el="slicer-pane"'), 'the section template has the Slicers pane');
assert.ok(
  template.indexOf('data-el="slicer-pane"') > template.indexOf('data-el="reset-filters-btn"') &&
    template.indexOf('data-el="slicer-pane"') < template.indexOf('data-el="chart-area"'),
  'the Slicers pane sits in the left rail under the time filters',
);
assert.match(
  read('src/main.ts'),
  /createBrowseDrawer\([\s\S]*?within\(sectionRoot, '\[data-el="slicer-pane"\]'\),\s*\);/,
  'main.ts hands the drawer the Slicers pane found inside the section root',
);
console.log('ok - the Slicers pane is in the section rail and handed to the drawer by main.ts');

// ------------------------------------------------------------------- (c)
/** Every `.ts` file under src/, recursively. */
function tsFilesUnder(directory) {
  const found = [];
  for (const name of readdirSync(join(root, directory))) {
    const relative = `${directory}/${name}`;
    if (statSync(join(root, relative)).isDirectory()) found.push(...tsFilesUnder(relative));
    else if (name.endsWith('.ts')) found.push(relative);
  }
  return found.sort();
}

// A document keydown listener must be removed again, count for count (modals
// do this), except the one persistent owner in src/ui/shell.ts.
const KEYDOWN_ADD = "document.addEventListener('keydown'";
const KEYDOWN_REMOVE = "document.removeEventListener('keydown'";

function sitesOf(text, needle) {
  const sites = [];
  let index = text.indexOf(needle);
  while (index >= 0) {
    sites.push(text.slice(0, index).split('\n').length);
    index = text.indexOf(needle, index + needle.length);
  }
  return sites;
}

const persistent = [];
const unbalanced = [];
for (const path of tsFilesUnder('src')) {
  const text = read(path);
  const added = sitesOf(text, KEYDOWN_ADD);
  if (added.length === 0) continue;
  const removed = sitesOf(text, KEYDOWN_REMOVE);
  if (removed.length === 0) {
    for (const line of added) persistent.push(`${path}:${line}`);
  } else if (removed.length !== added.length) {
    unbalanced.push(`${path}: ${added.length} registered, ${removed.length} removed`);
  }
}

assert.deepEqual(
  unbalanced,
  [],
  'a transient keydown listener is removed exactly as often as it is registered. Found:\n' +
    unbalanced.join('\n'),
);
assert.equal(
  persistent.length,
  1,
  'exactly one persistent document keydown listener in src/ -- two sections each ' +
    'registering their own would both fire for every keystroke, so pane focus would ' +
    'toggle in the section the user is not looking at. Found: ' +
    (persistent.join(', ') || 'none'),
);
assert.ok(
  persistent[0].startsWith('src/ui/shell.ts:'),
  'the one persistent keydown listener is in src/ui/shell.ts, which dispatches to the ' +
    `focused section. Found: ${persistent[0]}`,
);

// ------------------------------------------------------------------- (d)
//
// Global chrome keeps its ids (it exists once); modules reach it through
// within(chrome, '#id'), so those ids are checked against index.html too.
const ID_SELECTOR = /within(?:<[^>]*>)?\(\s*[A-Za-z_$][\w$]*\s*,\s*'(#[A-Za-z][-\w]*)'\s*\)/g;
const missingIds = [];
for (const [path, text] of modules) {
  for (const [, selector] of text.matchAll(ID_SELECTOR)) {
    if (!html.includes(`id="${selector.slice(1)}"`)) missingIds.push(`${path}: ${selector}`);
  }
}
assert.deepEqual(
  missingIds,
  [],
  'every #id resolved with within(...) exists in index.html. Missing:\n' + missingIds.join('\n'),
);

// ------------------------------------------------------------------- (e)
//
// The draggable drawer's couplings:
//   1. the tab-cache key has no height term (a resize must not re-rank);
//   2. `applyHeight` rebuilds nothing;
//   3. TS detent shares equal the CSS fallbacks for `--browse-drawer-height`;
//   4. the mirrored bar and pane-header lengths match styles.css.
// Plus the markup: the grip exists, and closed hides it.

// Scanned against the drawer's own modules, NAMED, never globbed: the other
// `browse-*.ts` files DEFINE the functions these needles look for the drawer
// CALLING, so a glob would make every assertion pass vacuously.
const DRAWER_MODULES = [
  'src/ui/browse-drawer.ts',
  'src/ui/browse-popovers.ts',
  'src/ui/browse-detent.ts',
].filter((path) => {
  try {
    statSync(join(root, path));
    return true;
  } catch {
    return false;
  }
});
assert.ok(DRAWER_MODULES.length > 0, 'at least one drawer module exists to scan');
assert.ok(
  DRAWER_MODULES.includes('src/ui/browse-drawer.ts'),
  'the drawer module list still includes src/ui/browse-drawer.ts',
);
const drawer = DRAWER_MODULES.map(read).join('\n');
const drawerHeight = read('src/ui/drawer-height.ts');
const css = read('src/styles.css');

assert.ok(
  drawer.includes("`${tabId}\\u0000${groupBy ?? ''}\\u0000${pu ? 'pu' : 'abs'}`") &&
    (drawer.match(/\bkeyOf\(/g) ?? []).length === 3,
  'browse-drawer.ts caches a built tab under id, group-by and per-unit, and nothing else. ' +
    'Height is deliberately not part of that key -- a drag must not rebuild a tab -- so if this ' +
    'line changed to add a term, check the drag is not the reason.',
);

// A stat bound follows what its cells show. Every kind tab is read through
// `ungroupedTabFor`, which is where the bounds follow, cached build or not;
// the Selected tab's follow its pins on a switch. A branch that dropped them
// on a toggle instead would miss a tab off the bar and a toggle set to what
// it already is.
{
  const body = drawer.match(/function ungroupedTabFor\([\s\S]*?\n  \}/)?.[0] ?? '';
  const beforeRead = body.slice(0, body.indexOf('readShown(id, tab);'));
  assert.ok(body.includes('readShown(id, tab);\n    return tab;'), 'the read ends in readShown');
  assert.deepEqual(
    beforeRead.match(/\breturn\b[^;]*;/g),
    ['return undefined;'],
    'nothing returns a tab before readShown, so a cached build still follows',
  );
}
assert.ok(!/`\$\{(?:id|tabId)\}\|/.test(drawer), 'no hand-written cache key beside keyOf');

// One paint per click: a tab click and the toolbar's % hand the change to
// the host, whose render is the paint. A draw() before it would paint the new
// tab under the old kind's variable list.
{
  const tabClick =
    drawer.match(/button\.addEventListener\('click', \(\) => \{[\s\S]*?\n      \}\);/)?.[0] ?? '';
  assert.ok(tabClick.includes('handlers.onTabChange(entry.id);'), 'the tab click hands off');
  assert.ok(!/\bdraw\(\)/.test(tabClick), 'and does not paint first');
  const toggle =
    drawer.match(/perUnitToggle\.addEventListener\('click', \(\) => \{[\s\S]*?\n  \}\);/)?.[0] ??
    '';
  assert.ok(toggle.includes('handlers.onPerUnitChange(perUnit);') && !/\bdraw\(\)/.test(toggle));
}
// The Selected tab's slicer reads the Selected tab, whichever tab was drawn.
assert.match(
  drawer,
  /if \(tabId === SELECTED\) return open \? \(selectedTab \?\? selectedNow\(\)\)/,
);
// Pins that outlived their tables keep the Selected tab reachable,
assert.match(drawer, /const selectedOpen = tabs\.length > 0 \|\| pins > 0;/);
// and land there when the last kind tab goes, not on "Nothing loaded yet".
assert.match(
  drawer,
  /activeId = own\?\.id \?\? first\?\.id \?\? \(selectedOpen \? SELECTED : ''\);/,
);
// The Selected tab finds its pins by id, never by scanning every row.
{
  const build = drawer.match(/function buildSelectedTab\([\s\S]*?\n  \}\n/)?.[0] ?? '';
  assert.ok(build.includes('tabIndex(tab)') && !/columns\.find\(|\btab\.rows\b/.test(build));
}

// The group toggle sets the key the grouped form lists its buckets under.
{
  const table = read('src/ui/browse-table.ts');
  assert.match(table, /const target = column\.groupsAs \?\? key;/);
  assert.match(table, /setGroupBy\(now, now\.groupBy === target \? null : target\)/);
}

// The detents' one way to the drawer's tab build is `onOpen`, which the
// drawer answers with draw(). Opening must repaint (renders are skipped while
// closed), keyed on the transition out of closed, so a drag between open
// heights stays free: it fires one call per pointermove.
{
  const grid = new FakeElement();
  const drawerRoot = grid.appendChild(new FakeElement());
  drawerRoot.rect = { bottom: 900, width: 400, height: 0 };
  globalThis.getComputedStyle = () => ({ gridTemplateRows: '40px 800px 30px' });
  const expand = new FakeElement('button');
  const collapse = new FakeElement('button');
  let opened = 0;
  const detents = createBrowseDetent({
    root: drawerRoot,
    handle: new FakeElement('button'),
    resizeStrip: new FakeElement(),
    expandButton: expand,
    collapseButton: collapse,
    closePopover: () => {},
    onOpen: () => opened++,
  });
  detents.applyHeight({ detent: 'half', heightPx: 300 });
  assert.equal(opened, 1, 'browse-detent.ts calls onOpen when the detent leaves closed');
  for (const [detent, heightPx] of [
    ['half', 320],
    ['full', 600],
    ['half', null],
    ['full', null],
  ]) {
    detents.applyHeight({ detent, heightPx });
  }
  expand.fire('click');
  collapse.fire('click');
  assert.equal(
    opened,
    1,
    'applyHeight resizes the drawer without reaching draw(): a drag fires one call per ' +
      'pointermove, and draw() re-renders tabs. Height is CSS-only, and it stays that way.',
  );
  assert.equal(drawerRoot.style['--browse-drawer-height'], undefined, 'a detent clears the px');
  collapse.fire('click');
  assert.equal(detents.detent(), 'closed');
  expand.fire('click');
  assert.equal(opened, 2, 'and only a step out of closed repaints again');
}
assert.ok(
  drawer.includes('onOpen: () => draw(),'),
  'browse-drawer.ts answers onOpen with draw(), so a reopened drawer shows the current state',
);

// Scroll position survives a repaint of the same tab: read before the rows
// are replaced, written after they land (the holder clamps against the new
// height).
const table = read('src/ui/browse-table.ts');
const applyRowsAt = table.indexOf('function apply(');
assert.ok(applyRowsAt >= 0, 'browse-table.ts defines apply');
const applyRows = table.slice(applyRowsAt, table.indexOf('\n  }\n', applyRowsAt));
const readAt = applyRows.indexOf('const keepTop =');
const replaceAt = applyRows.indexOf('grid.replaceData(');
const writeAt = applyRows.indexOf('holder.scrollTop = keepTop');
assert.ok(
  readAt >= 0 && replaceAt > readAt && writeAt > replaceAt,
  'apply reads the scroll position before it replaces the rows and writes it back once they ' +
    'land. Either half on the wrong side and a tick sends the analyst back to row 1.',
);
assert.ok(
  applyRows.includes('tabId === tab.id'),
  'the carried scroll position is per tab: a different tab is a different list, and the top ' +
    'is the right place to land in it.',
);
// The clicked cell survives a reload of the same tab, even two reloads in one
// moment (a click's preview, then the chart render, on the Selected tab,
// which is rebuilt on every draw). Tabulator resets the range as a load's
// data is processed, so a draw while a load is in flight reuses that load's
// recorded range instead of reading the reset one.
assert.ok(
  /loading > 0 \? inFlightAnchor : rangeAnchor\(\)/.test(applyRows) &&
    applyRows.indexOf('loading++') < replaceAt &&
    /if \(--loading === 0\) inFlightAnchor = null;/.test(applyRows) &&
    applyRows.indexOf('if (anchor) restoreRange(anchor);') > replaceAt,
  'apply records the range once per burst of loads and puts it back after each; reading it ' +
    'during a load in flight would put back the top-left cell.',
);
console.log('ok - a click keeps its cell through overlapping reloads of the same tab');
// A row's switch keeps focus through the change it makes: the change can
// move the Switch all row, which rebuilds the columns and so every row's
// cells, so the focused control is read BEFORE that rebuild.
assert.ok(
  applyRows.indexOf('pendingCell = focusedCellSwitch()') >= 0 &&
    applyRows.indexOf('pendingCell = focusedCellSwitch()') < applyRows.indexOf('grid.setColumns('),
  'apply reads the focused row switch before it rebuilds the columns',
);
console.log('ok - a row switch keeps focus through the change it makes');
// The Selected tab hides the toolbar's Variable field; its `display: flex`
// would outrank the hidden attribute without a rule of its own.
assert.ok(
  /\.browse-field\[hidden\]\s*\{\s*display:\s*none;/.test(css),
  'a hidden .browse-field is not displayed',
);
console.log('ok - the toolbar Variable field hides on the Selected tab');

// A cell a row cannot switch (a Calculation's Case) is muted: the table paints
// the class and the title, the drawer asks per row, and the stylesheet styles it.
assert.ok(/\.browse-cell-muted\s*\{/.test(css), '.browse-cell-muted is styled');
{
  const table = read('src/ui/browse-table.ts');
  assert.ok(
    table.includes("classList.add('browse-cell-muted')") &&
      table.includes('data._titles[at]') &&
      table.includes('data._muted[at]'),
    'the table paints cellMuted as the class and cellTitle as the title',
  );
  assert.ok(
    read('src/ui/browse-drawer.ts').includes('cellMuted: (row: number) => isCalculationRef('),
    'the Selected tab mutes a Calculation row by isCalculationRef',
  );
}
console.log('ok - a muted Selected cell is styled and applied');

// The Selected tab's header box unpins the rows its filters show, and only
// that tab has one: on a kind tab the rows are not the pins.
{
  const table = read('src/ui/browse-table.ts');
  const change =
    table.match(/untickAll\.addEventListener\('change', \(\) => \{[\s\S]*?\n  \}\);/)?.[0] ?? '';
  assert.ok(
    change.includes('if (!shownTab?.unpinsAll || !shownOrder) return;') &&
      change.includes('for (const row of shownOrder) host.selection.unpin(') &&
      change.includes('selectionChanged();'),
    'the header box unpins the shown rows in one selection change',
  );
  assert.ok(table.includes('untickAll.hidden = !tab.unpinsAll;'));
  assert.equal(
    read('src/ui/browse-drawer.ts').split('unpinsAll: true').length - 1,
    1,
    'only the Selected tab offers it',
  );
}
console.log('ok - the Selected header box deselects the series shown');

// A row's actions are buttons in a column of their own: a press neither starts
// a range nor previews, the column is not copied, and a notice on the notes
// line clears on OK, a tab change and a rebuild.
{
  const table = read('src/ui/browse-table.ts');
  const cell = table.match(/function actionsCell\([\s\S]*?\n  \}\n/)?.[0] ?? '';
  const press =
    cell.match(
      /for \(const type of \['mousedown', 'dblclick'\] as const\) \{[\s\S]*?\n      \}\n/,
    )?.[0] ?? '';
  assert.ok(press.includes('event.stopPropagation()') && !press.includes('preventDefault'));
  const click = cell.match(/addEventListener\('click', \(event\) => \{[\s\S]*?\}\);/)?.[0] ?? '';
  assert.ok(
    click.includes('event.stopPropagation()') && click.includes('host.onRowAction(action.id, ref)'),
    'a click stops before the row preview and reaches the host',
  );
  assert.ok(cell.includes('button.textContent = action.label'), 'labels are text, not markup');
  assert.ok(!cell.includes('innerHTML'));
  const column = table.match(/if \(tab\.rowActions\) \{[\s\S]*?\n    \}\n/)?.[0] ?? '';
  assert.ok(
    column.includes('clipboard: false') &&
      column.includes('frozen: true') &&
      column.includes('headerSort: false'),
    'the actions column is frozen, unsorted and not copied',
  );
  assert.ok(
    /defs\.push\(\{[\s\S]*?field: ACTIONS_FIELD[\s\S]*?\}\);\s*\}\s*return defs;/.test(table),
    'the actions column is pushed and the whole list returned',
  );
  const rows = table.match(/function rowsOf\([\s\S]*?\n  \}\n/)?.[0] ?? '';
  assert.ok(rows.includes('rowExtras(tab, columns, rowIndex)'), 'row data carries its extras');
  assert.ok(
    column.includes('actionsCell(data._actions, data._ref)') &&
      !/current\?\.rowActions/.test(table) &&
      !/column\.cell(?:Title|Muted)\?\./.test(table),
    'formatters read the row, never the tab on screen, for per-row actions, titles and muting',
  );
  assert.ok(
    !/current\?\.rowSwitches/.test(table) && table.includes('data._switches[i]'),
    'the switch control is read from the row, never the tab on screen',
  );
  const drawerText = read('src/ui/browse-drawer.ts');
  assert.ok(drawerText.includes('handlers.onRowAction?.(activeId, actionId, ref)'));
  const clears = drawerText.match(/\bnotice = null;/g)?.length ?? 0;
  const tabClicks = drawerText.match(/notice = null;\n\s*activeId = /g)?.length ?? 0;
  assert.equal(tabClicks, 3, 'each of the three tab changes clears the notice');
  assert.ok(clears >= 6, 'OK, a rebuild and the fallback clear it too');
  assert.ok(
    /if \(state\.signature !== latest\.signature\) \{\s*built\.clear\(\);\s*notice = null;/.test(
      drawerText,
    ),
    'a rebuild clears the notice',
  );
  assert.ok(drawerText.includes('document.createTextNode(showing.text)'), 'the notice is text');
  assert.ok(drawerText.includes('noticeShown(notice, activeId)'), 'the guard is noticeShown');
  const okClick =
    drawerText.match(/ok\.addEventListener\('click', \(\) => \{[\s\S]*?\n      \}\);/)?.[0] ?? '';
  assert.ok(/notice = null;\s*draw\(\);/.test(okClick), 'OK clears the notice and redraws');
  const empty = drawerText.slice(
    drawerText.indexOf("notesLine.textContent = 'Nothing loaded yet") - 120,
    drawerText.indexOf("notesLine.textContent = 'Nothing loaded yet"),
  );
  assert.ok(empty.includes("classList.remove('browse-notice')"), 'an empty drawer drops the red');
  assert.ok(/\.browse-notice\s*\{[^}]*--color-negative/.test(css));
  assert.ok(/\.browse-row-action\b/.test(css));
}
console.log('ok - row actions and the drawer notice are wired and contained');

/** One CSS rule's body, as text: from the selector to the closing brace. */
function cssBlock(text, selector) {
  const at = text.indexOf(`${selector} {`);
  if (at < 0) return '';
  return text.slice(at, text.indexOf('\n}', at));
}

for (const [share, fallback] of [
  ['half: 0.5', 'height: var(--browse-drawer-height, 50%);'],
  ['full: 0.85', 'height: var(--browse-drawer-height, 85%);'],
]) {
  assert.ok(drawerHeight.includes(share), `src/ui/drawer-height.ts declares ${share}`);
  assert.ok(
    css.includes(fallback),
    `src/styles.css carries ${fallback}, matching drawer-height.ts's ${share}. The snap math ` +
      'and the CSS must agree or a drag snaps to a height the stylesheet does not draw.',
  );
}

for (const [constant, block] of [
  ['BAR_HEIGHT_PX = 36', cssBlock(css, '.browse-bar')],
  ['PANE_HEADER_PX = 28', cssBlock(css, '.gv-section .pane-header')],
]) {
  const height = block.match(/height: (\d+)px;/)?.[1];
  assert.ok(drawerHeight.includes(constant), `src/ui/drawer-height.ts declares ${constant}`);
  assert.ok(
    block && height === constant.split('= ')[1],
    `the drag range's ${constant} matches the height its styles.css rule paints ` +
      `(${height ?? 'no such rule'}). Change them together or the clamp guards the wrong pixels.`,
  );
}

assert.ok(
  html.includes('id="browse-tab-pinned"'),
  'index.html carries #browse-tab-pinned in the drawer bar, so Selected (n) sits outside the ' +
    'scrolling kind tabs',
);
assert.ok(
  read('src/ui/browse-drawer.ts').includes("within(root, '#browse-tab-pinned')"),
  'the drawer resolves #browse-tab-pinned with within(root, ...)',
);
{
  // The drawer applies the strip's rules (tested in test_browse_tabs.mjs); it
  // cannot load under Node, so its use of them is pinned here.
  const drawerSrc = read('src/ui/browse-drawer.ts');
  const wiringSrc = read('src/app/browse-wiring.ts');
  for (const [text, needle, what] of [
    [drawerSrc, 'rememberModes(strip, tabModes)', "the drawer records each kind's mode"],
    [
      drawerSrc,
      'tabs.find((tab) => tab.groups?.id === activeId)',
      'a vanished groups tab falls back to its kind',
    ],
    [drawerSrc, 'toggleDestination(entry)', 'a toggle click goes where toggleDestination says'],
    [drawerSrc, 'withGroupsNote(activeStrip, tab.notes)', 'the notes line says why groups are off'],
    [drawerSrc, '`Show ${kind} groups`', 'each toggle names its kind'],
    [
      drawerSrc,
      '!toggle.pressed && toggle.refusal !== undefined',
      'only an unpressed toggle is disabled',
    ],
    [wiringSrc, 'pairTabs(', 'the wiring names each pair through pairTabs'],
    [wiringSrc, 'carriedVariable(', 'a tab change carries the variable through carriedVariable'],
  ]) {
    assert.ok(text.includes(needle), what);
  }
}
assert.ok(
  html.includes('id="browse-resize"'),
  'index.html carries the #browse-resize grip inside the browse drawer',
);
assert.ok(
  css.includes(".browse-drawer[data-detent='closed'] .browse-resize"),
  "closed hides the resize strip along with the bar -- the handle is the closed state's " +
    'one grip, and a strip with no drawer behind it is a dead edge.',
);

//
// Grouped-tab wiring (the model half is in test_browse.mjs):
//   1. the grouped build gets the keep-set and restated context through the
//      model's two functions;
//   2. with a group-by, the filter box commits on leave, not per keystroke;
//   3. a filter change evicts the tab's grouped builds (the cache key names no
//      filter).
//
assert.ok(
  drawer.includes('keptRowKeys(base, view)') &&
    drawer.includes('carryFilterContext(tab, base, view, latest.filters, latest.caseNames)'),
  'browse-drawer.ts feeds a grouped build the keep-set and carries the filter ' +
    'context onto the tab it returns; test_browse.mjs asserts what the two functions do, ' +
    'this asserts the drawer actually calls them.',
);
assert.ok(
  drawer.includes('focusout') &&
    drawer.includes('const commitOnly = viewOf(activeId).groupBy != null;'),
  'the filter popover commits on blur (focusout) or Enter when a group-by is active on ' +
    'the tab, and types live otherwise; the two paths are one condition, not two boxes.',
);
const setViewAt = drawer.indexOf('const setView =');
const evictAt = drawer.indexOf('evictGrouped(tabId)');
assert.ok(
  setViewAt >= 0 && evictAt > setViewAt,
  'setView evicts the tab\u2019s grouped builds when its filters change: the tab cache key ' +
    'is id, group-by and per-unit only, so without the eviction a filter edit would ' +
    'redraw the old aggregate under the new context column.',
);

//
// The CSV download button is an id in the drawer's markup (not a template
// data- hook, which would collide per section), and the file comes from the
// pure builder test_browse.mjs checks, never a second serializer.
//
assert.ok(
  html.includes('id="browse-download"'),
  'index.html carries the #browse-download button in the browse drawer’s own chrome',
);
assert.ok(
  drawer.includes('browseTableCsv('),
  'browse-drawer.ts builds its CSV through browseTableCsv (src/ui/browse-csv.ts), which ' +
    'test_browse.mjs holds to the precision and descriptor contracts',
);

// The download button opens a menu, one item per file shape; the hourly items
// hand the shown rows and the descriptor to main.ts, captured at the click.
{
  const menu = html.slice(html.indexOf('id="browse-download-menu"'));
  const items = [
    ...menu.slice(0, menu.indexOf('</div>')).matchAll(/data-download="(\w+)">([^<]+)/g),
  ];
  assert.deepEqual(
    items.map((match) => [match[1], match[2]]),
    [
      ['stats', 'Table (stats)'],
      ['wide', 'Hourly series (wide)'],
      ['long', 'Hourly series (long)'],
    ],
    'the download menu offers the stats table and both hourly layouts',
  );
  const button = html.match(/<button[^>]*id="browse-download"[^>]*>/)[0];
  assert.match(
    button,
    /title="Download what this tab shows as CSV: its table of statistics, or the hourly series of every row/,
  );
  assert.match(button, /aria-haspopup="menu"/);
  assert.ok(
    drawer.includes('wideColumnCount(') &&
      /const withheld = wideWithheld\(columns\);/.test(drawer) &&
      !/wideWithheld\([^)]*\.length/.test(drawer) &&
      drawer.includes('wideNote.textContent = withheld;') &&
      drawer.includes("wideItem.disabled = count === 0 || withheld !== '';"),
    'the wide item is disabled past its limit and the menu states why, before it is picked',
  );
  assert.ok(
    drawer.includes('const note = longNote(count);') &&
      drawer.includes('longNoteLine.textContent = note;') &&
      drawer.includes('longItem.disabled = count === 0;') &&
      html.includes('data-note="long"'),
    'the long item is always offered, and says past Excel’s rows that it is for pandas or R',
  );
  assert.ok(
    drawer.includes('descriptor: browseDescriptor(shown.tab, shown.view, csvMeta())') &&
      drawer.includes('Array.from(visibleRows(tab, view), (row) => tab.rows[row])'),
    'an hourly download carries the rows shown, in order, and the stats file’s descriptor',
  );
}

//
// The column chooser:
//   1. header and rows paint from `visibleColumns`, as the CSV does;
//   2. the header signature covers the VISIBLE columns, so a hide repaints;
//   3. the chooser writes through `setColumnVisible` (hiding clears filters).
//
assert.ok(
  html.includes('id="browse-columns"'),
  'index.html carries the #browse-columns chooser button in the browse drawer’s own chrome',
);
const paintedFrom = table.match(/visibleColumns\(tab, view\)/g) ?? [];
assert.ok(
  paintedFrom.length >= 2,
  'browse-table.ts paints its header and its rows from visibleColumns(tab, view) ' +
    '(src/ui/browse-csv.ts reads the same function). Found ' +
    paintedFrom.length +
    ' call sites.',
);
assert.ok(
  table.includes('const nextSignature = headerSignature(tab, view);'),
  'the header repaints from `headerSignature`, which is exported and pure so the property ' +
    'itself -- it moves whenever a repaint would look different -- is asserted with values in ' +
    'tests/test_browse.mjs rather than as a string here.',
);
assert.ok(
  drawer.includes('setColumnVisible(tab, viewOf(tab.id), column.key, box.checked)'),
  'the chooser writes through setColumnVisible: hiding a column clears its filter, and ' +
    'a drawer that wrote the override directly would be a second copy of that rule to forget.',
);

//
// The column move:
//   1. writes through `moveColumnTo`, beside `setColumnVisible`, so hidden
//      columns keep their place;
//   2. a header button's press is neither a move nor a sort.
//
assert.ok(
  /grid\.on\('columnMoved'[\s\S]*?moveColumnTo\(/.test(table),
  'browse-table.ts writes a column move through moveColumnTo (src/ui/browse-model.ts), the ' +
    'one write edge for the arrangement; test_browse.mjs asserts what it preserves, this ' +
    'asserts the table actually calls it.',
);
assert.ok(
  /function headerButton[\s\S]*?'mousedown', \(event\) => event\.stopPropagation\(\)/.test(table),
  'a header button stops its mousedown, so pressing group or filter never starts a column move',
);

//
// Copy: a dragged range, copied as the model's values with the header row.
//
assert.ok(
  table.includes("clipboardCopyRowRange: 'range'") && table.includes('formatterClipboard:'),
  'Ctrl+C copies the dragged range, and each cell through formatterClipboard as its value, ' +
    'never the painted rounding: a pasted "<1" or "1,234" is text to Excel.',
);
assert.ok(
  /\.browse-grid \.browse-row \{\s*user-select: none;/.test(css),
  'styles.css stops a text selection in the rows: with one live, Tabulator copies it in ' +
    'place of the range.',
);

//
// The Import Dialog:
//   1. the kind-to-colour map is declared once (palette.ts) from the
//      categorical palette, never as more hex literals;
//   2. palette.ts has no runtime import (case-model imports it);
//   3. the kind is also TEXT on every row, not colour alone;
//   4. the dialog emits no kind or variant override;
//   5. a Case box the bulk modes computed is painted as computed.
//
const palette = read('src/ui/palette.ts');
const dialog = read('src/ui/import-dialog.ts');
const registry = read('src/tables/registry.ts');

// Tints are stated in the registry and drawn from the palette.
const tints = registry.match(/tint: CASE_COLORS\[\d+\]/g) ?? [];
assert.ok(
  tints.length >= 4,
  'every registry entry declares a tint, drawn from CASE_COLORS rather than a hex literal',
);
assert.ok(
  /export const KIND_COLORS[\s\S]*?Readonly<Record<TableKind, string>>/.test(registry),
  'KIND_COLORS is derived from the registry and keyed by TableKind, so a new kind fails to ' +
    'compile until it gets a colour',
);
assert.ok(
  !/tint: *'#/.test(registry),
  'a tint is an entry of the categorical palette, never a second set of hex literals',
);
assert.ok(
  !/^import (?!type\b)/m.test(palette),
  'palette.ts takes no runtime import: it must stay loadable under Node, and case-model ' +
    'already imports it (a value import back would close a cycle)',
);

const secondKindMaps = tsFilesUnder('src')
  .filter((path) => path !== 'src/tables/registry.ts')
  .filter((path) => /KIND_COLORS\s*[:=]/.test(read(path)));
assert.deepEqual(
  secondKindMaps,
  [],
  'a second kind-to-colour mapping is declared here; name it once in src/tables/registry.ts ' +
    'so blue means Area everywhere. Found: ' +
    secondKindMaps.join(', '),
);

assert.ok(
  /import \{[^}]*KIND_COLORS[^}]*\} from '\.\.\/tables\/registry'/.test(dialog),
  "import-dialog.ts takes its kind colours from the registry's KIND_COLORS",
);
assert.ok(
  /const detectedText[^;]*file\.detected\.kind/.test(dialog) &&
    /detectedTag\.textContent = `detected: \$\{detectedText\(file\)\}`/.test(dialog),
  'the import dialog names the kind in TEXT on every row: the tint is a cue, never a channel. ' +
    'The one `detectedText` expression is also the row sort key, so a row that stopped naming ' +
    'its kind would also sort by something other than what it shows',
);
assert.ok(
  !dialog.includes('kindOverride') && !dialog.includes('variantOverride'),
  'the import dialog emits no kind or variant override: kind and quantity are read from the ' +
    'file, and an emitted override the user cannot see or change pins every import to a guess',
);
assert.ok(
  !dialog.includes('kindSelect') && !dialog.includes('variantInput'),
  'the import dialog offers no kind dropdown and no per-file quantity field',
);

// The pickers are where allocation size is stated, so the exit that skips
// them is not the default: one `.btn-primary`.
assert.ok(
  /takeAll\.textContent = 'Load everything'/.test(dialog) &&
    /confirm\.textContent = 'Choose what to load…'/.test(dialog),
  'the import dialog offers both load exits, and the one that opens the pickers carries the ' +
    'ellipsis this app uses for "more UI follows"',
);
assert.equal(
  (dialog.match(/className = 'btn btn-primary'/g) ?? []).length,
  1,
  "exactly one of the dialog's exits is primary, and it is the one that asks",
);
assert.ok(
  /confirm\.disabled = conflicts > 0;[\s\S]{0,400}?takeAll\.disabled = conflicts > 0;/.test(dialog),
  'a same-batch slot collision disables BOTH load exits, adjacently and on the same condition: ' +
    'the shortcut is the one that would lose a table to last-write-wins with no picker on the ' +
    'way past',
);

// In bulk modes the Case box is disabled and filled with the derived name; a
// disabled input looks editable until styled, so the disable and the greying
// (box and column caption) are driven by one condition in `refresh`.
const refreshFn = dialog.match(/function refresh\(\): void \{[\s\S]*?\n    \}/);
assert.ok(refreshFn, 'import-dialog.ts still declares refresh()');
assert.ok(
  /caseInput\.disabled = mode !== 'individual'/.test(refreshFn[0]) &&
    /caseHead\.classList\.toggle\(\s*'modal-label-computed',\s*mode !== 'individual'\s*\)/.test(
      refreshFn[0],
    ),
  'the import dialog greys the Case caption in lockstep with disabling the boxes under it: ' +
    "both read `mode !== 'individual'`, and both are in refresh(), so neither can be " +
    'changed without meeting the other',
);
assert.ok(
  /\.modal-filter:disabled\s*\{[^}]*background:/.test(css),
  'styles.css paints a disabled .modal-filter with its own background: without a rule, a ' +
    'computed-and-locked Case box looks exactly as enterable as a live one',
);
assert.ok(
  /\.modal-label-computed\s*\{[^}]*opacity:/.test(css),
  'styles.css fades .modal-label-computed, the caption beside a locked field',
);
assert.ok(
  !/\.modal-filter:disabled\s*\{[^}]*opacity:/.test(css),
  'a disabled .modal-filter must NOT be faded with opacity: its VALUE is the derived Case ' +
    'name the user is being asked to read, and opacity fades exactly that',
);

// ------------------------------------------------------------ the tab ids
//
//   1. Each tab carries its own scope and `collectBrowseTabs` finds the
//      active one; the browse wiring must not grow an if-chain over tab ids (behaviour
//      is asserted in `tests/test_browse_tabs.mjs`).
//   2. "Is a groups tab" is an argument the caller states; the scope module
//      names no tab ids.
const wiring = read('src/app/browse-wiring.ts');
const browseScope = read('src/app/browse-scope.ts');
assert.ok(
  !/'area-groups'/.test(browseScope) && !/"area-groups"/.test(browseScope),
  'browse-scope.ts names no tab id: variable pairing arrives as the caller\u2019s ' +
    'pairedWith argument, so a second groups tab is another argument rather than ' +
    'a second string comparison',
);

// A grouped build stamps the hours shown on the filters it freezes, and a
// narrowed pin is tested over those hours from then on: the frame hands the
// drawer the query's own hour filter, and the drawer's one call passes it.
// A call passing null or nothing would freeze every pin over every hour.
{
  const frame = read('src/app/render-frame.ts');
  const at = frame.indexOf('function browseFrame');
  const body = frame.slice(at, frame.indexOf('\n}\n', at));
  assert.match(
    body,
    /\bfilters: input\.query\.filters,/,
    'browseFrame hands the drawer the hour filter the stats were computed under',
  );
  const calls = read('src/ui/browse-drawer.ts').match(/carryFilterContext\([^)]*\)/g) ?? [];
  assert.deepEqual(
    calls,
    ['carryFilterContext(tab, base, view, latest.filters, latest.caseNames)'],
    'the drawer stamps a frozen filter with the frame’s hour filter and Case names',
  );
  console.log('ok - a frozen filter is stamped with the hours the frame showed');
}

// The browse wiring declares the tabs; the frame collects them and builds the signature.
const declareAt = wiring.indexOf('function declareBrowseTabs');
assert.ok(declareAt > 0, 'browse-wiring.ts defines declareBrowseTabs');
const frameSource = read('src/app/render-frame.ts');
const collectAt = frameSource.indexOf('function browseFrame');
assert.ok(collectAt > 0, 'render-frame.ts defines browseFrame');
const renderBrowseBlock =
  wiring.slice(declareAt, wiring.indexOf('\n}\n', declareAt)) +
  frameSource.slice(collectAt, frameSource.indexOf('\n}\n', collectAt));
assert.ok(
  !/const shown =\s*active ===/.test(renderBrowseBlock),
  'the active tab\u2019s scope is not picked by an if-chain over ids -- the chain\u2019s ' +
    'last branch silently swallowed any tab id it had never heard of',
);
// Each kind declares its own tabs, in its own directory, and every declaration
// carries the scope it reads. The browse wiring assembles them and resolves the active
// one through collectBrowseTabs; it names no tab id of its own.
const TAB_DECLARERS = {
  'src/tables/area/ui/browse.ts': ['area', 'area-groups'],
  'src/tables/generator/ui/browse.ts': ['generator', 'generator-groups'],
  'src/tables/bus/ui/browse.ts': ['bus'],
  'src/tables/interface/ui/browse.ts': ['interface'],
};
for (const [file, ids] of Object.entries(TAB_DECLARERS)) {
  const source = read(file);
  for (const id of ids) {
    assert.ok(
      source.includes(`id: '${id}'`),
      `${file} must declare its own '${id}' tab -- a tab declared in the root is a tab whose ` +
        `kind cannot see it`,
    );
  }
  assert.ok(
    /scope:\s*\w+,/.test(source),
    `${file}'s tab declarations must each carry the scope they read, so a tab registered ` +
      `without one does not compile`,
  );
}
assert.ok(
  renderBrowseBlock.includes('collectBrowseTabs('),
  'the render frame resolves the active tab through collectBrowseTabs rather than an id chain of its own',
);
assert.ok(
  !/id: '(area|bus|generator|interface)/.test(renderBrowseBlock),
  'the browse wiring names no browse tab id: the kind that owns the tab is the module that declares it',
);
assert.ok(
  !/signature:\s*\[/.test(renderBrowseBlock),
  'the drawer\u2019s cache key is DERIVED from the declared tabs, never hand-listed: a ' +
    'freshness input left out of a positional array leaves a stale ranking on screen ' +
    'with nothing to say so',
);
assert.ok(
  read('src/tables/generator/ui/browse.ts').includes('isGroupTab: true'),
  'the generator groups tab is declared beside the generator tab, built as a group tab',
);
assert.ok(
  /const PAIRED_TABS[\s\S]*?'generator-groups'[\s\S]*?\};/.test(wiring),
  'the browse wiring declares the tab pairing as one map -- an entity tab and its groups tab are ' +
    'one variable seen two ways, stated once rather than branched per tab',
);

console.log(
  'ok - the browse tabs are pinned: the active scope rides on the tab, no id chain picks ' +
    'it, and variable pairing is the caller\u2019s property rather than a tab-name literal',
);

console.log(
  `ok - ${modules.length} section/modal modules carry no global element lookup, ` +
    `their data- hooks all exist in #section-template, and src/ has one keydown owner`,
);
console.log(
  'ok - the drawer drag is pinned: no height in the tab-cache key, applyHeight calls no draw(), ' +
    'and the mirrored heights agree with styles.css',
);
console.log(
  'ok - the grouped drawer is pinned: the build consumes the keep-set, the filter box ' +
    'commits rather than types, and a filter change evicts the grouped cache',
);
console.log(
  'ok - the drawer CSV is pinned: the button is drawer chrome in index.html, and the file ' +
    'is built by the pure builder the model tests hold to its contracts',
);
console.log(
  'ok - the column chooser is pinned: the button is drawer chrome, the paint paths and the ' +
    'CSV read one visibleColumns, the header signature tracks the visible keys, and the ' +
    'chooser writes through setColumnVisible',
);
console.log(
  'ok - the column drag is pinned: the write goes through moveColumnTo, the gesture is split ' +
    'from click-to-sort by a threshold with its click suppressed, a rebuild cancels a live ' +
    'drag, and the drop edge is painted',
);
// A control shown by mode must be able to hide: an inline `display` beats the
// `hidden` attribute, so layout is a class that answers `[hidden]`.
//
// A blocked batch names how to unblock it once, in the summary, since each
// row names only its overlap.
assert.ok(
  /cannot be loaded as assigned[\s\S]*?change a Case name, or remove one of the files/.test(dialog),
  "the import dialog's summary names the recovery for a blocking collision -- the per-row " +
    'reason names only which other file overlaps, so this is the one place that says what to ' +
    'do about it',
);

const labelledFn = dialog.match(/function labelled\([\s\S]*?\n\}/);
assert.ok(labelledFn, 'import-dialog.ts still declares labelled()');
assert.ok(
  !/style\.display/.test(labelledFn[0]),
  'labelled() sets no inline display: the two bulk fields are shown by mode through the ' +
    '`hidden` attribute, and an inline display silently outranks it. Style the wrapper with ' +
    'a class instead.',
);
assert.match(
  css,
  /\.modal-field\[hidden\]\s*\{[^}]*display:\s*none/,
  'styles.css hides a .modal-field carrying [hidden]. The class sets display: inline-flex, ' +
    'which outranks the UA rule that makes `hidden` work, so the class has to take it back.',
);
assert.match(
  css,
  /\.mapping-column\[hidden\],\s*\.mapping-row\[hidden\]\s*\{[^}]*display:\s*none/,
  'styles.css hides a groupings-pane column or row carrying [hidden]. Both classes set ' +
    'display: flex, and the pane shows one entity at a time through `hidden`; without this ' +
    'every entity is on screen at once and Load falls below the modal.',
);
assert.ok(
  /patternWrap\.hidden = mode !== 'derive'/.test(dialog) &&
    /oneCaseWrap\.hidden = mode !== 'one-case'/.test(dialog),
  'each bulk field is shown only in the mode that reads it',
);

console.log(
  'ok - the import dialog is pinned: one kind-to-colour mapping, stated in the registry, the kind stays ' +
    'in text beside the tint, the dialog emits no kind or variant override, and a field shown ' +
    'by mode can actually hide',
);
// (f) Every load-time picker offers "Keep everything" and prices it through
// `confirmLargeAllocation` (via `keepAllCost` or directly): it is the one
// click that can request a multi-hundred-megabyte cube.
const pickerFiles = modules.filter(([path]) => path.endsWith('picker.ts'));
const keepAllPickers = pickerFiles.filter(
  ([, text]) => text.includes("'Keep everything'") || text.includes('keepAllCost'),
);
assert.ok(
  keepAllPickers.length >= 4,
  `the scan finds the keep-everything pickers (found ${keepAllPickers.length}) -- if this ` +
    'drops, the literal moved and the assertion below is checking nothing',
);
for (const [path, text] of keepAllPickers) {
  assert.ok(
    text.includes('confirmLargeAllocation') || text.includes('keepAllCost'),
    `${path} offers "Keep everything" without pricing it: the one click that can allocate the ` +
      'whole axis passes keepAllCost, or calls confirmLargeAllocation itself',
  );
}
for (const [path, text] of pickerFiles) {
  if (!text.includes('showWideEntityPicker')) continue;
  assert.ok(
    text.includes('keepAllCost'),
    `${path} drives showWideEntityPicker without keepAllCost, so its keep-everything button ` +
      'would name no price and open no confirmation',
  );
}
assert.ok(
  read('src/ui/confirm-allocation.ts').includes('LARGE_ALLOCATION_BYTES'),
  'confirm-allocation.ts owns the threshold, so the pickers cannot each pick their own',
);

// The Import Dialog's "Load everything" must reach the same confirmation in
// each picker.
for (const [path, branch] of [
  ['src/ui/wide-entity-picker.ts', /if \(request\.everything\) \{[\s\S]*?\n  \}/],
  ['src/ui/long-metric-picker.ts', /if \(request\.everything\) \{[\s\S]*?\n  \}/],
  ['src/tables/area/ui/picker.ts', /if \(everything\) \{[\s\S]*?\n  \}/],
]) {
  const found = read(path).match(branch);
  assert.ok(found, `${path} no longer answers a keep-everything drop without opening`);
  assert.ok(
    found[0].includes('confirmLargeAllocation'),
    `${path} resolves a keep-everything drop without pricing it: the picker never opened, so ` +
      'this branch is the only place the figure can be stated',
  );
}
assert.ok(
  !/\n\s*return batch\.union;/.test(read('src/ui/retain-gate.ts')),
  'the retain gate answers a keep-everything batch for the kind instead of passing it to the ' +
    "kind's picker, which is the one place that prices the allocation",
);

console.log(
  `ok - ${keepAllPickers.length} pickers offer "Keep everything" and every one of them prices ` +
    'the union, through keepAllCost or confirmLargeAllocation, against one shared threshold — ' +
    'including the Import Dialog shortcut, which each picker answers without opening',
);

console.log(
  'ok - the browse body carries its scroll position across a repaint of the same tab, so a ' +
    'tick leaves the analyst where they were reading',
);

// -------------------------------------------------------------------
//
// A control that SENDS a change must also be FILLED on render. Checked on the
// drawer's variable dropdown: its options are built, and its selection is
// pushed back from state.
const drawerModule = read('src/ui/browse-drawer.ts');
assert.ok(
  drawerModule.includes("variableSelect.addEventListener('change'"),
  'the drawerModule still drives the variable from its select -- if this moved, move the ' +
    'assertions below with it rather than deleting them',
);
assert.ok(
  drawerModule.includes('variableSelect.replaceChildren()') &&
    drawerModule.includes('variableSelect.appendChild('),
  'the drawerModule FILLS its variable select: a select wired to a handler and never given an ' +
    'option is an empty list beside a table that rendered fine, which is not an error anywhere',
);
assert.ok(
  drawerModule.includes('option.selected = variable === shown.variable'),
  'the drawerModule reflects the shown variable back onto the options, so the dropdown shows what ' +
    'is on screen rather than the browser default of the first row',
);

console.log(
  'ok - the browse drawer both fills its variable select and syncs the selection back from state',
);
// -------------------------------------------------------------------
//
// Every tab action an adapter emits is routed in the browse wiring; an unrouted id is a
// button that does nothing. Read from each kind's adapter, so new ones are
// covered.
const actionIds = new Set();
for (const path of tableUiDirectories().flatMap(tsFilesIn)) {
  if (!path.endsWith('/browse.ts')) continue;
  const text = read(path);
  // From each `actions` binding to the end of its array literal. Tab ids are
  // spelled `id:` too, so the list is read from the actions statement rather
  // than from every `id: '...'` in the file.
  for (const [statement] of text.matchAll(/\bactions\s*[:=][^;]*?\]/gs)) {
    for (const [, id] of statement.matchAll(/id:\s*'([^']+)'/g)) actionIds.add(id);
  }
}
assert.ok(
  actionIds.size >= 2,
  'the scan finds the tab actions the adapters emit -- if this drops to nothing, the `actions` ' +
    `idiom moved and the assertion below is checking nothing (found: ${[...actionIds].join(', ')})`,
);
const unrouted = [...actionIds].filter((id) => !wiring.includes(`'${id}'`));
assert.deepEqual(
  unrouted,
  [],
  'every tab action id is routed in src/app/browse-wiring.ts -- an id only one side knows is a button that ' +
    'renders and does nothing. Unrouted:\n' +
    unrouted.join('\n'),
);

// The groups tab's editor asks for the UNITS tab's filtered rows by name;
// losing that call would silently drop the narrowing.
assert.ok(
  wiring.includes("filteredRows('generator')"),
  "the browse wiring opens the generator group editor with the Generator tab's filtered units, read " +
    'from the drawerModule by tab id -- the groups tab that carries the button has group rows, not ' +
    'units, so this call is the only way that set reaches the editor',
);

console.log(
  `ok - ${actionIds.size} tab action id(s) emitted by the browse adapters are routed in the browse wiring, ` +
    "and the group editor reads the Generator tab's filtered units",
);

// Ticks are an exact `values` filter and the box a `contains` one. A tick
// written into the box as text would come back as a substring match: ticking
// "SAMPLE_HYDRO" would also keep "SAMPLE_HYDRO: Pump 1".
// The checklist is one renderer (`value-checklist.ts`) under the dropdown and
// every Slicer, so the box is written in exactly two places there, and each
// caller hands it its starting text.
const popovers = read('src/ui/browse-popovers.ts');
const checklistSource = read('src/ui/value-checklist.ts');
const textBranch = popovers.slice(
  popovers.indexOf("if (column.kind === 'text') {"),
  popovers.indexOf('// Two bounds on one column'),
);
assert.deepEqual(
  textBranch.match(/input\.value = [^;]*;/g) ?? [],
  [],
  'the popover never writes the box itself',
);
const boxWrites = checklistSource.match(/input\.value = [^;]*;/g) ?? [];
assert.deepEqual(
  boxWrites,
  ['input.value = options.text;', "input.value = '';"],
  'the text box is written only from its starting text and by Clear; a tick must not ' +
    'serialise into it. Found: ' +
    boxWrites.join(' | '),
);
assert.ok(
  textBranch.includes("text: current?.kind === 'text' ? current.text : ''"),
  'the dropdown starts the box from a text filter only',
);
assert.ok(
  textBranch.includes("write({ kind: 'values', values: [...ticked] })"),
  'the popover writes ticks as a values filter',
);
const slicerSource = read('src/ui/browse-slicers.ts');
assert.ok(
  slicerSource.includes("text: '',") &&
    slicerSource.includes("{ kind: 'values', values: [...ticked] }"),
  'a Slicer starts with an empty box and writes its ticks as a values filter',
);

console.log(
  'ok - filter checklist ticks are an exact values filter, never text written into the box, ' +
    'in the dropdown and in a Slicer',
);

// THE STALE COLUMN: the filter button's handler carries the column KEY only,
// since a header cell can outlive its tab (values in tests/test_browse.mjs).
assert.ok(
  table.includes('host.toggleFilterPopover(key, filterBtn)'),
  'the header hands the filter popover a column KEY, never the column object it was painted ' +
    "from: that object closes over that paint's rows, and the header does not repaint when " +
    'only the rows change',
);
assert.ok(
  /toggleFilterPopover\(columnKey: string, button: HTMLElement\)/.test(popovers) &&
    /const tab = deps\.activeTab\(\);[\s\S]{0,200}?tab\?\.columns\.find\(/.test(popovers),
  'browse-popovers.ts resolves that key against the tab on screen when the click arrives, ' +
    'beside the getters it already takes for activeId and activeTab',
);

console.log(
  'ok - the filter popover reads its column at the click, not at the paint that built the button',
);

// THE STALE CHECKLIST: rebuilding the tabs also closes an open popover,
// whose checklist came from the old tab.
assert.ok(
  /if \(state\.signature !== latest\.signature\) \{\s*built\.clear\(\);[\s\S]{0,600}?popovers\.closePopover\(\);/.test(
    drawerModule,
  ),
  'browse-drawer.ts closes an open popover in the same branch that drops the built tabs, so a ' +
    'checklist never outlives the rows it was computed from',
);
console.log('ok - a rebuild of the tabs closes a popover computed from the old ones');

// THE VANISHING BOX: a filter applies as it is typed, and reloading a
// scrolled table's rows fires `scroll`.
assert.ok(
  !/addEventListener\(\s*'scroll'/.test(popovers),
  'a table scroll never closes a popover, or typing in a scrolled table closes its own filter box',
);
console.log('ok - typing a filter in a scrolled table keeps its box open');

// THE DECLINED GROUP-BY: filters are not marked consumed when the build lists
// units instead (values in tests/test_browse.mjs).
assert.match(
  drawerModule,
  /if \(declinedGroupBy\(tab\)\) \{[\s\S]*?\} else \{\s*tab = carryFilterContext\(tab, base, view, latest\.filters, latest\.caseNames\);/,
  'browse-drawer.ts carries filter context only onto a build that actually grouped',
);
for (const surface of [
  'const view = builtView(tab, viewOf(tab.id));',
  'browseTableCsv(tab, builtView(tab, viewOf(tab.id))',
  'visibleRows(tab, builtView(tab, viewOf(tab.id)))',
]) {
  assert.ok(
    drawerModule.includes(surface),
    `browse-drawer.ts paints, exports and acts on the view the tab was built under: ${surface}`,
  );
}
console.log('ok - a group-by the build declined is painted as the ungrouped tab it is');

// THE NOTES-ROW CHIPS: the view states shaping the active tab's rows, each a
// click from cleared (the chip list itself is tested in tests/test_browse.mjs).
const notesRowAt = html.indexOf('id="browse-notes-row"');
const notesRowEnd = html.indexOf('</div>\n      <div class="browse-scroll">', notesRowAt);
assert.ok(
  notesRowAt >= 0 && html.slice(notesRowAt, notesRowEnd).includes('id="browse-chips"'),
  'index.html puts #browse-chips inside the notes row, beside the notes and actions',
);
assert.ok(
  drawerModule.includes("within(root, '#browse-chips')"),
  'browse-drawer.ts finds the chips container through its root',
);
assert.ok(
  drawerModule.includes('const chips = viewChips(tab, viewOf(tab.id));') &&
    drawerModule.includes('setView(tab.id, chip.clear(viewOf(tab.id)))'),
  'a chip clears through setView on the active tab alone, so it re-lists and re-ranks, keeps ' +
    'the selection, and leaves every other tab its view',
);
assert.ok(
  read('src/ui/browse-table.ts').includes('host.setView(setGroupBy('),
  "the header's group toggle goes through setGroupBy, the transform the group chip uses",
);
console.log('ok - the notes row renders view chips that clear through the drawer’s own setView');

// THE CONTENTS PANEL: a modal like the others, appended to <body> above the
// busy overlay, with one Escape listener that is torn down on close. It opens
// from the memory readout, which is global chrome and keeps its id, and the
// root closes it when a load starts.
const contentsPanel = read('src/ui/contents-panel.ts');
assert.equal(
  sitesOf(contentsPanel, KEYDOWN_ADD).length,
  1,
  'contents-panel.ts registers exactly one keydown listener, for Escape',
);
assert.equal(
  sitesOf(contentsPanel, KEYDOWN_REMOVE).length,
  1,
  'contents-panel.ts removes its Escape listener on close',
);
assert.ok(
  contentsPanel.includes("backdrop.className = 'modal-backdrop'") &&
    contentsPanel.includes('document.body.appendChild(backdrop)'),
  'the Contents panel is a modal-backdrop dialog appended to <body>, like the other modals',
);
assert.ok(
  html.includes('<button type="button" id="memory-readout"'),
  'the memory readout is a button in index.html',
);
{
  const chrome = fakeChrome();
  let opened = 0;
  createChrome(chrome, { onContents: () => opened++ });
  chrome.querySelector('#memory-readout').fire('click');
  assert.equal(opened, 1, 'the readout opens the Contents panel through the chrome handlers');
}
{
  // A drop's order is behaviour in test_drop_load.mjs, and Load…'s in
  // test_save_restore.mjs; here, that the root hands both the closer.
  const main = read('src/main.ts');
  assert.ok(
    /const dropLoad = createDropLoad\(\{[\s\S]*?\n  closeContents: contents\.close,\n/.test(main) &&
      /const saveRestore = createSaveRestore\(\{[\s\S]*?\n  closeContents: contents\.close,\n/.test(
        main,
      ),
    'both load paths close the Contents panel before they start',
  );
}
// The Log starts collapsed and its open state is never remembered: what is
// loaded now is what the panel shows first.
assert.ok(
  contentsPanel.includes("document.createElement('details')") &&
    !/\.open\s*=|setAttribute\('open'|localStorage|sessionStorage/.test(contentsPanel),
  'the Contents Log is a <details> that is never opened or remembered open by code',
);
// The About note is the panel's one editable field, and a load is about to
// replace it, so it is read-only while one runs.
assert.ok(
  contentsPanel.includes("document.createElement('textarea')") &&
    contentsPanel.includes('about.readOnly = source.loading()') &&
    /loading: \(\) => dropLoad\.running\(\) \|\| busy !== null/.test(read('src/main.ts')),
  'the About note is a textarea, read-only while a load runs',
);
console.log(
  'ok - the Contents panel is a body-level modal with one Escape listener, closed by loads',
);

// THE FIGURE BUTTON AND DIALOG: a Figure button in every pane header, since
// any pane can hold an exportable chart, resolved inside the section's own
// clone; the dialog is a body-level modal whose one Escape listener is torn
// down on close, counted with the other modals' in (c).
{
  const charts = read('src/ui/charts.ts');
  for (const pane of ['1', '2', '3', '4']) {
    const start = template.indexOf(`<div data-pane="${pane}" class="pane">`);
    const header = template.slice(start, template.indexOf('</div>', start));
    assert.ok(
      header.includes(`data-el="figure-${pane}"`),
      `pane ${pane}'s header carries a Figure button`,
    );
    assert.ok(charts.includes(`'[data-el="figure-${pane}"]'`), `charts.ts names figure-${pane}`);
  }
  assert.match(
    charts,
    /FIGURE_HOOKS\.map\(\(hook\) => within<HTMLButtonElement>\(root, hook\)\)/,
    'charts.ts resolves the Figure buttons with within(root, ...)',
  );
  // Hidden on a refused pane: decided after the panes paint, from the
  // refusal banner a pane shows in place of its chart, whichever pane type
  // refused and why.
  {
    const elements = paneElements();
    const refusing = (host) => ({
      surface: 'canvas',
      controls: () => [],
      draw: () => host.banner('refusal', 'SAMPLE refusal'),
      leave() {},
      resize() {},
    });
    const factories = Object.fromEntries(
      ['time', 'duration', 'stacked', 'box', 'xy', 'heatmap', 'interval', 'legend'].map((type) => [
        type,
        refusing,
      ]),
    );
    const series = { name: 'SAMPLE', color: '#1f77b4', unit: 'MW', values: new Float32Array(8784) };
    createPane(0, elements, {}, factories, 'box').render(frameOf([series]));
    assert.deepEqual(
      elements.body.querySelectorAll('.pane-banner-refusal').map((node) => node.textContent),
      ['SAMPLE refusal'],
      'a refusal banner carries pane-banner-refusal',
    );
  }
  const decide = charts.slice(charts.indexOf('function updateFigureButtons'));
  assert.match(
    decide.slice(0, decide.indexOf('\n  }\n')),
    /!paneBodies\[i\]\.querySelector\('\.pane-banner-refusal'\)/,
    'the Figure button is offered only on a pane without a refusal banner',
  );
  assert.equal(
    (charts.match(/figureBtns\[i\]\.style\.display =/g) ?? []).length,
    1,
    'one place decides the Figure button',
  );
  assert.match(
    charts,
    /for \(const pane of panes\) pane\.render\(frame\);\n\s*updateFigureButtons\(drawable\);/,
    'the Figure buttons are decided after the panes have painted their refusals',
  );
  assert.match(
    charts,
    /for \(const pane of panes\) pane\.resize\(\);\n(\s*\/\/.*\n)*\s*updateFigureButtons\(lastDrawable\);/,
    'and again after a resize, which can refuse a pane or draw it again',
  );
  const dialog = read('src/figure/dialog.ts');
  assert.equal(sitesOf(dialog, KEYDOWN_ADD).length, 1, 'the Figure dialog listens for Escape once');
  assert.equal(
    sitesOf(dialog, KEYDOWN_REMOVE).length,
    1,
    'the Figure dialog removes its Escape listener on close',
  );
  assert.ok(
    dialog.includes("backdrop.className = 'modal-backdrop'") &&
      dialog.includes('document.body.appendChild(backdrop)'),
    'the Figure dialog is a modal-backdrop dialog appended to <body>, like the other modals',
  );
  console.log(
    'ok - a Figure button in every pane header, hidden on a refused pane, and a body-level dialog with one Escape',
  );
}

// The date strip is the rail's month and day filter. It is a focusable
// div, which the shell's one keydown owner does not skip, so its arrows stop
// on the strip. A pane's zoom and the dates set each other, so a range a pane
// reports is dropped when it is the one already applied.
{
  assert.ok(template.includes('data-el="date-strip"'), 'the rail has the date strip');
  for (const gone of ['month-chips', 'day-of-month-chips', 'data-filter="months"']) {
    assert.ok(!template.includes(gone), `${gone} is gone from the template`);
  }
  {
    const host = new FakeElement();
    const changes = [];
    createDateStrip(host, (dates) => changes.push(dates)).render(
      [{ start: 10, end: 12 }],
      [{ firstYear: 2031, numYears: 1 }],
    );
    const strip = host.querySelector('.ds-strip');
    const stopped = [];
    const event = (key) => ({
      key,
      altKey: false,
      shiftKey: false,
      preventDefault: () => stopped.push(`${key} default`),
      stopPropagation: () => stopped.push(`${key} propagation`),
    });
    strip.fire('keydown', event('ArrowRight'));
    assert.deepEqual(
      stopped,
      ['ArrowRight default', 'ArrowRight propagation'],
      'arrow keys on the strip stop there',
    );
    assert.equal(changes.length, 1, 'and step the dates');
    stopped.length = 0;
    strip.fire('contextmenu', event('menu'));
    assert.deepEqual(
      stopped,
      ['menu default'],
      'a Ctrl-click on the strip opens no menu on macOS, where it is a right-click',
    );
  }
  {
    // The readout counts real hours: the slot's 8,784 is storage, and a
    // phantom Feb 29 holds none. `years` are one-year Cases; a span is a
    // Case of several years, whose dates fall in each of them.
    const readout = (dates, years, spans = [], kept = null) => {
      const host = new FakeElement();
      createDateStrip(host, () => {}).render(
        dates,
        [...years.map((firstYear) => ({ firstYear, numYears: 1 })), ...spans],
        kept,
      );
      const summary = host.querySelector('.ds-readout').children[0];
      return summary.children.map((node) => node.textContent).join('');
    };
    assert.equal(readout(null, [2031]), 'All dates · 8,760 of 8,760 h');
    assert.equal(readout(null, [2032]), 'All dates · 8,784 of 8,784 h');
    assert.equal(readout(null, [2031, 2032]), 'All dates · 8,784 of 8,784 h');
    assert.equal(readout(null, []), 'All dates · 8,760 of 8,760 h');
    const feb = [{ start: 58, end: 60 }];
    assert.equal(readout(feb, [2031]), '2 days · 48 of 8,760 h', 'Feb 29 of 2031 is no day');
    assert.equal(readout(feb, [2032]), '3 days · 72 of 8,784 h');
    const year = [{ start: 0, end: 365 }];
    assert.equal(readout(year, [2031]), '365 days · 8,760 of 8,760 h');
    assert.equal(readout(year, [2031, 2032]), '366 days · 8,784 of 8,784 h');
    const week = [{ start: 56, end: 62 }];
    assert.equal(readout(week, [2031]), '6 days · 144 of 8,760 h');
    assert.equal(readout(week, [2031, 2032]), '7 days · 168 of 8,784 h');
    const span = [{ firstYear: 2031, numYears: 2 }];
    assert.equal(readout(null, [], span), 'All dates · 17,544 of 17,544 h', 'both years');
    assert.equal(readout(feb, [], span), '3 days · 120 of 17,544 h', 'Feb 29 in 2032 only');
    assert.equal(
      readout(week, [2033], span),
      '7 days · 312 of 17,544 h',
      '6 + 7 days in the larger Case',
    );
    // The Years filter shrinks the count, never the whole, as the status
    // sentence's does.
    const three = [{ firstYear: 2035, numYears: 3 }];
    assert.equal(readout(null, [], three, new Set([2036])), 'All dates · 8,784 of 26,304 h');
    assert.equal(
      readout(feb, [], three, new Set([2035, 2037])),
      '2 days · 96 of 26,304 h',
      'no kept year has Feb 29',
    );
    assert.equal(readout(feb, [], three, new Set([2036])), '3 days · 72 of 26,304 h');
  }
  {
    // Day-of-month marks orient the eye, the same in every year: no weekend
    // is shaded, since two loaded years put weekends on different dates.
    // Feb 29 has its own colour and is an ordinary day to pick.
    const host = new FakeElement();
    const changes = [];
    createDateStrip(host, (dates) => changes.push(dates)).render(null, [
      { firstYear: 2035, numYears: 2 },
    ]);
    const cells = host.querySelectorAll('.ds-day');
    assert.equal(cells.length, 366, 'one cell per slot day');
    assert.ok(
      host.descendants().every((node) => !node.className.includes('ds-weekend')),
      'no weekend shading',
    );
    assert.ok(!read('src/styles.css').includes('ds-weekend'), 'nor its style');
    assert.ok(
      host.descendants().every((node) => !/weekend/i.test(node.textContent)),
      'nor a note about it',
    );
    const marked = (name) =>
      cells
        .filter((cell) => cell.classList.contains(name))
        .map((cell) => {
          const day = Number(cell.dataset.day);
          let m = 11;
          while (SLOT_MONTH_STARTS[m] > day) m--;
          return `${m + 1}/${day - SLOT_MONTH_STARTS[m] + 1}`;
        });
    const each = (dates) =>
      SLOT_MONTH_LENGTHS.flatMap((length, m) =>
        dates.filter((date) => date <= length).map((date) => `${m + 1}/${date}`),
      );
    assert.deepEqual(marked('ds-mark-5'), each([5, 15, 25]), 'the 5th, 15th and 25th lightly');
    assert.deepEqual(marked('ds-mark-10'), each([10, 20, 30]), 'the 10th, 20th and 30th deeper');
    assert.ok(!marked('ds-mark-10').includes('2/30') && marked('ds-mark-10').includes('4/30'));
    assert.deepEqual(marked('ds-feb29'), ['2/29'], 'Feb 29 in its own colour, unmarked');
    const feb29 = cells.find((cell) => cell.classList.contains('ds-feb29'));
    assert.ok(!/ds-mark/.test(feb29.className));
    const strip = host.querySelector('.ds-strip');
    globalThis.requestAnimationFrame ??= () => 1;
    globalThis.cancelAnimationFrame ??= () => {};
    strip.focus = () => {};
    document.elementFromPoint = () => feb29;
    const press = { pointerId: 1, preventDefault() {} };
    strip.fire('pointerdown', press);
    strip.fire('pointerup', press);
    delete document.elementFromPoint;
    assert.deepEqual(changes.at(-1), [{ start: 59, end: 59 }], 'clicking Feb 29 picks day 59');
  }
  const charts = read('src/ui/charts.ts');
  const guard = charts.slice(charts.indexOf('function datesFromPane'));
  assert.match(
    guard.slice(0, guard.indexOf('\n  }')),
    /sameSet\(dates, lastInput\.dates\)\) return;/,
    'a pane reporting the dates already applied is a no-op',
  );
  console.log(
    'ok - the date strip keeps its arrows and marks days of the month, Feb 29 its own, and a pane re-reporting the dates is a no-op',
  );
}

// The Filters fold to their title, so the slicers below them can be reached
// without scrolling past every chip. Open by default, and the folded title
// names the filters that are on.
{
  assert.match(
    template,
    /<details data-el="filters-section" class="rail-section rail-collapsible" open>/,
    'the Filters are a <details>, open by default',
  );
  assert.ok(template.includes('data-el="filters-on"'), 'its title carries the filters that are on');
  console.log('ok - the Filters fold to a title that still names the filters that are on');
  // Each filter folds on its own, its label the fold line and its clear on
  // it, so a put-away filter still shows it is set.
  const groups = [
    ...template.matchAll(
      /<details[^>]*class="filter-group filter-collapsible" open[^>]*>\s*<summary class="filter-label">[^<]+(?:&amp;[^<]+)?<button[^>]*class="filter-clear"/g,
    ),
  ];
  assert.equal(
    groups.length,
    7,
    'Years, Months & days, Hour, Day, Season, Conditional and TOU each fold',
  );
  assert.ok(!template.includes('<div class="filter-group"'), 'no filter is left unfoldable');
  assert.ok(
    read('src/ui/filter-rail.ts').includes('event.preventDefault();'),
    'a clear on the fold line does not also fold it',
  );
  console.log('ok - each filter folds on its own, with its clear on the fold line');
}

// The Years chips are the loaded Cases' years, above the dates (the coarsest
// filter first), shown only when there are two to choose between. They are
// chips like Hour and Day: one click keeps that year, a full or empty
// selection is no filter. A chosen year no longer loaded leaves the filter.
{
  const yearAt = template.indexOf('data-el="year-group"');
  assert.ok(yearAt >= 0, 'the rail has a Years group');
  assert.ok(yearAt < template.indexOf('data-el="date-strip"'), 'above Months & days');
  assert.match(
    template,
    /data-el="year-group" class="filter-group filter-collapsible" open hidden>/,
    'hidden until shown',
  );
  assert.ok(template.includes('data-el="year-chips"'), 'holding the year chips');
  assert.ok(template.includes('data-filter="years"'), 'with its own clear');

  /** A section root resolving the rail's hooks, as the template lays them out. */
  const hooks = new Map();
  const root = new FakeElement();
  root.querySelector = (selector) => {
    const name = /^\[data-el="([^"]+)"\]$/.exec(selector)?.[1];
    if (!name) return null;
    if (!hooks.has(name)) hooks.set(name, new FakeElement());
    return hooks.get(name);
  };
  const clear = new FakeElement('button');
  clear.className = 'filter-clear';
  clear.dataset.filter = 'years';
  root.querySelector('[data-el="filters-section"]').appendChild(clear);
  const patches = [];
  const whole = createFilterRail(root, (patch) => patches.push(patch), {
    onNew() {},
    onEdit() {},
  });
  // These checks are about the chips; test_condition_rail.mjs drives the Conditional section.
  const rail = {
    reset: whole.reset,
    render: (query, spans, years) =>
      whole.render({ conditionId: null, ...query }, spans, years, NO_CONDITION_VIEW),
  };
  const filters = {
    years: null,
    dates: null,
    hoursOfDay: null,
    daysOfWeek: null,
    seasons: null,
    tou: null,
  };
  const group = hooks.get('year-group');
  const chips = () => hooks.get('year-chips').children;
  const press = (chip, ctrlKey = false) =>
    hooks.get('year-chips').fire('pointerdown', {
      target: chip,
      ctrlKey,
      metaKey: false,
      shiftKey: false,
      pointerId: 1,
    });

  rail.render({ filters }, [{ firstYear: 2035, numYears: 1 }], [2035]);
  assert.equal(group.hidden, true, 'one year loaded: nothing to choose');
  rail.render({ filters }, [{ firstYear: 2035, numYears: 3 }], [2035, 2036, 2037]);
  assert.equal(group.hidden, false, '2035-2037 loaded: shown');
  assert.deepEqual(
    chips().map((chip) => chip.textContent),
    ['2035', '2036', '2037'],
  );
  assert.ok(
    chips().every((chip) => chip.className.includes('chip-active')),
    'none chosen: all on',
  );
  assert.equal(clear.disabled, true, 'nothing to clear');

  press(chips()[1]);
  assert.deepEqual(patches.pop(), { years: new Set([2036]) }, 'a click keeps that year alone');
  const only2036 = { ...filters, years: new Set([2036]) };
  rail.render({ filters: only2036 }, [{ firstYear: 2035, numYears: 3 }], [2035, 2036, 2037]);
  assert.deepEqual(
    chips().map((chip) => chip.className.includes('chip-active')),
    [false, true, false],
  );
  assert.equal(clear.disabled, false, 'the clear clears it');
  assert.equal(hooks.get('filters-on').textContent, '· Years', 'the folded title names it');
  press(chips()[1]);
  assert.deepEqual(patches.pop(), { years: null }, 'clicking the one chosen year clears it');

  rail.render({ filters }, [{ firstYear: 2035, numYears: 3 }], [2035, 2036, 2037]);
  press(chips()[0], true);
  assert.deepEqual(patches.pop(), { years: new Set([2036, 2037]) }, 'ctrl-click drops one');
  rail.render(
    { filters: { ...filters, years: new Set([2036, 2037]) } },
    [{ firstYear: 2035, numYears: 3 }],
    [2035, 2036, 2037],
  );
  press(chips()[0], true);
  assert.deepEqual(patches.pop(), { years: null }, 'and adding it back is every year: no filter');

  clear.disabled = false;
  let folded = true;
  root.querySelector('[data-el="filters-section"]').fire('click', {
    target: clear,
    preventDefault: () => (folded = false),
  });
  assert.deepEqual(patches.pop(), { years: null }, "the group's clear");
  assert.equal(folded, false, 'the clear keeps its click from folding the group');

  rail.reset();
  assert.deepEqual(
    patches.pop(),
    { ...filters, conditionId: null },
    'clearing every filter clears the Condition in the same change',
  );

  // Unloading a Case: main.ts prunes the filter to the years still loaded.
  const chosen = new Set([2035, 2037]);
  assert.deepEqual(yearsStillLoaded(chosen, [2035, 2036]), new Set([2035]));
  assert.equal(yearsStillLoaded(chosen, [2036]), null, 'none left: no filter');
  assert.equal(yearsStillLoaded(chosen, [2035, 2037]), null, 'every loaded year: no filter');
  assert.equal(yearsStillLoaded(chosen, [2035, 2036, 2037]), chosen, 'unchanged: the same set');
  assert.equal(yearsStillLoaded(null, [2035, 2036]), null);
  assert.match(
    read('src/main.ts'),
    /function setQueryCases\(\): void \{\n  const years = yearsStillLoaded\(query\.filters\.years, views\.loadedYears\(\)\);/,
    'every change of the loaded Cases prunes the Years filter',
  );
  console.log(
    'ok - the Years chips are the loaded years, shown past one, and follow what is loaded',
  );
}

// ------------------------------------------------------------ cells as text
// Tabulator writes a column's string results (a formatter's, a title, a
// clipboard value, a tooltip) with innerHTML, and a cell or header holds names
// a file or bundle supplied. So every such hook is a node builder or escaped,
// and the page writes HTML nowhere else. A textual scan cannot tell a node
// from a string, so the clipboard escape is also run in
// tests/test_browse_cells.mjs.
const HTML_SINK =
  /\b(?:innerHTML|outerHTML)\b\s*(?:(?:\|\||&&|\?\?|\+)?=(?!=)|:)|['"](?:inner|outer)HTML['"]|insertAdjacentHTML|setHTMLUnsafe|parseFromString|createContextualFragment|document\.write/g;
const ALLOWED_SINK = /^innerHTML\s*=\s*(?:''|'&#x25BE;');?\s*$/;
const NODE_HOOKS = ['formatter', 'titleFormatter'];
const STRING_HOOKS = [
  'formatterClipboard',
  'formatterPrint',
  'formatterHtmlOutput',
  'titleClipboard',
  'titlePrint',
  'titleDownload',
  'titleHtmlOutput',
  'title',
  'tooltip',
  'headerTooltip',
  'cellTooltip',
  'placeholder',
];
const HOOK = new RegExp(
  `(?<![A-Za-z0-9_$.])(${[...NODE_HOOKS, ...STRING_HOOKS].join('|')})\\s*[:(]`,
  'g',
);
const NODE_BUILDERS = /\b(?:cellText|tickCell|switchSelect|titleOf|markedCell|actionsCell)\(/;
const NODE_LEAF = /^\s*(?:cellText|tickCell|switchSelect|titleOf|markedCell|actionsCell)\(/;
const ESCAPERS = /\b(?:escapeHtml|clipboardCell)\(/;
const ASSIGNED_HOOK = new RegExp(
  `\\.(?:${[...NODE_HOOKS, ...STRING_HOOKS.filter((key) => !['title', 'tooltip', 'placeholder'].includes(key))].join('|')})\\s*=(?!=)`,
  'g',
);
const BANNED_OPTIONS =
  /\b(?:headerTooltip|responsiveLayout|formatterPrint|formatterHtmlOutput)\b|\.download\(\s*['"]html|\.print\(|\bprint\s*:\s*true/g;

/** The source of one option's value: from its key to the comma that ends it. */
function hookBody(text, from) {
  let depth = 0;
  for (let at = from; at < text.length; at++) {
    const ch = text[at];
    if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch)) {
      if (--depth < 0) return text.slice(from, at);
    } else if (ch === ',' && depth === 0 && at > from) return text.slice(from, at);
  }
  return text.slice(from);
}

/** The leaves of a returned expression: a ternary's two branches, recursively. */
function leavesOf(expr) {
  let depth = 0;
  let question = -1;
  for (let at = 0; at < expr.length; at++) {
    const ch = expr[at];
    if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch)) depth--;
    else if (depth === 0 && ch === '?' && expr[at + 1] !== '.' && question < 0) question = at;
    else if (depth === 0 && ch === ':' && question >= 0) {
      return [...leavesOf(expr.slice(question + 1, at)), ...leavesOf(expr.slice(at + 1))];
    }
  }
  return [expr];
}

/** Every way `text` (one source file) breaks the cells-as-text rule. */
function htmlSinkViolations(text, usesTabulator) {
  const found = [];
  for (const match of text.matchAll(HTML_SINK)) {
    const rest = text.slice(match.index, text.indexOf('\n', match.index));
    if (!ALLOWED_SINK.test(rest)) found.push(`HTML sink: ${rest.trim()}`);
  }
  if (!usesTabulator) return found;
  for (const match of text.matchAll(BANNED_OPTIONS)) found.push(`banned: ${match[0]}`);
  for (const match of text.matchAll(ASSIGNED_HOOK)) found.push(`a hook assigned: ${match[0]}`);
  for (const match of text.matchAll(HOOK)) {
    const key = match[1];
    const body = hookBody(text, match.index);
    if (NODE_HOOKS.includes(key)) {
      if (!NODE_BUILDERS.test(body)) found.push(`${key} does not build a node: ${body}`);
      const results = [...body.matchAll(/\breturn\s+([^;]*);/g)].map((m) => m[1]);
      const arrow = /=>\s*(?![\s{])([\s\S]*)$/.exec(body);
      if (arrow) results.push(arrow[1]);
      for (const result of results)
        for (const leaf of leavesOf(result))
          if (!NODE_LEAF.test(leaf)) found.push(`${key} returns a non-node: ${leaf.trim()}`);
      if (/String\(|\.textContent|\.innerText|\.toString\(|(?:return|=>|\?|:)\s*[`'"]/.test(body))
        found.push(`${key} returns a string: ${body}`);
    } else if (!ESCAPERS.test(body)) {
      found.push(`${key} is not escaped: ${body}`);
    }
  }
  return found;
}

{
  for (const file of tsFilesUnder('src')) {
    const text = read(file);
    const violations = htmlSinkViolations(text, /from 'tabulator-tables'/.test(text));
    assert.deepEqual(violations, [], `${file}: cells are text`);
  }

  // Each planted line is a way back to a markup sink; the scan must refuse it.
  const planted = [
    'el.innerHTML += x;',
    "el['innerHTML'] = x;",
    'Object.assign(el, { innerHTML: x });',
    "el.insertAdjacentHTML('beforeend', x);",
    'el.outerHTML = x;',
    'el.innerHTML = name;',
    'el.setHTMLUnsafe(x);',
    'formatter: (c) => String(c.getValue()),\n',
    "formatter: 'html',\n",
    'formatter(cell) { return cell.getValue(); },\n',
    'formatter: (c) => cellText(c.getValue()).textContent,\n',
    'formatter: (c) => { cellText(c); return c.getValue(); },\n',
    'titleFormatter: () => `<b>${x}</b>`,\n',
    'formatterClipboard: (c) => c.getValue(),\n',
    'formatterClipboard(c) { return c.getValue(); },\n',
    'titleClipboard: column.label,\n',
    'title: column.label,\n',
    'tooltip: (e, c) => c.getValue(),\n',
    'headerTooltip: true,\n',
    "responsiveLayout: 'collapse',\n",
    "table.download('html', 'x.html');",
    'table.print();',
    "formatter: (cell) => { return control ? switchSelect(control, 'k', 'c') : data[`d${i}`]; },\n",
    'formatter: (c) => (x ? cellText(c) : c.getValue()),\n',
    'el.innerHTML ||= x;',
    'el.innerHTML ??= x;',
    'el.innerHTML &&= x;',
    "Reflect.set(el, 'innerHTML', x);",
    'column.formatter = (c) => c.getValue();',
  ];
  for (const line of planted) {
    assert.notDeepEqual(htmlSinkViolations(line, true), [], `scan refuses: ${line.trim()}`);
  }
  const clean = [
    "el.innerHTML = '';",
    "filterBtn.innerHTML = '&#x25BE;';",
    'formatter: (cell) => cellText(cell.getValue()),',
    'titleClipboard: escapeHtml(column.label),',
    'formatterClipboard: (cell) => clipboardCell(cell.getValue()),',
  ];
  for (const line of clean) {
    assert.deepEqual(htmlSinkViolations(line, true), [], `scan allows: ${line}`);
  }

  const table = read('src/ui/browse-table.ts');
  assert.ok(
    table.includes('markedCell(data, i, cellText(data[`d${i}`]))'),
    'the no-switch cell is cellText of its painted text',
  );
  assert.ok(table.includes('titleClipboard: escapeHtml('), 'a header copies escaped');
  assert.ok(table.includes('clipboardCopyFormatter'), 'and its plain copy decodes it');
  console.log(
    'ok - browse cells are nodes, copies are escaped, and innerHTML is written only to clear',
  );
}

// Every group editor sets a member's factor with the one `.groups-mark`
// button, so a kind without one would be a group that cannot subtract. The
// editor draws the button from `memberMark`, and Apply returns the marks.
for (const kind of ['area', 'bus', 'generator', 'interface']) {
  const editor = read(`src/tables/${kind}/ui/groups.ts`);
  assert.ok(
    /\bmemberMark\b/.test(editor),
    `the ${kind} group editor states a memberMark, or its members cannot be subtracted`,
  );
}
assert.ok(
  read('src/ui/membership-editor.ts').includes("'btn groups-mark'"),
  'the shared editor draws the mark as the .groups-mark button the drive-app helpers find',
);
console.log('ok - every kind group editor states a memberMark, drawn as the .groups-mark button');

// Apply carries a member's factor into the map. The editor is DOM, but the
// fake DOM runs it: a map that restored a subtracted member, opened in the
// editor and applied untouched, must still subtract it, and a click on a
// member's mark must subtract that one. An Apply that handed the map no
// factor would silently add every subtracted member back.
{
  FakeElement.prototype.focus ??= () => {};
  const { createGroupKinds } = await import('../src/app/group-kinds.ts');
  const generators = await import('../src/tables/generator/groups.ts');
  const buses = await import('../src/tables/bus/groups.ts');
  const kinds = createGroupKinds(
    {
      generatorRows: () => [],
      busRows: () => [],
      interfaceRows: () => [],
      lookupFor: () => undefined,
      bump: { generator() {}, bus() {}, interface() {} },
    },
    { say() {}, render() {}, recordEditor() {} },
  );
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  /** Open `kind`'s editor, optionally click the mark on `flip`'s row, Apply. */
  async function apply(kind, flip) {
    kinds[kind].editFromTab(undefined);
    const modal = document.body.children.at(-1);
    if (flip !== undefined) {
      const row = modal
        .querySelectorAll('.groups-item')
        .find((item) => item.dataset.name === flip && item.querySelector('.groups-mark'));
      row.querySelector('.groups-mark').fire('click', { stopPropagation() {} });
    }
    modal.querySelector('.btn-primary').fire('click');
    await settle();
  }
  const subtracted = (saved) => (saved.reversed ?? []).map(([group, keys]) => [group, [...keys]]);

  generators.setGeneratorMembership(
    new Map([['G', ['SAMPLE_GEN_1', 'SAMPLE_GEN_2']]]),
    [],
    new Map([['G', new Set(['SAMPLE_GEN_2'])]]),
  );
  await apply('generator');
  assert.deepEqual(subtracted(generators.exportGeneratorGroups()), [['G', ['SAMPLE_GEN_2']]]);
  await apply('generator', 'SAMPLE_GEN_1');
  assert.deepEqual(subtracted(generators.exportGeneratorGroups()), [
    ['G', ['SAMPLE_GEN_1', 'SAMPLE_GEN_2']],
  ]);

  buses.setBusMembership(new Map([['G', [101, 102]]]), [], new Map([['G', new Set([102])]]));
  await apply('bus');
  assert.deepEqual(subtracted(buses.exportBusGroups()), [['G', [102]]]);
  await apply('bus', '101');
  assert.deepEqual(subtracted(buses.exportBusGroups()), [['G', [101, 102]]]);

  // Area's editor answers with CSV text, which is where its factor travels.
  const groupings = await import('../src/tables/area/groupings.ts');
  const { showGroupEditor } = await import('../src/tables/area/ui/groups.ts');
  groupings.setGroupings('Name,Grouping,Sign\nSAMPLE_AREA_1,G,added\nSAMPLE_AREA_2,G,subtracted\n');
  const answer = showGroupEditor({ present: new Set() });
  document.body.children.at(-1).querySelector('.btn-primary').fire('click');
  assert.equal(
    (await answer).value,
    'Name,Grouping,Sign\nSAMPLE_AREA_1,G,added\nSAMPLE_AREA_2,G,subtracted\n',
    'an applied Area editor writes the Sign column its map holds',
  );

  // Area unmarked: the two-column file an unmarked build wrote, byte for byte.
  groupings.setGroupings('Name,Grouping\nSAMPLE_AREA_1,G\nSAMPLE_AREA_2,G\n');
  const plain = showGroupEditor({ present: new Set() });
  document.body.children.at(-1).querySelector('.btn-primary').fire('click');
  assert.equal((await plain).value, 'Name,Grouping\nSAMPLE_AREA_1,G\nSAMPLE_AREA_2,G\n');

  // Save CSV, through the real editors: the file's text is the Blob handed
  // to the download, so a stub of the object URL reads it back.
  FakeElement.prototype.click ??= () => {};
  const written = [];
  URL.createObjectURL = (blob) => (written.push(blob), 'blob:test');
  URL.revokeObjectURL = () => {};
  async function saveText(open) {
    const answer = open();
    const modal = document.body.children.at(-1);
    const button = modal.descendants().find((node) => node.textContent === 'Save CSV…');
    const timer = globalThis.setTimeout;
    // The download revokes its URL a minute later; do not hold the process.
    globalThis.setTimeout = (fn, ms) => timer(fn, ms).unref();
    try {
      button.fire('click');
    } finally {
      globalThis.setTimeout = timer;
    }
    const cancel = modal.descendants().find((node) => node.textContent === 'Cancel');
    cancel.fire('click');
    await answer;
    return written.pop().text();
  }
  const openArea = () => showGroupEditor({ present: new Set() });
  const openGenerator = () => {
    kinds.generator.editFromTab(undefined);
    return Promise.resolve();
  };
  const openBus = () => {
    kinds.bus.editFromTab(undefined);
    return Promise.resolve();
  };

  groupings.setGroupings('Name,Grouping\nSAMPLE_AREA_1,G\nSAMPLE_AREA_2,G\n');
  assert.equal(await saveText(openArea), 'Name,Grouping\nSAMPLE_AREA_1,G\nSAMPLE_AREA_2,G\n');
  groupings.setGroupings('Name,Grouping,Sign\nSAMPLE_AREA_1,G,added\nSAMPLE_AREA_2,G,subtracted\n');
  assert.equal(
    await saveText(openArea),
    'Name,Grouping,Sign\nSAMPLE_AREA_1,G,added\nSAMPLE_AREA_2,G,subtracted\n',
  );

  generators.setGeneratorMembership(new Map([['G', ['SAMPLE_GEN_1', 'SAMPLE_GEN_2']]]));
  assert.equal(await saveText(openGenerator), 'Name,Grouping\nSAMPLE_GEN_1,G\nSAMPLE_GEN_2,G\n');
  generators.setGeneratorMembership(
    new Map([['G', ['SAMPLE_GEN_1', 'SAMPLE_GEN_2']]]),
    [],
    new Map([['G', new Set(['SAMPLE_GEN_2'])]]),
  );
  assert.equal(
    await saveText(openGenerator),
    'Name,Grouping,Sign\nSAMPLE_GEN_1,G,added\nSAMPLE_GEN_2,G,subtracted\n',
  );
  // A kept (bus, unit) row that subtracts is outside the model: it alone
  // earns the column, and its own cell says subtracted.
  generators.setGeneratorMembership(new Map([['G', ['SAMPLE_GEN_1']]]), [
    { group: 'G', busId: '101', unitId: '9', reason: 'x', direction: 'reversed' },
  ]);
  assert.equal(
    await saveText(openGenerator),
    'Name,Bus ID,Unit ID,Grouping,Sign\nSAMPLE_GEN_1,,,G,added\n,101,9,G,subtracted\n',
  );

  buses.setBusMembership(new Map([['G', [101, 102]]]));
  assert.equal(await saveText(openBus), 'BusID,Grouping\n101,G\n102,G\n');
  buses.setBusMembership(new Map([['G', [101, 102]]]), [], new Map([['G', new Set([102])]]));
  assert.equal(await saveText(openBus), 'BusID,Grouping,Sign\n101,G,added\n102,G,subtracted\n');

  generators.clearGeneratorGroups();
  buses.clearBusGroups();
  console.log(
    'ok - a group editor opened and applied keeps a subtracted member, and a click subtracts one',
  );
}

// The Bus editor's Save CSV carries kept name rows, and a kept row that alone
// subtracts earns the Sign column. Both ride on the wiring in
// src/tables/bus/ui/groups.ts (`csvExtraRows`, `extraSigned`), so a rename or
// removal there is red here, not a silent no-op Save in the app.
{
  FakeElement.prototype.focus ??= () => {};
  FakeElement.prototype.click ??= () => {};
  const { createGroupKinds } = await import('../src/app/group-kinds.ts');
  const buses = await import('../src/tables/bus/groups.ts');
  const kinds = createGroupKinds(
    {
      generatorRows: () => [],
      busRows: () => [],
      interfaceRows: () => [],
      lookupFor: () => undefined,
      bump: { generator() {}, bus() {}, interface() {} },
    },
    { say() {}, render() {}, recordEditor() {} },
  );
  const written = [];
  URL.createObjectURL = (blob) => (written.push(blob), 'blob:test');
  URL.revokeObjectURL = () => {};
  async function saveText() {
    kinds.bus.editFromTab(undefined);
    const modal = document.body.children.at(-1);
    const button = modal.descendants().find((node) => node.textContent === 'Save CSV…');
    const timer = globalThis.setTimeout;
    globalThis.setTimeout = (fn, ms) => timer(fn, ms).unref();
    try {
      button.fire('click');
    } finally {
      globalThis.setTimeout = timer;
    }
    modal
      .descendants()
      .find((node) => node.textContent === 'Cancel')
      .fire('click');
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(written.length, 1, 'Save CSV handed one file to the download');
    return written.pop().text();
  }

  buses.setBusMembership(new Map([['G', [101]]]), [
    { group: 'G', name: 'Sample_Kept', reason: 'r' },
  ]);
  assert.equal(await saveText(), 'BusID,Name,Grouping\n101,,G\n,Sample_Kept,G\n');
  // No member subtracts: only the kept row's own sign makes the file signed.
  buses.setBusMembership(new Map([['G', [101]]]), [
    { group: 'G', name: 'Sample, Kept', reason: 'r', direction: 'reversed' },
  ]);
  assert.equal(
    await saveText(),
    'BusID,Name,Grouping,Sign\n101,,G,added\n,"Sample, Kept",G,subtracted\n',
  );

  // The readout re-states a kept row against the BusList loaded now, so a
  // list that names it once is never told "no BusList resolves".
  const store = await import('../src/lookups/store.ts');
  const { parseLookupCsv } = await import('../src/lookups/parse.ts');
  function readout() {
    kinds.bus.editFromTab(undefined);
    const modal = document.body.children.at(-1);
    const text = modal.descendants().find((node) => node.className === 'modal-readout').textContent;
    modal
      .descendants()
      .find((node) => node.textContent === 'Cancel')
      .fire('click');
    return text;
  }
  buses.setBusMembership(new Map([['G', [101]]]), [
    { group: 'G', name: 'SAMPLE_KEPT', reason: 'r' },
  ]);
  assert.match(readout(), /1 row\(s\) name a bus no BUS_GENERAL resolves/);
  store.attachLookup(
    parseLookupCsv('BUS_GENERAL,\nBusID,Name\n101,SAMPLE_ONE\n102,SAMPLE_KEPT', 'BusList.csv').rows,
  );
  const now = readout();
  assert.match(now, /1 kept row\(s\) name one bus in the loaded BUS_GENERAL/);
  assert.doesNotMatch(now, /no BUS_GENERAL resolves/);
  store.clearLookups();
  buses.clearBusGroups();
  console.log('ok - the Bus editor Save CSV writes kept name rows, signed by a kept -1 alone');
  console.log('ok - the Bus editor readout counts kept rows the loaded BusList now resolves');
}

// Every editor's Save CSV guards the text cells it writes, once, and the file
// reads back to the names the editor held. The handler guards the cells it
// composes (the default pair, the group it hands a builder); Bus and Generator
// guard their own cells, so a kept name `=a,b` is guarded before it is quoted.
{
  FakeElement.prototype.focus ??= () => {};
  FakeElement.prototype.click ??= () => {};
  const { createGroupKinds } = await import('../src/app/group-kinds.ts');
  const buses = await import('../src/tables/bus/groups.ts');
  const generators = await import('../src/tables/generator/groups.ts');
  const interfaces = await import('../src/tables/interface/groups.ts');
  const groupings = await import('../src/tables/area/groupings.ts');
  const { showGroupEditor } = await import('../src/tables/area/ui/groups.ts');
  const kinds = createGroupKinds(
    {
      generatorRows: () => [],
      busRows: () => [],
      interfaceRows: () => [],
      lookupFor: () => undefined,
      bump: { generator() {}, bus() {}, interface() {} },
    },
    { say() {}, render() {}, recordEditor() {} },
  );
  const written = [];
  URL.createObjectURL = (blob) => (written.push(blob), 'blob:test');
  URL.revokeObjectURL = () => {};
  async function saveText(open) {
    const answer = open();
    const modal = document.body.children.at(-1);
    const button = modal.descendants().find((node) => node.textContent === 'Save CSV…');
    const timer = globalThis.setTimeout;
    globalThis.setTimeout = (fn, ms) => timer(fn, ms).unref();
    try {
      button.fire('click');
    } finally {
      globalThis.setTimeout = timer;
    }
    modal
      .descendants()
      .find((node) => node.textContent === 'Cancel')
      .fire('click');
    await answer;
    return written.pop().text();
  }

  // Area: default path, name and group guarded once.
  groupings.setGroupings("Name,Grouping\n-SAMPLE_A,=Peak\nSAMPLE_B,''=Q\n");
  const area = await saveText(() => showGroupEditor({ present: new Set() }));
  assert.equal(area, "Name,Grouping\n'-SAMPLE_A,'=Peak\nSAMPLE_B,'''=Q\n");
  // A file read back strips one guard; Apply (setGroupings) never does.
  groupings.setGroupings(groupings.unguardPairs(area));
  const named = () => groupings.groupingNames().filter((g) => g !== groupings.ALL_AREAS);
  assert.deepEqual(named().sort(), ["''=Q", '=Peak']);
  groupings.setGroupings("Name,Grouping\nSAMPLE_A,'=Peak\n");
  assert.deepEqual(named(), ["'=Peak"]);

  // Interface: default path.
  interfaces.setInterfaceMembership(
    new Map([['=Peak', [{ name: '-SAMPLE_P1', direction: 'forward' }]]]),
  );
  const iface = await saveText(() => {
    kinds.interface.editFromTab(undefined);
    return Promise.resolve();
  });
  assert.equal(iface, "Name,Grouping,Direction\n'-SAMPLE_P1,'=Peak,forward\n");
  const planned = interfaces.planInterfaceGroups(iface, interfaces.EDITOR_MAPPING);
  assert.deepEqual([...planned.members.keys()], ['=Peak']);
  assert.equal(planned.members.get('=Peak')[0].name, '-SAMPLE_P1');
  interfaces.clearInterfaceGroups();

  // Generator: the spec guards its names, the handler the group.
  generators.setGeneratorMembership(new Map([['=Peak', ['@SAMPLE_GEN_1']]]));
  const gen = await saveText(() => {
    kinds.generator.editFromTab(undefined);
    return Promise.resolve();
  });
  assert.equal(gen, "Name,Grouping\n'@SAMPLE_GEN_1,'=Peak\n");
  generators.clearGeneratorGroups();

  // Bus: a kept name `=a,b` is guarded, then quoted, once; the group once.
  buses.setBusMembership(new Map([['=Peak', [101]]]), [
    { group: '=Peak', name: '=a,b', reason: 'r' },
  ]);
  const bus = await saveText(() => {
    kinds.bus.editFromTab(undefined);
    return Promise.resolve();
  });
  assert.equal(bus, "BusID,Name,Grouping\n101,,'=Peak\n,\"'=a,b\",'=Peak\n");
  const read = buses.planBusGroups(bus, buses.EDITOR_MAPPING, undefined);
  assert.deepEqual([...read.members.keys()], ['=Peak']);
  buses.clearBusGroups();
  console.log('ok - every editor Save CSV guards each text cell once and reads back unchanged');
}

// The Area editor's Load CSV strips one guard before it hands the text on, so a
// Save CSV read straight back names the same groups; the Area drop passes its
// "from a file" flag, and the chart pane's download builds its header through
// `wideHeaderLine`, the one guarded header. Neither of those two can load under
// Node, so they are source pins.
{
  const { showGroupEditor } = await import('../src/tables/area/ui/groups.ts');
  const answer = showGroupEditor({ present: new Set() });
  const modal = document.body.children.at(-1);
  const input = modal.descendants().find((node) => node.type === 'file');
  input.files = [{ text: () => Promise.resolve("Name,Grouping\n'-SAMPLE_A,'=Peak\n") }];
  input.fire('change');
  const applied = await answer;
  assert.equal(applied.value, 'Name,Grouping\n-SAMPLE_A,=Peak\n');
  assert.ok(
    read('src/main.ts').includes('return applyGroupings(text, choice.direction, true);'),
    'an Area drop unguards: applyGroupings is called with fromFile',
  );
  const line = read('src/ui/panes/line.ts');
  const save = line.slice(line.indexOf('function saveHours'));
  assert.ok(
    save.slice(0, save.indexOf('\n}')).includes('const rows = [wideHeaderLine(names)];'),
    'the chart pane download writes its header with wideHeaderLine',
  );
  console.log('ok - Area Load CSV and drop unguard; the pane download header is guarded');
}

// Ctrl+C and the Save handler guard in one place each. `rowsOf` is the only
// reader of the raw `c${i}` values (the clipboard's); the header line copies
// one guarded label both as `titleClipboard` and in `escapedLabels`, and
// `clipboardCell` stays escape-only so html is not guarded twice.
{
  const table = read('src/ui/browse-table.ts');
  assert.ok(
    table.includes("row[`c${c}`] = typeof value === 'string' ? guardCell(value) : value;"),
    'rowsOf guards the raw clipboard value of a text cell',
  );
  assert.ok(table.includes('escapeHtml(guardedLabel(column))'));
  assert.equal(table.split('guardedLabel(column)').length - 1, 2, 'one label, two uses');
  assert.ok(!read('src/ui/cell-text.ts').includes('guardCell'), 'clipboardCell is escape-only');
  const editor = read('src/ui/membership-editor.ts');
  assert.ok(editor.includes('specCells(name, guardCell(group), marked, signed)'));
  assert.ok(editor.includes('[guardCell(name), guardCell(group)]'));
  console.log(
    'ok - Ctrl+C guards the raw cell in rowsOf and the Save handler guards its own cells',
  );
}

// A backdrop click on an editor asks before it drops a changed draft. The
// handler tests the change, goes through `confirmDiscard`, and never closes
// unconditionally; a mousedown that began inside the modal does not count.
{
  const handlerOf = (path) => {
    const match =
      /backdrop\.addEventListener\('mousedown', \(event\) => \{([\s\S]*?)\n\s*\}\);/.exec(
        read(path),
      );
    assert.ok(match, `${path} has a backdrop mousedown handler`);
    return match[1];
  };
  for (const [path, changed] of [
    ['src/calc/ui/editor.ts', 'draftChanged('],
    ['src/ui/membership-editor.ts', 'loads.changed()'],
  ]) {
    const body = handlerOf(path);
    assert.ok(body.includes('event.target !== backdrop'), `${path}: only a press on the backdrop`);
    assert.ok(body.includes(changed), `${path}: the handler checks for a change`);
    assert.ok(body.includes('confirmDiscard()'), `${path}: a changed draft asks first`);
    const guarded = body.replace(/if \(![^)]*\)+ close\([^)]*\);/, '');
    assert.ok(
      !/(^|[^.\w])close\(/.test(guarded.replace(/\.then\([^;]*;/, '')),
      `${path}: close is never called outside the unchanged branch or the confirm`,
    );
  }
  console.log('ok - a backdrop click on an editor asks before it discards a changed draft');
}
