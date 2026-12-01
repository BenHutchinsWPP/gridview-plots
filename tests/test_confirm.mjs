// tests/test_confirm.mjs
//
// Behaviour of the shared two-button confirm (src/ui/confirm-allocation.ts)
// on a hand-made DOM: Escape means "stay", every key stays out of the
// handlers behind the modal, and focus returns to where it was.

import './test_loader.mjs';

import assert from 'node:assert/strict';

class El {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.parent = null;
    this.listeners = {};
    this.textContent = '';
    this.className = '';
  }
  appendChild(c) {
    c.parent = this;
    this.children.push(c);
    return c;
  }
  append(...cs) {
    for (const c of cs) this.appendChild(c);
  }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  }
  get isConnected() {
    let n = this;
    while (n.parent) n = n.parent;
    return n === doc.documentElement;
  }
  addEventListener(type, fn) {
    (this.listeners[type] ??= []).push(fn);
  }
  focus() {
    doc.activeElement = this;
  }
  click() {
    for (const fn of this.listeners.click ?? []) fn({});
  }
  find(text) {
    if (this.textContent === text) return this;
    for (const c of this.children) {
      const f = c.find(text);
      if (f) return f;
    }
    return null;
  }
}
globalThis.HTMLElement = El;

const doc = {
  documentElement: new El('html'),
  activeElement: null,
  keys: { capture: [], bubble: [] },
  createElement: (t) => new El(t),
  addEventListener(type, fn, capture) {
    if (type === 'keydown') this.keys[capture ? 'capture' : 'bubble'].push(fn);
  },
  removeEventListener(type, fn, capture) {
    if (type !== 'keydown') return;
    const l = capture ? 'capture' : 'bubble';
    this.keys[l] = this.keys[l].filter((f) => f !== fn);
  },
  /** Capture listeners first; bubble ones only if none stopped it. */
  press(key) {
    let stopped = false;
    const event = { key, stopPropagation: () => (stopped = true) };
    for (const fn of [...this.keys.capture]) fn(event);
    if (!stopped) for (const fn of [...this.keys.bubble]) fn(event);
  },
};
doc.body = doc.documentElement.appendChild(new El('body'));
doc.body.appendChild = function (c) {
  c.parent = this;
  this.children.push(c);
  return c;
};
globalThis.document = doc;

const { confirmChoice, confirmDiscard } = await import('../src/ui/confirm-allocation.ts');

const checks = [];
const ok = (name, fn) => checks.push([name, fn]);

function setup() {
  doc.keys = { capture: [], bubble: [] };
  const field = doc.body.appendChild(new El('input'));
  field.focus();
  const behind = [];
  doc.addEventListener('keydown', (e) => behind.push(e.key));
  return { field, behind };
}

ok('Escape answers "stay" and does not reach the handlers behind', async () => {
  const { behind } = setup();
  const p = confirmDiscard();
  doc.press('Escape');
  assert.equal(await p, false);
  assert.deepEqual(behind, []);
});

ok('no key reaches the handlers behind while the confirm is open', async () => {
  const { behind } = setup();
  const p = confirmDiscard();
  for (const k of ['2', 'r', 'Tab', 'Enter', ' ']) doc.press(k);
  assert.deepEqual(behind, []);
  doc.body.children.at(-1).find('Discard').click();
  assert.equal(await p, true);
  doc.press('x');
  assert.deepEqual(behind, ['x'], 'keys flow again once it closes');
});

ok('Keep editing returns focus to the field, Discard too', async () => {
  const { field } = setup();
  for (const [label, want] of [
    ['Keep editing', false],
    ['Discard', true],
  ]) {
    field.focus();
    const p = confirmDiscard();
    const back = doc.body.children.at(-1).find('Keep editing');
    assert.equal(doc.activeElement, back, 'the safe button is focused');
    doc.body.children.at(-1).find(label).click();
    assert.equal(await p, want);
    assert.equal(doc.activeElement, field);
  }
});

ok('focus is not restored to an element that left the document', async () => {
  const { field } = setup();
  const p = confirmChoice({ title: 't', go: 'g', stay: 's' });
  const back = doc.activeElement;
  field.remove();
  back.click();
  await p;
  assert.equal(doc.activeElement, back);
});

let failed = 0;
for (const [name, fn] of checks) {
  try {
    await fn();
    console.log(`ok - ${name}`);
  } catch (e) {
    failed++;
    console.error(`FAIL - ${name}\n  ${e.message}`);
  }
}
console.log(`\n${checks.length - failed} checks passed.`);
if (failed) process.exit(1);
