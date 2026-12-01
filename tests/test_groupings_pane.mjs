// tests/test_groupings_pane.mjs
//
// The mapping pane's subtitle, as the pane shows it: `showGroupingsMapping`
// is opened against the fake DOM (tests/test_fixtures_dom.mjs) and the
// modal's first `.modal-subtitle` is read.
//
// The subtitle is the pane's one sentence on why it asks, and it has been
// wrong in both directions: it named three of the four entities, and it said
// the file's shape can never tell them apart when a header only one group
// editor writes does exactly that (`writtenBy` in detect.ts). What is pinned
// is the substance, not the wording: all four entities named, the ambiguous
// case named, and no claim that the header never says.
//
// Run: node tests/test_groupings_pane.mjs

import './test_loader.mjs';
import assert from 'node:assert/strict';
import { installFakeDom } from './test_fixtures_dom.mjs';

installFakeDom();
const { showGroupingsMapping } = await import('../src/ui/groupings-mapping.ts');

// Opened on the ambiguous header and on a bus/unit pair: the subtitle is the
// pane's, not the file's, so it is the same sentence either way.
const subtitles = [];
for (const header of [
  ['Name', 'Grouping'],
  ['Bus Number', 'Unit ID', 'Grouping'],
]) {
  void showGroupingsMapping({ fileName: 'SAMPLE.csv', header, hasGeneratorList: false });
  const modal = document.body.children.at(-1);
  subtitles.push(modal.querySelector('.modal-subtitle')?.textContent ?? '');
}
const [subtitle] = subtitles;

let failed = 0;
/** Async checks run after the sync ones, in order, so each opens its pane
 * and takes the modal appended last. */
const pending = [];
function ok(name, fn) {
  if (fn.constructor.name === 'AsyncFunction') {
    pending.push([name, fn]);
    return;
  }
  try {
    fn();
    console.log(`  ok  ${name}`);
  } catch (err) {
    failed++;
    console.log(`  FAIL ${name}\n       ${err.message}`);
  }
}

ok('the pane shows a subtitle', () => {
  assert.ok(subtitle.length > 0, 'the modal has no .modal-subtitle text');
  assert.equal(subtitles[1], subtitle, 'and the same one whichever header opened it');
});

ok('the subtitle names all four entities the pane answers for', () => {
  for (const entity of ['area', 'generator', 'bus', 'interface']) {
    assert.match(subtitle, new RegExp(`\\b${entity}`, 'i'), `subtitle omits ${entity}`);
  }
});

ok('the subtitle names the header that stays ambiguous', () => {
  assert.match(subtitle, /Name,Grouping/);
});

ok('the subtitle does not claim the header can never tell the kinds apart', () => {
  assert.doesNotMatch(subtitle, /cannot tell|can't tell|can never tell|indistinguishable/i);
});

ok('the subtitle makes no status claim', () => {
  assert.doesNotMatch(subtitle, /#\d|\bsince\b|\bnow\b|\byet\b|\btoday\b|\bso far\b/i); // rot-guard:allow
});

// ---------------------------------------------------- the direction row
//
// Every entity's file may carry a column saying added or subtracted, so the
// pane asks for one whatever the entity, and hands the answer on: in the
// mapping for generator and bus, in the choice itself for area.

function open(input) {
  const answer = showGroupingsMapping({ fileName: 'SAMPLE.csv', hasGeneratorList: true, ...input });
  const modal = document.body.children.at(-1);
  const radio = (value) =>
    modal.descendants().find((node) => node.tagName === 'INPUT' && node.value === value);
  /** The pane that holds the direction radios and the direction select. */
  const directionPane = (() => {
    let at = radio('column');
    while (at && !(at.className ?? '').split(/\s+/).includes('mapping-column'))
      at = at.parentElement;
    return at;
  })();
  return {
    answer,
    modal,
    directionPane,
    pick: (value) => {
      const box = radio(value);
      box.parentElement.parentElement.fire('change', { target: box });
    },
    load: () => modal.querySelector('.btn-primary').fire('click'),
  };
}

const named = ['Name', 'Grouping', 'Sign'];
for (const entity of ['generator', 'bus']) {
  const header = entity === 'bus' ? ['BusID', 'Grouping', 'Sign'] : named;
  for (const [label, reply] of [
    ['the chosen column', undefined],
    ['no column', 'none'],
  ]) {
    ok(`the ${entity} pane offers a direction column and hands ${label} on`, async () => {
      const pane = open({ header, entity });
      assert.equal(pane.directionPane.hidden, false, `no direction row for ${entity}`);
      if (reply !== undefined) pane.pick(reply);
      pane.load();
      const choice = await pane.answer;
      assert.equal(choice.entity, entity);
      assert.equal(choice.mapping.directionColumn, reply === undefined ? 'Sign' : undefined);
    });
  }
}

ok('a bus file with a Name column defaults to the id key plus its Sign column', async () => {
  const pane = open({ header: ['BusID', 'Name', 'Grouping', 'Sign'], entity: 'bus' });
  pane.load();
  const choice = await pane.answer;
  assert.deepEqual(choice.mapping.key, { by: 'id', idColumn: 'BusID' });
  assert.equal(choice.mapping.directionColumn, 'Sign');
});

ok('the area pane offers a direction column past the first two and hands it on', async () => {
  const pane = open({ header: named, writtenBy: ['area'] });
  assert.equal(pane.directionPane.hidden, false, 'no direction row for area');
  pane.load();
  assert.deepEqual(await pane.answer, { entity: 'area', direction: 'Sign' });
});

ok('an area file whose user chose no column answers null, not undefined', async () => {
  const pane = open({ header: named, writtenBy: ['area'] });
  pane.pick('none');
  pane.load();
  assert.deepEqual(await pane.answer, { entity: 'area', direction: null });
});

ok('an area file with only Name and Grouping offers no direction row', async () => {
  const pane = open({ header: ['Name', 'Grouping'], writtenBy: ['area'] });
  assert.equal(pane.directionPane.hidden, true);
  pane.load();
  assert.deepEqual(await pane.answer, { entity: 'area', direction: null });
});

ok('a Direction column in an unrelated file is named in the row, never silently read', async () => {
  const pane = open({ header: ['Name', 'Grouping', 'Direction'], entity: 'generator' });
  const text = pane.directionPane
    .descendants()
    .map((node) => node.textContent)
    .join(' ');
  assert.match(text, /“Direction” column/);
  assert.match(text, /No direction column/);
  pane.pick('none');
  pane.load();
  await pane.answer;
});

ok('switching to Area restarts the direction choice on a column Area can read', async () => {
  // `Sign` sits first, where Area's name cell is: only a generator or bus
  // file could read it, so Area must not start on "a column says".
  const pane = open({ header: ['Sign', 'Grouping', 'Name'], writtenBy: ['generator'] });
  pane.pick('area');
  pane.load();
  assert.deepEqual(await pane.answer, { entity: 'area', direction: null });
});

for (const [name, fn] of pending) {
  try {
    await fn();
    console.log(`  ok  ${name}`);
  } catch (err) {
    failed++;
    console.log(`  FAIL ${name}\n       ${err.message}`);
  }
}

if (failed > 0) {
  console.log(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log('\nAll groupings pane checks passed.');
