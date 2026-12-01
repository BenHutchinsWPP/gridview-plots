---
name: drive-app
description: Launch GridView Plots in headless Chromium with invented SAMPLE_ data, load Cases, pin rows, edit interface groups, save a .gvmb and restore it, and read the Selected tab and screenshots. Use to confirm a change works in the real app, especially save/restore, pins, the browse drawer or group editing.
---

# Drive the app with invented data

A passing Node test does not prove a restore or a drawer works. This is how to
check it in the real app, on data it generates itself.

## Setup (once per session)

Work in the session scratchpad (`$W` below), never the repo.

```bash
W=<scratchpad>
cp .claude/skills/drive-app/*.mjs "$W"/
cd "$W" && npm init -y >/dev/null && npm i playwright && npx playwright install chromium
node make-sample-data.mjs "$W/data"   # see the header of make-sample-data.mjs for the set
```

Each run starts in the repo root, so pass absolute paths or use `cd "$W" &&`.
The helpers import `playwright` from where they sit, so run them from `$W`.

The invented levels make values easy to check: paths P01/P02/P03 carry
100/40/7 MW in Summer and double that in Winter. Buses 90001–90003 carry
LMP 21/22/23 in Summer and 31/32/33 in Winter. A boundary of all three
paths with P03 reversed is 133.

For groups, `loadGroupStudy` loads one Case, SAMPLE_Summer, with Area load,
Bus load, Generator energy and Interface flow. Each kind's three members are
1000, 100 and 10 (Interface: 100/40/7), so any subset's sum names which members it holds.
Bus LMP is intensive and a group refuses it; Bus load sums.

## Server

```bash
npx vite --port 5199 --strictPort > "$W/vite.log" 2>&1 &   # run_in_background
for i in $(seq 1 30); do curl -s -o /dev/null -w '%{http_code}' http://localhost:5199/ | grep -q 200 && break; sleep 1; done
# ...when done:
lsof -ti:5199 -sTCP:LISTEN | xargs -r kill
```

## What `drive.mjs` already knows (rediscovered the hard way)

- **Launch** with `--no-sandbox`. `open()` adds an init script that deletes
  `window.showSaveFilePicker`, so Save falls back to a download you catch with
  `page.waitForEvent('download')`. Headless cannot answer the picker.
- **Feeding files:** `page.setInputFiles('#file-input', [...])`. A lookup-only
  drop, such as a BusList, opens no dialog. A CSV drop opens "Assign N dropped
  files to Cases".
- **The import dialog is not a `<dialog>`.** Click "Assign each file
  individually". Each file's Case input is labelled `Case for <file name>`;
  find it by that label, since the rows are sorted by detected kind, not drop
  order. Lookup and limits files get no Case input. Fill each one and press
  Tab, then click "Load everything" and wait with `idle()`.
- **The drawer** opens on its own after a load and starts closed after a
  restore. `tab()` clicks `#browse-handle` only when the drawer's
  `data-detent` is `closed`, then waits for the tab to turn `.active`. Tab buttons
  are `.browse-tab` with text such as `Selected (4)`, so match them anchored.
  A kind and its groups are one strip tab: the four-squares toggle
  (`.browse-tab-groups`, `aria-pressed`) beside it flips its text between
  "Interface" and "Interface Groups", so `tab(page, 'Interface Groups')`
  clicks the kind, then the toggle if it is not pressed. A refused toggle
  (Bus on LMP) is disabled and `tab()` for its groups would wait forever.
  `Selected (n)` sits in `#browse-tab-pinned`, outside the scrolling tabs.
- **Pin** by checking the row's `input[type=checkbox]` (`pinRow`).
- **The interface group editor:** "Edit groups…" on the Interface Groups tab,
  "New group…" plus Add, then double-click a path to add it. Each member has a
  `.groups-mark` button reading forward or reversed; click it to flip.
  Double-clicking a member in the middle column removes it. Clicks inside the
  modal must be scoped to `.modal-backdrop .groups-list`, because the drawer
  table underneath has the same text. Finish with "Apply groups".
- **Restore:** drop the `.gvmb` on `#file-input`, in a FRESH context
  (`open(browser)` again) to prove it does not lean on session state. Drop it
  twice into one context to prove a second restore works too.
- **Wait on the app, never a fixed sleep.** A drop sets `body.is-busy`
  synchronously and holds it until the drop ends, dialogs included, so
  `idle()` after the last click of a drop waits for exactly that drop. A drop
  made while a load runs is refused with "A load is already running", which
  is easy to miss. `pinRow` waits for the Selected count to rise. The drawer
  grid holds `data-loading` while its rows are still landing after a paint;
  `selectedRows` waits for it to clear.
