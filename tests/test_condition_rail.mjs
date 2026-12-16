// tests/test_condition_rail.mjs — the rail's Conditional section and the
// editor's condition mode.
//
//   * **The view** (`composeConditionView`): the true/false Calculations in
//     store order, the one on kept in the list when it stops being true/false
//     or is gone, the counts, the blank count, "Tested on ..." with the years
//     it keeps or lacks and Feb 29, a refusal in place of the counts, and the intro.
//   * **The rail draws the view as text**, as one choice (pressing the one
//     that is on turns it off), rebuilds its list only when the entries
//     change (so focus and scroll stay), and its clear, the folded title and
//     "Clear all filters" include the Condition.
//   * **The unit follows the formula** in any way the editor opens: fixed
//     `true/false` with SUM while the formula is true/false, the author's own
//     unit back when it stops being so, and no Custom reopening.
//   * **Save waits** for a true/false formula in condition mode, and a side
//     of `and` that is not true/false blocks it in any Calculation. The check
//     counts the hours true and prints `true` and `false`.
//
// Run:  node tests/test_condition_rail.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import './test_loader.mjs';
import { installFakeDom, FakeElement } from './test_fixtures_dom.mjs';

installFakeDom();
const { composeConditionView, conditionLine, joinYears, CONDITION_INTRO } =
  await import('../src/ui/condition-view.ts');
const { createFilterRail, NO_CONDITION_VIEW } = await import('../src/ui/filter-rail.ts');
const { createCalculationStore } = await import('../src/calc/model.ts');
const { parseFormula } = await import('../src/calc/expr.ts');
const { YEAR_SLOT_HOURS: H, FEB_29_HOUR, buildCalendar } = await import('../src/model/calendar.ts');
const {
  CONDITION_UNIT,
  addOperand,
  checkRow,
  checkView,
  draftChanged,
  draftOf,
  isTrueFalseDraft,
  newDraft,
  openingDraft,
  saveWaits,
  settleUnit,
  trueFalseIssues,
  workedAt,
} = await import('../src/calc/ui/editor-model.ts');
const { CONDITION_SUBTITLE } = await import('../src/calc/ui/editor.ts');

const focusLog = [];
FakeElement.prototype.focus = function () {
  focusLog.push(this.dataset.id);
};

const checks = [];
const ok = (name, fn) => checks.push([name, fn]);
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

// ------------------------------------------------------------------ fixtures

const series = (extra = {}) => ({
  caseId: 'case-1',
  caseName: 'SAMPLE_Base',
  kind: 'area',
  slotKey: 'area Load (MW)',
  variable: 'Load (MW)',
  unit: 'MW',
  entity: 'North',
  label: 'North',
  ...extra,
});
const def = (name, text, operands, extra = {}) => ({
  name,
  unit: 'MW',
  temporal: 'MEAN',
  operands,
  formula: parseFormula(text, 26).tree,
  ...extra,
});
const oneX = [{ series: series() }];

/** A store holding `Hot` (true/false), `Sum` (a number) and `Hot and Windy`. */
function storeOf() {
  const store = createCalculationStore();
  const hot = store.add(def('Hot', 'x1 > 50000', oneX, { unit: CONDITION_UNIT, temporal: 'SUM' }));
  const sum = store.add(def('Sum', 'x1 + 1', oneX));
  const windy = store.add(
    def('Windy', 'x1 > 5', [{ series: series({ variable: 'Wind (MW)', label: 'Wind' }) }], {
      unit: CONDITION_UNIT,
      temporal: 'SUM',
    }),
  );
  return { store, hot, sum, windy };
}

/** A result over `years` slots with `values` set at slot hours. */
function resultOf(years, set, key = 'k1') {
  const plane = new Float32Array(years * H);
  for (const [hour, v] of Object.entries(set)) plane[Number(hour)] = v;
  return {
    ok: true,
    key,
    plane,
    span: { firstYear: 2030, numYears: years },
    unit: CONDITION_UNIT,
    evaluation: { valued: 0, blanks: [] },
    operandSpans: [],
    warnings: [],
  };
}
const NaNS = (from, count) =>
  Object.fromEntries(Array.from({ length: count }, (_, i) => [from + i, NaN]));

