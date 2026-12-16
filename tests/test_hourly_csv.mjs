// tests/test_hourly_csv.mjs — the hourly CSV writer (src/ui/hourly-csv.ts),
// from synthetic values only. The contracts:
//
//   * Every formatted cell reads back to the float32 it came from, integers
//     print bare, and a non-finite value is a blank field.
//   * A percent becomes its ratio by a string shift, exponent form included,
//     never by a division that brings back float noise.
//   * A field carrying a delimiter is quoted, so a label never shifts columns.
//   * The chart pane's download writes through the writer.
//   * A drawer file has 8,784 hour rows per layout unit with masked hours
//     blank, a key line per series whose name is unique, warnings once each
//     with a count, refusals grouped with at most five names, and a size
//     bound no smaller than the bytes it writes. Wide is withheld past
//     Excel's column limit.
//   * Long writes 8,784 rows per series under a `Series` value that is the
//     wide header and a key line, holds no series copies, and says past
//     Excel's rows that it is for pandas or R.
//   * The download layout is wire format: wide is the 8,784-hour slot with a
//     non-leap series blank on Feb 29, long writes no Feb 29 rows for a
//     non-leap series, and HourOfYear is the slot hour (Mar 1 HE 1 is 1440
//     in every year).
//   * A file holding more than one year (a Case spanning several, or Cases
//     of different years) writes each series' years: wide one column per
//     series and year, named with its year, on the one 8,784-hour slot;
//     long a `Year` column after `Series`, a non-leap year without Feb 29.
//     A file of one year keeps the one-year layout byte for byte, and every
//     size bound holds.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import './test_loader.mjs';

const { browseDescriptor } = await import('../src/ui/browse-csv.ts');
const { guardCell, guardCommentLine, unguardCell } = await import('../src/lookups/parse.ts');
const {
  CELL_MAX_CHARS,
  HOUR_COLUMNS,
  WIDE_MAX_COLUMNS,
  csvField,
  formatCell,
  formatRatioCell,
  hourFields,
  LONG_EXCEL_SERIES,
  hourlyFileBound,
  hourlyNames,
  hourlyPeakBytes,
  longNote,
  namesYears,
  percentTextAsRatio,
  wideWithheld,
} = await import('../src/ui/hourly-csv.ts');
const { exportHourly } = await import('../src/app/hourly-export.ts');
const { YEAR_SLOT_HOURS: H, YEARLESS } = await import('../src/model/calendar.ts');

let checks = 0;
function ok(label) {
  checks++;
  console.log(`ok - ${label}`);
}

{
  // A spread of float32 values: tiny, huge, negative, fractional, random.
  const values = new Float32Array(20000);
  let seed = 12345;
  const next = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  for (let i = 0; i < values.length; i++) {
    const scale = 10 ** Math.floor(next() * 24 - 12);
    values[i] = (next() - 0.5) * scale;
  }
  values.set([0.1, 1 / 3, 2 / 3, 1e-7, 123456.789, -0.000123, 3.4e38, 1.4e-45], 0);
  for (const value of values) {
    const text = formatCell(value);
    assert.equal(Math.fround(Number(text)), value, `${value} printed as ${text}`);
    const mantissa = text.split('e')[0];
    assert.ok(!mantissa.includes('.') || !/[0.]$/.test(mantissa), `${text} has trailing zeros`);
  }
  ok('every formatted float32 cell reads back to the same float32, with no trailing zeros');

  const extremes = [
    ...values,
    -1.2345679e-7,
    -0.0000012345679,
    -999999999,
    -1.2345679e9,
    -3.4028235e38,
    -1.4e-45,
  ].map(Math.fround);
  const widest = Math.max(
    ...extremes.map((value) => Math.max(formatCell(value).length, formatRatioCell(value).length)),
  );
  assert.ok(widest <= CELL_MAX_CHARS, `a cell printed ${widest} characters`);
  ok('no cell, plain or ratio, prints wider than the size bound counts');

  assert.equal(formatCell(Math.fround(0.1)), '0.1');
  assert.equal(formatCell(Math.fround(1 / 3)), '0.33333334');
  assert.equal(formatCell(Math.fround(0.25)), '0.25');
  ok('float noise never reaches a cell: float32 0.1 prints 0.1, not 0.10000000149011612');

  assert.equal(formatCell(42), '42');
  assert.equal(formatCell(-7), '-7');
  assert.equal(formatCell(0), '0');
  assert.equal(formatCell(16777216), '16777216');
  ok('an integer prints bare');

  assert.equal(formatCell(NaN), '');
  assert.equal(formatCell(Infinity), '');
  ok('NaN and infinities are blank fields');
}

{
  assert.equal(percentTextAsRatio('42.5'), '0.425');
  assert.equal(percentTextAsRatio('42'), '0.42');
  assert.equal(percentTextAsRatio('100'), '1');
  assert.equal(percentTextAsRatio('12345.6'), '123.456');
  assert.equal(percentTextAsRatio('5'), '0.05');
  assert.equal(percentTextAsRatio('0.5'), '0.005');
  assert.equal(percentTextAsRatio('-0.5'), '-0.005');
  assert.equal(percentTextAsRatio('-250'), '-2.5');
  assert.equal(percentTextAsRatio('0'), '0');
  assert.equal(percentTextAsRatio(''), '');
  ok('a percent becomes its ratio by moving the decimal point two places');

  assert.equal(percentTextAsRatio('1.5e-7'), '1.5e-9');
  assert.equal(percentTextAsRatio('-3.25e+21'), '-3.25e+19');
  assert.equal(percentTextAsRatio('1e+1'), '1e-1');
  ok('exponent notation shifts its exponent, not its digits');

  // The division would print noise the string shift never has.
  const percent = Math.fround(42.1);
  assert.equal(formatRatioCell(percent), '0.421');
  assert.notEqual(String(percent / 100), '0.421');
  ok('a drawn % value leaves as its ratio text with no division noise');
}

