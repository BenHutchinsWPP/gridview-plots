// src/ui/cell-text.ts
//
// A browse cell's string as a node. Tabulator writes a formatter's string
// result with `innerHTML`, and a cell holds names a file or a bundle supplied
// (a generator, bus, area, interface or group name, a lookup value), so a
// string would run any markup in one. A node cannot be half-escaped. Kept
// apart from `browse-table.ts` because that module imports Tabulator's CSS
// and cannot load under Node.

/** `value` as a text-only `<span>`; null and undefined read as empty. */
export function cellText(value: unknown): HTMLElement {
  const span = document.createElement('span');
  span.textContent = String(value ?? '');
  return span;
}

/** `text` with the four characters HTML reads as markup written as entities.
 * Tabulator builds the text/html flavour of a copy by assigning a header's
 * `titleClipboard` and a cell's `formatterClipboard` string to `innerHTML`, so
 * both go through this. */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** The reverse of `escapeHtml`, for the header line of a plain-text copy, which
 * Tabulator also takes from `titleClipboard`. */
export function unescapeHtml(text: string): string {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');
}

/** A cell's text/html copy value: a string escaped, a finite number as its digits
 * and blank when not (Excel pastes this flavour), null and undefined blank. */
export function clipboardCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  return escapeHtml(String(value));
}

/** The plain-text copy: its header line decoded, since Tabulator takes it from
 * `titleClipboard`. Tabulator gives `clipboardCopyFormatter` no way to tell a
 * table range from a text selection the user made in the grid, so the line is
 * decoded only when every cell of it is one of the escaped header labels
 * (`escapedLabels`). The body is Tabulator's own output. */
export function plainClipboard(out: string, escapedLabels: ReadonlySet<string>): string {
  const at = out.indexOf('\n');
  const first = at < 0 ? out : out.slice(0, at);
  if (!first.split('\t').every((cell) => escapedLabels.has(cell))) return out;
  return unescapeHtml(first) + (at < 0 ? '' : out.slice(at));
}