const conditionOf = (calc, extra = {}) => ({
  id: calc.id,
  name: calc.name,
  testedOn: 'Base 2030',
  span: { firstYear: 2030, numYears: 1 },
  keep: new Uint8Array(H),
  key: 'k1',
  ...extra,
});

function viewOf(store, chosen, over = {}) {
  const calc = chosen === null ? undefined : store.get(chosen);
  return composeConditionView({
    store,
    engine: { result: () => over.result },
    conditionId: chosen,
    condition:
      chosen === null
        ? null
        : (over.condition ?? conditionOf(calc ?? { id: chosen, name: '(deleted)' })),
    caseLabel: (id) => (id === 'case-1' ? 'Base' : undefined),
    loadedYears: over.years ?? [2030],
    hasCases: over.hasCases ?? true,
  });
}

// --------------------------------------------------------------------- view

ok('the list is the true/false Calculations in store order; a number is left out', () => {
  const { store, hot, windy } = storeOf();
  const view = viewOf(store, null);
  assert.deepEqual(
    view.entries.map((entry) => [entry.id, entry.name, entry.on]),
    [
      [hot.id, 'Hot', false],
      [windy.id, 'Windy', false],
    ],
  );
  assert.equal(view.detail, null);
  assert.equal(view.intro, null, 'there is something to choose');
  assert.equal(view.canCreate, true);
});

ok('with none yet the view says what the filter does; no Case, no New', () => {
  const store = createCalculationStore();
  store.add(def('Sum', 'x1 + 1', oneX));
  const view = viewOf(store, null, { hasCases: false });
  assert.deepEqual(view.entries, []);
  assert.equal(view.intro, CONDITION_INTRO);
  assert.match(CONDITION_INTRO, /for example the hours a load is above a level/);
  assert.equal(view.canCreate, false);
});

ok('the one on says its formula, each x, hours true, blanks and what it was tested on', () => {
  const { store, hot } = storeOf();
  const feb29 = FEB_29_HOUR + 3;
  const result = resultOf(1, { 5: 1, 6: 1, 7: 1, [feb29]: 1, ...NaNS(100, 37) });
  const { detail, entries } = viewOf(store, hot.id, { result, years: [2030, 2035] });
  assert.deepEqual(
    entries.map((entry) => entry.on),
    [true, false],
  );
  assert.equal(detail.formula, 'x1 > 50000');
  assert.deepEqual(detail.xs, [{ x: 1, text: 'Base · North · Load (MW)' }]);
  assert.equal(detail.counts, 'True in 3 of 8,760 h', 'Feb 29 is counted nowhere');
  assert.equal(detail.blanks, '37 blank, left out');
  assert.equal(detail.testedOn, 'Tested on Base 2030; the same dates are kept in 2035');
  assert.equal(detail.leap, undefined, '2030 and 2035 are not leap years');
  assert.equal(detail.canEdit, true);
  assert.equal(detail.refusal, undefined);
});

ok('the CSV line is the formula and each x on one line; none, nothing', () => {
  const { store, hot } = storeOf();
  const { detail } = viewOf(store, hot.id, { result: resultOf(1, { 5: 1 }) });
  assert.equal(conditionLine(detail), 'x1 > 50000; x1 = Base · North · Load (MW)');
  assert.equal(conditionLine(null), '');
  const refused = conditionLine({
    formula: '',
    xs: [{ x: 1, text: 'a\r\n=b' }],
    refusal: 'no data',
    canEdit: false,
  });
  assert.equal(refused, '(formula cannot be read); x1 = a =b; refused: no data');
});

ok('no blanks says nothing of blanks; a leap year loaded says Feb 29 is not tested', () => {
  const { store, hot } = storeOf();
  const { detail } = viewOf(store, hot.id, { result: resultOf(1, { 5: 1 }), years: [2030, 2032] });
  assert.equal(detail.blanks, undefined);
  assert.equal(detail.leap, 'Feb 29 not tested');
  assert.equal(detail.testedOn, 'Tested on Base 2030; the same dates are kept in 2032');
});

ok('one year, one loaded: no "same dates" clause', () => {
  const { store, hot } = storeOf();
  const { detail } = viewOf(store, hot.id, { result: resultOf(1, {}), years: [2030] });
  assert.equal(detail.testedOn, 'Tested on Base 2030');
  assert.equal(detail.counts, 'True in 0 of 8,760 h');
});