{
  assert.deepEqual([...HOUR_COLUMNS], ['Month', 'Day', 'HE', 'HourOfYear']);
  assert.equal(hourFields(0), 'Jan,1,1,0');
  assert.equal(hourFields(23), 'Jan,1,24,23');
  assert.equal(hourFields(24 * 31), 'Feb,1,1,744');
  assert.equal(hourFields(1416), 'Feb,29,1,1416');
  assert.equal(hourFields(1440), 'Mar,1,1,1440');
  assert.equal(hourFields(8783), 'Dec,31,24,8783');
  ok('the hour columns are Month, Day, HE (1-24) and HourOfYear (0-8783 on the leap slot)');

  assert.equal(csvField('Case 1 · A, B'), '"Case 1 · A, B"');
  assert.equal(csvField('x; y'), '"x; y"');
  assert.equal(csvField('Say "hi"'), '"Say ""hi"""');
  assert.equal(csvField('plain'), 'plain');
  ok('a field carrying a comma, semicolon or quote is quoted; a plain one stays bare');
}

// ------------------------------------------------ the drawer's hourly files

/** A synthetic resolved series, as `resolveDraw` returns one. */
function series(subject, values, extra = {}) {
  const facets = {
    caseLabel: 'Case 1',
    kind: 'generator',
    variable: 'Generation (MW)',
    unit: 'MW',
    subject,
    ...(extra.facets ?? {}),
  };
  return {
    name: subject,
    unit: 'MW',
    values,
    warnings: extra.warnings ?? [],
    ...(extra.refusal ? { refusal: extra.refusal, values: null } : {}),
    facets,
    // The ref the fake host hands out for it.
    ref: extra.ref ?? {},
  };
}

/** The fake host's Case years: `c1` is a leap year unless a test says. */
const YEARS = { c1: 2024, c2: 2025, c4: 2025, c5: 2036, c29: 2029, c30: 2030 };
/** A Calculation's years by its id, as the root reads them off its result. */
const CALC_SPANS = {
  'calc-3y': { firstYear: 2035, numYears: 3 },
  'calc-1y': { firstYear: 2024, numYears: 1 },
  'calc-1y-b': { firstYear: 2024, numYears: 1 },
};
/** Cases spanning several years. */
const SPANS = { c3: { firstYear: 2035, numYears: 3 } };

const refOf = (subject, extra = {}) => ({
  id: subject,
  kind: 'generator',
  caseId: 'c1',
  slotKey: 'generator',
  entity: subject,
  variable: 'Generation (MW)',
  unit: 'MW',
  axisIndex: 0,
  ...extra,
});

/** A plane: `level` every hour, NaN where `masked` says. */
function plane(level, masked = () => false) {
  const values = new Float32Array(H);
  for (let hour = 0; hour < H; hour++) values[hour] = masked(hour) ? NaN : level + hour / 8;
  return values;
}

/** Run the export over resolved series, and return the file and the host's
 * account. */
async function run(
  layout,
  resolved,
  { notes = [], confirm = true, descriptor = ['# Cases: Case 1', '# Hours: Jan'] } = {},
) {
  const refs = resolved.map((entry, i) =>
    refOf(entry.facets.subject, { id: `${entry.facets.subject}#${i}`, ...entry.ref }),
  );
  const byId = new Map(refs.map((ref, i) => [ref.id, resolved[i]]));
  const log = [];
  let asked;
  const parts = await exportHourly(
    {
      resolve: (ref) => {
        log.push('resolve');
        return byId.get(ref.id) ?? null;
      },
      spanOfRow: (ref) =>
        ref.kind === 'calculation'
          ? (CALC_SPANS[ref.entity] ?? YEARLESS)
          : (SPANS[ref.caseId] ?? { firstYear: YEARS[ref.caseId], numYears: 1 }),
      caseLabel: () => 'a Case no longer loaded',
      caseNames: new Map(),
      progress: (message) => log.push(`busy:${message}`),
      nextFrame: async () => log.push('frame'),
      confirm: async (bytes) => {
        asked = bytes;
        return confirm;
      },
    },
    { layout, refs, descriptor, notes },
  );
  return { text: parts?.join(''), parts, log, asked };
}

const header = (text) => text.split('\n').filter((line) => line.startsWith('#'));
const body = (text) => {
  const lines = text.split('\n');
  return lines.slice(lines.indexOf('') + 1, -1);
};

{
  const masked = (hour) => hour >= 24 && hour < 48;
  const resolved = [
    series('ALDER', plane(10, masked)),
    series('BIRCH', plane(20, masked)),
    series('CEDAR', null, { refusal: 'No hours for this unit.' }),
  ];
  const { text, asked } = await run('wide', resolved);
  const rows = body(text);
  assert.equal(rows[0], 'Month,Day,HE,HourOfYear,ALDER [MW],BIRCH [MW],CEDAR [MW]');
  assert.equal(rows.length - 1, H);
  assert.equal(rows[1], 'Jan,1,1,0,10,20,');
  assert.equal(rows[25], 'Jan,2,1,24,,,');
  assert.equal(rows[H], 'Dec,31,24,8783,1107.875,1117.875,');
  ok('wide: 8,784 hour rows, masked hours and a refused series blank');

  assert.ok(asked >= new TextEncoder().encode(text).length, `${asked} bytes bound`);
  ok('the wide size bound is at least the bytes written');
}

{
  const pct = plane(42.1);
  const resolved = [
    series('ALDER', pct, {
      ref: { perUnit: true },
      facets: { range: '% of limit' },
      warnings: ['ALDER has no max cap.', 'Plain mean used.'],
    }),
    series('BIRCH', plane(5), { warnings: ['Plain mean used.'] }),
  ];
  const { text } = await run('wide', resolved, { notes: ['2 units have no hours.'] });
  const lines = header(text);
  assert.ok(lines.includes('# Warnings: Plain mean used. (2 series)'), lines.join('\n'));
  assert.ok(lines.includes('# Warnings: ALDER has no max cap. (1 series)'));
  assert.ok(lines.includes('# Notes: 2 units have no hours.'));
  assert.equal(lines.filter((line) => line.includes('Plain mean used.')).length, 1);
  ok(
    'warnings are stated once each with the count of series that raised them, and the tab notes after',
  );

  const rows = body(text);
  assert.ok(rows[0].includes('[ratio of range]'), rows[0]);
  assert.equal(rows[1].split(',')[4], '0.421');
  const key = lines.find((line) => line.startsWith('# Series: ALDER'));
  assert.match(key, /Unit: ratio of range/);
  assert.match(key, /Divisor: limit/);
  ok('a % of range series leaves as ratios, and its unit and divisor say so');
}

