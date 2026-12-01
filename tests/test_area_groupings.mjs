// tests/test_area_groupings.mjs — the Area group map and its Groupings.csv.
//
//   * A map that subtracts nothing writes the two-column file byte for byte,
//     and the empty map writes `Name,Grouping\n`.
//   * A `Sign` column carries each member's factor in the file and the bundle.
//   * What a file cannot say clearly is refused whole, naming the line, and
//     the mapping stays as it was.
//
// Run: node tests/test_area_groupings.mjs

import assert from 'node:assert/strict';
import './test_loader.mjs';

const {
  EDITOR_CSV_HEADERS,
  ALL_AREAS,
  anyGroupSubtracts,
  areasIn,
  coefficientsOfGroup,
  exportGroupings,
  setGroupings,
  unguardPairs,
} = await import('../src/tables/area/groupings.ts');

let checks = 0;
async function check(label, fn) {
  await fn();
  checks++;
  console.log(`ok - ${label}`);
}

// What the build before the factor wrote for this map, as a literal.
const PLAIN =
  'Name,Grouping\nSAMPLE_AREA_1,SAMPLE_ZONE_N\nSAMPLE_AREA_2,SAMPLE_ZONE_N\nSAMPLE_AREA_3,SAMPLE_ZONE_S\n';
const SIGNED =
  'Name,Grouping,Sign\nSAMPLE_AREA_1,SAMPLE_ZONE_N,added\nSAMPLE_AREA_2,SAMPLE_ZONE_N,subtracted\nSAMPLE_AREA_3,SAMPLE_ZONE_S,added\n';

const signs = (group) => [...coefficientsOfGroup(group)].map(([area, sign]) => `${area}:${sign}`);

await check('the empty map writes the bare header', async () => {
  const fresh = await import('../src/tables/area/groupings.ts?empty');
  assert.equal(fresh.exportGroupings(), 'Name,Grouping\n');
});

await check('a file with no rows is refused and the map keeps its members', () => {
  setGroupings(PLAIN);
  assert.throws(() => setGroupings('Name,Grouping\n'), /no Name,Grouping rows/);
  assert.equal(exportGroupings(), PLAIN);
});

await check('a map that subtracts nothing writes the two-column file byte for byte', () => {
  setGroupings(PLAIN);
  assert.equal(anyGroupSubtracts(), false);
  assert.equal(exportGroupings(), PLAIN);
  assert.deepEqual(signs('SAMPLE_ZONE_N'), ['SAMPLE_AREA_1:1', 'SAMPLE_AREA_2:1']);
});

await check('a Sign column reads subtracted, -1, reversed and blank', () => {
  setGroupings(
    'Name,Grouping,Sign\nSAMPLE_AREA_1,SAMPLE_ZONE_N,\nSAMPLE_AREA_2,SAMPLE_ZONE_N,subtracted\n' +
      'SAMPLE_AREA_3,SAMPLE_ZONE_S,-1\nSAMPLE_AREA_4,SAMPLE_ZONE_S,Reversed\nSAMPLE_AREA_5,SAMPLE_ZONE_S,added\n',
  );
  assert.deepEqual(signs('SAMPLE_ZONE_N'), ['SAMPLE_AREA_1:1', 'SAMPLE_AREA_2:-1']);
  assert.deepEqual(signs('SAMPLE_ZONE_S'), [
    'SAMPLE_AREA_3:-1',
    'SAMPLE_AREA_4:-1',
    'SAMPLE_AREA_5:1',
  ]);
  assert.equal(anyGroupSubtracts(), true);
});

await check(
  'a signed map writes Name,Grouping,Sign with a cell on every row and round-trips',
  () => {
    setGroupings(SIGNED);
    assert.equal(exportGroupings(), SIGNED);
    setGroupings(exportGroupings());
    assert.equal(exportGroupings(), SIGNED);
    assert.deepEqual(signs('SAMPLE_ZONE_N'), ['SAMPLE_AREA_1:1', 'SAMPLE_AREA_2:-1']);
    assert.deepEqual(
      EDITOR_CSV_HEADERS.map((header) => header.join(',')),
      ['Name,Grouping', 'Name,Grouping,Sign'],
    );
  },
);

await check("a frozen key the map lacks counts +1, and the sign is the map's", () => {
  setGroupings(SIGNED);
  const frozen = coefficientsOfGroup('SAMPLE_ZONE_N', ['SAMPLE_AREA_2', 'SAMPLE_GONE']);
  assert.deepEqual(
    [...frozen],
    [
      ['SAMPLE_AREA_2', -1],
      ['SAMPLE_GONE', 1],
    ],
  );
  assert.ok([...coefficientsOfGroup(ALL_AREAS).values()].every((sign) => sign === 1));
});

const REFUSALS = [
  [
    'a bad Sign cell',
    'Name,Grouping,Sign\nSAMPLE_AREA_1,SAMPLE_ZONE_N,added\nSAMPLE_AREA_2,SAMPLE_ZONE_N,maybe\n',
    /Line 3: the Sign cell "maybe"/,
  ],
  [
    'a pair given both signs',
    'Name,Grouping,Sign\nSAMPLE_AREA_1,SAMPLE_ZONE_N,added\n\nSAMPLE_AREA_1,SAMPLE_ZONE_N,subtracted\n',
    /Line 4: "SAMPLE_AREA_1" is both added and subtracted in group "SAMPLE_ZONE_N"/,
  ],
  [
    'a subtracted All areas row',
    'Name,Grouping,Sign\nSAMPLE_AREA_1,All areas,subtracted\n',
    /Line 2: "All areas" is the whole axis/,
  ],
];
for (const [label, csv, message] of REFUSALS) {
  await check(`${label} refuses the whole file and leaves the mapping unchanged`, () => {
    setGroupings(SIGNED);
    assert.throws(() => setGroupings(csv), message);
    assert.equal(exportGroupings(), SIGNED);
    assert.deepEqual(areasIn('SAMPLE_ZONE_N'), ['SAMPLE_AREA_1', 'SAMPLE_AREA_2']);
  });
}

