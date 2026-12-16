// src/ui/filter-rail.ts
//
// The section's hour-filter rail: the year chips, the date strip, the
// hour/day/season/TOU chips, the Conditional choice, each filter's clear,
// "Clear all filters" and the collapsed Filters title naming what is on.
//
// **The rail is the app's, not a kind's.** Its filters scope every kind's
// browse tab and every pane, so nothing here may read a table or hide when
// one kind has none: a bus-only study still needs its hours filtered.
//
// **The year chips are the loaded years**, so the group shows only when there
// are two to choose between. A chosen year that stops being loaded is
// dropped by the caller (`yearsStillLoaded`), not here: the rail holds no
// filter state.
//
// **The Conditional section draws a view it is handed** (`ConditionView`,
// composed by `condition-view.ts`) and reads no store or table. Its list is
// rebuilt only when the entries change, so a click that turns one on keeps the
// focus and the scroll of the list it was made in. Every name, formula and
// reason in it comes from a bundle and is written as text.

import { DAY_NAMES, SEASON_NAMES, TOU_LABELS, type YearSpan } from '../model/calendar';
import type { RailChange, RailFilters } from '../model/types';
import { createChipGrid } from './chips';
import { createDateStrip } from './date-strip';
import type { ConditionView } from './condition-view';
import { within } from './dom';

/** The Conditional section's two buttons. */
export interface ConditionActions {
  /** "New condition…". */
  onNew(): void;
  /** "Edit…" on the Condition that is on. */
  onEdit(id: string): void;
}

/** No Condition to choose and none on, for a rail not shown a Calculation. */
export const NO_CONDITION_VIEW: ConditionView = Object.freeze({
  entries: [],
  detail: null,
  intro: null,
  canCreate: false,
});

export interface FilterRail {
  /** `spans`: the loaded Cases' spans, for the date strip. `years`: every
   * year they cover, ascending, for the year chips. `condition`: the
   * Conditional section's content. */
  render(
    query: { readonly filters: RailFilters; readonly conditionId: string | null },
    spans: readonly YearSpan[],
    years: readonly number[],
    condition: ConditionView,
  ): void;
  /** Clear every filter at once, as "Clear all filters" and the `r` key do. */
  reset(): void;
}

/** Each filter by its rail label, in rail order, for the collapsed title. */
const FILTER_NAMES: Record<keyof RailFilters | 'conditionId', string> = {
  years: 'Years',
  dates: 'Dates',
  hoursOfDay: 'Hour',
  daysOfWeek: 'Day',
  seasons: 'Season',
  conditionId: 'Conditional',
  tou: 'TOU',
};

