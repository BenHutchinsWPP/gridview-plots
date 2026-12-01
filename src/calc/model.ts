// src/calc/model.ts
//
// What a Calculation is and the store that holds them: definitions, ids,
// dependency answers (who uses whom, what would loop, how deep a chain is) and
// the one place a save is judged. It knows nothing of tables or planes; the
// engine turns a definition into hours. `adopt` is the restore path: it keeps
// every entry at its index, however broken, and leaves refusing to the engine,
// so a bundle never loses or reorders a Calculation.

import type { BrowseRowRef } from '../ui/browse-model';
import { withRowId } from '../ui/browse-model';
import { CALC_MAX_CHAIN, CALC_MAX_OPERANDS, formulaNames, type ExprNode } from './expr';
import { CALC_KIND, calcSlotKey } from './ids';

/** One picked series: an entity row or a whole, live group row, raw. */
export interface SeriesOperand {
  readonly caseId: string;
  /** The Case's name at pick time; names a broken operand. */
  readonly caseName: string;
  /** A TableKind token. */
  readonly kind: string;
  readonly slotKey: string;
  readonly variable: string;
  readonly unit: string;
  readonly entity: string | number;
  readonly label?: string;
  /** With `groupValue`: a group row; never `members`. */
  readonly groupBy?: string;
  readonly groupValue?: string;
}
export type Operand = { readonly series: SeriesOperand } | { readonly calculation: string };
export type Temporal = 'SUM' | 'MEAN';
export interface CalculationDef {
  /** Trimmed, non-empty, unique ignoring case. */
  readonly name: string;
  /** `''` is "ratio, no unit". */
  readonly unit: string;
  /** Whether a sum over hours is meaningful. */
  readonly temporal: Temporal;
  /** x1..xn in order. */
  readonly operands: readonly Operand[];
  /** Null only when `problem` is set. */
  readonly formula: ExprNode | null;
  /** A restored entry this build could not read. */
  readonly problem?: string;
  /** That entry as saved, written back unchanged. */
  readonly raw?: unknown;
}
export interface Calculation extends CalculationDef {
  readonly id: string;
  /** Moves on every replace of this one, and never repeats within a store. */
  readonly rev: number;
}
export interface CalculationStore {
  /** Creation order = manifest order. */
  list(): readonly Calculation[];
  get(id: string): Calculation | undefined;
  /** Why not, or undefined. */
  canSave(def: CalculationDef, id?: string): string | undefined;
  /** Throws `canSave`'s reason. */
  add(def: CalculationDef): Calculation;
  replace(id: string, def: CalculationDef): Calculation;
  remove(id: string): { readonly removed: true } | { readonly refused: string };
  usedBy(id: string): readonly { readonly calc: Calculation; readonly as: readonly number[] }[];
  /** `id` and every Calculation that depends on it. */
  dependents(id: string): ReadonlySet<string>;
  /** A new generation: clears every Calculation, restarts ids at `calc-1` and
   * mints `calc-1..N` in manifest order. Never throws. */
  adopt(
    count: number,
    build: (idAt: (index: number) => string | undefined) => readonly CalculationDef[],
  ): readonly Calculation[];
  /** Moves on every add, replace, remove and adopt, and only grows. */
  rev(): number;
}

/** The Calculation id an operand names, read defensively: a restored operand
 * is whatever the bundle said. */
function calcOperandId(op: Operand): string | undefined {
  const named = (op as { calculation?: unknown } | null)?.calculation;
  return typeof named === 'string' ? named : undefined;
}