ok('a multi-year Condition names the loaded years it does not cover', () => {
  const { store, hot } = storeOf();
  const condition = conditionOf(hot, {
    testedOn: 'Base 2030–2031',
    span: { firstYear: 2030, numYears: 2 },
  });
  const { detail } = viewOf(store, hot.id, {
    result: resultOf(2, { 5: 1 }),
    condition,
    years: [2030, 2031, 2033, 2036],
  });
  assert.equal(detail.testedOn, 'Tested on Base 2030–2031; does not cover 2033 and 2036');
  assert.equal(detail.counts, 'True in 1 of 17,520 h');
  const covered = viewOf(store, hot.id, {
    result: resultOf(2, {}),
    condition,
    years: [2030, 2031],
  }).detail;
  assert.equal(covered.testedOn, 'Tested on Base 2030–2031');
});

ok('refused: the reason in place of the counts', () => {
  const { store, hot } = storeOf();
  const condition = conditionOf(hot, { refusal: 'Hot is true in no hour of Base, 2030.' });
  const { detail } = viewOf(store, hot.id, { result: resultOf(1, {}), condition });
  assert.equal(detail.refusal, 'Hot is true in no hour of Base, 2030.');
  assert.equal(detail.counts, undefined);
  assert.equal(detail.blanks, undefined);
  assert.equal(detail.testedOn, undefined);
  assert.equal(detail.formula, 'x1 > 50000', 'the formula is still shown');
  const refusedResult = viewOf(store, hot.id, {
    result: { ok: false, key: 'r', refusal: 'x1 is no longer loaded.', brokenHere: [1] },
  }).detail;
  assert.equal(refusedResult.refusal, 'x1 is no longer loaded.');
});

ok('a chosen one that is no longer true/false, or is gone, stays listed', () => {
  const { store, sum } = storeOf();
  const stale = viewOf(store, sum.id, {
    condition: conditionOf(sum, { refusal: 'Sum is not true/false.' }),
  });
  assert.ok(stale.entries.some((entry) => entry.id === sum.id && entry.on));
  assert.equal(stale.detail.refusal, 'Sum is not true/false.');
  const gone = viewOf(store, 'calc-99', {
    condition: conditionOf({ id: 'calc-99', name: '(deleted)' }, { refusal: 'it is gone.' }),
  });
  assert.deepEqual(gone.entries.at(-1), { id: 'calc-99', name: '(deleted)', on: true });
  assert.equal(gone.detail.canEdit, false, 'nothing to edit');
});

ok('a series of a Case no longer loaded is named by the name it saved; markup is data', () => {
  const store = createCalculationStore();
  const evil = '<img src=x onerror=alert(1)>';
  const calc = store.add(
    def(evil, 'x1 > 1', [
      { series: series({ caseId: 'case-9', caseName: 'SAMPLE_Old', label: evil }) },
    ]),
  );
  const { detail, entries } = viewOf(store, calc.id, { result: resultOf(1, {}) });
  assert.equal(entries[0].name, evil, 'passed on untouched, for textContent');
  assert.equal(detail.xs[0].text, `SAMPLE_Old · ${evil} · Load (MW)`);
});

ok('years join as words', () => {
  assert.equal(joinYears([2033]), '2033');
  assert.equal(joinYears([2033, 2035]), '2033 and 2035');
  assert.equal(joinYears([2033, 2035, 2036]), '2033, 2035 and 2036');
});

// ---------------------------------------------------------------------- rail

/** A rail over a root that resolves every hook to its own element. */
function railOf(patches = [], acts = []) {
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
  clear.dataset.filter = 'conditionId';
  root.querySelector('[data-el="filters-section"]').appendChild(clear);
  const rail = createFilterRail(root, (patch) => patches.push(patch), {
    onNew: () => acts.push('new'),
    onEdit: (id) => acts.push(`edit ${id}`),
  });
  return { rail, hooks, clear, patches, acts };
}
const NO_FILTERS = {
  years: null,
  dates: null,
  hoursOfDay: null,
  daysOfWeek: null,
  seasons: null,
  tou: null,
};
const entries = (...names) => names.map((name, i) => ({ id: `calc-${i + 1}`, name, on: false }));
const texts = (node) => node.children.map((child) => child.textContent);
const radios = (hooks) =>
  hooks
    .get('cond-list')
    .descendants()
    .filter((n) => n.className === 'cond-radio');

