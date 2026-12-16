// src/app/calculations.ts
//
// The root's Calculations half: what the drawer's Calculations tab does when
// a button is pressed, and how the pins that name a Calculation follow its
// definition. It is handed the store, the engine and the drawer's
// operations, never the root's state, and holds only a scratch for the
// statistics.
//
//   * **Delete is refused by the store, said on the tab's notes line.** A
//     Calculation another one reads cannot go; the reason names who reads it.
//   * **So is deleting the Condition that is on**: its hours would go with it,
//     and every line under it.
//   * **Both pin variants of a Calculation go with it** (`p.u.` and own),
//     since either would draw a line from nothing.
//   * **A pin's row id never changes with a definition**, so a rename or a
//     unit change keeps the pin and its colour and rewrites only what the
//     pin shows. Only a unit change says `rescaled`: the Selected tab's
//     statistic bounds belong to the units its cells show.
//   * **Statistics are drawn into a scratch of this module's own**, so no
//     pane's buffers move. It is grown to the longest plane and handed out
//     in exact lengths, since a mask over a longer buffer would count its
//     stale tail.

import { calcIdOf, CALC_TAB_ID, isCalculationRef } from '../calc/ids';
import { calculationLine, type CalculationEngine } from '../calc/engine';
import { PERCENT } from '../series/range';
import { calculationRef, type CalculationStore } from '../calc/model';
import {
  buildCalculationTab,
  calculationTabSignature,
  type CalculationTabInput,
} from '../calc/ui/tab';
import type { Filters } from '../model/types';
import { createSeriesBuffers, type SeriesBuffers } from '../series/model';
import {
  isCountStat,
  statFields,
  STAT_COLUMNS,
  type BrowseRowRef,
  type SelectionEntry,
  type StatFields,
} from '../ui/browse-model';
import type { BrowseTabSource } from '../ui/browse-drawer';
import type { DeclaredTab } from './browse-tabs';

export interface CalculationsHost {
  store: CalculationStore;
  engine: CalculationEngine;
  hasCases(): boolean;
  filters(): Filters;
  /** The Calculation chosen as the Condition, or null. */
  conditionId(): string | null;
  pinned(): readonly SelectionEntry[];
  /** The drawer's `replacePins`. */
  replacePins(entries: readonly SelectionEntry[], rescaled: boolean): void;
  /** The Calculations tab's notes line (the drawer's `showNotice`). */
  notice(text: string | null): void;
  /** The session notes channel. */
  say(lines: readonly string[]): void;
  render(): void;
  /** Opens the editor on a Calculation (`id`), or a new one; `focus` is the
   * series to fix. */
  openEditor(request: {
    readonly id?: string;
    readonly focus?: number;
    /** The rail's "New condition…" / "Edit…": saving turns it on. */
    readonly condition?: boolean;
  }): void;
}

/** The drawn line's "% of range" reads 0..100; a tab's ratio cells read 0..1
 * (the cell shows them as a percent), as every kind's tab does. Counts stay. */
function asRatios(fields: StatFields): StatFields {
  const out: Record<string, number> = { ...fields };
  for (const stat of STAT_COLUMNS) {
    if (!isCountStat(stat.key)) out[stat.field] = fields[stat.field] / PERCENT;
  }
  return out as unknown as StatFields;
}

/** Whether any Case holds a table. A Case a refused attach left empty has
 * nothing to pick from, and must not bring the tab up on its own: the drawer
 * would open on it and stay there when a good drop follows. */
export function anyCaseHoldsTable(
  cases: readonly { readonly tables: ReadonlyMap<string, unknown> }[],
): boolean {
  return cases.some((entry) => entry.tables.size > 0);
}

export interface Calculations {
  declareTab(): DeclaredTab<BrowseTabSource['build']>;
  /** 'new', 'edit', 'fix:<k>' or 'delete'; a row action carries its row. */
  act(actionId: string, ref?: BrowseRowRef): void;
  /** After any store change: the pins follow the definitions. */
  refreshPins(): void;
}