{
  // Two series the legend would name alike: the name takes its position.
  const twin = { facets: { caseLabel: 'Case 1' } };
  const resolved = [series('ALDER', plane(1), twin), series('ALDER', plane(2), twin)];
  const names = hourlyNames(
    resolved.map((entry) => ({ facets: entry.facets, refusal: '', warnings: [], ratio: false })),
  );
  // The legend falls back to the full label for a shared shorthand; the
  // export then separates the two by position.
  assert.deepEqual(names, [
    'Case 1 · Generator · Generation (MW) · ALDER [MW] (1)',
    'Case 1 · Generator · Generation (MW) · ALDER [MW] (2)',
  ]);
  const { text } = await run('wide', resolved);
  const keys = header(text).filter((line) => line.startsWith('# Series: '));
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(keys.length, 2);
  ok('a name collision is suffixed with its position, and the key lines stay unique');

  const varied = [
    series('ALDER', plane(1)),
    series('ALDER', plane(2), { facets: { caseLabel: 'Case 2' } }),
  ];
  const variedText = (await run('wide', varied)).text;
  assert.ok(
    body(variedText)[0].endsWith('Case 1 · ALDER [MW],Case 2 · ALDER [MW]'),
    body(variedText)[0],
  );
  assert.ok(header(variedText).some((line) => line.startsWith('# Every series: Kind: Generator')));
  assert.ok(
    !header(variedText).some(
      (line) => line.startsWith('# Every series:') && line.includes('Case 1'),
    ),
  );
  ok('names carry only the facets that vary; the shared ones are stated once');
}

{
  const refused = Array.from({ length: 8 }, (_, i) =>
    series(`U${i}`, null, { refusal: 'No max cap in the GeneratorList.' }),
  );
  refused.push(series('OTHER', null, { refusal: 'Not in this Case.' }));
  const lines = header((await run('wide', refused)).text);
  const grouped = lines.filter((line) => line.startsWith('# Refused: '));
  assert.equal(grouped.length, 2);
  assert.equal(
    grouped[0],
    '# Refused: No max cap in the GeneratorList. (8 series, blank: U0 [MW]; U1 [MW]; U2 [MW]; U3 [MW]; U4 [MW] and 3 more)',
  );
  assert.match(grouped[1], /Not in this Case\. \(1 series, blank: OTHER \[MW\]\)/);
  ok('refusals are grouped by reason with a count and at most five names');
}

{
  assert.equal(wideWithheld(WIDE_MAX_COLUMNS), '');
  assert.match(
    wideWithheld(WIDE_MAX_COLUMNS + 1),
    /^Withheld: 16,381 columns is more than Excel holds \(16,380 beside the hour columns\)/,
  );
  const refs = Array.from({ length: WIDE_MAX_COLUMNS + 1 }, () => series('X', plane(1)));
  await assert.rejects(run('wide', refs), /at most 16,380/);
  ok('wide is withheld above 16,380 columns, with the reason');

  const declined = await run('wide', [series('ALDER', plane(1))], { confirm: false });
  assert.equal(declined.parts, null);
  ok('a declined size guard writes nothing');

  // Busy is set and a frame yielded before the first resolve.
  const { log } = await run('wide', [series('ALDER', plane(1))]);
  assert.ok(log[0].startsWith('busy:'));
  assert.equal(log[1], 'frame');
  assert.ok(log.indexOf('resolve') > 1);
  ok('the export sets busy and yields a frame before it resolves anything');
}