ok('the list is one choice by name; pressing the one that is on turns it off', () => {
  const patches = [];
  const harness = railOf(patches);
  const view = {
    ...NO_CONDITION_VIEW,
    entries: entries('Hot', 'Windy', 'X'.repeat(300)),
    canCreate: true,
  };
  harness.rail.render({ filters: NO_FILTERS, conditionId: null }, [], [], view);
  const boxes = radios(harness.hooks);
  assert.equal(boxes.length, 3);
  assert.ok(boxes.every((box) => box.type === 'radio' && box.name === 'cond-choice'));
  assert.deepEqual(
    harness.hooks.get('cond-list').children.map((row) => row.children[1].textContent),
    ['Hot', 'Windy', 'X'.repeat(300)],
    'by name, in the order given',
  );
  assert.equal(harness.hooks.get('cond-list').hidden, false);

  boxes[1].fire('click');
  assert.deepEqual(patches.pop(), { conditionId: 'calc-2' });
  const on = { ...view, entries: view.entries.map((e) => ({ ...e, on: e.id === 'calc-2' })) };
  harness.rail.render({ filters: NO_FILTERS, conditionId: 'calc-2' }, [], [], on);
  assert.deepEqual(
    radios(harness.hooks).map((box) => box.checked),
    [false, true, false],
  );
  radios(harness.hooks)[1].fire('click');
  assert.deepEqual(patches.pop(), { conditionId: null }, 'the one on, pressed, is off');
  radios(harness.hooks)[0].fire('click');
  assert.deepEqual(patches.pop(), { conditionId: 'calc-1' }, 'another replaces it');
  // Space: a checked radio gets no click from the browser, any other does.
  let stopped = 0;
  const space = { key: ' ', preventDefault: () => stopped++ };
  radios(harness.hooks)[1].fire('keyup', space);
  assert.deepEqual([patches.pop(), stopped], [{ conditionId: null }, 1]);
  radios(harness.hooks)[0].fire('keyup', space);
  assert.deepEqual([patches.pop(), stopped], [undefined, 1], "left to the browser's own click");
});

ok('the list is rebuilt only when its entries change, so focus and scroll are kept', () => {
  const { rail, hooks } = railOf();
  const list = (names, on) => ({
    ...NO_CONDITION_VIEW,
    entries: entries(...names).map((e) => ({ ...e, on: e.id === on })),
  });
  rail.render({ filters: NO_FILTERS, conditionId: null }, [], [], list(['A', 'B', 'C'], null));
  const first = radios(hooks);
  hooks.get('cond-list').scrollTop = 40;
  rail.render(
    { filters: NO_FILTERS, conditionId: 'calc-2' },
    [],
    [],
    list(['A', 'B', 'C'], 'calc-2'),
  );
  assert.deepEqual(
    radios(hooks),
    first,
    'turning one on repaints the checks in place: the same elements',
  );
  assert.equal(hooks.get('cond-list').scrollTop, 40);
  assert.equal(radios(hooks)[1].checked, true);
});

ok('focus returns to the choice that held it after a rebuild', () => {
  const { rail, hooks } = railOf();
  const view = (names) => ({ ...NO_CONDITION_VIEW, entries: entries(...names) });
  rail.render({ filters: NO_FILTERS, conditionId: null }, [], [], view(['A', 'B']));
  document.activeElement = radios(hooks)[1];
  focusLog.length = 0;
  rail.render({ filters: NO_FILTERS, conditionId: null }, [], [], view(['A', 'B', 'C']));
  assert.deepEqual(focusLog, ['calc-2']);
  rail.render({ filters: NO_FILTERS, conditionId: null }, [], [], view(['A', 'Renamed', 'C']));
  assert.equal(
    hooks.get('cond-list').children[1].children[1].textContent,
    'Renamed',
    'a rename is shown',
  );
  document.activeElement = radios(hooks)[1];
  focusLog.length = 0;
  rail.render({ filters: NO_FILTERS, conditionId: null }, [], [], view(['A', 'Renamed', 'C']));
  assert.deepEqual(focusLog, [], 'nothing moved: focus is not touched');
  delete document.activeElement;
  rail.render({ filters: NO_FILTERS, conditionId: null }, [], [], view(['A', 'B']));
  assert.deepEqual(focusLog, [], 'focus elsewhere is left there');
});

