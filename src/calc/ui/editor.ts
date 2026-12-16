// src/calc/ui/editor.ts
//
// The Calculation editor's modal: the one place a Calculation is made or
// changed. It is chrome over `editor-model.ts` (what the list, the four
// columns, Save and the check say) and the engine (what a draft computes), so
// the rules live there and this file only lays them out and routes input.
// The series browser is on the left and the definition on the right, so a
// pick flows left to right into the list it joins.
//
//   * **Every string the page shows reaches it through `textContent`, a
//     `value` or a text node.** A Calculation's name, a unit, a formula, an
//     operand's Case name and label, an entity name and every refusal that
//     quotes them come from a bundle or a file; none is ever parsed as markup.
//     `tests/test_dom_contract.mjs` scans `src/calc/ui/` for the markup sinks.
//   * **The store, the catalog and the Cases are read at each repaint**, never
//     once at open: a load can finish while the modal is up, and a catalog or
//     store kept from before would offer a series that is gone.
//   * **A condition is the same editor** opened with `condition`: another
//     title and subtitle, and Save waits until the formula is true/false. The
//     unit rule holds however it was opened (`settleUnit`), and the fixed unit
//     is shown as text, not offered as a choice.
//   * **Escape cancels; Enter submits nothing.** Save is a button, so a stray
//     Enter in the formula box cannot store a half-written Calculation.

import type { YearSpan } from '../../model/calendar';
import type { Filters } from '../../model/types';
import type { CalculationEngine, DraftResult } from '../engine';
import { parseFormula, printFormula, type ParsedFormula } from '../expr';
import { confirmDiscard } from '../../ui/confirm-allocation';
import { filtersKey } from '../../app/browse-scope';
import { CALC_TAB_ID } from '../ids';
import type { Calculation, CalculationStore, Operand } from '../model';
import type { UnitChoice } from '../units';
import type { OperandCatalog } from './catalog';
import {
  CONDITION_UNIT,
  addOperand,
  checkView,
  draftChanged,
  draftDef,
  isTrueFalseDraft,
  openingDraft,
  pickerView,
  removeOperand,
  saveWaits,
  seriesRows,
  settleUnit,
  trueFalseIssues,
  type CheckView,
  type Draft,
  type PickPath,
  type UnitMemory,
} from './editor-model';
import { openFormulaHelp } from './formula-help';

export interface CalcEditorHost {
  store: CalculationStore;
  engine: CalculationEngine;
  /** Read at each repaint, so it must answer for the tables loaded now. */
  catalog: OperandCatalog;
  /** The units a Calculation may carry; a unit outside it is Custom. */
  units: readonly UnitChoice[];
  filters(): Filters;
  caseLabel(caseId: string): string;
  spanOf(operand: Operand): YearSpan | undefined;
  /** After a Save: the root refreshes pins and renders. */
  saved(calc: Calculation): void;
}

const CALCULATIONS_NOTE =
  'Calculations pick their own Cases. On Edit, this list leaves out the Calculation itself and any that uses it: no loops.';
const SUBTITLE =
  'A Calculation is an hourly line made by a formula over series you pick. Pick each one on the left; it joins the list as the next x.';
/** The subtitle of a condition: what the formula must be, and one example. */
export const CONDITION_SUBTITLE =
  'A condition keeps the hours in which its formula is true. The formula must be true or false in each hour; join tests with and, as in x1 > 50000 and x2 > 200. Pick each series on the left.';

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** A div that acts as a button for pointer and keyboard alike. */
function pressable(node: HTMLElement, press: () => void): void {
  node.tabIndex = 0;
  node.setAttribute('role', 'button');
  node.addEventListener('click', press);
  node.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      press();
    }
  });
}

/** A Case's label for the series list, or undefined for one no longer loaded:
 * the row then names the Case the operand saved, where the root's own label
 * would answer a sentence about a missing Case. */
export function loadedCaseLabel(
  cases: readonly { readonly id: string }[],
  label: (caseId: string) => string,
): (caseId: string) => string | undefined {
  return (caseId) => (cases.some((entry) => entry.id === caseId) ? label(caseId) : undefined);
}

