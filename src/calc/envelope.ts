// src/calc/envelope.ts
//
// How Calculations ride in a bundle: written by index (a Case or another
// Calculation is a position in the manifest, never an id, since a restore
// mints fresh ids), read without ever throwing, and put back on the Cases a
// restore made. A bundle is untrusted input, so every entry is checked field
// by field and an entry this build cannot read still keeps its place: indexes
// must not shift, and a newer build's formula must survive a round trip
// through this one. Such an entry is written back as it was read; only the
// `case` and `calculation` index fields of an entry whose operands were read
// are remapped, because those indexes point into the manifest it came from
// and would name other series once a Case or Calculation ahead of it is gone.
// When its operands could not be read the entry goes back verbatim and a save
// warning says so, rather than guessing which of its fields are indexes.

import { CALC_MAX_OPERANDS, readSavedFormula, FORMULA_VERSION, type ExprNode } from './expr';
import type { SavedFormula } from './expr';
import type {
  Calculation,
  CalculationDef,
  CalculationStore,
  Operand,
  SeriesOperand,
} from './model';

/** Entries past this are kept unreadable and never evaluated. */
export const CALC_MAX_COUNT = 500;

/** An unreadable entry nested deeper than this (arrays and objects both
 * count) is not kept as saved: writing it back would recurse past the stack
 * in `JSON.stringify` and make every later save fail. It is kept as a
 * placeholder `{ name, unreadable }` instead. */
export const CALC_RAW_MAX_DEPTH = 256;

/** The placeholders `readEntry` made, so a save writes them as they are and
 * never counts them among the entries kept verbatim. */
const placeholders = new WeakSet<object>();

/** manifest.calculations[i]; i is how operands and pins name it. */
export interface SavedCalculation {
  readonly name: string;
  readonly unit: string;
  readonly temporal: 'SUM' | 'MEAN';
  readonly operands: readonly SavedOperand[];
  readonly formula: SavedFormula;
}
export type SavedOperand =
  | {
      /** Index into manifest.cases; -1: not in this bundle. */
      readonly case: number;
      readonly caseName: string;
      readonly kind: string;
      readonly slotKey: string;
      readonly variable: string;
      readonly unit: string;
      readonly entity: string | number;
      readonly label?: string;
      readonly groupBy?: string;
      readonly groupValue?: string;
    }
  | { readonly calculation: number };

/** What a read gives a restore. An entry this build cannot read keeps its
 * place with `problem` set and the saved entry itself in `raw`. */
export interface ReadCalculation {
  readonly name: string;
  readonly unit: string;
  readonly temporal: 'SUM' | 'MEAN';
  readonly operands: readonly SavedOperand[];
  readonly tree: ExprNode | null;
  /** False: `operands` is [] and `raw.operands` is kept as it was. */
  readonly operandsRead: boolean;
  readonly problem?: string;
  /** Set exactly when `problem` is. */
  readonly raw?: unknown;
}

/** The Cases and Calculations a restore made, in manifest order: what an
 * unreadable entry's verbatim indexes point at. */