/** Wire the rail inside `root` (one section clone). Called once per page. */
export function createFilterRail(
  root: HTMLElement,
  onFiltersChange: (patch: RailChange) => void,
  conditional: ConditionActions,
): FilterRail {
  const yearGroup = within(root, '[data-el="year-group"]');
  const yearChips = createChipGrid<number>(within(root, '[data-el="year-chips"]'), [], (next) =>
    onFiltersChange({ years: next }),
  );
  const dateStrip = createDateStrip(within(root, '[data-el="date-strip"]'), (dates) =>
    onFiltersChange({ dates }),
  );
  const hourChips = createChipGrid(
    within(root, '[data-el="hour-chips"]'),
    Array.from({ length: 24 }, (_, i) => ({ value: i + 1, label: String(i + 1) })),
    (next) => onFiltersChange({ hoursOfDay: next }),
  );
  const dayChips = createChipGrid(
    within(root, '[data-el="day-chips"]'),
    DAY_NAMES.map((label, index) => ({ value: index, label })),
    (next) => onFiltersChange({ daysOfWeek: next }),
  );
  const seasonChips = createChipGrid(
    within(root, '[data-el="season-chips"]'),
    SEASON_NAMES.map((name) => ({ value: name as string, label: name })),
    (next) => onFiltersChange({ seasons: next }),
  );
  const touChips = createChipGrid(
    within(root, '[data-el="tou-chips"]'),
    TOU_LABELS.map((name) => ({ value: name as string, label: name })),
    (next) => onFiltersChange({ tou: next }),
  );

  // ------------------------------------------------------------ Conditional
  const condIntro = within(root, '[data-el="cond-intro"]');
  const condList = within(root, '[data-el="cond-list"]');
  const condDetail = within(root, '[data-el="cond-detail"]');
  const condNew = within<HTMLButtonElement>(root, '[data-el="cond-new"]');
  let condShown: readonly { id: string; on: boolean }[] = [];
  let listSig = '';
  let detailSig = '';
  condNew.addEventListener('click', () => conditional.onNew());
  // One button for the section's life: the editor gives focus back to the
  // button that opened it, after a save has repainted the facts around it.
  const condEdit = document.createElement('button');
  condEdit.type = 'button';
  condEdit.className = 'cond-link';
  condEdit.textContent = 'Edit…';
  condEdit.addEventListener('click', () => {
    const on = condShown.find((entry) => entry.on);
    if (on) conditional.onEdit(on.id);
  });

  /** One choice, radio semantics: the arrows move it, and pressing the one
   * that is on turns it off, which a bare radio cannot say. */
  function choice(id: string, name: string): HTMLElement {
    const row = document.createElement('label');
    row.className = 'cond-item';
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'cond-choice';
    radio.className = 'cond-radio';
    radio.dataset.id = id;
    const isOn = () => condShown.find((entry) => entry.id === id)?.on === true;
    radio.addEventListener('click', () => onFiltersChange({ conditionId: isOn() ? null : id }));
    // Space on a checked radio makes no click. On keyup, where the browser
    // makes one: turned off on keydown, the keyup would turn it on again.
    radio.addEventListener('keyup', (event) => {
      if (event.key !== ' ' || !isOn()) return;
      event.preventDefault();
      onFiltersChange({ conditionId: null });
    });
    const text = document.createElement('span');
    text.className = 'cond-name';
    text.textContent = name;
    text.title = name;
    row.append(radio, text);
    return row;
  }

  function paintCondition(view: ConditionView, chosen: string | null): void {
    condShown = view.entries;
    condIntro.hidden = view.intro === null;
    condIntro.textContent = view.intro ?? '';
    condList.hidden = view.entries.length === 0;
    condNew.hidden = !view.canCreate;
    const sig = JSON.stringify(view.entries.map((entry) => [entry.id, entry.name]));
    if (sig !== listSig) {
      listSig = sig;
      const held = document.activeElement as HTMLElement | null;
      const focused =
        held !== null && held !== undefined && condList.contains(held)
          ? held.dataset.id
          : undefined;
      const scrolled = condList.scrollTop;
      condList.replaceChildren(...view.entries.map((entry) => choice(entry.id, entry.name)));
      condList.scrollTop = scrolled;
      if (focused !== undefined) {
        Array.from(condList.querySelectorAll<HTMLInputElement>('.cond-radio'))
          .find((radio) => radio.dataset.id === focused)
          ?.focus();
      }
    }
    for (const radio of condList.querySelectorAll<HTMLInputElement>('.cond-radio')) {
      radio.checked = radio.dataset.id === chosen;
    }
    const detail = view.detail;
    const detailNow = JSON.stringify(detail);
    if (detailNow === detailSig) return;
    detailSig = detailNow;
    condDetail.hidden = detail === null;
    if (detail === null) {
      condDetail.replaceChildren();
      return;
    }
    const line = (className: string, text: string) => {
      const node = document.createElement('div');
      node.className = className;
      node.textContent = text;
      return node;
    };
    const parts: HTMLElement[] = [];
    if (detail.formula !== '') parts.push(line('cond-formula', detail.formula));
    for (const { x, text } of detail.xs) parts.push(line('cond-x', `x${x} = ${text}`));
    if (detail.refusal !== undefined) parts.push(line('cond-refusal', detail.refusal));
    else {
      parts.push(line('cond-fact cond-counts', detail.counts ?? ''));
      for (const text of [detail.blanks, detail.testedOn, detail.leap]) {
        if (text !== undefined) parts.push(line('cond-fact', text));
      }
    }
    if (detail.canEdit) parts.push(condEdit);
    const held = document.activeElement === condEdit;
    condDetail.replaceChildren(...parts);
    if (held) condEdit.focus();
  }

  function reset(): void {
    onFiltersChange({
      years: null,
      dates: null,
      hoursOfDay: null,
      daysOfWeek: null,
      seasons: null,
      tou: null,
      conditionId: null,
    });
  }

  within(root, '[data-el="reset-filters-btn"]').addEventListener('click', reset);

  // Per-filter clear, one delegated listener. Clearing commits the same null
  // "no constraint" a full chip selection does (src/model/types.ts).
  const filtersSection = within(root, '[data-el="filters-section"]');
  const filtersOn = within(root, '[data-el="filters-on"]');
  filtersSection.addEventListener('click', (event) => {
    const key = (event.target as HTMLElement).closest<HTMLElement>('.filter-clear')?.dataset.filter;
    if (!key) return;
    // The clear sits on its filter's fold line: it clears, and folds nothing.
    event.preventDefault();
    onFiltersChange({ [key]: null } as RailChange);
  });

  return {
    reset,
    render(query, spans, years, condition) {
      yearGroup.hidden = years.length <= 1;
      yearChips.render(
        query.filters.years,
        years.map((year) => ({ value: year, label: String(year) })),
      );
      dateStrip.render(query.filters.dates, spans, query.filters.years);
      hourChips.render(query.filters.hoursOfDay);
      dayChips.render(query.filters.daysOfWeek);
      seasonChips.render(query.filters.seasons);
      touChips.render(query.filters.tou);
      paintCondition(condition, query.conditionId);
      const isOn = (key: keyof typeof FILTER_NAMES) =>
        key === 'conditionId' ? query.conditionId !== null : query.filters[key] !== null;
      for (const button of filtersSection.querySelectorAll<HTMLButtonElement>('.filter-clear')) {
        button.disabled = !isOn(button.dataset.filter as keyof typeof FILTER_NAMES);
      }
      const on = (Object.keys(FILTER_NAMES) as (keyof typeof FILTER_NAMES)[])
        .filter(isOn)
        .map((key) => FILTER_NAMES[key]);
      filtersOn.textContent = on.length === 0 ? '' : `· ${on.join(', ')}`;
    },
  };
}