ok('the one on draws its facts as text, and Edit… opens it', () => {
  const { store, hot } = storeOf();
  const acts = [];
  const { rail, hooks } = railOf([], acts);
  const result = resultOf(1, { 5: 1, ...NaNS(100, 2) });
  const view = viewOf(store, hot.id, { result, years: [2030, 2035] });
  rail.render({ filters: NO_FILTERS, conditionId: hot.id }, [], [], view);
  const detail = hooks.get('cond-detail');
  assert.equal(detail.hidden, false);
  assert.deepEqual(texts(detail).slice(0, 6), [
    'x1 > 50000',
    'x1 = Base · North · Load (MW)',
    'True in 1 of 8,760 h',
    '2 blank, left out',
    'Tested on Base 2030; the same dates are kept in 2035',
    'Edit…',
  ]);
  const edit = detail.children.at(-1);
  assert.equal(edit.tagName, 'BUTTON');
  edit.fire('click');
  assert.deepEqual(acts, [`edit ${hot.id}`]);
  // The same view again does not rebuild what is shown.
  const kids = [...detail.children];
  rail.render({ filters: NO_FILTERS, conditionId: hot.id }, [], [], view);
  assert.deepEqual(detail.children, kids);
  // An edit repaints the facts around the same button, for the editor to
  // give focus back to.
  store.replace(hot.id, def('Hot', 'x1 > 7', oneX, { unit: CONDITION_UNIT, temporal: 'SUM' }));
  rail.render(
    { filters: NO_FILTERS, conditionId: hot.id },
    [],
    [],
    viewOf(store, hot.id, { result, years: [2030, 2035] }),
  );
  assert.equal(detail.children[0].textContent, 'x1 > 7');
  assert.equal(detail.children.at(-1), edit);
});

ok('refused: the reason where the counts were; nothing on: no detail', () => {
  const { store, hot } = storeOf();
  const { rail, hooks } = railOf();
  const view = viewOf(store, hot.id, {
    result: resultOf(1, {}),
    condition: conditionOf(hot, { refusal: 'Hot is true in no hour of Base, 2030.' }),
  });
  rail.render({ filters: NO_FILTERS, conditionId: hot.id }, [], [], view);
  const detail = hooks.get('cond-detail');
  const refusal = detail.children.find((child) => child.className === 'cond-refusal');
  assert.equal(refusal.textContent, 'Hot is true in no hour of Base, 2030.');
  assert.ok(!texts(detail).some((text) => text.startsWith('True in')));
  rail.render({ filters: NO_FILTERS, conditionId: null }, [], [], viewOf(store, null));
  assert.equal(detail.hidden, true);
  assert.equal(detail.children.length, 0);
});

ok('names, formulas and reasons reach the page as text only', () => {
  const evil = '<b onmouseover=alert(1)>x</b>';
  const { rail, hooks } = railOf();
  const view = {
    entries: [{ id: 'c', name: evil, on: true }],
    detail: { formula: evil, xs: [{ x: 1, text: evil }], refusal: evil, canEdit: false },
    intro: null,
    canCreate: true,
  };
  rail.render({ filters: NO_FILTERS, conditionId: 'c' }, [], [], view);
  const all = [...hooks.get('cond-list').descendants(), ...hooks.get('cond-detail').descendants()];
  assert.ok(all.some((node) => node.textContent === evil));
  assert.ok(
    all.every((node) => node.innerHTML === ''),
    'no node was given markup',
  );
  for (const file of ['src/ui/filter-rail.ts', 'src/ui/condition-view.ts']) {
    assert.ok(!/innerHTML|insertAdjacentHTML/.test(read(file)), `${file} writes no markup`);
  }
});