export interface RestoredFrom {
  readonly caseIds: readonly string[];
  readonly calcIds: readonly string[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const own = (record: Record<string, unknown>, key: string): unknown =>
  Object.hasOwn(record, key) ? record[key] : undefined;

const fallbackName = (index: number) => `Calculation ${index + 1}`;

// ------------------------------------------------------------------- save

/** One restored operand as it is written: Case by index into `caseIds`
 * (-1 when the Case is gone, `caseName` kept), a Calculation by its place in
 * `calcs`. */
function savedOperand(
  op: Operand,
  caseIds: readonly string[],
  calcIds: readonly string[],
): SavedOperand {
  if ('calculation' in op) return { calculation: calcIds.indexOf(op.calculation) };
  const s = op.series;
  return {
    case: caseIds.indexOf(s.caseId),
    caseName: s.caseName,
    kind: s.kind,
    slotKey: s.slotKey,
    variable: s.variable,
    unit: s.unit,
    entity: s.entity,
    ...(s.label !== undefined ? { label: s.label } : {}),
    ...(s.groupBy !== undefined ? { groupBy: s.groupBy } : {}),
    ...(s.groupValue !== undefined ? { groupValue: s.groupValue } : {}),
  };
}

/** An unreadable entry whose operands were read: its own operands with only
 * the index field replaced, so whatever else a newer build wrote stays. */
function remapRaw(
  calc: Calculation,
  caseIds: readonly string[],
  calcIds: readonly string[],
): unknown {
  const raw = calc.raw;
  if (!isRecord(raw)) return raw;
  const rawOperands = raw.operands;
  if (!Array.isArray(rawOperands) || rawOperands.length !== calc.operands.length) return raw;
  const operands = rawOperands.map((saved, i) => {
    const now = savedOperand(calc.operands[i], caseIds, calcIds);
    if (!isRecord(saved)) return now;
    return 'calculation' in now
      ? { ...saved, calculation: now.calculation }
      : { ...saved, case: now.case };
  });
  return { ...raw, operands };
}

const startsWith = (list: readonly string[], prefix: readonly string[]) =>
  prefix.length <= list.length && prefix.every((id, i) => list[i] === id);

export function saveCalculations(
  calcs: readonly Calculation[],
  caseIds: readonly string[],
  restoredFrom?: RestoredFrom,
): { readonly entries: readonly unknown[]; readonly warnings: readonly string[] } {
  const calcIds = calcs.map((calc) => calc.id);
  // One answer for the whole list, asked once: every unread entry shares it.
  const moved =
    restoredFrom !== undefined &&
    !(startsWith(caseIds, restoredFrom.caseIds) && startsWith(calcIds, restoredFrom.calcIds));
  const kept: string[] = [];
  const entries = calcs.map((calc) => {
    if (calc.problem === undefined) {
      const readable: SavedCalculation = {
        name: calc.name,
        unit: calc.unit,
        temporal: calc.temporal,
        operands: calc.operands.map((op) => savedOperand(op, caseIds, calcIds)),
        formula: { v: FORMULA_VERSION, tree: calc.formula as ExprNode },
      };
      return readable;
    }
    if (typeof calc.raw === 'object' && calc.raw !== null && placeholders.has(calc.raw)) {
      return calc.raw;
    }
    // Operands read: the remap keeps "unchanged" naming the same series.
    if (operandsReadOf(calc)) return remapRaw(calc, caseIds, calcIds);
    // An entry that is not a record names nothing, so nothing can mislead.
    if (moved && isRecord(calc.raw)) kept.push(calc.name);
    return calc.raw;
  });
  const warnings: string[] = [];
  if (kept.length === 1) {
    warnings.push(
      `Calculation “${kept[0]}” is kept as saved, but a Case or Calculation was removed ` +
        `since it was restored, so its series may now name others.`,
    );
  } else if (kept.length > 1) {
    warnings.push(
      `${kept.length} Calculations are kept as saved, but a Case or Calculation was removed ` +
        `since they were restored, so their series may now name others.`,
    );
  }
  return { entries, warnings };
}

/** Whether a stored unreadable entry's operands were read at restore: they
 * are a list the same length as the raw one, which only a clean read leaves. */
function operandsReadOf(calc: Calculation): boolean {
  const raw = calc.raw;
  return (
    isRecord(raw) && Array.isArray(raw.operands) && raw.operands.length === calc.operands.length
  );
}

// ------------------------------------------------------------------- read

function readSeriesOperand(raw: Record<string, unknown>): SavedOperand | undefined {
  const index = own(raw, 'case');
  const text = (key: string) => {
    const value = own(raw, key);
    return typeof value === 'string' ? value : undefined;
  };
  const caseName = text('caseName');
  const kind = text('kind');
  const slotKey = text('slotKey');
  const variable = text('variable');
  const unit = text('unit');
  const entity = own(raw, 'entity');
  if (typeof index !== 'number' || !Number.isInteger(index) || index < -1) return undefined;
  if (
    caseName === undefined ||
    kind === undefined ||
    slotKey === undefined ||
    variable === undefined ||
    unit === undefined
  ) {
    return undefined;
  }
  if (typeof entity !== 'string' && !(typeof entity === 'number' && Number.isFinite(entity))) {
    return undefined;
  }
  const out: Record<string, unknown> = {
    case: index,
    caseName,
    kind,
    slotKey,
    variable,
    unit,
    entity,
  };
  for (const key of ['label', 'groupBy', 'groupValue'] as const) {
    if (!Object.hasOwn(raw, key)) continue;
    const value = text(key);
    if (value === undefined) return undefined;
    out[key] = value;
  }
  return out as SavedOperand;
}

function readOperand(raw: unknown): SavedOperand | undefined {
  if (!isRecord(raw)) return undefined;
  if (Object.hasOwn(raw, 'calculation')) {
    const index = raw.calculation;
    return typeof index === 'number' && Number.isInteger(index) && index >= -1
      ? { calculation: index }
      : undefined;
  }
  return readSeriesOperand(raw);
}

/** A formula problem as the end of "could not be read: …". */
function formulaProblemText(problem: string): string {
  const bare = problem.replace(/\.$/, '');
  if (bare.startsWith('The formula')) return bare;
  if (bare.startsWith('is not a formula')) return 'its formula is not one this build can read';
  return `its formula ${bare}`;
}

/** Whether `raw` nests deeper than `limit`, by an explicit stack: a bundle
 * is untrusted and recursion would be the attack. */
function nestsDeeperThan(raw: unknown, limit: number): boolean {
  const stack: [unknown, number][] = [[raw, 1]];
  while (stack.length > 0) {
    const [value, depth] = stack.pop() as [unknown, number];
    if (typeof value !== 'object' || value === null) continue;
    if (depth > limit) return true;
    for (const child of Object.values(value)) stack.push([child, depth + 1]);
  }
  return false;
}

const CAP_PROBLEM = `more than ${CALC_MAX_COUNT} Calculations in one bundle`;
const DEEP_PROBLEM = 'it nests too deep to keep';

function readEntry(raw: unknown, index: number): ReadCalculation {
  const named =
    isRecord(raw) && typeof own(raw, 'name') === 'string'
      ? (own(raw, 'name') as string)
      : undefined;
  const name = named ?? fallbackName(index);
  const unreadable = (problem: string, operandsRead: boolean, operands: SavedOperand[] = []) => ({
    name,
    unit: isRecord(raw) && typeof own(raw, 'unit') === 'string' ? (own(raw, 'unit') as string) : '',
    temporal:
      isRecord(raw) && own(raw, 'temporal') === 'MEAN' ? ('MEAN' as const) : ('SUM' as const),
    operands,
    tree: null,
    operandsRead,
    problem,
    raw,
  });
  if (nestsDeeperThan(raw, CALC_RAW_MAX_DEPTH)) {
    const placeholder = { name, unreadable: DEEP_PROBLEM };
    placeholders.add(placeholder);
    return { ...unreadable(DEEP_PROBLEM, false), raw: placeholder };
  }
  if (index >= CALC_MAX_COUNT) {
    return unreadable(CAP_PROBLEM, false);
  }
  if (!isRecord(raw)) return unreadable('it is not a Calculation this build can read', false);

  const field = (key: string) => `its ${key} is missing or not the kind of value expected`;
  const rawOperands = own(raw, 'operands');
  let operands: SavedOperand[] | undefined;
  let operandProblem: string | undefined;
  if (!Array.isArray(rawOperands)) {
    operandProblem = field('operands');
  } else if (rawOperands.length > CALC_MAX_OPERANDS) {
    operandProblem = `it has more than ${CALC_MAX_OPERANDS} series`;
  } else {
    const read: SavedOperand[] = [];
    for (let k = 0; k < rawOperands.length; k++) {
      const one = readOperand(rawOperands[k]);
      if (one === undefined) {
        operandProblem = `series x${k + 1} is not one this build can read`;
        break;
      }
      read.push(one);
    }
    if (operandProblem === undefined) operands = read;
  }
  if (operandProblem !== undefined) return unreadable(operandProblem, false);

  const unit = own(raw, 'unit');
  if (typeof unit !== 'string') return unreadable(field('unit'), true, operands);
  if (named === undefined) return unreadable(field('name'), true, operands);
  const temporal = own(raw, 'temporal');
  if (temporal !== 'SUM' && temporal !== 'MEAN') {
    return unreadable(field('temporal'), true, operands);
  }
  const formula = readSavedFormula(own(raw, 'formula'));
  if ('problem' in formula) {
    return unreadable(formulaProblemText(formula.problem), true, operands);
  }
  return {
    name,
    unit,
    temporal,
    operands: operands as SavedOperand[],
    tree: formula.tree,
    operandsRead: true,
  };
}

export function readSavedCalculations(raw: unknown): {
  readonly entries: readonly ReadCalculation[];
  readonly warnings: readonly string[];
} {
  if (raw === undefined) return { entries: [], warnings: [] };
  if (!Array.isArray(raw)) {
    return {
      entries: [],
      warnings: [
        'The saved Calculations are not a list this build can read, so none were restored.',
      ],
    };
  }
  const entries: ReadCalculation[] = [];
  const warnings: string[] = [];
  let overCap = 0;
  for (let i = 0; i < raw.length; i++) {
    let entry: ReadCalculation;
    try {
      entry = readEntry(raw[i], i);
    } catch {
      entry = {
        name: fallbackName(i),
        unit: '',
        temporal: 'SUM',
        operands: [],
        tree: null,
        operandsRead: false,
        problem: 'it is not a Calculation this build can read',
        raw: raw[i],
      };
    }
    entries.push(entry);
    if (entry.problem === CAP_PROBLEM) overCap++;
    else if (entry.problem === DEEP_PROBLEM) {
      warnings.push(
        `Calculation “${entry.name}” could not be read: ${entry.problem}. ` +
          `It will not be kept when you save.`,
      );
    } else if (entry.problem !== undefined) {
      warnings.push(
        `Calculation “${entry.name}” could not be read: ${entry.problem}. It is kept as saved.`,
      );
    }
  }
  if (overCap === 1) {
    warnings.push(
      `Calculation “${entries[CALC_MAX_COUNT].name}” could not be read: ${CAP_PROBLEM}. ` +
        `It is kept as saved.`,
    );
  } else if (overCap > 1) {
    warnings.push(
      `${overCap} Calculations past the first ${CALC_MAX_COUNT} could not be read: ` +
        `${CAP_PROBLEM}. They are kept as saved.`,
    );
  }
  return { entries, warnings };
}

// ---------------------------------------------------------------- restore

export function restoreCalculations(
  entries: readonly ReadCalculation[],
  made: readonly { readonly id: string; readonly name: string }[],
  store: CalculationStore,
  knownKinds: readonly string[],
): {
  readonly calcs: readonly Calculation[];
  readonly restoredFrom: RestoredFrom;
  readonly warnings: readonly string[];
} {
  const warnings: string[] = [];
  const told = new Set<string>();
  const calcs = store.adopt(entries.length, (idAt) =>
    entries.map((entry): CalculationDef => {
      const operands = entry.operands.map((saved): Operand => {
        if ('calculation' in saved) return { calculation: idAt(saved.calculation) ?? '' };
        const once = `${entry.name}\u0000${saved.kind}`;
        if (!knownKinds.includes(saved.kind) && !told.has(once)) {
          told.add(once);
          warnings.push(
            `Calculation “${entry.name.slice(0, 40)}” uses a series from a table kind this ` +
              `build does not know (“${saved.kind.slice(0, 40)}”).`,
          );
        }
        const series: SeriesOperand = {
          caseId: made[saved.case]?.id ?? '',
          caseName: saved.caseName,
          kind: saved.kind,
          slotKey: saved.slotKey,
          variable: saved.variable,
          unit: saved.unit,
          entity: saved.entity,
          ...(saved.label !== undefined ? { label: saved.label } : {}),
          ...(saved.groupBy !== undefined ? { groupBy: saved.groupBy } : {}),
          ...(saved.groupValue !== undefined ? { groupValue: saved.groupValue } : {}),
        };
        return { series };
      });
      return {
        name: entry.name,
        unit: entry.unit,
        temporal: entry.temporal,
        operands,
        formula: entry.tree,
        ...(entry.problem !== undefined ? { problem: entry.problem, raw: entry.raw } : {}),
      };
    }),
  );
  return {
    calcs,
    restoredFrom: { caseIds: made.map((one) => one.id), calcIds: calcs.map((calc) => calc.id) },
    warnings,
  };
}
