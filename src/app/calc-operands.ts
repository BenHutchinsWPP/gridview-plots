// src/app/calc-operands.ts
//
// How a Calculation's series operand is read and how its staleness is keyed:
// the two halves of the engine host that touch tables. The root hands in the
// draw (an operand is resolved raw, through a scratch pool of its own, never a
// drawn one), the table lookup of each kind, the group revisions and the
// lookups. It holds no state.
//
// **The key is built from the same lookup the resolver reads**, in the
// operand's own kind only: an Area table is found by its Case alone, so a
// stale slot key on an Area operand cannot key it on a table it does not
// draw from, and a re-drop would then leave a stale plane.

import type { OperandLine } from '../calc/engine';
import type { SeriesOperand } from '../calc/model';
import { operandRef } from '../calc/model';
import type { YearSpan } from '../model/calendar';
import type { CaseSeries } from '../ui/charts';
import type { Draw } from './draw';

export interface CalcOperandHost {
  /** The draw of one row, raw: no hour filter, a scratch pool of its own. */
  resolve(draw: Draw): CaseSeries | null;
  /** Every kind this build knows. */
  kinds: readonly string[];
  /** The table `resolve` reads for a kind, Case and slot key: the draw's own
   * lookup (`tableOfKind`), never a second search. */
  tableOf(kind: string, caseId: string, slotKey: string): object | undefined;
  /** A Case's years, for a line that states none. */
  spanOfCase(caseId: string): YearSpan;
  /** One string that moves exactly when any kind's group map does. */
  groupsRev(): string;
  /** The loaded lookups by variant, compared by object. */
  lookups(): ReadonlyMap<string, object>;
  /** A stable number per object. */
  identityOf(value: object): number;
}

export const UNKNOWN_KIND_REFUSAL = 'it is from a table kind this build does not know.';

export function createCalcOperands(host: CalcOperandHost): {
  resolveOperand(op: SeriesOperand): OperandLine | { readonly refusal: string } | null;
  operandKey(op: SeriesOperand): string;
} {
  return {
    resolveOperand(op) {
      if (!host.kinds.includes(op.kind)) return { refusal: UNKNOWN_KIND_REFUSAL };
      const line = host.resolve({ ref: operandRef(op), color: '#000000', dashed: false });
      if (line === null) return null;
      if (line.values === null) return { refusal: line.refusal ?? 'refused' };
      return {
        values: line.values,
        // A kind line's years are its facets'; only a Calculation line has `span`.
        span: line.facets?.years ?? host.spanOfCase(op.caseId),
        unit: line.unit,
        warnings: line.warnings,
      };
    },
    operandKey(op) {
      const table = host.tableOf(op.kind, op.caseId, op.slotKey);
      const parts = [table ? String(host.identityOf(table)) : 'gone'];
      if (op.groupBy !== undefined) {
        parts.push(
          host.groupsRev(),
          [...host.lookups()]
            .map(([variant, list]) => `${variant}#${host.identityOf(list)}`)
            .join(','),
        );
      }
      return parts.join('|');
    },
  };
}
