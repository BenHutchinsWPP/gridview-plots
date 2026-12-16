// src/calc/ui/check-modal.ts
//
// "Check my math": every hour of a draft Calculation as a table, opened over
// the editor from its check line. The editor stays the one owner of the
// draft: the dialog gets a snapshot and hands nothing back.
//
//   * **The table lists every hour of the span, whatever the rail's filters
//     keep**, less Feb 29, which a Calculation never fills. It is a
//     Tabulator styled as the drawer's table (`src/ui/browse-table.ts`):
//     virtual rows, so years of hours scroll, a click or an arrow key moves
//     the worked row, and a dragged range copies with Ctrl+C at full
//     precision, as the drawer's does: a row holds each value a copy takes,
//     and the screen shows the editor's four significant figures.
//   * **Every string reaches the page as text**, as in the editor: a name,
//     unit or formula may come from a bundle.

import {
  Tabulator,
  ClipboardModule,
  EditModule,
  ExportModule,
  FormatModule,
  InteractionModule,
  KeybindingsModule,
  ResizeColumnsModule,
  SelectRangeModule,
  type CellComponent,
  type ColumnDefinition,
  type RowComponent,
} from 'tabulator-tables';
import 'tabulator-tables/dist/css/tabulator_simple.min.css';
import { buildCalendar } from '../../model/calendar';
import { cellText, clipboardCell, escapeHtml, plainClipboard } from '../../ui/cell-text';
import type { DraftResult } from '../engine';
import {
  CONDITION_UNIT,
  checkHours,
  checkRow,
  workedAt,
  type CheckView,
  type Draft,
} from './editor-model';
import { closeRow, el, overlay } from './overlay';

// As the drawer's table registers them: Clipboard's Ctrl+C binding reads the
// edit module's state, so Edit is registered although no cell is editable.
Tabulator.registerModule([
  ClipboardModule,
  EditModule,
  ExportModule,
  FormatModule,
  InteractionModule,
  KeybindingsModule,
  ResizeColumnsModule,
  SelectRangeModule,
]);

/** A table row: its slot hour, and each column's value as a copy takes it
 * (`c0` the date, then each x and the result as full-precision numbers). */
interface HourRow {
  readonly h: number;
  readonly [field: string]: number | string;
}

/** A list of the facts above the table: the same ones the status line counts. */
function facts(view: CheckView): HTMLElement {
  const list = el('dl', 'calc-facts');
  const fact = (label: string, ...content: Node[]) => {
    list.appendChild(el('dt', undefined, label));
    const dd = el('dd');
    dd.append(...content);
    list.appendChild(dd);
  };
  if (view.years !== undefined) {
    const cell: Node[] = [el('div', undefined, view.years)];
    if (view.yearsNote !== undefined) cell.push(el('div', 'calc-info', view.yearsNote));
    fact('Years', ...cell);
  }
  if (view.hours !== undefined) {
    const cell: Node[] = [el('div', undefined, view.hours)];
    const items = el('ul');
    for (const blank of view.blanks) items.appendChild(el('li', undefined, blank));
    for (const warning of view.warnings) items.appendChild(el('li', undefined, warning));
    if (view.leapNote !== undefined) items.appendChild(el('li', 'calc-info', view.leapNote));
    if (items.childElementCount > 0) cell.push(items);
    fact('Hours', ...cell);
  }
  return list;
}

/** The draft as it stood when the button was pressed; the editor below is
 * not touched. `view` must be a `works` view of `result`. */
