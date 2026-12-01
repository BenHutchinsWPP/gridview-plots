// tests/test_browse_cells.mjs
//
// A browse cell shows its string as text. Tabulator writes a formatter's
// string result as HTML, so `cellText` returns an element whose text is the
// string and which holds no markup.

import './test_loader.mjs';
import assert from 'node:assert/strict';
import { installFakeDom } from './test_fixtures_dom.mjs';

installFakeDom();
const { cellText, escapeHtml, unescapeHtml, clipboardCell, plainClipboard } =
  await import('../src/ui/cell-text.ts');

const hostile = '<img src=x onerror=alert(1)>';
const node = cellText(hostile);
assert.equal(node.textContent, hostile, 'the name reads as typed');
assert.equal(node.children.length, 0, 'and holds no element');

assert.equal(cellText(undefined).textContent, '');
assert.equal(cellText(null).textContent, '');
assert.equal(cellText(0).textContent, '0');
console.log('ok - a browse cell is a text node');

// The copy path: Tabulator writes these strings with innerHTML.
const escaped = escapeHtml(hostile);
assert.ok(!/[<>"]/.test(escaped), 'no markup character survives');
assert.equal(escaped, '&lt;img src=x onerror=alert(1)&gt;');
assert.equal(escapeHtml('a&lt;b "q"'), 'a&amp;lt;b &quot;q&quot;', 'an ampersand is escaped first');
assert.equal(unescapeHtml(escapeHtml(hostile + '&amp;"')), hostile + '&amp;"', 'and round-trips');
assert.equal(clipboardCell(hostile), escaped);
assert.equal(clipboardCell(1234.5), '1234.5');
for (const blank of [NaN, Infinity, null, undefined]) assert.equal(clipboardCell(blank), '');
const labels = new Set([escapeHtml('<b>Max</b>'), 'Name']);
assert.equal(
  plainClipboard([escapeHtml('<b>Max</b>') + '\tName', 'NaN\t<i>x</i>'].join('\n'), labels),
  '<b>Max</b>\tName\nNaN\t<i>x</i>',
  'a range copy: header decoded, body untouched, NaN kept',
);
assert.equal(
  plainClipboard('&lt;typed&gt; by the user\nrow', labels),
  '&lt;typed&gt; by the user\nrow',
  'a text selection that is no header line is left as copied',
);
console.log('ok - the copy path escapes markup and blanks non-finite numbers in the html copy');