{
  const masked = (hour) => hour % 24 === 0;
  const resolved = [
    series('ALDER', plane(10, masked)),
    series('BIRCH', plane(42.5), { ref: { perUnit: true }, facets: { range: '% of peak' } }),
    series('CEDAR', null, { refusal: 'No hours for this unit.' }),
  ];
  const long = await run('long', resolved);
  const wide = await run('wide', resolved);
  const rows = body(long.text);
  assert.equal(rows[0], 'Series,Month,Day,HE,HourOfYear,Value');
  // Names here carry no comma, so the five fields after the name split plainly.
  const data = rows.slice(1).map((line) => {
    const fields = line.split(',');
    return { series: fields.slice(0, -5).join(','), value: fields.at(-1) };
  });
  assert.equal(data.length, 3 * H);
  const perSeries = new Map();
  for (const row of data) perSeries.set(row.series, (perSeries.get(row.series) ?? 0) + 1);
  assert.deepEqual([...perSeries.values()], [H, H, H]);
  assert.equal(data[0].value, '');
  assert.equal(data[1].value, '10.125');
  assert.ok(
    data.slice(2 * H).every((row) => row.value === ''),
    'a refused series is blank',
  );
  assert.equal(data[H + 1].value, '0.42625');
  ok('long: 8,784 rows per series, masked hours and a refused series blank, % as ratios');

  const keys = header(long.text)
    .filter((line) => line.startsWith('# Series: '))
    .map((line) => line.slice('# Series: '.length, line.indexOf(' | Kind: ')));
  const wideHeader = body(wide.text)[0].split(',').slice(4);
  assert.deepEqual([...perSeries.keys()], keys);
  assert.deepEqual(keys, wideHeader);
  ok('every Series value is a key line and a wide column header, one to one');

  // Same values in both layouts, hour for hour.
  const wideRowsOf = body(wide.text)
    .slice(1)
    .map((line) => line.split(','));
  data.forEach((row, i) => {
    const column = Math.floor(i / H);
    assert.equal(row.value, wideRowsOf[i % H][4 + column]);
  });
  ok('long and wide carry the same cell for every series and hour');

  assert.ok(long.asked >= 3 * new TextEncoder().encode(long.text).length);
  assert.equal(hourlyPeakBytes('long', 1000, 50), 3000, 'long counts no series copies');
  assert.equal(hourlyPeakBytes('wide', 1000, 50), 3000 + 50 * H * 4);
  const headerText = long.parts[0];
  assert.equal(
    long.asked,
    3 *
      hourlyFileBound(
        'long',
        new TextEncoder().encode(headerText).length,
        keys,
        keys.map(() => ({ span: { firstYear: 2024, numYears: 1 } })),
      ),
    'the confirm is asked on long’s own bound',
  );
  ok('the long size bound is at least three times the bytes written, and holds no copies');

  assert.equal(longNote(LONG_EXCEL_SERIES), '');
  // The rows long writes: 8,784 per series, the slot, with a header row.
  assert.ok(LONG_EXCEL_SERIES * 8784 + 1 <= 1_048_576, '119 series fit Excel');
  assert.ok((LONG_EXCEL_SERIES + 1) * 8784 + 1 > 1_048_576, '120 do not');
  assert.match(longNote(LONG_EXCEL_SERIES + 1), /^For pandas or R: at least 1,051,200 rows/);
  ok('long says it is for pandas or R above 119 series');

  // The export's buffer is reused between resolves, so a copy is the only
  // way a series outlives the next one. Long takes none; wide takes one each.
  let copies = 0;
  class Scratch extends Float32Array {
    slice(...args) {
      copies++;
      return super.slice(...args);
    }
  }
  const scratch = (entry) => ({ ...entry, values: Scratch.from(entry.values) });
  await run('long', [scratch(series('ALDER', plane(1))), scratch(series('BIRCH', plane(2)))]);
  assert.equal(copies, 0, 'long');
  await run('wide', [scratch(series('ALDER', plane(1))), scratch(series('BIRCH', plane(2)))]);
  assert.equal(copies, 2, 'wide');
  ok('long writes each series as it resolves and copies none');
}

{
  // A leap Case (c1, 2024) and a non-leap one (c2, 2025), whose Feb 29 the
  // draw leaves NaN: the download layout every reader of these files relies on.
  const feb29 = (hour) => hour >= 1416 && hour < 1440;
  const resolved = [
    series('ALDER', plane(10)),
    series('BIRCH', plane(20, feb29), { ref: { caseId: 'c2' }, facets: { caseLabel: 'Case 2' } }),
  ];
  const wide = await run('wide', resolved);
  const rows = body(wide.text);
  assert.equal(rows.length - 1, H);
  assert.equal(rows[1 + 1415], 'Feb,28,24,1415,186.875,196.875');
  assert.equal(rows[1 + 1416], 'Feb,29,1,1416,187,');
  assert.equal(rows[1 + 1439], 'Feb,29,24,1439,189.875,');
  assert.equal(rows[1 + 1440], 'Mar,1,1,1440,190,200');
  ok('wide: 8,784 rows on the slot, Feb 29 a value in a leap year and blank in a non-leap one');

  const long = await run('long', resolved);
  const data = body(long.text).slice(1);
  const leapRows = data.filter((line) => line.startsWith('Case 1'));
  const plainRows = data.filter((line) => line.startsWith('Case 2'));
  assert.equal(leapRows.length, 8784);
  assert.equal(plainRows.length, 8760);
  assert.equal(data.length, 8784 + 8760);
  assert.ok(leapRows.includes('Case 1 · ALDER [MW],2024,Feb,29,1,1416,187'));
  assert.ok(!plainRows.some((line) => line.includes(',Feb,29,')));
  assert.equal(plainRows[1416], 'Case 2 · BIRCH [MW],2025,Mar,1,1,1440,200');
  ok(
    'long: a non-leap series writes no Feb 29 rows, a leap one does, and Mar 1 HE 1 is 1440 in both',
  );

  const bytes = new TextEncoder().encode(long.text).length;
  assert.ok(long.asked >= 3 * bytes);
  assert.ok(
    hourlyFileBound('long', 0, ['x'], [{ span: { firstYear: 2025, numYears: 1 } }]) <
      hourlyFileBound('long', 0, ['x'], [{ span: { firstYear: 2024, numYears: 1 } }]),
  );
  ok("long's size bound counts a non-leap series' rows, not the slot's");
}

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const bytesOf = (text) => new TextEncoder().encode(text).length;

{
  // The one-year layout, pinned byte for byte: these are the files a
  // one-year Case's reader already parses, so years must not reach them.
  const feb29 = (hour) => hour >= 1416 && hour < 1440;
  const options = { descriptor: ['# Cases: Case 1'], notes: ['n1'] };
  const same = () => [
    series('ALDER', plane(10)),
    series('BIRCH', plane(42.5), {
      ref: { perUnit: true },
      facets: { range: '% of peak' },
      warnings: ['w'],
    }),
    series('CEDAR', null, { refusal: 'No hours.' }),
  ];
  const nonleap = () => [
    series('ALDER', plane(10, feb29), { ref: { caseId: 'c2' } }),
    series('BIRCH', plane(3, feb29), { ref: { caseId: 'c4' }, facets: { caseLabel: 'Case 4' } }),
  ];
  const golden = {
    'same wide': [same, 'wide', '7a694268aed7ecd3c8f7289fcc9eb9dabc95af1db4fc80121c8117334549935f'],
    'same long': [same, 'long', '9a0012e25bfa2d10fa2cec9d020f9d20cbe8869d8be3ef26dcd3798d4f276cdc'],
    'non-leap wide': [
      nonleap,
      'wide',
      '96906f62e1f7bf34acd4377f02aeb4af9ff68bf1a468d5d26bfb45b86c2f3bb4',
    ],
    'non-leap long': [
      nonleap,
      'long',
      'fa3ca2e9270bb9c099cf0e2efd36bc1aec3b2780056cff73289f20cc45bfc979',
    ],
  };
  for (const [label, [make, layout, hash]] of Object.entries(golden)) {
    const { text } = await run(layout, make(), options);
    assert.equal(sha256(text), hash, label);
    assert.ok(!/Years: |,Year,/.test(text), `${label} names no year`);
  }
  ok('a file of one year is the one-year layout byte for byte, naming no year');
}

