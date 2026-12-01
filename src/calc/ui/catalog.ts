// src/calc/ui/catalog.ts
//
// What the Calculation editor may pick from, as data: the Cases, each Case's
// tables, a table's objects, and an object's variables. It is the one seam
// between the editor and the table kinds: `src/app/browse-wiring.ts` builds an
// `OperandCatalog` from the kinds' own retarget answers, so the editor imports
// no kind and a group operand is named by its group, never by its members (a
// Calculation follows group edits).

import type { YearSpan } from '../../model/calendar';
import type { SeriesOperand } from '../model';

export interface PickCase {
  readonly id: string;
  /** The Case's name; it is what an operand records to name a missing Case. */
  readonly name: string;
  readonly label: string;
  readonly span: YearSpan;
}
/** A kind's tab as the drawer names it: `generator-groups`, `Generator Groups`. */
export interface PickTable {
  readonly id: string;
  readonly label: string;
}
export interface PickObject {
  readonly key: string;
  readonly label: string;
  readonly group: boolean;
  /** `3 members` for a group. */
  readonly detail?: string;
  /** Why nothing under this object can be picked: a group with no data in the
   * Case, or whose every quantity its kind will not sum. */
  readonly refusal?: string;
}
export interface PickVariable {
  readonly variable: string;
  readonly unit: string;
  /** Ready to store: no `members`, the slot key of the table that holds it. */
  readonly operand: SeriesOperand;
  /** Why it cannot be added, though it is listed: two tables of the Case hold
   * it, so it names no one series. */
  readonly refusal?: string;
}
export interface OperandCatalog {
  cases(): readonly PickCase[];
  /** The kind tabs the Case holds, each entity tab then its groups tab. */
  tables(caseId: string): readonly PickTable[];
  objects(caseId: string, tableId: string): readonly PickObject[];
  variables(caseId: string, tableId: string, objectKey: string): readonly PickVariable[];
  /** A kind's table as the drawer names it (`Generator`, `Generator Groups`),
   * for a row whose Case may be gone. */
  tableLabel(kind: string, group: boolean): string;
}
