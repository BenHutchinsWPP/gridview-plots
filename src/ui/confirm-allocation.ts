// src/ui/confirm-allocation.ts
//
// One two-button confirm, shared so the large-allocation and discard
// questions behave alike: the second click before a very large allocation in
// every picker with a "Keep everything", and the one before a backdrop click
// throws a changed editor draft away. **The wording never
// predicts success or failure**: whether a multi-hundred-MB `Float32Array` is
// served depends on the browser, device and tab, so it states the arithmetic
// and hands the choice over.

import { megabytes, type CubeCost } from '../ingest';

/** A judgement line, not a measured limit: above the ordinary 170-207 MB
 * full-width wide case, below the 1.65 GB long bus export. Lower trains the
 * user to click through. */
const LARGE_ALLOCATION_BYTES = 512 * 1024 * 1024;

/** What the dialog says: the readout line, the body, the button that goes
 * ahead. */
interface Wording {
  readonly readout: string;
  readonly body: string;
  readonly go: string;
}

/** A large allocation's question: what keeping it means ("all 5,900
 * buses"), its cost, and the count that shrinks it ("fewer buses"). */
export interface AllocationAsk {
  what: string;
  cost: CubeCost;
  lever: string;
}

/** `true` to go ahead. Under the threshold it resolves immediately, so the
 * guard is this function, not an `if` at each call site. */
export function confirmLargeAllocation(ask: AllocationAsk): Promise<boolean> {
  return confirmLarge(ask.cost.bytes, {
    readout: `Keeping ${ask.what}: ${ask.cost.arithmetic}; ${ask.lever} is the lever.`,
    body:
      'Whether a block that size can be allocated depends on your browser, your machine and ' +
      'what this tab is already holding, so this might load fine or the tab might run out of ' +
      'memory trying. If you do not need every series, going back and filtering to the ones ' +
      'you plot is the cheaper answer.',
    go: 'Load it anyway',
  });
}

/** The same second click before writing a large file. `bytes` is an upper
 * bound on what writing holds at its peak; `what` completes "Writing ...". */
export function confirmLargeDownload(bytes: number, what: string): Promise<boolean> {
  return confirmLarge(bytes, {
    readout: `Writing ${what} needs up to ${megabytes(bytes)} MB while the file is built.`,
    body:
      'Whether that much can be held depends on your browser, your machine and what this tab ' +
      'is already holding, so the file might be written fine or the tab might run out of ' +
      'memory trying. Filtering the tab to fewer rows is the cheaper answer.',
    go: 'Write it anyway',
  });
}

function confirmLarge(bytes: number, wording: Wording): Promise<boolean> {
  if (bytes <= LARGE_ALLOCATION_BYTES) return Promise.resolve(true);
  return confirmChoice({
    title: 'That is a lot of memory',
    readout: wording.readout,
    body: wording.body,
    go: wording.go,
    stay: 'Go back',
  });
}

/** What a two-button question says. `stay` is the cautious answer: it is the
 * primary, focused button and what Escape means. */
interface Choice {
  readonly title: string;
  readonly readout?: string;
  readonly body?: string;
  readonly go: string;
  readonly stay: string;
}

/** `true` for `go`. Appended to `body`, so it is the topmost modal over the
 * dialog that asked. */
export function confirmChoice(choice: Choice): Promise<boolean> {
  return new Promise((resolve) => {
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    const modal = document.createElement('div');
    modal.className = 'modal modal-narrow';
    backdrop.appendChild(modal);

    const title = document.createElement('h2');
    title.textContent = choice.title;
    modal.appendChild(title);

    if (choice.readout !== undefined) {
      const readout = document.createElement('p');
      readout.className = 'modal-readout';
      readout.textContent = choice.readout;
      modal.appendChild(readout);
    }
    if (choice.body !== undefined) {
      const body = document.createElement('p');
      body.className = 'modal-subtitle';
      body.textContent = choice.body;
      modal.appendChild(body);
    }

    const actions = document.createElement('div');
    actions.className = 'modal-actions';
    const anyway = document.createElement('button');
    anyway.type = 'button';
    anyway.className = 'btn';
    anyway.textContent = choice.go;
    const back = document.createElement('button');
    back.type = 'button';
    // The primary button is the cautious one: this dialog is only ever
    // reached by a click that already said "everything".
    back.className = 'btn btn-primary';
    back.textContent = choice.stay;
    actions.append(anyway, back);
    modal.appendChild(actions);

    // Focus goes back to where it was, so typing continues in the editor.
    const before = document.activeElement;
    function close(result: boolean): void {
      backdrop.remove();
      document.removeEventListener('keydown', onKey, true);
      if (before instanceof HTMLElement && before.isConnected) before.focus();
      resolve(result);
    }
    // Capture phase, and it stops propagation of every key: the dialog
    // underneath has its own Escape handler on `document`, and the shell's
    // shortcuts must not act behind a modal. Stopping propagation leaves the
    // default action, so Tab, Enter and Space still work on these buttons.
    function onKey(event: KeyboardEvent): void {
      event.stopPropagation();
      if (event.key === 'Escape') close(false);
    }
    document.addEventListener('keydown', onKey, true);
    anyway.addEventListener('click', () => close(true));
    back.addEventListener('click', () => close(false));

    document.body.appendChild(backdrop);
    back.focus();
  });
}

/** The second click before a backdrop click throws a changed draft away. */
export function confirmDiscard(): Promise<boolean> {
  return confirmChoice({
    title: 'Discard your changes?',
    body: 'Closing now drops what you changed since this editor opened.',
    go: 'Discard',
    stay: 'Keep editing',
  });
}