/** A three-year series of Case 3 (2035–2037): `level + year` every hour of
 * year slot `year`, Feb 29 NaN in 2035 and 2037 as a load leaves it. */
function threeYears(level) {
  const values = new Float32Array(3 * H);
  for (let i = 0; i < values.length; i++) {
    const year = Math.floor(i / H);
    const slot = i % H;
    values[i] = year !== 1 && slot >= 1416 && slot < 1440 ? NaN : level + year;
  }
  return values;
}

{
  const resolved = [
    series('ALDER', threeYears(10), { ref: { caseId: 'c3' }, facets: { caseLabel: 'Case 3' } }),
    series('BIRCH', threeYears(20), { ref: { caseId: 'c3' }, facets: { caseLabel: 'Case 3' } }),
  ];
  const wide = await run('wide', resolved);
  const rows = body(wide.text);
  assert.equal(
    rows[0],
    'Month,Day,HE,HourOfYear,ALDER [MW] 2035,ALDER [MW] 2036,ALDER [MW] 2037,' +
      'BIRCH [MW] 2035,BIRCH [MW] 2036,BIRCH [MW] 2037',
  );
  assert.equal(rows.length - 1, H);
  assert.equal(rows[1], 'Jan,1,1,0,10,11,12,20,21,22');
  assert.equal(rows[1 + 1416], 'Feb,29,1,1416,,11,,,21,');
  assert.equal(rows[1 + 1439], 'Feb,29,24,1439,,11,,,21,');
  assert.equal(rows[1 + 1440], 'Mar,1,1,1440,10,11,12,20,21,22');
  assert.equal(rows[H], 'Dec,31,24,8783,10,11,12,20,21,22');
  assert.ok(
    header(wide.text).includes(
      '# Every series: Kind: Generator | Case: Case 3 | Group-by: none | Filters: none | Variable: Generation (MW) | Unit: MW | Divisor: none | Years: 2035–2037',
    ),
    header(wide.text).join('\n'),
  );
  assert.ok(!header(wide.text).some((line) => line.startsWith('# Refused')));
  ok(
    'wide: a three-year series is a column per year on the 8,784-hour slot, Feb 29 filled only in 2036',
  );

  assert.ok(wide.asked >= 3 * bytesOf(wide.text), `${wide.asked} bound`);
  assert.equal(
    wide.asked -
      3 *
        hourlyFileBound(
          'wide',
          bytesOf(wide.parts[0]),
          ['ALDER', 'BIRCH'],
          [{ span: SPANS.c3 }, { span: SPANS.c3 }],
        ),
    6 * H * 4,
    'wide copies six columns, not two',
  );
  ok('the wide size bound counts every series-year column and holds');

  const long = await run('long', resolved);
  const longRows = body(long.text);
  assert.equal(longRows[0], 'Series,Year,Month,Day,HE,HourOfYear,Value');
  const data = longRows.slice(1);
  assert.equal(data.length, 2 * 26_304);
  const alder = data.filter((row) => row.startsWith('ALDER'));
  assert.equal(alder.length, 26_304, '8,760 + 8,784 + 8,760');
  for (const year of [2035, 2036, 2037]) {
    const ofYear = alder.filter((row) => row.startsWith(`ALDER [MW],${year},`));
    assert.equal(ofYear.length, year === 2036 ? 8784 : 8760, String(year));
    assert.equal(
      ofYear.some((row) => row.includes(',Feb,29,')),
      year === 2036,
      String(year),
    );
  }
  assert.equal(alder[0], 'ALDER [MW],2035,Jan,1,1,0,10');
  assert.equal(alder[8760], 'ALDER [MW],2036,Jan,1,1,0,11');
  assert.ok(alder.includes('ALDER [MW],2036,Feb,29,1,1416,11'));
  assert.ok(alder.includes('ALDER [MW],2037,Mar,1,1,1440,12'));
  ok('long: a Year column, 26,304 rows per three-year series, no Feb 29 rows in 2035 or 2037');

  assert.ok(long.asked >= 3 * bytesOf(long.text), `${long.asked} bound`);
  ok('the long size bound counts each year’s real rows and holds');
}

