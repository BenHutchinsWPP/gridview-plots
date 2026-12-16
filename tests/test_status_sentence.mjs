// tests/test_status_sentence.mjs — the status bar's sentence
// (src/ui/status-sentence.ts). Panes are screenshotted into decks with it, so
// it must state every active hour filter and nothing that is not one: an
// unfiltered hour, season or TOU says nothing, a filtered one says which.

import './test_loader.mjs';
import assert from 'node:assert/strict';

const { statusSentence, summarise } = await import('../src/ui/status-sentence.ts');
const { rangeLabel } = await import('../src/model/date-range.ts');

let checks = 0;
function check(what, fn) {
  fn();
  checks++;
  console.log(`ok - ${what}`);
}

const NO_FILTERS = Object.freeze({
  years: null,
  dates: null,
  hoursOfDay: null,
  daysOfWeek: null,
  seasons: null,
  tou: null,
});
const view = (filters, cases = ['c1']) => ({ filters: { ...NO_FILTERS, ...filters }, cases });
const n = (x) => x.toLocaleString();
const parts = (sentence) => sentence.split(' · ');

check('unfiltered: kept hours, all dates, all days, the case count, nothing else', () => {
  assert.equal(
    statusSentence(view({}), 8760, 8760),
    `${n(8760)} of ${n(8760)} h · all dates · all days · 1 case`,
  );
});

check('the case count is pluralised', () => {
  assert.equal(parts(statusSentence(view({}, []), 8760, 8760)).at(-1), '0 cases');
  assert.equal(parts(statusSentence(view({}, ['a', 'b']), 8760, 8760)).at(-1), '2 cases');
});

check('the kept hours and their real hours are the figures given, not recomputed', () => {
  assert.equal(parts(statusSentence(view({}), 1234, 8760))[0], `${n(1234)} of ${n(8760)} h`);
  // A leap-year Case has 8,784 real hours; the sentence never reads the slot.
  assert.equal(parts(statusSentence(view({}), 8784, 8784))[0], `${n(8784)} of ${n(8784)} h`);
});

check('a date set names its runs, at most four and then a count', () => {
  const two = [
    { start: 10, end: 12 },
    { start: 40, end: 40 },
  ];
  assert.equal(
    parts(statusSentence(view({ dates: two }), 96, 8760))[1],
    `${rangeLabel(two[0])}, ${rangeLabel(two[1])}`,
  );
  const six = Array.from({ length: 6 }, (_, i) => ({ start: i * 10, end: i * 10 + 2 }));
  const said = parts(statusSentence(view({ dates: six }), 96, 8760))[1];
  assert.ok(said.startsWith(six.slice(0, 4).map(rangeLabel).join(', ')), said);
  assert.ok(said.endsWith(' and 2 more runs'), said);
});

check('days of week collapse into runs', () => {
  assert.equal(
    parts(statusSentence(view({ daysOfWeek: new Set([0, 1, 2, 3, 4]) }), 100, 8760))[2],
    'Mon–Fri',
  );
  assert.equal(
    parts(statusSentence(view({ daysOfWeek: new Set([5, 6, 0]) }), 100, 8760))[2],
    'Mon, Sat–Sun',
  );
});

check('hours are hour-ending and follow the days', () => {
  const said = parts(statusSentence(view({ hoursOfDay: new Set([7, 8, 9, 10, 18]) }), 100, 8760));
  assert.equal(said[3], 'HE 7–10, 18');
  assert.equal(said.length, 5, said.join(' · '));
});

check('seasons and TOU are named only when filtered, in that order', () => {
  const said = parts(
    statusSentence(
      view({ seasons: new Set(['Summer', 'Winter']), tou: new Set(['OnPeak']) }, ['a', 'b']),
      100,
      8760,
    ),
  );
  assert.deepEqual(said.slice(3), ['Winter, Summer', 'OnPeak', '2 cases']);
});

check('a Years filter names its years as runs, after the hours and before the dates', () => {
  const said = (years, kept = 8784) =>
    parts(statusSentence(view({ years: new Set(years) }), kept, 26304));
  assert.deepEqual(said([2036]).slice(0, 3), [`${n(8784)} of ${n(26304)} h`, '2036', 'all dates']);
  assert.equal(said([2037, 2035, 2036])[1], '2035–2037');
  assert.equal(said([2038, 2035, 2036])[1], '2035–2036, 2038');
  // The whole stays the drawn Cases' every year, as it does under a dates
  // filter: the Years filter shrinks the count, never what it is out of.
  assert.equal(said([2035], 8760)[0], `${n(8760)} of ${n(26304)} h`);
  assert.equal(parts(statusSentence(view({}), 26304, 26304)).length, 4, 'unset, no years part');
});

check('a full selection reads as no constraint, an empty one as nothing', () => {
  assert.equal(summarise(new Set([1, 2, 3]), [1, 2, 3], String, 'all'), 'all');
  assert.equal(summarise(new Set(), [1, 2, 3], String, 'all'), 'nothing');
  assert.equal(summarise(null, [1, 2, 3], String, 'all'), 'all');
  assert.equal(summarise(new Set([1, 2, 3, 7]), [1, 2, 3, 4, 5, 6, 7], String, 'all'), '1–3, 7');
});

check('a Condition is named, one line, before the case count; none says nothing', () => {
  const condition = { id: 'calc-1', name: 'SAMPLE hot\r\n=HYPERLINK("x")', testedOn: '' };
  const said = parts(statusSentence(view({ condition }), 100, 8760));
  assert.deepEqual(said.slice(-2), ['Condition: SAMPLE hot =HYPERLINK("x")', '1 case']);
  assert.ok(!said.includes('Feb 29 not tested'));
  assert.equal(
    statusSentence(view({ condition: null }), 100, 8760),
    statusSentence(view({}), 100, 8760),
    'no Condition: the sentence it always was',
  );
  assert.ok(!statusSentence(view({}), 8760, 8760).includes('Condition'));
});

check('under a Condition Feb 29 is said when the whole leaves it out', () => {
  const condition = { id: 'calc-1', name: 'Hot', testedOn: '' };
  const said = parts(statusSentence(view({ condition }), 8760, 8760, true));
  assert.equal(said[0], `${n(8760)} of ${n(8760)} h`);
  assert.deepEqual(said.slice(-3), ['Condition: Hot', 'Feb 29 not tested', '1 case']);
});

console.log(`\n${checks} status sentence checks passed`);