- **A membership file** dropped on the window opens a pane asking which kind
  it groups. A header only one editor writes (`BusID,Grouping`,
  `Name,Grouping,Direction`, `Name,Bus ID,Unit ID,Grouping`) starts on that
  kind, so "Load" takes it. `Name,Grouping` is Area's and Generator's, and
  starts on Areas. A group editor's "Save CSV…" is caught as a download.
- **Limits:** `loadLimits(page, file, caseName)` drops an interface limit
  schedule. A limits-only drop still opens the import dialog, with one
  "Applies to" select per file; `null` shares it with every Case.
- **Group edits:** `editGroup(page, tab, { group, create, add, remove })`
  drives the shared membership editor for any kind. It confirms with the
  modal's primary button, which reads "Apply groupings" for Area and
  "Apply groups" for the others.
- **Group marks:** every kind's editor marks a member with `.groups-mark`
  (`Added`/`Subtracted`; Interface says forward/reversed).
  `markMember(modal, name)` flips one, `memberMarks(modal)` reads them, and
  `dropMembership(page, path, { entity, direction, noDirection })` answers the
  kind pane. `example-group-factor.mjs` also restores a bundle recorded by an
  older build (`$GV_WORK/old`) and requires its rows and CSVs to read unchanged.
- **Stacks:** `stackedSlot(page, n)` puts slot `n` on the stacked chart
  and returns its refusal text, or null when it drew. Use slot 1: slots 3
  and 4 are below the fold in the screenshot. A stack refuses mixed units
  before it checks for overlap, so compare MWh with MWh.
  `loadGroupStudy(page, { sharedArea: true })` loads the lists that put
  units 1 and 2 and buses 90001 and 90002 inside SAMPLE_AREA_1, plus a Bus
  Load (MWh) export, which is what an overlap check needs.
- **Any other study:** `loadCaseFiles(page, files, caseName)` drops the
  named data files into one Case. Two per-column Area files cannot share a
  Case (one metric each), so the Area Groups checks use the long exports
  `SAMPLE_CASEA_AreaLong_WithLoad.csv` and `..._NoLoad.csv`.
- **A span of years:** `SAMPLE_CASEM_InterfaceFlow.csv`, `..._BusLMP.csv`
  and `..._AreaLong.csv` are one Case, 1/1/2035 to 12/31/2037 with
  2/29/2036 kept (26,304 hours), levels ×1/×2/×3 by year. A check that
  loads them must expect what ingest does with a span.
- **Load… (origin-private storage)** is per browser context: Save, then
  click `#load-btn` in the SAME context. In a context with nothing stored,
  Load… falls back to a file picker (`page.waitForEvent('filechooser')`).
- **Read results** with `selectedRows()`: Case, Kind, Entity, Drawn,
  Average for each pinned row. "Drawn: yes" means the pin's line resolved;
  it does not prove the row id matches a live row. To prove that after a
  restore, open the kind's tab and check the row's box is ticked. Then LOOK
  at the screenshot for the line itself.

## Worked example

`GV_WORK="$W" node example-save-restore.mjs` loads two Cases, makes a boundary
group, pins two buses, one path and the group across both Cases, saves
`study.gvmb`, then restores it twice in a fresh context. It prints the
Selected tab each time and writes screenshots to `$W`.

To inspect a saved bundle's manifest, `manifestOf(path)` reads it. Bytes 0–3
are `GVMB`, bytes 4–7 are the little-endian manifest length, and the
manifest JSON follows.

## Calculations

- `newCalculation(page, { name, unit, picks, formula })` opens New calculation
  on the Calculations tab, adds each pick as x1, x2, … and saves. A pick is
  `{ case, table, object, variable }` (the browser's four columns, matched by
  their exact text, e.g. `Generator`, `Energy (MWh)`) or `{ calculation }`
  (the Calculations table, then that name). `unit` is the Unit list's text,
  `ratio, no unit` for `''`; text the list lacks is typed as a custom unit.
- `calculationRows(page)` reads the Calculations tab: Name, Unit, Formula,
  Years, Average, Check, whether the row is ticked, and its action buttons.
  Read pinned Calculations from `selectedRows` as for any pin (Case reads
  `Calculation`).
- The editor's browser is the left column. Under the formula, `.calc-check-line`
  is the one-line status; "Formula examples" (the `?`) opens `.calc-help`, and
  "Check my math" opens `.calc-check`, a Tabulator like the drawer's
  (`.calc-check-grid .tabulator-row`): virtual rows, so scroll before counting;
  a click on a row works it in `.calc-check-worked`.
- A Calculation's Delete refusal is on `#browse-notes`. The hourly download is
  `#browse-download` then `[data-download=wide]`, caught as a download.
- `GV_WORK="$W" node example-calculations.mjs` runs the whole feature and
  exits 1 when a check fails.