await check('a repeated pair with the same sign still dedupes', () => {
  setGroupings(
    'Name,Grouping,Sign\nSAMPLE_AREA_1,SAMPLE_ZONE_N,subtracted\nSAMPLE_AREA_1,SAMPLE_ZONE_N,-1\n',
  );
  assert.deepEqual(areasIn('SAMPLE_ZONE_N'), ['SAMPLE_AREA_1']);
  assert.deepEqual(signs('SAMPLE_ZONE_N'), ['SAMPLE_AREA_1:-1']);
  setGroupings('Name,Grouping\nSAMPLE_AREA_1,SAMPLE_ZONE_N\nSAMPLE_AREA_1,SAMPLE_ZONE_N\n');
  assert.deepEqual(areasIn('SAMPLE_ZONE_N'), ['SAMPLE_AREA_1']);
});

await check('an added All areas row is still an explicit list', () => {
  setGroupings('Name,Grouping,Sign\nSAMPLE_AREA_1,All areas,added\n');
  assert.deepEqual(areasIn(ALL_AREAS), ['SAMPLE_AREA_1']);
});

const CHOSEN = 'Name,Grouping,Role\nSAMPLE_AREA_1,SAMPLE_ZONE_N,+\nSAMPLE_AREA_2,SAMPLE_ZONE_N,-\n';
await check('a named direction reads a column other than Sign', () => {
  setGroupings(CHOSEN, 'Role');
  assert.deepEqual(signs('SAMPLE_ZONE_N'), ['SAMPLE_AREA_1:1', 'SAMPLE_AREA_2:-1']);
  setGroupings(CHOSEN, ' role ');
  assert.deepEqual(signs('SAMPLE_ZONE_N'), ['SAMPLE_AREA_1:1', 'SAMPLE_AREA_2:-1']);
  assert.throws(
    () => setGroupings(CHOSEN, 'Direction'),
    /names a "Direction" column this file does not carry\. Its columns read: Name, Grouping, Role\./,
  );
});

await check('auto-detect ignores a column that is not headed Sign', () => {
  setGroupings(CHOSEN);
  assert.equal(anyGroupSubtracts(), false);
});

await check('null over a Sign header reads every member +1; undefined reads the signs', () => {
  setGroupings(SIGNED, null);
  assert.equal(anyGroupSubtracts(), false);
  assert.equal(exportGroupings(), PLAIN);
  setGroupings(SIGNED, undefined);
  assert.equal(anyGroupSubtracts(), true);
  // A null never reads the column, so a cell it could not read is not refused.
  setGroupings('Name,Grouping,Sign\nSAMPLE_AREA_1,SAMPLE_ZONE_N,maybe\n', null);
  assert.deepEqual(signs('SAMPLE_ZONE_N'), ['SAMPLE_AREA_1:1']);
});

await check('auto-detect skips columns 0 and 1, even when headed Sign', () => {
  setGroupings(PLAIN);
  setGroupings('Sign,Grouping\nSAMPLE_AREA_1,SAMPLE_ZONE_N\n');
  assert.equal(anyGroupSubtracts(), false);
  assert.deepEqual(signs('SAMPLE_ZONE_N'), ['SAMPLE_AREA_1:1']);
});

await check("a bad cell is named under the header's own spelling", () => {
  assert.throws(
    () => setGroupings('Name,Grouping,SIGN\nSAMPLE_AREA_1,SAMPLE_ZONE_N,maybe\n'),
    /the SIGN cell "maybe"/,
  );
});

await check('groupings that are not text are refused with a plain message', () => {
  setGroupings(SIGNED);
  assert.throws(() => setGroupings(42), /not CSV text/);
  assert.equal(exportGroupings(), SIGNED);
});

await check('Name and Grouping stay positional whatever they are called', () => {
  setGroupings('Area,Zone\nSAMPLE_AREA_1,SAMPLE_ZONE_N\n');
  assert.deepEqual(areasIn('SAMPLE_ZONE_N'), ['SAMPLE_AREA_1']);
});

await check('a file read drops one guard; Apply and a bundle keep a real quote', () => {
  setGroupings("Name,Grouping\n'-SAMPLE_AREA_1,'=Peak\n", undefined, { unguard: true });
  assert.deepEqual(areasIn('=Peak'), ['-SAMPLE_AREA_1']);
  assert.equal(exportGroupings(), 'Name,Grouping\n-SAMPLE_AREA_1,=Peak\n');
  // The editor's Load CSV unguards the text before it closes.
  assert.equal(
    unguardPairs("Name,Grouping\n'-SAMPLE_AREA_1,'=Peak\n"),
    'Name,Grouping\n-SAMPLE_AREA_1,=Peak\n',
  );
  assert.equal(unguardPairs("Name,Grouping\n''=X,G\n"), "Name,Grouping\n'=X,G\n");
  // No option: a real name that begins with a quote stays verbatim.
  setGroupings("Name,Grouping\n'=x,G\n");
  assert.deepEqual(areasIn('G'), ["'=x"]);
  assert.equal(exportGroupings(), "Name,Grouping\n'=x,G\n");
});

console.log(`${checks} checks passed`);
