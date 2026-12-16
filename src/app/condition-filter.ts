// src/app/condition-filter.ts
//
// The hour filters as everything but the rail reads them: the rail's choices
// with the chosen Condition resolved into hours. The query holds choices only
// (`RailFilters` and an id), so what a Condition keeps can never outlive the
// tables and the formula it was worked out from.
//
//   * **The same object comes back while nothing moved.** Consumers compare it
//     by identity (`datesClearedOf` in `./render-frame.ts`), and it is read at
//     every draw.
//   * **A Condition that cannot be found keeps nothing**, like one that cannot
//     be worked out: every hour under a filter that is on would be a wrong
//     chart.
//   * **Operands never come through here.** They resolve under `NO_FILTERS`,
//     so a Condition is tested over every hour and cannot depend on itself.

import { hoursOf } from '../calc/condition';
import type { CalculationEngine } from '../calc/engine';
import type { CalculationStore } from '../calc/model';
import { YEAR_SLOT_HOURS, YEARLESS } from '../model/calendar';
import type { Filters, HourCondition, RailFilters } from '../model/types';

export interface FiltersNowHost {
  store: Pick<CalculationStore, 'get' | 'list' | 'rev'>;
  engine: Pick<CalculationEngine, 'result'>;
  caseLabel(caseId: string): string;
  /** The rail's choices, replaced and never mutated. */
  filters(): RailFilters;
  /** The Calculation chosen as the Condition, or null. */
  conditionId(): string | null;
}

/** A chosen Calculation that is no longer in the store. */
const goneCondition = (id: string): HourCondition => ({
  id,
  name: '(deleted)',
  testedOn: '',
  span: YEARLESS,
  keep: new Uint8Array(YEAR_SLOT_HOURS),
  key: 'gone',
  refusal: 'its Calculation is no longer here; clear the filter.',
});

export function createFiltersNow(host: FiltersNowHost): () => Filters {
  const { store, engine } = host;
  let held:
    | {
        readonly rail: RailFilters;
        readonly id: string | null;
        readonly rev: number;
        readonly key: string | undefined;
        /** Whether a Case the Condition names now reads otherwise. */
        readonly reworded: () => boolean;
        readonly filters: Filters;
      }
    | undefined;

  return () => {
    const rail = host.filters();
    const id = host.conditionId();
    const result = id === null ? undefined : engine.result(id);
    const rev = id === null ? 0 : store.rev();
    if (
      held !== undefined &&
      held.rail === rail &&
      held.id === id &&
      held.rev === rev &&
      held.key === result?.key &&
      !held.reworded()
    ) {
      return held.filters;
    }

    // A result's key moves with everything `testedOn` states but, when it is
    // refused, the Cases' names: its key is then its refusal alone.
    const labels = new Map<string, string>();
    const calc = id === null ? undefined : store.get(id);
    let condition: HourCondition | null = null;
    if (id !== null) {
      condition =
        calc === undefined || result === undefined
          ? goneCondition(id)
          : hoursOf(
              calc,
              result,
              store,
              (caseId) => {
                const label = host.caseLabel(caseId);
                labels.set(caseId, label);
                return label;
              },
              (under) => engine.result(under),
            );
    }
    held = {
      rail,
      id,
      rev,
      key: result?.key,
      reworded: () => [...labels].some(([caseId, label]) => host.caseLabel(caseId) !== label),
      filters: Object.freeze({ ...rail, condition }),
    };
    return held.filters;
  };
}