export function openCheckMath(
  draft: Draft,
  result: DraftResult,
  view: CheckView,
  operandUnits: readonly string[],
): void {
  const done = result.result;
  if (!done.ok) return;
  const name = draft.name.trim() === '' ? 'New calculation' : draft.name.trim();
  const { modal, close } = overlay('calc-check', `Check my math: ${name}`);
  const formula = el('div', 'calc-check-formula');
  formula.append(el('span', 'groups-head', 'Formula'), el('code', undefined, draft.formula.trim()));
  modal.append(formula, facts(view));

  const span = done.span;
  const calendar = buildCalendar(span.firstYear, span.numYears);
  const all = checkHours(span);
  const blankHours = all.filter((hour) => Number.isNaN(done.plane[hour]));

  /** A true/false result prints `true` and `false`, not 1 and 0. */
  const truth = draft.unit === CONDITION_UNIT;
  const worked = el('div', 'calc-check-worked');
  worked.setAttribute('role', 'status');
  let picked = all.find((hour) => !Number.isNaN(done.plane[hour])) ?? all[0];
  function paintWorked(): void {
    if (picked === undefined) {
      worked.replaceChildren();
      return;
    }
    const when = checkRow(result, calendar, picked, truth).when;
    const got = workedAt(draft, result, picked);
    const line = el('div', 'calc-work');
    if ('tokens' in got) {
      for (const token of got.tokens) {
        if (token.x !== undefined) {
          line.append(
            el('span', 'calc-x calc-x-small', `x${token.x}`),
            document.createTextNode(token.text.slice(token.text.indexOf(' '))),
          );
        } else line.appendChild(document.createTextNode(token.text));
      }
    } else line.appendChild(document.createTextNode(got.blank));
    worked.replaceChildren(el('b', undefined, `${when}: `), line);
  }

  const onlyBlank = el('input');
  onlyBlank.type = 'checkbox';
  onlyBlank.disabled = blankHours.length === 0;
  const onlyLabel = el('label', 'calc-check-only');
  onlyLabel.append(
    onlyBlank,
    document.createTextNode(` Only blank hours (${blankHours.length.toLocaleString('en-US')})`),
  );
  const toolbar = el('div', 'calc-check-bar');
  toolbar.append(
    el(
      'span',
      'modal-subtitle',
      'Every hour, whatever the filters keep. Click a row, or move with the arrow keys, to work it. Drag across cells and press Ctrl+C to copy them.',
    ),
    onlyLabel,
  );
  modal.append(toolbar, worked);

  // The row being drawn, worked once for all its cells.
  let memo: { h: number; row: ReturnType<typeof checkRow> } | undefined;
  const rowAt = (h: number) => {
    if (memo?.h !== h) memo = { h, row: checkRow(result, calendar, h, truth) };
    return memo.row;
  };
  const hourOf = (cell: CellComponent) => (cell.getData() as HourRow).h;
  /** Each column's copied value for an hour, in field order. */
  const copies: ((h: number) => number | string)[] = [];
  /** Header text is a node on screen and escaped for the copy, which
   * Tabulator writes as markup (see `src/ui/cell-text.ts`); the plain copy
   * decodes it again. */
  const labels: string[] = [];
  const column = (
    label: string,
    text: (h: number) => string,
    copy: (h: number) => number | string,
    extra: Partial<ColumnDefinition> = {},
  ): ColumnDefinition => {
    labels.push(escapeHtml(label));
    return {
      title: escapeHtml(label),
      field: `c${copies.push(copy) - 1}`,
      headerSort: false,
      titleFormatter: () => cellText(label),
      titleClipboard: escapeHtml(label),
      formatter: (cell) => cellText(text(hourOf(cell))),
      formatterClipboard: (cell) => clipboardCell(cell.getValue()),
      ...extra,
    };
  };
  const unit = draft.unit ?? '';
  const columns: ColumnDefinition[] = [
    // Sized for the longest date, "Dec 31 2035, HE 24": Tabulator would fit
    // it to the first rows drawn, which are the shortest.
    column(
      'Date · HE',
      (h) => rowAt(h).when,
      (h) => rowAt(h).when,
      { minWidth: 150 },
    ),
    ...operandUnits.map((u, k) =>
      column(
        u === '' ? `x${k + 1}` : `x${k + 1} (${u})`,
        (h) => rowAt(h).values[k],
        (h) => result.operands[k]?.values[h] ?? NaN,
        { hozAlign: 'right' },
      ),
    ),
    column(
      unit === '' ? 'Result' : `Result (${unit})`,
      (h) => rowAt(h).result,
      (h) => done.plane[h],
      {
        hozAlign: 'right',
        formatter: (cell) => {
          const row = rowAt(hourOf(cell));
          cell.getElement().classList.toggle('calc-blank', row.blank);
          cell.getElement().classList.toggle('calc-result', !row.blank);
          return cellText(row.result);
        },
      },
    ),
  ];
  const escaped = new Set(labels);
  // A copy reads a cell's value, so the values are on the row; the screen
  // draws from the planes.
  const rowsOf = (hours: Int32Array): HourRow[] =>
    Array.from(hours, (h) => {
      const row: Record<string, number | string> = { h };
      copies.forEach((copy, i) => {
        const value = copy(h);
        // A blank pastes as an empty cell, never "NaN".
        row[`c${i}`] = typeof value === 'number' && Number.isNaN(value) ? '' : value;
      });
      return row as HourRow;
    });

  const host = el('div', 'calc-check-scroll');
  const mount = el('div', 'browse-grid calc-check-grid');
  host.appendChild(mount);
  modal.appendChild(host);
  const grid = new Tabulator(mount, {
    height: '100%',
    layout: 'fitData',
    index: 'h',
    renderVertical: 'virtual',
    selectableRange: 1,
    selectableRangeColumns: false,
    selectableRangeRows: true,
    ...({ selectableRangeAutoFocus: false } as object),
    clipboard: 'copy',
    clipboardCopyRowRange: 'range',
    clipboardCopyStyled: false,
    clipboardCopyConfig: { columnHeaders: true, rowHeaders: false, columnGroups: false },
    clipboardCopyFormatter: (type: string, out: string) =>
      type === 'plain' ? plainClipboard(out, escaped) : out,
    rowFormatter: (row) => {
      const el = row.getElement();
      el.classList.add('browse-row');
      el.classList.toggle('previewed', (row.getData() as HourRow).h === picked);
    },
    columns,
    data: rowsOf(all),
  });

  /** Moves the worked row, restyling only the two rows it touches. */
  function pick(hour: number): void {
    if (hour === picked) return;
    const before = picked;
    picked = hour;
    paintWorked();
    for (const h of [before, hour]) {
      const row = h === undefined ? false : grid.getRow(h);
      if (row) (row as RowComponent).reformat();
    }
  }
  // A click and an arrow key both move the range; a one-row range is the
  // worked row. A Shift-extended range spans rows and works none.
  grid.on('rangeChanged', (range) => {
    const rows = range.getRows();
    if (rows.length === 1) pick((rows[0].getData() as HourRow).h);
  });
  onlyBlank.addEventListener('change', () => {
    void grid.setData(rowsOf(onlyBlank.checked ? blankHours : all));
    if (onlyBlank.checked && blankHours.length > 0) pick(blankHours[0]);
  });

  closeRow(modal, close).focus();
  paintWorked();
}