export function createCalculationStore(): CalculationStore {
  const calcs = new Map<string, Calculation>();
  let counter = 0;
  let revision = 0;

  const usersOf = (id: string) => {
    const users: { calc: Calculation; as: number[] }[] = [];
    for (const calc of calcs.values()) {
      const as: number[] = [];
      calc.operands.forEach((op, i) => {
        if (calcOperandId(op) === id) as.push(i + 1);
      });
      if (as.length > 0) users.push({ calc, as });
    }
    return users;
  };

  const dependents = (id: string): ReadonlySet<string> => {
    const seen = new Set<string>([id]);
    const queue = [id];
    while (queue.length > 0) {
      const next = queue.pop()!;
      for (const { calc } of usersOf(next)) {
        if (!seen.has(calc.id)) {
          seen.add(calc.id);
          queue.push(calc.id);
        }
      }
    }
    return seen;
  };

  /** Chain depth of a stored Calculation: itself plus its deepest Calculation
   * operand. A visiting set cuts a loop a restore may carry. */
  const depthOf = (id: string, visiting: Set<string>, memo: Map<string, number>): number => {
    const known = memo.get(id);
    if (known !== undefined) return known;
    const calc = calcs.get(id);
    if (calc === undefined || visiting.has(id)) return 0;
    visiting.add(id);
    let deepest = 0;
    for (const op of calc.operands) {
      const under = calcOperandId(op);
      if (under !== undefined) deepest = Math.max(deepest, depthOf(under, visiting, memo));
    }
    visiting.delete(id);
    memo.set(id, deepest + 1);
    return deepest + 1;
  };

  /** Longest run of Calculations above `id` (0 for none): how many levels
   * would sit on top of it. */
  const heightAbove = (id: string, visiting: Set<string>, memo: Map<string, number>): number => {
    const known = memo.get(id);
    if (known !== undefined) return known;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    let tallest = 0;
    for (const { calc } of usersOf(id)) {
      tallest = Math.max(tallest, 1 + heightAbove(calc.id, visiting, memo));
    }
    visiting.delete(id);
    memo.set(id, tallest);
    return tallest;
  };

  const canSave = (def: CalculationDef, id?: string): string | undefined => {
    const name = def.name.trim();
    if (name === '') return 'name the Calculation.';
    const lower = name.toLowerCase();
    for (const other of calcs.values()) {
      if (other.id !== id && other.name.trim().toLowerCase() === lower) {
        return `${name} is already a Calculation's name.`;
      }
    }
    if (def.operands.length === 0) return 'pick x1.';
    if (def.formula === null) return 'write a formula.';
    for (const x of formulaNames(def.formula)) {
      if (x > def.operands.length) return `x${x} is not one of its series.`;
    }
    if (def.operands.length > CALC_MAX_OPERANDS) {
      return `it has more than ${CALC_MAX_OPERANDS} series.`;
    }
    const above = id !== undefined ? dependents(id) : new Set<string>();
    for (let i = 0; i < def.operands.length; i++) {
      const under = calcOperandId(def.operands[i]);
      if (under !== undefined && above.has(under)) {
        return `x${i + 1} is a Calculation that uses this one, which would loop.`;
      }
    }
    for (let i = 0; i < def.operands.length; i++) {
      const under = calcOperandId(def.operands[i]);
      if (under !== undefined && !calcs.has(under)) {
        return `x${i + 1} names a Calculation that is gone.`;
      }
    }
    const memo = new Map<string, number>();
    let deepest = 0;
    let deepestX = 0;
    def.operands.forEach((op, i) => {
      const under = calcOperandId(op);
      if (under === undefined) return;
      const depth = depthOf(under, new Set(), memo);
      if (depth > deepest) {
        deepest = depth;
        deepestX = i + 1;
      }
    });
    const mine = deepest + 1;
    const over = id !== undefined ? heightAbove(id, new Set(), new Map()) : 0;
    if (deepestX > 0 && mine + over > CALC_MAX_CHAIN) {
      return `x${deepestX} would make a chain of more than ${CALC_MAX_CHAIN} Calculations.`;
    }
    return undefined;
  };

  const stamp = (id: string, def: CalculationDef): Calculation => ({
    ...def,
    // A restored entry may be anything; keep it and let the engine refuse it.
    name: typeof def.name === 'string' ? def.name.trim() : String(def.name ?? ''),
    operands: Array.isArray(def.operands) ? def.operands : [],
    id,
    rev: ++revision,
  });

  return {
    list: () => [...calcs.values()],
    get: (id) => calcs.get(id),
    canSave,
    add(def) {
      const why = canSave(def);
      if (why !== undefined) throw new Error(why);
      const calc = stamp(`calc-${++counter}`, def);
      calcs.set(calc.id, calc);
      revision++;
      return calc;
    },
    replace(id, def) {
      if (!calcs.has(id)) throw new Error(`no Calculation ${id}.`);
      const why = canSave(def, id);
      if (why !== undefined) throw new Error(why);
      const calc = stamp(id, def);
      calcs.set(id, calc);
      revision++;
      return calc;
    },
    remove(id) {
      const calc = calcs.get(id);
      if (calc === undefined) return { removed: true };
      const users = usersOf(id);
      if (users.length > 0) {
        const used = users
          .map(({ calc: user, as }) => `${user.name} (as ${as.map((x) => `x${x}`).join(', ')})`)
          .join(', ');
        const one = users.length === 1;
        return {
          refused:
            `${calc.name} cannot be deleted. Used by: ${used}. ` +
            `Delete ${one ? 'that' : 'those'} first, or edit ${one ? 'it' : 'them'} to use something else.`,
        };
      }
      calcs.delete(id);
      revision++;
      return { removed: true };
    },
    usedBy: usersOf,
    dependents,
    adopt(count, build) {
      const idAt = (index: number) =>
        Number.isInteger(index) && index >= 0 && index < count ? `calc-${index + 1}` : undefined;
      const defs = build(idAt);
      calcs.clear();
      counter = 0;
      for (const def of defs) {
        const calc = stamp(`calc-${++counter}`, def);
        calcs.set(calc.id, calc);
      }
      revision++;
      return [...calcs.values()];
    },
    rev: () => revision,
  };
}

/** A series operand as the browse row it was picked from: the engine's
 * `resolveOperand` and the editor's lookups find it by this ref. */
export function operandRef(op: SeriesOperand): BrowseRowRef {
  return withRowId({
    kind: op.kind,
    caseId: op.caseId,
    slotKey: op.slotKey,
    entity: op.entity,
    ...(op.label !== undefined ? { label: op.label } : {}),
    variable: op.variable,
    unit: op.unit,
    axisIndex: -1,
    ...(op.groupBy !== undefined ? { groupBy: op.groupBy } : {}),
    ...(op.groupValue !== undefined ? { groupValue: op.groupValue } : {}),
  });
}

/** A Calculation's row on every tab and in every pin. Its id carries neither
 * name nor unit, so a rename or a unit change keeps every pin. */
export function calculationRef(calc: Calculation, index: number, perUnit: boolean): BrowseRowRef {
  return {
    id: calcSlotKey(calc.id) + (perUnit ? ' | p.u.' : ''),
    kind: CALC_KIND,
    caseId: '',
    slotKey: calcSlotKey(calc.id),
    entity: calc.id,
    label: calc.name,
    variable: calc.unit,
    unit: perUnit ? '%' : calc.unit,
    axisIndex: index,
    ...(perUnit ? { perUnit: true } : {}),
  };
}
