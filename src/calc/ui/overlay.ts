// src/calc/ui/overlay.ts
//
// The frame of a dialog the Calculation editor opens over itself. Its keys
// stop at its backdrop, so the editor's Escape and the app's shortcuts never
// act behind it, while a key pressed inside still reaches its target.

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** A modal over the editor. Its keys stop at its backdrop, so the editor's
 * Escape and the app's shortcuts never act behind it, while a key pressed
 * inside (an arrow or Ctrl+C in the table) still reaches its target. */
export function overlay(
  className: string,
  heading: string,
): { modal: HTMLElement; close: () => void } {
  const backdrop = el('div', 'modal-backdrop');
  const modal = el('div', `modal ${className}`);
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  const title = el('h2', undefined, heading);
  title.id = `${className}-title`;
  modal.setAttribute('aria-labelledby', title.id);
  modal.appendChild(title);
  backdrop.appendChild(modal);
  const before = document.activeElement;
  function close(): void {
    backdrop.remove();
    document.removeEventListener('keydown', onKey, true);
    if (before instanceof HTMLElement && before.isConnected) before.focus();
  }
  function onKey(event: KeyboardEvent): void {
    const open = Array.from(document.body.children).filter((node) =>
      node.classList.contains('modal-backdrop'),
    );
    if (open[open.length - 1] !== backdrop) return;
    if (event.key === 'Escape') {
      event.stopPropagation();
      close();
    } else if (!(event.target instanceof Node && backdrop.contains(event.target))) {
      event.stopPropagation();
    }
  }
  document.addEventListener('keydown', onKey, true);
  backdrop.addEventListener('keydown', (event) => event.stopPropagation());
  backdrop.addEventListener('mousedown', (event) => {
    if (event.target === backdrop) close();
  });
  document.body.appendChild(backdrop);
  return { modal, close };
}

export function closeRow(modal: HTMLElement, close: () => void): HTMLButtonElement {
  const actions = el('div', 'modal-actions');
  const done = el('button', 'btn btn-primary', 'Close');
  done.type = 'button';
  done.addEventListener('click', close);
  actions.appendChild(done);
  modal.appendChild(actions);
  return done;
}