export function openCalculationEditor(
  host: CalcEditorHost,
  request: { readonly id?: string; readonly focus?: number; readonly condition?: boolean },
): void {
  const { store, engine, units } = host;
  const existing = request.id !== undefined ? store.get(request.id) : undefined;
  // An entry this build could not read is kept as saved, and a Save would drop
  // that; an id that names nothing is not a request for a new Calculation.
  if (request.id !== undefined && (existing === undefined || existing.problem !== undefined))
    return;
  /** What the store held when the editor opened. A restore re-mints every id,
   * so Save must not write where the id now points at something else. */
  const openRev = store.rev();
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const asCondition = request.condition === true;
  const opening = openingDraft(existing, units, store);
  let draft: Draft = opening.draft;
  /** The unit choice from before the formula was true/false, to give back. */
  let remembered: UnitMemory | null = opening.remembered;
  if (
    request.focus !== undefined &&
    Number.isInteger(request.focus) &&
    request.focus >= 1 &&
    request.focus <= draft.operands.length
  ) {
    draft = { ...draft, selected: request.focus };
  }
  const opened = draft;
  let path: PickPath = {};
  let variable: string | undefined;
  /** What the check and the browser were last built from, so typing in the
   * Name box or the object filter re-runs neither over every plane. */
  let checkKey = '';
  let checked: { result: DraftResult | null; view: CheckView } | undefined;
  let browserKey = '';
  /** What each browser list held at its last paint, to keep its scroll. */
  let listHolds: readonly string[] = [];
  let objectFilter = '';
  /** Why the ✕ just pressed refused; in flow under the list. */
  let listNote = '';
  /** `x3 is now x2.`, said beside Save until the next edit. */
  let moveNote = '';
  /** Why Save itself failed, which the Save-waits lines do not foresee. */
  let saveError = '';
  let lastWorked: string | undefined;

  const spanOf = (operand: Operand) => host.spanOf(operand);

  // ------------------------------------------------------------------ frame
  const backdrop = el('div', 'modal-backdrop');
  const modal = el('div', 'modal calc-modal');
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  backdrop.appendChild(modal);
  const title = el('h2');
  title.id = 'calc-editor-title';
  modal.setAttribute('aria-labelledby', title.id);
  modal.append(title, el('p', 'modal-subtitle', asCondition ? CONDITION_SUBTITLE : SUBTITLE));

  const cols = el('div', 'calc-cols');
  const browserCol = el('div', 'calc-col');
  const definitionCol = el('div', 'calc-col calc-definition');
  cols.append(browserCol, definitionCol);
  modal.appendChild(cols);

  // ------------------------------------------------------- name and unit
  const nameInput = el('input', 'modal-filter');
  nameInput.type = 'text';
  nameInput.placeholder = 'Required, unique in the study';
  nameInput.setAttribute('aria-label', 'Name');
  const nameField = el('label', 'calc-field calc-grow');
  nameField.append(el('span', 'groups-head', 'Name'), nameInput);

  const unitSelect = el('select');
  unitSelect.setAttribute('aria-label', 'Unit');
  const NONE = 'none';
  const CUSTOM = 'custom';
  {
    const none = el('option', undefined, 'Pick a unit');
    none.value = NONE;
    unitSelect.appendChild(none);
    units.forEach((choice, i) => {
      const option = el('option', undefined, choice.label);
      option.value = String(i);
      unitSelect.appendChild(option);
    });
    const custom = el('option', undefined, 'Custom…');
    custom.value = CUSTOM;
    unitSelect.appendChild(custom);
  }
  // A true/false formula has one unit, shown as text rather than offered.
  const unitFixed = el('div', 'calc-unit-fixed', CONDITION_UNIT);
  unitFixed.title = 'A true/false result is counted in hours: its total is the hours it is true.';
  unitFixed.hidden = true;
  const unitField = el('label', 'calc-field calc-unit');
  unitField.append(el('span', 'groups-head', 'Unit'), unitSelect, unitFixed);
  const nameRow = el('div', 'calc-row');
  nameRow.append(nameField, unitField);

  const customBox = el('div', 'calc-custom');
  const customUnit = el('input', 'modal-filter');
  customUnit.type = 'text';
  customUnit.setAttribute('aria-label', 'Custom unit');
  const customUnitField = el('label', 'calc-field');
  customUnitField.append(el('span', 'groups-head', 'Custom unit'), customUnit);
  const totalField = el('div', 'calc-field');
  totalField.appendChild(el('span', 'groups-head', 'Is a total over hours meaningful?'));
  const totalChoices = el('div', 'calc-radios');
  const radioName = 'calc-temporal';
  const radios = (
    [
      ['SUM', 'Yes, like MWh'],
      ['MEAN', 'No, like $/MWh'],
    ] as const
  ).map(([value, label]) => {
    const radio = el('input');
    radio.type = 'radio';
    radio.name = radioName;
    radio.value = value;
    const wrap = el('label', 'calc-radio');
    wrap.append(radio, document.createTextNode(` ${label}`));
    totalChoices.appendChild(wrap);
    return radio;
  });
  totalField.appendChild(totalChoices);
  customBox.append(customUnitField, totalField);

  // ----------------------------------------------------------- series list
  const seriesBox = el('div');
  const seriesNote = el('div', 'modal-subtitle calc-listnote');

  // --------------------------------------------------------------- formula
  const formulaHead = el(
    'div',
    'groups-head calc-sechead',
    'Formula · click or drag an x-name into it',
  );
  const formulaInput = el('input', 'calc-formula');
  formulaInput.type = 'text';
  formulaInput.spellcheck = false;
  formulaInput.autocomplete = 'off';
  formulaInput.setAttribute('aria-label', 'Formula');
  const marks = el('div', 'calc-marks');
  marks.setAttribute('aria-hidden', 'true');
  const problems = el('div', 'calc-problems');
  const helpButton = el('button', 'calc-help-btn', '?');
  helpButton.type = 'button';
  helpButton.title = 'Formula examples';
  helpButton.setAttribute('aria-label', 'Formula examples');
  helpButton.addEventListener('click', () => openFormulaHelp());
  const formulaLine = el('div', 'calc-formula-line');
  formulaLine.append(formulaInput, helpButton);
  const formulaBox = el('div');
  formulaBox.append(formulaHead, formulaLine, marks, problems);

  // ----------------------------------------------------------------- check
  /** One line: works with its hour count, waits, or the refusal. The detail
   * and every hour are behind "Check my math". */
  const checkLine = el('div', 'calc-check-line');
  checkLine.setAttribute('role', 'status');
  const checkText = el('span', 'calc-check-text');
  const checkButton = el('button', 'btn', 'Check my math');
  checkButton.type = 'button';
  checkLine.append(checkText, checkButton);

  definitionCol.append(nameRow, customBox, seriesBox, formulaBox, checkLine);

  // -------------------------------------------------------------- browser
  const browserHead = el('div', 'calc-browser-head');
  browserHead.appendChild(el('span', 'groups-head', 'Series browser'));
  const mill = el('div', 'calc-mill');
  const caseColumn = el('div', 'groups-column');
  const tableColumn = el('div', 'groups-column');
  const objectColumn = el('div', 'groups-column');
  const variableColumn = el('div', 'groups-column');
  const caseHead = el('span', 'groups-head');
  const tableHead = el('span', 'groups-head', '2 Table');
  const objectHead = el('span', 'groups-head');
  const variableHead = el('span', 'groups-head', '4 Variable');
  const caseList = el('div', 'groups-list');
  const tableList = el('div', 'groups-list');
  const objectList = el('div', 'groups-list');
  const objectSearch = el('input', 'modal-filter');
  objectSearch.type = 'search';
  objectSearch.placeholder = 'Filter…';
  objectSearch.setAttribute('aria-label', 'Filter objects');
  const objectItems = el('div');
  objectList.append(objectSearch, objectItems);
  const variableList = el('div', 'groups-list');
  caseColumn.append(caseHead, caseList);
  tableColumn.append(tableHead, tableList);
  objectColumn.append(objectHead, objectList);
  variableColumn.append(variableHead, variableList);
  mill.append(caseColumn, tableColumn, objectColumn, variableColumn);

  const pickedBar = el('div', 'calc-picked');
  const pickedHead = el('span', 'groups-head', 'Picked');
  const pickedPath = el('span', 'calc-picked-path');
  const pickedHint = el('span', 'modal-subtitle calc-picked-hint');
  const pickedWhy = el('div', 'calc-why');
  const addButton = el('button', 'btn');
  addButton.type = 'button';
  const pickedActs = el('div', 'calc-acts');
  pickedActs.append(pickedHint, addButton);
  pickedBar.append(pickedHead, pickedPath, pickedWhy, pickedActs);
  browserCol.append(browserHead, mill, pickedBar);

  // ------------------------------------------------------- status, actions
  const status = el('div', 'calc-status');
  const usedBy = el('p', 'modal-subtitle');
  const moved = el('p', 'modal-subtitle');
  const waitsBox = el('div');
  status.append(usedBy, moved, waitsBox);
  const actions = el('div', 'modal-actions');
  const cancel = el('button', 'btn', 'Cancel');
  cancel.type = 'button';
  const save = el('button', 'btn btn-primary', asCondition ? 'Save condition' : 'Save calculation');
  save.type = 'button';
  actions.append(cancel, save);
  modal.append(status, actions);

  // ---------------------------------------------------------------- paint
  /** x chips that put `x{k}` into the formula at the caret; also draggable, so
   * a drop into the box inserts the same text. */
  function chip(x: number, inert: boolean): HTMLElement {
    const node = el('span', inert ? 'calc-x calc-x-small' : 'calc-x', `x${x}`);
    if (inert) return node;
    node.title = 'Click or drag into the formula';
    node.draggable = true;
    node.addEventListener('dragstart', (event) => {
      event.dataTransfer?.setData('text/plain', `x${x}`);
    });
    pressable(node, () => insertAtCaret(`x${x}`));
    node.addEventListener('click', (event) => event.stopPropagation());
    node.addEventListener('keydown', (event) => event.stopPropagation());
    return node;
  }

  function insertAtCaret(text: string): void {
    const from = formulaInput.selectionStart ?? formulaInput.value.length;
    const to = formulaInput.selectionEnd ?? from;
    const value = formulaInput.value;
    formulaInput.value = value.slice(0, from) + text + value.slice(to);
    const caret = from + text.length;
    formulaInput.focus();
    formulaInput.setSelectionRange(caret, caret);
    edit({ ...draft, formula: formulaInput.value });
  }

  /** Opens the browser on the series an x names, to show where it was
   * picked. A Case no longer loaded leaves the browser as it was. */
  function seedPath(x: number): void {
    const operand = draft.operands[x - 1];
    if (operand === undefined) return;
    const catalog = host.catalog;
    if ('calculation' in operand) {
      path = { tableId: CALC_TAB_ID, objectKey: operand.calculation };
      variable = undefined;
      return;
    }
    const s = operand.series;
    if (!catalog.cases().some((entry) => entry.id === s.caseId)) return;
    const label = catalog.tableLabel(s.kind, s.groupBy !== undefined);
    const table = catalog.tables(s.caseId).find((entry) => entry.label === label);
    if (table === undefined) {
      path = { caseId: s.caseId };
      variable = undefined;
      return;
    }
    const key = String(s.groupBy !== undefined ? s.groupValue : s.entity);
    const object = catalog.objects(s.caseId, table.id).find((entry) => entry.key === key);
    path = {
      caseId: s.caseId,
      tableId: table.id,
      ...(object !== undefined ? { objectKey: object.key } : {}),
    };
    variable =
      object !== undefined &&
      catalog
        .variables(s.caseId, table.id, object.key)
        .some((entry) => entry.variable === s.variable)
        ? s.variable
        : undefined;
    objectFilter = '';
    objectSearch.value = '';
  }

  /** A draft edit by the user: the notes of the last action are stale. */
  function edit(next: Draft): void {
    draft = next;
    listNote = '';
    moveNote = '';
    saveError = '';
    repaint();
  }

  function paintSeries(parsed: ParsedFormula): void {
    const rows = seriesRows(
      draft,
      store,
      loadedCaseLabel(host.catalog.cases(), (id) => host.caseLabel(id)),
      spanOf,
      (kind, group) => host.catalog.tableLabel(kind, group),
    );
    const table = el('table', 'calc-series');
    const head = el('thead');
    const headRow = el('tr');
    headRow.append(
      el('th', 'calc-col-x'),
      el('th', undefined, 'Series (Case · Table / Object · Variable)'),
      el('th', 'calc-col-years', 'Years'),
      el('th', 'calc-col-remove'),
    );
    head.appendChild(headRow);
    const body = el('tbody');
    const named = new Set(parsed.names);
    for (const row of rows) {
      const tr = el('tr', draft.selected === row.x ? 'calc-on' : undefined);
      tr.addEventListener('click', () => {
        const selected = draft.selected === row.x ? null : row.x;
        if (selected !== null) seedPath(selected);
        edit({ ...draft, selected });
      });
      const xCell = el('td');
      xCell.appendChild(chip(row.x, false));
      const what = el('td');
      what.appendChild(el('div', 'calc-sub', row.where));
      const line = el('div');
      line.appendChild(el('b', undefined, row.subject));
      if (row.group) {
        line.append(document.createTextNode(' '), el('span', 'groups-badge', 'group'));
      }
      line.appendChild(document.createTextNode(row.variable === '' ? '' : ` · ${row.variable}`));
      what.appendChild(line);
      if (row.note !== undefined) what.appendChild(el('div', 'calc-why', row.note));
      const years = el('td', undefined, row.years);
      const removeCell = el('td', 'calc-col-remove');
      const remove = el('button', 'calc-remove', '✕');
      remove.type = 'button';
      const inFormula = named.has(row.x);
      remove.setAttribute('aria-label', `Remove x${row.x}`);
      if (inFormula) {
        remove.setAttribute('aria-disabled', 'true');
        remove.title = `x${row.x} is in the formula. Take it out of the formula to remove it.`;
      }
      remove.addEventListener('click', (event) => {
        event.stopPropagation();
        const outcome = removeOperand(draft, row.x);
        if ('refused' in outcome) {
          listNote = outcome.refused;
          repaint();
          return;
        }
        draft = outcome.draft;
        listNote = '';
        moveNote = outcome.note ?? '';
        repaint();
      });
      removeCell.appendChild(remove);
      tr.append(xCell, what, years, removeCell);
      body.appendChild(tr);
    }
    const top = parsed.names.length > 0 ? parsed.names[parsed.names.length - 1] : 0;
    if (rows.length === 0 || top === rows.length + 1) {
      const tr = el('tr');
      const xCell = el('td');
      xCell.appendChild(el('span', 'calc-x calc-x-next', `x${rows.length + 1}`));
      const what = el('td', 'calc-next', 'Next series: pick it in the browser on the left');
      what.colSpan = 3;
      tr.append(xCell, what);
      body.appendChild(tr);
    }
    table.append(head, body);
    seriesBox.replaceChildren(table, seriesNote);
    seriesNote.textContent = listNote;
  }

  function paintFormula(parsed: ParsedFormula, issues: readonly string[]): void {
    if (formulaInput.value !== draft.formula) formulaInput.value = draft.formula;
    const text = draft.formula;
    const line = Array.from({ length: text.length }, () => ' ');
    for (const problem of parsed.problems) {
      for (let i = problem.start; i < Math.max(problem.end, problem.start + 1); i++) {
        if (i < line.length) line[i] = '^';
      }
    }
    marks.textContent = line.join('').trimEnd();
    marks.hidden = marks.textContent === '';
    problems.replaceChildren(
      ...parsed.problems.map((problem) => {
        const row = el('div', 'calc-problem');
        const stop = problem.message.indexOf('. ');
        if (stop < 0) {
          row.appendChild(el('b', undefined, problem.message));
        } else {
          row.append(
            el('b', undefined, problem.message.slice(0, stop + 1)),
            document.createTextNode(problem.message.slice(stop + 1)),
          );
        }
        return row;
      }),
      ...issues.map((issue) => el('div', 'calc-problem', issue)),
    );
  }

  function paintCheck(view: CheckView): void {
    checkLine.classList.toggle('calc-check-bad', view.state === 'refused');
    checkText.textContent =
      view.state === 'works' && view.hours !== undefined
        ? `${view.lead} · ${view.hours}`
        : view.lead;
    checkButton.disabled = view.state !== 'works';
    checkButton.title =
      view.state === 'works'
        ? 'Every hour of the result, worked out'
        : 'The formula does not work yet';
  }

  function paintBrowser(casesSig: string): void {
    const catalog = host.catalog;
    const known = catalog.cases();
    if (path.caseId !== undefined && !known.some((entry) => entry.id === path.caseId)) {
      path = {};
      variable = undefined;
    }
    const key = JSON.stringify([
      path,
      variable,
      objectFilter,
      draft.selected,
      draft.operands,
      draft.id,
      casesSig,
      store.rev(),
    ]);
    if (key === browserKey) return;
    browserKey = key;
    const view = pickerView(draft, path, variable, catalog, store, spanOf);
    // Each list is rebuilt below, which would scroll it back to the top: a
    // pick far down a list must stay in view. A list that now holds other
    // items (the objects of another table) starts at its top.
    const lists = [caseList, tableList, objectList, variableList];
    const scrolled = lists.map((list) => list.scrollTop);
    const holds = [
      '',
      String(path.caseId),
      JSON.stringify([path.caseId, path.tableId, objectFilter]),
      JSON.stringify([path.caseId, path.tableId, path.objectKey]),
    ];
    const open = (refusal: string | undefined) => refusal === undefined;

    caseHead.textContent =
      view.caseNote !== undefined ? '1 Case · not used' : `1 Case · ${view.cases.length}`;
    caseColumn.classList.toggle('calc-dim', view.caseNote !== undefined);
    caseList.replaceChildren(
      ...view.cases.map((entry) => {
        const item = el('div', 'groups-item calc-item');
        if (entry.id === path.caseId) item.classList.add('calc-path');
        if (entry.refusal !== undefined) item.classList.add('calc-off');
        item.appendChild(el('span', undefined, entry.label));
        item.appendChild(el('span', 'groups-detail', entry.detail));
        if (entry.refusal !== undefined) item.appendChild(el('span', 'calc-why', entry.refusal));
        if (view.caseNote === undefined && open(entry.refusal)) {
          pressable(item, () => {
            const tables = catalog.tables(entry.id);
            path = {
              caseId: entry.id,
              ...(path.tableId !== undefined && tables.some((t) => t.id === path.tableId)
                ? { tableId: path.tableId }
                : {}),
            };
            variable = undefined;
            repaint();
          });
        }
        return item;
      }),
    );
    if (view.caseNote !== undefined) caseList.title = view.caseNote;
    else caseList.removeAttribute('title');

    tableList.replaceChildren(
      ...view.tables.map((entry) => {
        const item = el('div', 'groups-item calc-item');
        if (entry.id === path.tableId) item.classList.add('calc-path');
        item.appendChild(el('span', undefined, entry.label));
        pressable(item, () => {
          path = {
            ...(path.caseId !== undefined ? { caseId: path.caseId } : {}),
            tableId: entry.id,
          };
          variable = undefined;
          objectFilter = '';
          objectSearch.value = '';
          repaint();
        });
        return item;
      }),
    );
    const tableNote =
      path.tableId === CALC_TAB_ID ? CALCULATIONS_NOTE : (view.tableNote ?? undefined);
    if (tableNote !== undefined) tableList.appendChild(el('div', 'calc-note', tableNote));

    const needle = objectFilter.trim().toLowerCase();
    const shown = view.objects.filter((entry) => entry.label.toLowerCase().includes(needle));
    objectHead.textContent = `3 Object · ${view.objects.length}`;
    objectItems.replaceChildren(
      ...shown.map((entry) => {
        const item = el('div', 'groups-item calc-item calc-object');
        if (entry.key === path.objectKey) item.classList.add('groups-selected');
        if (entry.refusal !== undefined) item.classList.add('calc-off');
        const top = el('div', 'calc-top');
        top.appendChild(el('span', undefined, entry.label));
        if (entry.group) top.appendChild(el('span', 'groups-badge', 'group'));
        item.appendChild(top);
        if (entry.detail !== undefined) item.appendChild(el('span', 'groups-detail', entry.detail));
        if (entry.refusal !== undefined) item.appendChild(el('span', 'calc-why', entry.refusal));
        if (open(entry.refusal)) {
          pressable(item, () => {
            path = { ...path, objectKey: entry.key };
            variable = undefined;
            repaint();
          });
        }
        return item;
      }),
    );

    variableList.replaceChildren(
      ...view.variables.map((entry) => {
        const item = el('div', 'groups-item calc-item calc-variable');
        if (entry.variable === variable) item.classList.add('groups-selected');
        if (entry.refusal !== undefined) item.classList.add('calc-off');
        item.appendChild(el('span', undefined, entry.variable));
        if (entry.refusal !== undefined) item.appendChild(el('span', 'calc-why', entry.refusal));
        if (open(entry.refusal)) {
          pressable(item, () => {
            variable = entry.variable;
            repaint();
          });
        }
        return item;
      }),
      ...(view.variableNote !== undefined ? [el('div', 'calc-note', view.variableNote)] : []),
    );

    pickedPath.textContent = view.picked?.path ?? 'Nothing picked yet.';
    pickedHint.textContent =
      view.picked === undefined ? 'Pick a Case, a table, an object and a variable.' : '';
    pickedWhy.textContent = view.add?.refusal ?? '';
    addButton.textContent = view.add?.label ?? `Add as x${draft.operands.length + 1}`;
    addButton.disabled = view.add === undefined || view.add.refusal !== undefined;
    addButton.title = view.add?.refusal ?? '';
    addButton.className = 'btn btn-primary';
    pickedBar.dataset.operand = view.picked !== undefined ? 'yes' : 'no';
    lists.forEach((list, i) => {
      list.scrollTop = holds[i] === listHolds[i] ? scrolled[i] : 0;
    });
    listHolds = holds;
  }

  function paintUnit(): void {
    const index = draft.custom ? -1 : units.findIndex((choice) => choice.unit === draft.unit);
    unitSelect.value = draft.custom
      ? CUSTOM
      : draft.unit === null || index < 0
        ? NONE
        : String(index);
    const fixed = draft.unit === CONDITION_UNIT && !draft.custom;
    unitSelect.hidden = fixed;
    unitFixed.hidden = !fixed;
    customBox.hidden = !draft.custom;
    if (customUnit.value !== (draft.unit ?? '')) customUnit.value = draft.unit ?? '';
    for (const radio of radios) radio.checked = radio.value === draft.temporal;
  }

  const CHANGED = 'the Calculation changed since the editor opened; cancel and open it again.';
  /** The Calculations moved under the editor (a restore re-mints every id),
   * which matters to a draft that names one by id or edits one. */
  function changedSinceOpen(): boolean {
    return (
      store.rev() !== openRev &&
      (draft.id !== undefined || draft.operands.some((operand) => 'calculation' in operand))
    );
  }

  /** The Cases and each one's tables: what a load can change under the editor. */
  function catalogSig(): string {
    const catalog = host.catalog;
    const cases = catalog.cases();
    return JSON.stringify([cases, cases.map((entry) => catalog.tables(entry.id))]);
  }
  /** The store revision the last repaint saw. */
  let seenRev = openRev;

  function repaint(): void {
    const trueFalse = isTrueFalseDraft(draft, store);
    ({ draft, remembered } = settleUnit(draft, trueFalse, remembered));
    title.textContent = asCondition
      ? draft.id !== undefined
        ? 'Edit condition'
        : 'New condition'
      : draft.id !== undefined
        ? `Edit calculation: ${draft.name}`
        : 'New calculation';
    if (nameInput.value !== draft.name) nameInput.value = draft.name;
    paintUnit();

    const parsed = parseFormula(draft.formula, draft.operands.length);
    // The draft is computed again only when what it reads moved: the formula,
    // the operands, the unit, the filters, or the loaded Cases and
    // Calculations (a load that finishes while the modal is open).
    const casesSig = catalogSig();
    seenRev = store.rev();
    const key = JSON.stringify([
      draft.operands,
      draft.formula,
      draft.unit,
      draft.temporal,
      filtersKey(host.filters()),
      casesSig,
      store.rev(),
    ]);
    if (checked === undefined || key !== checkKey) {
      checkKey = key;
      const def = draftDef(draft);
      const result = def === null ? null : engine.draft(def);
      const made = checkView(draft, parsed, result, host.filters(), lastWorked, spanOf, trueFalse);
      if (made.state === 'works' && parsed.tree !== null) lastWorked = printFormula(parsed.tree);
      checked = { result, view: made };
    }
    const { view } = checked;

    paintSeries(parsed);
    paintFormula(parsed, trueFalseIssues(draft, parsed, store));
    paintCheck(view);
    paintBrowser(casesSig);

    const waits = saveWaits(draft, parsed, store, spanOf, asCondition);
    if (changedSinceOpen()) waits.push(CHANGED);
    // A draft made before a restore may name a series the Cases no longer hold.
    draft.operands.forEach((operand, i) => {
      if (spanOf(operand) === undefined) waits.push(`x${i + 1} is not loaded: pick it again.`);
    });
    nameInput.classList.toggle(
      'calc-bad',
      waits.some((w) => w.endsWith("is already a Calculation's name.")),
    );
    const users = draft.id !== undefined ? store.usedBy(draft.id) : [];
    usedBy.hidden = users.length === 0;
    usedBy.replaceChildren(
      ...(users.length > 0
        ? [
            el('b', 'calc-strong', 'Used by:'),
            document.createTextNode(
              ` ${users.map((use) => use.calc.name).join(', ')}. Saving changes it too.`,
            ),
          ]
        : []),
    );
    moved.hidden = moveNote === '';
    moved.textContent = moveNote;
    waitsBox.replaceChildren(
      ...[...waits, ...(saveError !== '' ? [saveError] : [])].map((line, i) =>
        el('p', 'modal-subtitle', i < waits.length ? `Save waits: ${line}` : line),
      ),
    );
    save.disabled = waits.length > 0;
  }

  // ---------------------------------------------------------------- events
  // A drag of an x chip lands at the formula's caret. The window's drop owner
  // would cancel the browser's own insertion, so the box takes the drop itself.
  formulaInput.addEventListener('dragover', (event) => event.preventDefault());
  formulaInput.addEventListener('drop', (event) => {
    event.preventDefault();
    event.stopPropagation();
    const dropped = event.dataTransfer?.getData('text/plain') ?? '';
    if (/^x[1-9][0-9]*$/.test(dropped)) insertAtCaret(dropped);
  });
  nameInput.addEventListener('input', () => edit({ ...draft, name: nameInput.value }));
  formulaInput.addEventListener('input', () => edit({ ...draft, formula: formulaInput.value }));
  unitSelect.addEventListener('change', () => {
    const value = unitSelect.value;
    if (value === CUSTOM) edit({ ...draft, custom: true });
    else if (value === NONE) edit({ ...draft, custom: false, unit: null, temporal: null });
    else {
      const choice = units[Number(value)];
      edit({ ...draft, custom: false, unit: choice.unit, temporal: choice.temporal });
    }
  });
  customUnit.addEventListener('input', () => {
    const text = customUnit.value.trim();
    const known = units.find((choice) => choice.unit === text && text !== '');
    edit({
      ...draft,
      unit: text === '' ? null : text,
      temporal: known !== undefined ? known.temporal : draft.temporal,
    });
  });
  for (const radio of radios) {
    radio.addEventListener('change', () => {
      if (radio.checked) edit({ ...draft, temporal: radio.value as 'SUM' | 'MEAN' });
    });
  }
  objectSearch.addEventListener('input', () => {
    objectFilter = objectSearch.value;
    repaint();
  });
  addButton.addEventListener('click', () => {
    const view = pickerView(draft, path, variable, host.catalog, store, spanOf);
    if (view.picked === undefined || view.add?.refusal !== undefined) return;
    edit(addOperand(draft, view.picked.operand, units));
  });
  checkButton.addEventListener('click', () => {
    if (checked === undefined || checked.result === null || checked.view.state !== 'works') return;
    const { result, view } = checked;
    const shown = draft;
    // Loaded on the press: it brings Tabulator, which cannot load under Node,
    // where the editor's tests import this module.
    void import('./check-modal').then(({ openCheckMath }) => {
      if (open) {
        openCheckMath(
          shown,
          result,
          view,
          result.operands.map((line) => line?.unit ?? ''),
        );
      }
    });
  });

  let open = true;
  function close(): void {
    if (!open) return;
    open = false;
    backdrop.remove();
    document.removeEventListener('keydown', onKey, true);
    if (opener !== null && opener.isConnected) opener.focus();
  }
  // Capture phase, as the other dialogs: the app's own keydown owner must not
  // also act on an Escape meant for this, nor on a key pressed on one of the
  // editor's buttons or lists (a "2" would maximise a pane behind the modal).
  /** A dialog opened above the editor (the Import Dialog, from a file drop)
   * keeps its own keys. */
  function topmost(): boolean {
    const open = Array.from(document.body.children).filter((node) =>
      node.classList.contains('modal-backdrop'),
    );
    return open[open.length - 1] === backdrop;
  }
  function onKey(event: KeyboardEvent): void {
    if (!topmost()) return;
    if (event.key === 'Escape') {
      event.stopPropagation();
      close();
    } else if (!(event.target instanceof Node && backdrop.contains(event.target))) {
      event.stopPropagation();
    }
  }
  // A key pressed inside the modal reaches its own control, then stops here.
  backdrop.addEventListener('keydown', (event) => event.stopPropagation());
  // A load that finished under the editor is shown on the next touch, not the
  // next edit.
  backdrop.addEventListener(
    'pointerdown',
    () => {
      if (store.rev() !== seenRev) repaint();
    },
    true,
  );
  // A drag of an x chip is no file drop: the "Drop GridView CSV" cover stays down.
  for (const kind of ['dragenter', 'dragleave', 'dragover'] as const) {
    backdrop.addEventListener(kind, (event) => {
      if (!event.dataTransfer?.types.includes('Files')) event.stopPropagation();
    });
  }
  cancel.addEventListener('click', close);
  backdrop.addEventListener('mousedown', (event) => {
    if (event.target !== backdrop) return;
    // The press would otherwise take focus off the confirm it opens.
    event.preventDefault();
    if (!draftChanged(opened, draft)) close();
    else void confirmDiscard().then((discard) => discard && close());
  });

  save.addEventListener('click', () => {
    const def = draftDef(draft);
    if (store.rev() !== seenRev) repaint();
    if (def === null || save.disabled || changedSinceOpen()) return;
    // A Custom unit that is a listed one keeps that unit's rule for totals.
    const listed = draft.custom ? units.find((choice) => choice.unit === def.unit) : undefined;
    const stored = listed !== undefined ? { ...def, temporal: listed.temporal } : def;
    try {
      const calc = draft.id !== undefined ? store.replace(draft.id, stored) : store.add(stored);
      engine.forget(calc.id);
      for (const id of store.dependents(calc.id)) engine.forget(id);
      close();
      host.saved(calc);
    } catch (error) {
      saveError = error instanceof Error ? error.message : String(error);
      repaint();
    }
  });

  document.addEventListener('keydown', onKey, true);
  if (draft.selected !== null) seedPath(draft.selected);
  repaint();
  document.body.appendChild(backdrop);
  (existing === undefined ? nameInput : formulaInput).focus();
}