ok('New condition… shows with a Case loaded only, and the intro shows when none exist', () => {
  const acts = [];
  const { rail, hooks } = railOf([], acts);
  const empty = { ...NO_CONDITION_VIEW, intro: CONDITION_INTRO, canCreate: false };
  rail.render({ filters: NO_FILTERS, conditionId: null }, [], [], empty);
  assert.equal(hooks.get('cond-new').hidden, true, 'no Case: no button');
  assert.equal(hooks.get('cond-intro').hidden, false);
  assert.equal(hooks.get('cond-intro').textContent, CONDITION_INTRO);
  assert.equal(hooks.get('cond-list').hidden, true);
  rail.render({ filters: NO_FILTERS, conditionId: null }, [], [], { ...empty, canCreate: true });
  assert.equal(hooks.get('cond-new').hidden, false);
  hooks.get('cond-new').fire('click');
  assert.deepEqual(acts, ['new']);
  rail.render({ filters: NO_FILTERS, conditionId: null }, [], [], {
    ...empty,
    intro: null,
    entries: entries('Hot'),
    canCreate: true,
  });
  assert.equal(hooks.get('cond-intro').hidden, true);
});

ok('clear is disabled until one is on, then clears it; the title and Clear all include it', () => {
  const patches = [];
  const { rail, hooks, clear } = railOf(patches);
  rail.render({ filters: NO_FILTERS, conditionId: null }, [], [], NO_CONDITION_VIEW);
  assert.equal(clear.disabled, true);
  assert.equal(hooks.get('filters-on').textContent, '');
  const on = { ...NO_CONDITION_VIEW, entries: [{ id: 'calc-1', name: 'Hot', on: true }] };
  rail.render(
    {
      filters: { ...NO_FILTERS, seasons: new Set(['Winter']), tou: new Set(['On']) },
      conditionId: 'calc-1',
    },
    [],
    [],
    on,
  );
  assert.equal(clear.disabled, false);
  assert.equal(
    hooks.get('filters-on').textContent,
    '· Season, Conditional, TOU',
    'in rail order, after Season',
  );
  let folded = true;
  hooks
    .get('filters-section')
    .fire('click', { target: clear, preventDefault: () => (folded = false) });
  assert.deepEqual(patches.pop(), { conditionId: null });
  assert.equal(folded, false, 'clearing does not fold the section');
  rail.reset();
  assert.equal(patches.pop().conditionId, null, 'Clear all filters and the r key include it');
});

ok('the template lays the section after Season, with its own clear and hooks', () => {
  const html = read('index.html');
  const template = html.slice(html.indexOf('<template id="section-template">'));
  const at = template.indexOf('data-el="cond-group"');
  assert.ok(at > template.indexOf('data-el="season-chips"'), 'after Season');
  assert.ok(at < template.indexOf('data-el="tou-chips"'), 'before TOU');
  assert.match(
    template,
    /<summary class="filter-label">Conditional<button type="button" class="filter-clear" data-filter="conditionId"/,
  );
  for (const hook of ['cond-intro', 'cond-list', 'cond-detail', 'cond-new']) {
    assert.ok(template.includes(`data-el="${hook}"`), hook);
  }
  assert.ok(template.includes('role="radiogroup"'), 'a radio group, reachable by keyboard');
  const css = read('src/styles.css');
  assert.match(css, /\.cond-list \{[^}]*max-height[^}]*overflow-y: auto/, 'many entries scroll');
  assert.match(css, /\.cond-name \{[^}]*overflow-wrap: anywhere/, 'a long name wraps');
});

// -------------------------------------------------------------------- editor

const UNITS = [
  { unit: 'MW', label: 'MW', temporal: 'MEAN' },
  { unit: 'MWh', label: 'MWh', temporal: 'SUM' },
];
const spanOf = () => ({ firstYear: 2030, numYears: 1 });

ok('the unit rule: fixed while true/false, the earlier choice back when it stops', () => {
  const store = createCalculationStore();
  let draft = addOperand(newDraft(), { series: series() }, UNITS);
  draft = { ...draft, unit: 'MW', temporal: 'MEAN', formula: 'x1 + 1' };
  let step = settleUnit(draft, isTrueFalseDraft(draft, store), null);
  assert.equal(step.draft.unit, 'MW', 'a number keeps its unit');
  draft = { ...step.draft, formula: 'x1 > 5' };
  assert.equal(isTrueFalseDraft(draft, store), true);
  step = settleUnit(draft, true, step.remembered);
  assert.deepEqual(
    [step.draft.unit, step.draft.temporal, step.draft.custom],
    [CONDITION_UNIT, 'SUM', false],
  );
  assert.deepEqual(step.remembered, { unit: 'MW', custom: false, temporal: 'MEAN' });
  assert.equal(settleUnit(step.draft, true, step.remembered).draft, step.draft, 'idempotent');
  const back = settleUnit({ ...step.draft, formula: 'x1 + 1' }, false, step.remembered);
  assert.deepEqual([back.draft.unit, back.draft.temporal], ['MW', 'MEAN']);
  assert.equal(back.remembered, null);
  // No earlier choice: the unit must be picked.
  const fresh = settleUnit({ ...step.draft }, false, null);
  assert.deepEqual([fresh.draft.unit, fresh.draft.temporal], [null, null]);
});

