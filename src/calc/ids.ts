// src/calc/ids.ts
//
// The names a Calculation's row, pin and drawer tab go by. It imports nothing:
// `src/ui/browse-model.ts` reads it for a row id, and a cycle through the
// model would load half a module. A row is a Calculation's only when BOTH its
// `kind` and its slot key say so, so a crafted Case pin whose slot key reads
// `calculation calc-1` cannot take a Calculation's row id.

export const CALC_KIND = 'calculation';
export const CALC_TAB_ID = 'calculations';
export const CALC_SLOT_PREFIX = 'calculation ';

interface RefParts {
  readonly kind: string;
  readonly slotKey: string;
}

export function calcSlotKey(calcId: string): string {
  return CALC_SLOT_PREFIX + calcId;
}

export function isCalculationRef(ref: RefParts): boolean {
  return ref.kind === CALC_KIND && ref.slotKey.startsWith(CALC_SLOT_PREFIX);
}

export function calcIdOf(ref: RefParts): string | undefined {
  return isCalculationRef(ref) ? ref.slotKey.slice(CALC_SLOT_PREFIX.length) : undefined;
}

export function isCalculationRowId(id: string): boolean {
  return id.startsWith(CALC_SLOT_PREFIX);
}