{
  // One-year Cases of different years: the file holds two years, so it says
  // which each column and row is.
  const resolved = [
    series('ALDER', plane(10)),
    series('BIRCH', plane(20), { ref: { caseId: 'c5' }, facets: { caseLabel: 'Case 5' } }),
  ];
  const wide = await run('wide', resolved);
  const rows = body(wide.text);
  assert.equal(
    rows[0],
    'Month,Day,HE,HourOfYear,Case 1 · ALDER [MW] 2024,Case 5 · BIRCH [MW] 2036',
  );
  assert.equal(rows.length - 1, H);
  assert.ok(
    header(wide.text).some((line) => /^# Series: Case 1 · ALDER.*\| Years: 2024$/.test(line)),
  );
  assert.ok(wide.asked >= 3 * bytesOf(wide.text));
  const long = await run('long', resolved);
  const data = body(long.text);
  assert.equal(data[0], 'Series,Year,Month,Day,HE,HourOfYear,Value');
  assert.equal(data[1], 'Case 1 · ALDER [MW],2024,Jan,1,1,0,10');
  assert.ok(data.includes('Case 5 · BIRCH [MW],2036,Jan,1,1,0,20'));
  assert.equal(data.length - 1, 2 * H);
  assert.ok(long.asked >= 3 * bytesOf(long.text));
  ok('one-year Cases of different years name their year in every column and row');
}

{
  // 2029 is a year like any other: beside 2030 the file holds two years.
  // A yearless series beside 2030 still holds one, so its bytes are kept.
  const one = (firstYear) => ({ span: { firstYear, numYears: 1 } });
  assert.equal(namesYears([one(2029), one(2030)]), true, '2029 beside 2030');
  assert.equal(namesYears([{ span: YEARLESS }, one(2030)]), false, 'YEARLESS beside 2030');
  const real = [
    series('ALDER', plane(10), { ref: { caseId: 'c29' }, facets: { caseLabel: 'Case 29' } }),
    series('BIRCH', plane(20), { ref: { caseId: 'c30' }, facets: { caseLabel: 'Case 30' } }),
  ];
  const wide = await run('wide', real);
  assert.equal(
    body(wide.text)[0],
    'Month,Day,HE,HourOfYear,Case 29 · ALDER [MW] 2029,Case 30 · BIRCH [MW] 2030',
  );
  assert.ok(
    header(wide.text).some((line) => /^# Series: Case 29 · ALDER.*\| Years: 2029$/.test(line)),
    header(wide.text).join('\n'),
  );
  const long = body((await run('long', real)).text);
  assert.equal(long[0], 'Series,Year,Month,Day,HE,HourOfYear,Value');
  assert.equal(long[1], 'Case 29 · ALDER [MW],2029,Jan,1,1,0,10');
  assert.ok(long.includes('Case 30 · BIRCH [MW],2030,Jan,1,1,0,20'));
  ok('a real 2029 beside 2030 names both years in every column and row');

  const yearless = [
    calcSeries('calc-yearless', 'Hydro CF', '%', plane(1)),
    series('BIRCH', plane(20), { ref: { caseId: 'c30' }, facets: { caseLabel: 'Case 30' } }),
  ];
  const wideNone = body((await run('wide', yearless)).text);
  assert.equal(
    wideNone[0],
    'Month,Day,HE,HourOfYear,Calculation · % · Hydro CF [%],Case 30 · Generator · Generation (MW) · BIRCH [MW]',
  );
  const longNone = await run('long', yearless);
  assert.equal(body(longNone.text)[0], 'Series,Month,Day,HE,HourOfYear,Value');
  assert.ok(!header(longNone.text).some((line) => line.includes('2029')), 'no stand-in year');
  ok('a yearless series beside 2030 names no year, so the file keeps its one-year layout');

  // Beside a three-year Case the file names years, and the yearless series
  // still prints none: no suffix on its column, a blank Year cell.
  const beside = [
    calcSeries('calc-yearless', 'Hydro CF', '%', plane(1)),
    series('ALDER', threeYears(10), { ref: { caseId: 'c3' }, facets: { caseLabel: 'Case 3' } }),
  ];
  const wide3 = body((await run('wide', beside)).text)[0];
  assert.match(wide3, /Hydro CF \[%\],/, wide3);
  assert.ok(!wide3.includes('2029'), wide3);
  assert.ok(wide3.endsWith('[MW] 2037'), wide3);
  const long3 = body((await run('long', beside)).text);
  assert.equal(long3[0], 'Series,Year,Month,Day,HE,HourOfYear,Value');
  const calcRow = long3.find((row) => row.startsWith('Calculation'));
  assert.match(calcRow, /^Calculation · % · Hydro CF \[%\],,Jan,1,1,0,1$/, calcRow);
  assert.ok(!long3.some((row) => row.split(',')[1] === '2029'), 'no stand-in year');
  ok('a yearless series beside a multi-year Case prints no year in its column or Year cell');
  ok('a yearless series beside 2030 names no year, so the file keeps its one-year layout');
}

{
  // Wide's column limit counts a series' years, once they are known.
  const many = Array.from({ length: Math.ceil(WIDE_MAX_COLUMNS / 3) + 1 }, () =>
    series('X', threeYears(1), { ref: { caseId: 'c3' } }),
  );
  await assert.rejects(run('wide', many), /at most 16,380 columns.*take the long layout/);
  ok('wide refuses more series-year columns than Excel holds');
}

// ------------------------------------------------------------ Calculations

/** A Calculation's resolved line, with the facets the draw arm builds: no
 * Case, its name as the subject, its unit as the unit. */
function calcSeries(id, name, unit, values, extra = {}) {
  return {
    name,
    unit,
    values,
    warnings: [],
    facets: { caseLabel: '', kind: 'calculation', variable: unit, unit, subject: name },
    ref: {
      id,
      kind: 'calculation',
      caseId: '',
      slotKey: `calculation ${id}`,
      entity: id,
      label: name,
      variable: unit,
      unit,
      ...extra,
    },
  };
}

{
  // A unitless Calculation has no variable: the key and the descriptor say so.
  const unitless = await run('wide', [calcSeries('calc-u', 'Ratio', '', threeYears(1))], {
    descriptor: browseDescriptor(
      {
        id: 'calc',
        columns: [],
        rows: [{ caseId: '', variable: '' }],
      },
      { sort: null, filters: new Map() },
      { hourFilter: 'all hours', variable: '', caseLabel: () => '' },
    ),
  });
  assert.ok(unitless.text.includes('Variable: none'), header(unitless.text).join('\n'));
  assert.ok(unitless.text.includes('# Variable: (none)'), header(unitless.text).join('\n'));
  assert.ok(!/Variable: (\||\r?\n|$)/m.test(unitless.text), 'no empty Variable');
  ok('a unitless Calculation writes Variable: none in the key and (none) in the descriptor');
}

{
  // A three-year Calculation: its columns end in its result's years.
  const threeYearsCalc = threeYears(5);
  const wide = await run('wide', [calcSeries('calc-3y', 'Hydro CF', '%', threeYearsCalc)]);
  const rows = body(wide.text);
  assert.equal(
    rows[0],
    'Month,Day,HE,HourOfYear,Hydro CF [%] 2035,Hydro CF [%] 2036,Hydro CF [%] 2037',
  );
  assert.equal(rows[1 + 1416], 'Feb,29,1,1416,,6,');
  assert.ok(
    header(wide.text).includes(
      '# Every series: Kind: Calculation | Case: none | Group-by: none | Filters: none | Variable: % | Unit: % | Divisor: none | Years: 2035–2037',
    ),
    header(wide.text).join('\n'),
  );
  assert.ok(!wide.text.includes('no longer loaded'));
  const long = await run('long', [calcSeries('calc-3y', 'Hydro CF', '%', threeYearsCalc)]);
  const data = body(long.text);
  assert.equal(data[0], 'Series,Year,Month,Day,HE,HourOfYear,Value');
  assert.equal(data.length - 1, 26_304);
  assert.ok(data.includes('Hydro CF [%],2036,Feb,29,1,1416,6'));
  ok('a Calculation over three years names its columns and rows by year');
}

{
  // A one-year Calculation beside a Case series of the same year writes the
  // one-year layout, its key line saying no Case.
  const feb29 = (hour) => hour >= 1416 && hour < 1440;
  const resolved = [
    series('ALDER', plane(10)),
    calcSeries('calc-1y', 'Hydro CF', '%', plane(1, feb29)),
    calcSeries('calc-1y-b', 'Ratio', '', plane(2, feb29)),
  ];
  const wide = await run('wide', resolved, { descriptor: ['# Cases: Case 1'] });
  const rows = body(wide.text);
  assert.equal(
    rows[0],
    'Month,Day,HE,HourOfYear,Case 1 · Generator · Generation (MW) · ALDER [MW],Calculation · % · Hydro CF [%],Calculation · Ratio []',
  );
  assert.equal(rows[1 + 1416], 'Feb,29,1,1416,187,,');
  const hydro = await run('wide', resolved.slice(1, 2), { descriptor: [] });
  assert.equal(body(hydro.text)[0], 'Month,Day,HE,HourOfYear,Hydro CF [%]');
  const ratio = await run('wide', resolved.slice(2), { descriptor: [] });
  assert.equal(body(ratio.text)[0], 'Month,Day,HE,HourOfYear,Ratio []');
  assert.ok(!/Years: |,Year,/.test(wide.text));
  assert.ok(
    header(wide.text).includes(
      '# Series: Calculation · % · Hydro CF [%] | Kind: Calculation | Case: none | Subject: Hydro CF | Group-by: none | Filters: none | Variable: % | Unit: % | Divisor: none',
    ),
    header(wide.text).join('\n'),
  );
  const long = await run('long', resolved, { descriptor: ['# Cases: Case 1'] });
  const data = body(long.text);
  assert.equal(data[0], 'Series,Month,Day,HE,HourOfYear,Value');
  assert.equal(data.length - 1, 3 * H, 'Feb 29 rows kept, blank for a Calculation');
  assert.ok(data.includes('Calculation · Ratio [],Feb,29,1,1416,'));
  ok('a one-year Calculation keeps the one-year layout; Case reads none; unit "" reads []');
}

{
  // A Calculation ref whose Calculation is gone names no Case.
  const gone = calcSeries('calc-1y', 'Hydro CF', '%', null);
  const refs = [{ ...gone.ref }];
  for (const layout of ['wide', 'long']) {
    const parts = await exportHourly(
      {
        resolve: () => null,
        spanOfRow: () => YEARLESS,
        caseLabel: () => 'a Case no longer loaded',
        caseNames: new Map(),
        progress: () => {},
        nextFrame: async () => {},
        confirm: async () => true,
      },
      { layout, refs, descriptor: [], notes: [] },
    );
    const text = parts.join('');
    assert.ok(!text.includes('a Case no longer loaded'), `${layout}: ${text.slice(0, 600)}`);
    assert.ok(text.includes('Case: none'), layout);
    assert.ok(text.includes('its Calculation was deleted'), layout);
    assert.ok(!text.includes('its table is no longer loaded'), layout);
  }
  ok('a Calculation that resolves to nothing names no Case that is no longer loaded');
}

// ------------------------------------------- the formula guard in downloads

{
  // A text cell a spreadsheet would run is prefixed once; a number never is.
  for (const text of ['=A', '+A', '-A', '@A', '\tA', '\rA', "'=A", "''-A"])
    assert.equal(guardCell(text), `'${text}`, text);
  for (const text of ['-5', '+5', '5', '-.5', '1e-7', '-1.5E+3', 'A', "'A", '', 'A=B', ' =A'])
    assert.equal(guardCell(text), text, text);
  const alphabet = ["'", '=', '+', '-', '@', '\t', '\r', 'a', '5', '.', 'e', ',', '"', ' '];
  let seed = 99;
  const next = (n) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), seed % n);
  for (let i = 0; i < 4000; i++) {
    const x = Array.from({ length: next(7) }, () => alphabet[next(alphabet.length)]).join('');
    assert.equal(unguardCell(guardCell(x)), x, JSON.stringify(x));
  }
  assert.equal(csvField(guardCell('=a,b')), '"\'=a,b"');
  ok(
    'guardCell prefixes a text trigger once, never a number, and unguardCell inverts it for every x',
  );

  const resolved = [
    series('=ALDER', plane(10)),
    series('-BIRCH, X', plane(20)),
    series('CEDAR', null, { refusal: 'No hours for this unit.' }),
    series('@DELTA', null, { refusal: 'No hours for this unit.' }),
  ];
  const wide = await run('wide', resolved);
  const long = await run('long', resolved);
  const wideHead = body(wide.text)[0].split(',');
  assert.equal(wideHead[4], "'=ALDER [MW]");
  assert.equal(
    body(wide.text)[0],
    "Month,Day,HE,HourOfYear,'=ALDER [MW],\"'-BIRCH, X [MW]\",CEDAR [MW],'@DELTA [MW]",
  );
  const longRowsText = body(long.text);
  assert.ok(longRowsText[1].startsWith("'=ALDER [MW],Jan,1,1,0,"), longRowsText[1]);
  assert.ok(longRowsText.some((row) => row.startsWith('"\'-BIRCH, X [MW]",Jan,')));
  // Key lines and Refused name the guarded form, one to one with the header.
  for (const { text } of [wide, long]) {
    const keys = header(text)
      .filter((line) => line.startsWith('# Series: '))
      .map((line) => line.slice('# Series: '.length, line.indexOf(' | Kind: ')));
    assert.deepEqual(keys, ["'=ALDER [MW]", "'-BIRCH, X [MW]", 'CEDAR [MW]', "'@DELTA [MW]"]);
    const refused = header(text).find((line) => line.startsWith('# Refused: '));
    assert.ok(refused.includes("blank: CEDAR [MW]; '@DELTA [MW])"), refused);
  }
  assert.ok(long.asked >= 3 * bytesOf(long.text), 'the long bound measures the guarded field');
  assert.ok(wide.asked >= 3 * bytesOf(wide.text));
  ok('hourly files guard a series name in the header, the Series cell and the key lines');
}