ok('a formula that is true/false only by its shape is checked through the store', () => {
  const store = createCalculationStore();
  const base = addOperand(newDraft(), { series: series() }, UNITS);
  assert.equal(isTrueFalseDraft({ ...base, formula: 'x1 > 5 and x1 < 9' }, store), true);
  assert.equal(isTrueFalseDraft({ ...base, formula: 'x1' }, store), false, 'MW is not true/false');
  assert.equal(isTrueFalseDraft({ ...base, formula: 'x1 >' }, store), false, 'unreadable');
  assert.equal(isTrueFalseDraft({ ...base, formula: 'x1 > x2' }, store), false, 'x2 not picked');
  assert.equal(isTrueFalseDraft({ ...newDraft(), formula: 'x1 > 5' }, store), false, 'no operand');
});

ok('opening a saved true/false Calculation: unit corrected, no change, no Custom', () => {
  const { store, hot } = storeOf();
  // Saved with MW although the formula is true/false.
  const wrong = store.add(def('Wrong unit', 'x1 > 1', oneX, { unit: 'MW', temporal: 'MEAN' }));
  const open = openingDraft(wrong, UNITS, store);
  assert.deepEqual(
    [open.draft.unit, open.draft.temporal, open.draft.custom],
    [CONDITION_UNIT, 'SUM', false],
  );
  assert.deepEqual(open.remembered, { unit: 'MW', custom: false, temporal: 'MEAN' });
  assert.equal(draftChanged(open.draft, { ...open.draft, selected: 1 }), false, 'not an edit');
  // A saved `true/false` is not a Custom unit.
  assert.equal(draftOf(hot, UNITS).custom, false);
  const again = openingDraft(hot, UNITS, store);
  assert.equal(again.draft.custom, false);
  assert.equal(draftChanged(again.draft, draftOf(hot, UNITS)), false);
  // A number Calculation opens as it is saved.
  const plain = openingDraft(
    store.list().find((c) => c.name === 'Sum'),
    UNITS,
    store,
  );
  assert.equal(plain.draft.unit, 'MW');
  // A blank draft is untouched.
  assert.equal(openingDraft(undefined, UNITS, store).draft.unit, null);
  // A true/false unit on a formula that is not: it must be picked.
  const stale = store.add(def('Stale', 'x1 + 1', oneX, { unit: CONDITION_UNIT, temporal: 'SUM' }));
  const reopened = openingDraft(stale, UNITS, store);
  assert.equal(reopened.draft.unit, null);
});

ok('Save waits, with a reason, until a condition is true/false', () => {
  const store = createCalculationStore();
  const base = {
    ...addOperand(newDraft(), { series: series() }, UNITS),
    name: 'Cond',
  };
  const waitsOf = (draft, condition) =>
    saveWaits(draft, parseFormula(draft.formula, draft.operands.length), store, spanOf, condition);
  const number = { ...base, formula: 'x1 + 1', unit: 'MW', temporal: 'MEAN' };
  assert.deepEqual(waitsOf(number, false), [], 'a Calculation may be a number');
  const waits = waitsOf(number, true);
  assert.equal(waits.length, 1);
  assert.match(waits[0], /^the formula must be true or false: .*not true\/false/);
  const tf = { ...base, formula: 'x1 > 5', unit: CONDITION_UNIT, temporal: 'SUM' };
  assert.deepEqual(waitsOf(tf, true), []);
  const none = { ...base, formula: '' };
  assert.ok(!waitsOf(none, true).some((line) => line.includes('must be true or false')));
});

