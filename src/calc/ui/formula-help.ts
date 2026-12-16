// src/calc/ui/formula-help.ts
//
// The formula Help the editor's "?" opens: worked examples, not a grammar.
//
//   * **The examples are computed, not written.** Each one's "Gives" column
//     is the parser and evaluator run on it at open, so an example that
//     stopped parsing would show its problem, and `tests/test_calc_editor.mjs`
//     asserts every one reads. This module loads under Node for that reason;
//     keep Tabulator and its CSS out of it.

import { parseFormula } from '../expr';
import { evaluateHour } from '../evaluate';
import { closeRow, el, overlay } from './overlay';

/** Each example: the formula and what it gives. The values Help evaluates
 * them at are `HELP_VALUES`. */
export const HELP_EXAMPLES: readonly (readonly [string, string])[] = [
  ['x1 + x2', 'Add two series: the load of two areas together.'],
  ['x1 - x2', 'Subtract: Case B minus Case A, hour by hour.'],
  ['x1 * 1.05', 'Scale by a number: 5% more than x1.'],
  ['x1 / x2 * 100', 'Divide: x1 as a percent of x2.'],
  ['(x1 + x2) / 2', 'Parentheses go first: the mean of two series.'],
  ['x1 ^ 2', 'Power: x1 squared. x1 ^ 0.5 is its square root.'],
  ['abs(x1 - x2)', 'Size without sign: how far apart two series are.'],
  ['max(x1, 0)', 'The larger of the values: x1, with negative hours as 0.'],
  ['min(x1, x2, x3)', 'The smallest of two or more values.'],
  ['x1 > 500', 'Compare: 1 in hours x1 is above 500, else 0. Its total counts those hours.'],
  ['x1 > 500 and x2 > 300', 'Both at once: 1 in hours x1 is above 500 and x2 is above 300.'],
  ['x1 > 500 or x2 > 300', 'Either: 1 in hours at least one of the two holds.'],
  ['not x1 > 500', 'Reverse: 1 in hours x1 is not above 500.'],
  [
    'x2 != 0 and x1 / x2 > 5',
    'The right side is skipped where the left is false: 0 where x2 is 0, not blank.',
  ],
  ['x1 > x2 ? x1 - x2 : 0', 'If, then, else: how far x1 is above x2, and 0 where it is not.'],
  ['x2 != 0 ? x1 / x2 : 0', 'Avoid a blank: 0 in hours x2 is 0, instead of a division by zero.'],
];
export const HELP_VALUES: readonly number[] = [600, 400, 250];

const HELP_NOTES: readonly string[] = [
  'x1, x2, … are the series listed in the editor, in that order. Click or drag an x into the formula.',
  'Done first to last: ( ), then ^, then * and /, then + and -, then comparisons (< <= > >= == !=), then not, then and, then or, then ? :. So not x1 > 5 is not (x1 > 5), and x1 or x2 and x3 is x1 or (x2 and x3).',
  'Write and, or, not in words, any letter case; && || ! are not read. After an operator, put not in parentheses: x1 > (not x2).',
  'A comparison, and, or and not give 1 when they hold and 0 when they do not; any value but 0 counts as true.',
  'A formula that gives 1 or 0 from a comparison, and, or or not can be turned on as the Conditional filter in the left rail, which keeps only the hours it gives 1.',
  'An hour with no value in a series it uses is blank, and so is a division by zero: blank, never 0.',
];

/** What one example gives at `HELP_VALUES`, as the table shows it. */
export function helpResult(formula: string): string {
  const parsed = parseFormula(formula, HELP_VALUES.length);
  if (parsed.tree === null || parsed.problems.length > 0) {
    return parsed.problems[0]?.message ?? 'does not read';
  }
  const got = evaluateHour(parsed.tree, HELP_VALUES);
  return 'value' in got
    ? got.value.toLocaleString('en-US', { maximumSignificantDigits: 4 })
    : 'blank';
}

export function openFormulaHelp(): void {
  const { modal, close } = overlay('calc-help', 'Writing a formula');
  modal.appendChild(
    el(
      'p',
      'modal-subtitle',
      `Each formula is worked out hour by hour. The last column shows what it gives in an hour where x1 = ${HELP_VALUES[0]}, x2 = ${HELP_VALUES[1]} and x3 = ${HELP_VALUES[2]}.`,
    ),
  );
  const table = el('table', 'calc-help-table');
  const headRow = el('tr');
  headRow.append(
    el('th', undefined, 'Formula'),
    el('th', undefined, 'What it does'),
    el('th', 'calc-help-gives', 'Gives'),
  );
  table.appendChild(el('thead')).appendChild(headRow);
  const body = el('tbody');
  for (const [formula, words] of HELP_EXAMPLES) {
    const tr = el('tr');
    const code = el('td');
    code.appendChild(el('code', undefined, formula));
    tr.append(code, el('td', undefined, words), el('td', 'calc-help-gives', helpResult(formula)));
    body.appendChild(tr);
  }
  table.appendChild(body);
  const scroll = el('div', 'calc-help-scroll');
  scroll.appendChild(table);
  const notes = el('ul', 'calc-help-notes');
  for (const note of HELP_NOTES) notes.appendChild(el('li', undefined, note));
  scroll.appendChild(notes);
  modal.appendChild(scroll);
  closeRow(modal, close).focus();
}