// Every `#` line is one line: a descriptor, series name, note or refusal with a
// line break in it stays on its line, and the text after the break starts no
// formula. A Condition's line is written when the descriptor carries it and
// the file is otherwise what it was.
{
  assert.equal(
    guardCommentLine('# Condition: a\r\n=HYPERLINK("x")'),
    '# Condition: a =HYPERLINK("x")',
  );
  assert.equal(guardCommentLine('# Condition: a\n,=b'), "# Condition: a ,'=b");
  for (const code of [0x0a, 0x0b, 0x0c, 0x0d, 0x85, 0x2028, 0x2029]) {
    const line = `# Condition: a${String.fromCharCode(code)}=b`;
    assert.equal(guardCommentLine(line), '# Condition: a =b', `U+${code.toString(16)}`);
  }
  const entries = [
    series('SAMPLE_A\n=cmd', plane(1), { facets: { caseLabel: 'Case\r\n=1' } }),
    series('SAMPLE_B', null, { refusal: 'No hours\n=x' }),
  ];
  const plain = ['# Cases: Case 1', '# Hours: all hours'];
  const withCondition = [
    '# Cases: Case 1',
    '# Hours: Condition: Hot\n=1 (tested on Base 2030)',
    '# Condition: x1 > 5 and x2 > 1; x1 = Base · SAMPLE North · Load\n=HYPERLINK("x"),=2+2',
  ];
  for (const layout of ['wide', 'long']) {
    const before = (await run(layout, entries, { descriptor: plain })).text;
    const { text } = await run(layout, entries, {
      descriptor: withCondition,
      notes: ['note\n=1+1'],
    });
    const head = text.split('\n\n')[0].split('\n');
    for (const line of head)
      assert.ok(line.startsWith('#'), `${layout}: a line of the header is not a # line: ${line}`);
    assert.equal(head.filter((line) => line.startsWith('# Condition:')).length, 1);
    assert.ok(head.includes('# Hours: Condition: Hot =1 (tested on Base 2030)'), head.join('|'));
    assert.ok(
      head.includes(
        '# Condition: x1 > 5 and x2 > 1; x1 = Base · SAMPLE North · Load =HYPERLINK("x"),\'=2+2',
      ),
      head.join('|'),
    );
    assert.ok(head.some((line) => line.startsWith('# Notes: note =1+1')));
    assert.ok(!before.includes('Condition'), 'no Condition: no line, no word');
    assert.equal(
      text.split('\n\n')[1],
      before.split('\n\n')[1],
      `${layout}: the rows are the same bytes`,
    );
  }
  ok('every # line is one line, and a Condition adds its one line and nothing else');
}