ok('a side of and, or, not that is not true/false blocks Save in any Calculation', () => {
  const store = createCalculationStore();
  const base = {
    ...addOperand(newDraft(), { series: series() }, UNITS),
    name: 'N',
    unit: 'MW',
    temporal: 'MEAN',
  };
  const draft = { ...base, formula: 'x1 and x1 > 3' };
  const parsed = parseFormula(draft.formula, 1);
  assert.equal(parsed.problems.length, 0, 'it reads: the problem is not the parser');
  assert.deepEqual(trueFalseIssues(draft, parsed, store), [
    'x1 is in MW, not true/false; compare it, as in x1 > 0.',
  ]);
  assert.deepEqual(saveWaits(draft, parsed, store, spanOf, false), ['the formula has 1 problem.']);
  const fixed = { ...base, formula: 'x1 > 1 and x1 > 3' };
  const parsedOk = parseFormula(fixed.formula, 1);
  assert.deepEqual(trueFalseIssues(fixed, parsedOk, store), []);
  assert.ok(
    read('src/calc/ui/editor.ts').includes(
      "...issues.map((issue) => el('div', 'calc-problem', issue))",
    ),
    'the editor shows it among the formula problems',
  );
});

ok('the check counts the hours true, and prints true and false', () => {
  const draft = {
    ...addOperand(newDraft(), { series: series() }, UNITS),
    formula: 'x1 > 5',
    unit: CONDITION_UNIT,
    temporal: 'SUM',
  };
  const parsed = parseFormula(draft.formula, 1);
  const plane = new Float32Array(H);
  plane.fill(0);
  plane[3] = 1;
  plane[4] = 1;
  const operand = new Float32Array(H);
  operand[3] = 7;
  const done = {
    ok: true,
    key: 'k',
    plane,
    span: { firstYear: 2030, numYears: 1 },
    unit: CONDITION_UNIT,
    evaluation: { valued: H - 24, blanks: [] },
    operandSpans: [{ firstYear: 2030, numYears: 1 }],
    warnings: [],
  };
  const result = { result: done, operands: [{ values: operand, unit: 'MW' }] };
  const NONE = { tou: null };
  const view = checkView(draft, parsed, result, NONE, undefined, spanOf, true);
  assert.equal(view.state, 'works');
  assert.equal(view.hours, 'true in 2 of 8,760 hours');
  const plain = checkView(draft, parsed, result, NONE, undefined, spanOf, false);
  assert.match(plain.hours, /have a value$/, 'a number says how many have a value');
  const calendar = buildCalendar(2030, 1);
  const hour = checkRow(result, calendar, 3, true);
  assert.equal(hour.result, 'true');
  assert.equal(checkRow(result, calendar, 5, true).result, 'false');
  assert.equal(
    checkRow(result, calendar, 3, false).result,
    '1',
    'only a true/false result prints words',
  );
  const worked = workedAt(draft, result, 3);
  assert.equal(worked.tokens.at(-1).text, ' = true');
  assert.equal(workedAt(draft, result, 5).tokens.at(-1).text, ' = false');
  // An x that is itself true/false prints as words.
  const asWords = checkRow(
    { result: done, operands: [{ values: operand, unit: CONDITION_UNIT }] },
    calendar,
    3,
    true,
  );
  assert.deepEqual(asWords.values, ['true']);
});

ok('the editor lays the condition mode out', () => {
  assert.match(CONDITION_SUBTITLE, /must be true or false in each hour/);
  assert.match(CONDITION_SUBTITLE, /x1 > 50000 and x2 > 200/, 'one example with and');
  const editor = read('src/calc/ui/editor.ts');
  assert.ok(editor.includes("'Edit condition'") && editor.includes("'New condition'"));
  assert.ok(
    editor.includes('settleUnit(draft, trueFalse, remembered)'),
    'the rule runs at every repaint',
  );
  assert.ok(editor.includes('unitSelect.hidden = fixed'), 'fixed unit is not a choice');
  const main = read('src/main.ts');
  assert.match(
    main,
    /request\.condition === true && request\.id === undefined\) \{\s*setFilters\(\{ conditionId: calc\.id \}\)/,
    'saving a new condition turns it on',
  );
  assert.match(main, /onNew: \(\) => openEditorFor\(\{ condition: true \}\)/);
  assert.match(main, /onEdit: \(id\) => openEditorFor\(\{ id, condition: true \}\)/);
});

for (const [name, fn] of checks) {
  await fn();
  console.log(`ok - ${name}`);
}
console.log(`${checks.length} checks passed`);