export function createCalculations(host: CalculationsHost): Calculations {
  const { store, engine } = host;

  let scratch: SeriesBuffers | undefined;
  /** Buffers of exactly `hours`, views over the one grown scratch. */
  function buffersOf(hours: number): SeriesBuffers {
    if (!scratch || scratch.series.length < hours) scratch = createSeriesBuffers(hours);
    return {
      series: scratch.series.subarray(0, hours),
      display: scratch.display.subarray(0, hours),
      mask: scratch.mask.subarray(0, hours),
      gathered: scratch.gathered.subarray(0, hours),
    };
  }

  function statsOf(id: string, perUnit: boolean): StatFields | null {
    const calc = store.get(id);
    const result = calc && engine.result(id);
    if (!calc || !result?.ok) return null;
    const line = calculationLine(
      calc,
      result,
      host.filters(),
      buffersOf(result.plane.length),
      { name: calc.name, detail: calc.name, tableLabel: calc.name, color: '#000000' },
      perUnit,
    );
    if (line.values === null) return null;
    const fields = statFields(line.stats, line.quantiles);
    return perUnit ? asRatios(fields) : fields;
  }

  function inputFor(perUnit: boolean): CalculationTabInput {
    return {
      calcs: store.list(),
      results: (id) => engine.result(id),
      filters: host.filters(),
      perUnit,
      hasCases: host.hasCases(),
      statsOf: (id) => statsOf(id, perUnit),
    };
  }

  function remove(ref: BrowseRowRef | undefined): void {
    const id = ref && calcIdOf(ref);
    const calc = id === undefined ? undefined : store.get(id);
    if (id === undefined || !calc) return;
    if (id === host.conditionId()) {
      host.notice('It is the Conditional filter now. Clear the filter first.');
      return;
    }
    const outcome = store.remove(id);
    if ('refused' in outcome) {
      host.notice(outcome.refused);
      return;
    }
    engine.forget(id);
    const kept = host.pinned().filter((entry) => calcIdOf(entry.ref) !== id);
    if (kept.length !== host.pinned().length) host.replacePins(kept, false);
    // The Calculations after it moved up one place.
    api.refreshPins();
    host.say([`Deleted ${calc.name}.`]);
    host.render();
  }

  const api: Calculations = {
    declareTab() {
      const calcs = store.list();
      const hasCases = host.hasCases();
      return {
        id: CALC_TAB_ID,
        label: 'Calculations',
        offersRange: true,
        scope: {
          // A marker only: it says whether the tab shows. The list is in the
          // signature, since it is empty with Cases and no Calculation yet.
          tables: hasCases || calcs.length > 0 ? [CALC_TAB_ID] : [],
          variables: [],
          variable: '',
          signature: calculationTabSignature({ ...inputFor(false), statsOf: () => null }),
        },
        build: (_groupBy, perUnit) => buildCalculationTab(inputFor(perUnit === true)),
      };
    },

    act(actionId, ref) {
      if (actionId === 'new') {
        host.openEditor({});
      } else if (actionId === 'edit') {
        const id = ref && calcIdOf(ref);
        if (id !== undefined) host.openEditor({ id });
      } else if (actionId.startsWith('fix:')) {
        const id = ref && calcIdOf(ref);
        const focus = Number(actionId.slice(4));
        if (id !== undefined && Number.isInteger(focus)) host.openEditor({ id, focus });
      } else if (actionId === 'delete') {
        remove(ref);
      }
    },

    refreshPins() {
      const calcs = store.list();
      let changed = false;
      let rescaled = false;
      const next: SelectionEntry[] = [];
      for (const entry of host.pinned()) {
        if (!isCalculationRef(entry.ref)) {
          next.push(entry);
          continue;
        }
        const index = calcs.findIndex((calc) => calc.id === calcIdOf(entry.ref));
        if (index < 0) {
          changed = true;
          continue;
        }
        const ref = calculationRef(calcs[index], index, entry.ref.perUnit === true);
        const was = entry.ref;
        if (
          ref.label !== was.label ||
          ref.variable !== was.variable ||
          ref.unit !== was.unit ||
          ref.axisIndex !== was.axisIndex
        ) {
          changed = true;
          if (ref.unit !== was.unit) rescaled = true;
          next.push({ ...entry, ref });
        } else {
          next.push(entry);
        }
      }
      if (changed) host.replacePins(next, rescaled);
    },
  };
  return api;
}