// A `#` line is written unquoted, so a spreadsheet splits it at commas: no cell
// after the first may start with a trigger, and a segment that starts with a
// space (already text to a spreadsheet) keeps its bytes.
{
  assert.equal(guardCommentLine('# Cases: A, B'), '# Cases: A, B');
  assert.equal(guardCommentLine('# Cases: A, =B'), '# Cases: A, =B');
  assert.equal(guardCommentLine('# Cases: A,=B,-C,@D,+E,5,-5'), "# Cases: A,'=B,'-C,'@D,'+E,5,-5");
  assert.equal(
    guardCommentLine('=not a segment after the first'),
    '=not a segment after the first',
  );
  const subject = 'SAMPLE_A,=HYPERLINK("x")';
  const entries = [
    series(subject, plane(1), { facets: { caseLabel: 'Case,=1+1' } }),
    series('SAMPLE_B', null, { refusal: 'No hours,=x', facets: { caseLabel: 'Case,=1+1' } }),
  ];
  for (const layout of ['wide', 'long']) {
    const { text } = await run(layout, entries, {
      descriptor: ['# Cases: Case,=1+1', '# Hours: Jan'],
      notes: ['note,@SUM(A1)'],
    });
    const commentLines = text.split('\n').filter((line) => line.startsWith('#'));
    assert.ok(commentLines.length >= 6);
    for (const line of commentLines)
      for (const cell of line.split(',').slice(1))
        assert.ok(!/^'*[=+\-@\t\r]/.test(cell) || cell.startsWith("'"), `${layout}: ${line}`);
    for (const line of commentLines)
      for (const cell of line.split(',').slice(1)) assert.ok(!/^[=+\-@]/.test(cell), line);
    assert.ok(text.includes("# Cases: Case,'=1+1\n"), text);
    assert.ok(text.includes("# Notes: note,'@SUM(A1)\n"), text);
    assert.ok(text.includes(",'=1+1 | Subject:"), text);
  }
  ok('every # line guards each comma-separated segment that starts with a trigger');

  const withSpan = (entry) => ({ ...entry, span: { firstYear: 2024, numYears: 1 } });
  // The size bound counts the guard's byte: a guarded name is one byte wider
  // per long row than the same-length name with no trigger.
  const guarded = hourlyFileBound('long', 0, ['=A'], [withSpan(series('=A', plane(1)))]);
  const plain = hourlyFileBound('long', 0, ['xA'], [withSpan(series('xA', plane(1)))]);
  assert.equal(guarded - plain, H, 'the long bound counts the guard byte on every row');
  ok('the hourly size bound counts the guard byte');
}

console.log(`\n${checks} checks passed.`);
