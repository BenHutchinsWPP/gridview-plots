// tests/test_bus_groups.mjs — the bus group membership map and its
// persistence: what a membership file becomes, which rows cannot resolve and
// what is kept when they do not.
//
// What has to be right, in order of how badly it fails when it is not:
//
//   * **the stored key is the bus NUMBER.** A bus name may legitimately
//     repeat, so a name-keyed file is resolved through BusList and a name two
//     rows carry resolves to NEITHER. Storing the name would leave "which
//     WILLOWBEND" unanswerable by every later reader.
//   * **an ambiguous or unknown name is kept and flagged, never dropped.**
//   * **an id no list carries stays IN the map.** It is already the stored
//     form, and a grouping written for a bigger study is worth keeping.
//   * **refusals are counted under their own reasons**, for the reason
//     tests/test_generator_groups.mjs states about its own.
//   * **the bundle round-trip**, through the real manifest writer and reader.
//
// Run:  node test_bus_groups.mjs

import assert from 'node:assert/strict';
import './test_loader.mjs';

const {
  BUS_GROUP_BY,
  busEditorShape,
  keptRowsNowResolved,
  keptSigned,
  EDITOR_CSV_HEADERS,
  EDITOR_MAPPING,
  adoptBusGroups,
  busGroupNames,
  busKeyIndex,
  busesInGroup,
  chosenBusGroupMapping,
  clearBusGroups,
  coefficientsOfGroup,
  exportBusGroups,
  hasBusGroups,
  loadBusGroups,
  planBusGroups,
  readSavedBusGroups,
  resolveBusMembershipKey,
  setBusMembership,
  summarizeBusGroups,
  unresolvedBusMembershipRows,
} = await import('../src/tables/bus/groups.ts');
const { buildLookup, parseLookupCsv } = await import('../src/lookups/parse.ts');

let checks = 0;
function ok(what) {
  checks++;
  console.log(`ok - ${what}`);
}

/** A BusList carrying one repeated name, because that is the case the id key
 * exists for. */
const LIST = buildLookup(
  parseLookupCsv(
    [
      'BUS_GENERAL,,,',
      'BusID,Name,LoadArea,PSSEZone',
      '4101,SPRUCEFORK,AREA_AV,Z1',
      '4102,SPRUCEFORK,AREA_AV,Z1',
      '4103,SYNFLATS,AREA_NV,Z2',
    ].join('\n'),
    'BusList.csv',
  ).rows,
);
const INDEX = busKeyIndex(LIST);

const ID_MAPPING = { key: { by: 'id', idColumn: 'BusID' }, groupColumn: 'Grouping' };
const NAME_MAPPING = { key: { by: 'name', nameColumn: 'Bus Name' }, groupColumn: 'Grouping' };

// ------------------------------------------------------------- the key

{
  clearBusGroups();
  assert.equal(hasBusGroups(), false);
  assert.equal(BUS_GROUP_BY, 'Bus Group');

  assert.deepEqual(resolveBusMembershipKey(INDEX, { by: 'id', id: ' 4101 ' }), {
    status: 'resolved',
    id: 4101,
  });
  // An id cell that is not an integer is REFUSED, never parsed to NaN: a NaN
  // key matches no bus, which would read as a bus the study lacks.
  assert.equal(resolveBusMembershipKey(INDEX, { by: 'id', id: 'four' }).status, 'refused');
  assert.equal(resolveBusMembershipKey(INDEX, { by: 'id', id: '' }).status, 'refused');
  // An id no list carries still resolves: the id IS the key, and whether this
  // study carries it is a separate question the summary answers.
  assert.deepEqual(resolveBusMembershipKey(INDEX, { by: 'id', id: '99999' }), {
    status: 'resolved',
    id: 99999,
  });
  ok('an id key resolves to itself, and a non-integer cell is refused rather than parsed');

  assert.deepEqual(resolveBusMembershipKey(INDEX, { by: 'name', name: ' synflats ' }), {
    status: 'resolved',
    id: 4103,
  });
  const ambiguous = resolveBusMembershipKey(INDEX, { by: 'name', name: 'SPRUCEFORK' });
  assert.equal(ambiguous.status, 'unresolved', 'a repeated name resolves to NEITHER bus');
  assert.match(ambiguous.reason, /4101, 4102/, 'and the reason names both');
  assert.equal(
    resolveBusMembershipKey(INDEX, { by: 'name', name: 'NOWHERE' }).status,
    'unresolved',
  );
  // With no list there is nothing to resolve a name against at all, and that
  // is a file-level refusal rather than a per-row one.
  assert.equal(resolveBusMembershipKey(undefined, { by: 'name', name: 'X' }).status, 'refused');
  ok('a name key is resolved through BusList, and an ambiguous one is kept rather than guessed');
}

// ------------------------------------------------------------- ingest

{
  clearBusGroups();
  const load = loadBusGroups(
    [
      'BusID,Grouping',
      '4101,North SYN',
      '4102,North SYN',
      '4103,South SYN',
      '4101,South SYN',
      '99999,North SYN',
      ',South SYN',
      'four,South SYN',
      '4101,',
    ].join('\n'),
    ID_MAPPING,
    INDEX,
  );

  assert.deepEqual(busGroupNames(), ['North SYN', 'South SYN']);
  assert.deepEqual(busesInGroup('North SYN'), [4101, 4102, 99999]);
  assert.deepEqual(busesInGroup('South SYN'), [4103, 4101]);
  assert.equal(load.memberships, 5, 'five (bus, group) pairs, not five buses');
  ok('an id-keyed file becomes membership, and a bus may sit in several groups');

  // Three different bad rows, each counted under its own reason. A row that
  // silently vanished is a group that silently shrank.
  const reasons = load.refusals.map((entry) => entry.reason).join(' ');
  assert.equal(
    load.refusals.reduce((sum, entry) => sum + entry.rows, 0),
    3,
  );
  assert.match(reasons, /blank bus number cell/);
  assert.match(reasons, /"four" is not a bus number/);
  assert.match(reasons, /blank group cell/);
  ok('refused rows are counted under their own reasons, never swallowed');

  const summary = summarizeBusGroups([...INDEX.ids]);
  assert.equal(summary.groups, 2);
  assert.equal(summary.mapped, 3, '4101, 4102, 4103');
  assert.deepEqual(summary.offList, [99999]);
  // No figure here is a bus count: 3 + 2 is five memberships over four ids.
  assert.equal(summary.mapped + summary.offList.length, 4);
  ok('the summary speaks in groups, distinct ids and off-list ids — never a summed membership');

  // Judged against NOTHING is not judged against an empty set: with no list
  // loaded, flagging every id would cry wolf on exactly the rows nothing is
  // known about.
  const unchecked = summarizeBusGroups(undefined);
  assert.deepEqual(unchecked.offList, []);
  assert.deepEqual(unchecked.unmapped, []);
  assert.equal(unchecked.groups, 2);
  ok('with no bus set to judge against, coverage is reported as unchecked rather than as zero');
}

{
  clearBusGroups();
  const load = loadBusGroups(
    ['Bus Name,Grouping', 'SYNFLATS,South SYN', 'SPRUCEFORK,North SYN', 'NOWHERE,North SYN'].join(
      '\n',
    ),
    NAME_MAPPING,
    INDEX,
  );
  // Only the unambiguous name became membership; the other two rows are kept
  // beside the map with their own reasons, in file order.
  assert.deepEqual(busGroupNames(), ['South SYN']);
  assert.deepEqual(busesInGroup('South SYN'), [4103]);
  assert.equal(load.unresolved, 2);
  const kept = unresolvedBusMembershipRows();
  assert.deepEqual(
    kept.map((row) => row.name),
    ['SPRUCEFORK', 'NOWHERE'],
  );
  assert.match(kept[0].reason, /names 2 buses/);
  assert.match(kept[1].reason, /carries no bus named/);
  ok('a name-keyed file keeps its ambiguous and unknown rows beside the map, with reasons');

  // A name-keyed file with no list refuses ONCE, as a file, rather than
  // repeating the same sentence per row.
  assert.throws(
    () => planBusGroups('Bus Name,Grouping\nSYNFLATS,South SYN', NAME_MAPPING, undefined),
    /needs BUS_GENERAL loaded/,
  );
  ok('a name-keyed file with no BusList refuses once, as a file');
}

{
  clearBusGroups();
  // A mapping naming a column the file lacks refuses the whole file: the
  // mapping is the user's one free choice and a wrong one is not a row-level
  // problem.
  assert.throws(
    () => planBusGroups('BusID,Grouping\n4101,North SYN', NAME_MAPPING, INDEX),
    /does not carry/,
  );
  assert.equal(hasBusGroups(), false, 'and nothing moved');

  // A file every row of which is refused produces no membership, and says why
  // rather than leaving an empty map behind.
  assert.throws(
    () => planBusGroups('BusID,Grouping\nfour,North SYN', ID_MAPPING, INDEX),
    /produced no group membership/,
  );
  assert.equal(hasBusGroups(), false);
  ok('a refused file leaves the loaded map exactly as it was');
}

{
  clearBusGroups();
  // Kept rows alone are no map, and the refusal says why rather than nothing.
  assert.throws(
    () =>
      planBusGroups('Bus Name,Grouping\nNOWHERE,North SYN\nNOWHERE,South SYN', NAME_MAPPING, INDEX),
    /produced no group membership.*carries no bus named "NOWHERE"\. \(2 row\(s\)\)/,
  );
  assert.equal(hasBusGroups(), false);
  ok('a file of only unresolved names is refused, naming each reason with its row count');

  // A file read against the wrong list has a reason per name; the message
  // names five and counts the rest.
  const many = Array.from({ length: 40 }, (_, i) => `SAMPLE_GONE${i},G`).join('\n');
  assert.throws(
    () => planBusGroups(`Bus Name,Grouping\n${many}`, NAME_MAPPING, INDEX),
    (error) => {
      assert.match(error.message, /SAMPLE_GONE4"/);
      assert.doesNotMatch(error.message, /SAMPLE_GONE5"/);
      assert.match(error.message, /And 35 more reason\(s\)\.$/);
      return true;
    },
  );
  ok('a refusal of many unresolved names names five reasons and counts the rest');

  // A later list that names a kept bus once is counted, and only counted.
  const kept = [
    { group: 'G', name: 'SYNFLATS', reason: 'BUS_GENERAL carries no bus named "SYNFLATS".' },
    { group: 'G', name: 'SPRUCEFORK', reason: 'names 2 buses' },
    { group: 'G', name: 'NOWHERE', reason: 'carries no bus named' },
  ];
  assert.equal(keptRowsNowResolved(kept, INDEX), 1, 'only the uniquely named bus resolves');
  assert.equal(keptRowsNowResolved(kept, undefined), 0, 'no list resolves nothing');
  ok('kept rows a later BusList resolves to one bus are counted');
}

// ------------------------------------------------------------- the editor

{
  clearBusGroups();
  setBusMembership(new Map([['Hand SYN', [4101, 4103]]]), [
    { group: 'Hand SYN', name: 'SPRUCEFORK', reason: 'names 2 buses' },
  ]);
  assert.deepEqual(busesInGroup('Hand SYN'), [4101, 4103]);
  // Hand-built groups still record a provenance, because a bundle has to be
  // able to explain where its membership came from.
  assert.deepEqual(chosenBusGroupMapping(), {
    key: { by: 'id', idColumn: 'BusID' },
    groupColumn: 'Grouping',
  });
  assert.equal(unresolvedBusMembershipRows().length, 1, 'the kept rows ride along');
  assert.throws(() => setBusMembership(new Map()), /leaves no groups/);
  assert.equal(busGroupNames().length, 1, 'and the refusal changed nothing');
  ok('the editor may replace the map, carries the kept rows along, and cannot empty it');
}

// ------------------------------------------------------------- the bundle

{
  clearBusGroups();
  loadBusGroups(
    ['BusID,Grouping', '4101,North SYN', '4102,North SYN', '4103,South SYN'].join('\n'),
    ID_MAPPING,
    INDEX,
  );
  const saved = exportBusGroups();
  assert.deepEqual(saved.mapping, ID_MAPPING);
  // Pair arrays, not an object: the order is the file's own and must not ride
  // JSON object key order.
  assert.ok(Array.isArray(saved.members));
  assert.deepEqual(saved.members[0], ['North SYN', [4101, 4102]]);

  const roundTripped = readSavedBusGroups(JSON.parse(JSON.stringify(saved)));
  assert.deepEqual(roundTripped, saved);

  clearBusGroups();
  assert.equal(exportBusGroups(), null, 'a session with no map writes no field');
  adoptBusGroups(JSON.parse(JSON.stringify(saved)));
  assert.deepEqual(busGroupNames(), ['North SYN', 'South SYN']);
  assert.deepEqual(busesInGroup('North SYN'), [4101, 4102]);
  ok('the map round-trips through the manifest shape, ids and order intact');

  // Read strictly: a half-read membership is a group that silently shrank.
  assert.throws(() => readSavedBusGroups(null), /not an object/);
  assert.throws(
    () => readSavedBusGroups({ ...saved, mapping: { key: { by: 'unit-id' } } }),
    /"unit-id"/,
  );
  assert.throws(() => readSavedBusGroups({ ...saved, members: 'North SYN' }), /not a list/);
  assert.throws(
    () => readSavedBusGroups({ ...saved, members: [['North SYN', ['4101']]] }),
    /not a bus number/,
    'a member saved as TEXT is refused: the key type is the whole of this map',
  );
  assert.throws(() => readSavedBusGroups({ ...saved, unresolved: [{ group: 'x' }] }), /not text/);
  ok('a malformed saved map is refused whole rather than read half-way');
}

{
  // The manifest field is OPTIONAL, through the real writer and reader: a
  // bundle written before bus groups existed loads exactly as it did.
  const { buildManifest } = await import('../src/storage/envelope.ts');
  clearBusGroups();
  const { manifest: without } = buildManifest([], {});
  assert.equal(without.busGroups, undefined);

  loadBusGroups('BusID,Grouping\n4101,North SYN', ID_MAPPING, INDEX);
  const { manifest: with_ } = buildManifest([], { busGroups: exportBusGroups() });
  assert.deepEqual(with_.busGroups.members, [['North SYN', [4101]]]);
  assert.equal(with_.version, without.version, 'and the version integer does not move');
  ok('the bundle carries the map only when there is one, at the same manifest version');
  clearBusGroups();
}

// -------- BusGroups.csv, as the editor saves it, dropped back on the window
//
// Saved through the editor's own model and header, then handed to the drop
// classifier and the plan a drop runs: the classifier must recognise the
// editor's own header, or the file comes back unrecognized.

{
  const { MembershipModel } = await import('../src/ui/membership-model.ts');
  const { classify } = await import('../src/detect.ts');
  const model = new MembershipModel(new Map([['SAMPLE_NORTH', ['90001', '90002']]]));
  // BusGroups.csv's header, as the file carries it.
  const saved = model.toCsv('BusID,Grouping');
  const verdict = classify(new TextEncoder().encode(saved), 'BusGroups.csv');
  assert.equal(verdict.kind, 'groupings', verdict.reason);
  assert.deepEqual(
    EDITOR_CSV_HEADERS,
    [
      ['BusID', 'Grouping'],
      ['BusID', 'Grouping', 'Sign'],
      ['BusID', 'Name', 'Grouping'],
      ['BusID', 'Name', 'Grouping', 'Sign'],
    ],
    'and it is what the editor writes, the plain header first',
  );
  assert.deepEqual(verdict.writtenBy, ['bus'], 'only the bus editor writes this header');
  assert.deepEqual(
    planBusGroups(saved, EDITOR_MAPPING, undefined).members.get('SAMPLE_NORTH'),
    [90001, 90002],
  );
  ok("the bus editor's saved file is a groupings drop, and reloads to the same map");
}

// ----------------------------------------------------- the factor on a member

const SIGN_MAPPING = { ...ID_MAPPING, directionColumn: 'Sign' };

{
  clearBusGroups();
  const file = [
    'BusID,Grouping,Sign',
    '4101,SAMPLE_N,subtracted',
    '4102,SAMPLE_N,-1',
    '4103,SAMPLE_N,reversed',
    '4104,SAMPLE_N,',
    '4101,SAMPLE_S,added',
  ].join('\n');
  const plan = planBusGroups(file, SIGN_MAPPING, undefined);
  assert.deepEqual([...plan.reversed.get('SAMPLE_N')], [4101, 4102, 4103]);
  assert.equal(plan.reversed.has('SAMPLE_S'), false);
  assert.equal(plan.reversedCount, 3);
  assert.deepEqual(plan.refusals, []);
  loadBusGroups(file, SIGN_MAPPING, undefined);
  assert.deepEqual(
    [...coefficientsOfGroup('SAMPLE_N')],
    [
      [4101, -1],
      [4102, -1],
      [4103, -1],
      [4104, 1],
    ],
  );
  assert.deepEqual(busesInGroup('SAMPLE_N'), [4101, 4102, 4103, 4104], 'order is kept');
  ok('a Sign column reads subtracted, -1, reversed and blank; the map holds each bus its factor');
}

{
  const file = [
    'BusID,Grouping,Sign',
    '4101,SAMPLE_N,subtracted',
    '4102,SAMPLE_N,sideways',
    '4101,SAMPLE_N,added',
    '4103,SAMPLE_N,added',
  ].join('\n');
  const plan = planBusGroups(file, SIGN_MAPPING, undefined);
  assert.equal(plan.refusals.length, 2);
  assert.match(plan.refusals[0].reason, /"sideways" is not a direction/);
  assert.match(plan.refusals[1].reason, /both signs/);
  assert.equal(plan.refusals[1].rows, 1);
  assert.deepEqual(plan.members.get('SAMPLE_N'), [4101, 4103]);
  assert.deepEqual([...plan.reversed.get('SAMPLE_N')], [4101], 'the first row keeps it');
  assert.equal(plan.reversedCount, 1);

  const same = ['BusID,Grouping,Sign', '4101,G,-1', '4101,G,subtracted'].join('\n');
  assert.deepEqual(planBusGroups(same, SIGN_MAPPING, undefined).refusals, []);
  ok('an unknown cell is refused and counted; a pair given both signs keeps the first row');
}

{
  const file = ['BusID,Grouping,Sign', '4101,G,subtracted'].join('\n');
  const plan = planBusGroups(file, ID_MAPPING, undefined);
  assert.equal(plan.reversed.size, 0);
  assert.throws(
    () => planBusGroups(file, { ...ID_MAPPING, directionColumn: 'Missing' }, undefined),
    /"Missing" column/,
  );
  ok('with no direction column mapped every bus is added, and a missing one refuses the file');
}

{
  clearBusGroups();
  const file = [
    'Bus Name,Grouping,Sign',
    'SYNFLATS,G,added',
    'SPRUCEFORK,G,subtracted',
    'NOWHERE,G,added',
  ].join('\n');
  const mapping = { ...NAME_MAPPING, directionColumn: 'Sign' };
  loadBusGroups(file, mapping, INDEX);
  assert.deepEqual(
    unresolvedBusMembershipRows().map((row) => row.direction),
    ['reversed', undefined],
  );
  assert.deepEqual(exportBusGroups().mapping, mapping);
  adoptBusGroups(JSON.parse(JSON.stringify(exportBusGroups())));
  assert.equal(chosenBusGroupMapping().directionColumn, 'Sign');
  assert.equal(unresolvedBusMembershipRows()[0].direction, 'reversed');
  ok('a kept name row carries its sign through load, export and adopt');
}

{
  clearBusGroups();
  setBusMembership(
    new Map([['SAMPLE_N', [4101, 4102]]]),
    [],
    new Map([
      ['SAMPLE_N', new Set([4102, 9999])],
      ['Gone', new Set([4101])],
    ]),
  );
  assert.deepEqual(exportBusGroups().reversed, [['SAMPLE_N', [4102]]]);
  // A frozen list reaches the resolver as numbers; a key the map lacks is +1.
  const frozen = coefficientsOfGroup('SAMPLE_N', [4102, 4101, 7777]);
  assert.deepEqual(
    [...frozen],
    [
      [4102, -1],
      [4101, 1],
      [7777, 1],
    ],
  );
  assert.equal(frozen.get(4102), -1, 'keys are numbers, so a bus id finds its sign');
  assert.equal(frozen.has('4102'), false);
  setBusMembership(new Map([['SAMPLE_N', [4101]]]));
  assert.equal('reversed' in exportBusGroups(), false, 'a re-set clears the old signs');
  ok('the editor setter keeps only pairs that name members; a frozen key the map lacks is +1');
}

{
  const { classify } = await import('../src/detect.ts');
  const verdict = classify(
    new TextEncoder().encode('BusID,Grouping,Sign\n4101,G,added\n'),
    'BusGroups.csv',
  );
  assert.equal(verdict.kind, 'groupings', verdict.reason);
  assert.deepEqual(verdict.writtenBy, ['bus']);
  ok("the bus editor's signed header is a groupings drop only the bus editor writes");
}

// -------------------------------------------- kept name rows in Save CSV

{
  // The Save CSV's text, composed as the editor does: header, member rows,
  // then kept rows, through the pure shape.
  const save = (members, kept, reversed = new Set()) => {
    const signed = reversed.size > 0 || keptSigned(kept);
    const shape = busEditorShape(kept, signed);
    return (
      [
        shape.columns.join(','),
        ...members.map(([id, group]) =>
          shape.row(id, group, reversed.has(`${group}|${id}`) ? 'reversed' : 'forward').join(','),
        ),
        ...kept.map((r) => shape.keptRow(r.name, r.group, r.direction ?? 'forward').join(',')),
      ].join('\n') + '\n'
    );
  };
  const MEMBERS = [
    ['4101', 'G'],
    ['4103', 'G'],
  ];
  const SIGNED_READ = { ...EDITOR_MAPPING, directionColumn: 'Sign' };

  assert.equal(save(MEMBERS, []), 'BusID,Grouping\n4101,G\n4103,G\n');
  assert.equal(
    save(MEMBERS, [], new Set(['G|4103'])),
    'BusID,Grouping,Sign\n4101,G,added\n4103,G,subtracted\n',
  );
  assert.deepEqual(EDITOR_CSV_HEADERS[0], ['BusID', 'Grouping'], 'plain header stays first');
  assert.deepEqual(EDITOR_CSV_HEADERS[1], ['BusID', 'Grouping', 'Sign']);
  assert.equal(keptSigned([{ group: 'G', name: 'X', reason: '', direction: 'reversed' }]), true);
  assert.equal(keptSigned([{ group: 'G', name: 'X', reason: '' }]), false);
  ok('a map without kept rows saves exactly the bytes it always did');

  const kept = [
    { group: 'G', name: 'Ghost_Plus', reason: 'r' },
    { group: 'G', name: 'Ghost, Minus', reason: 'r', direction: 'reversed' },
  ];
  const text = save(MEMBERS, kept);
  assert.equal(
    text,
    'BusID,Name,Grouping,Sign\n4101,,G,added\n4103,,G,added\n' +
      ',Ghost_Plus,G,added\n,"Ghost, Minus",G,subtracted\n',
  );
  {
    const plan = planBusGroups(text, SIGNED_READ, INDEX);
    assert.deepEqual(plan.members.get('G'), [4101, 4103]);
    assert.deepEqual(
      plan.kept.map(({ group, name, direction }) => [group, name, direction]),
      [
        ['G', 'Ghost_Plus', undefined],
        ['G', 'Ghost, Minus', 'reversed'],
      ],
      'names keep their case through Save CSV and a reload',
    );
  }
  // With no BusList a name row is refused and counted, as in any name-keyed
  // file, so no kept row carries a reason that a later list would falsify.
  {
    const plan = planBusGroups(text, SIGNED_READ, undefined);
    assert.deepEqual(plan.members.get('G'), [4101, 4103]);
    assert.deepEqual(plan.kept, []);
    assert.equal(plan.refusals.length, 1);
    assert.equal(plan.refusals[0].rows, 2);
    assert.match(plan.refusals[0].reason, /needs .* loaded/);
  }
  ok(
    '+1 and -1 kept rows, one with a comma, round-trip with a BusList; with none they are refused',
  );

  const unsigned = save(MEMBERS, [kept[0]]);
  assert.equal(unsigned.split('\n')[0], 'BusID,Name,Grouping');
  assert.equal(planBusGroups(unsigned, EDITOR_MAPPING, INDEX).kept[0].name, 'Ghost_Plus');

  // With a list, a blank id plus a name the list carries becomes a member.
  const known = planBusGroups('BusID,Name,Grouping\n4101,,G\n,SYNFLATS,G\n', EDITOR_MAPPING, INDEX);
  assert.deepEqual(known.members.get('G'), [4101, 4103]);
  // A row with an id ignores its Name cell.
  const idWins = planBusGroups('BusID,Name,Grouping\n4101,SYNFLATS,G\n', EDITOR_MAPPING, INDEX);
  assert.deepEqual(idWins.members.get('G'), [4101]);
  ok('a blank id reads by name through the list; an id ignores its Name cell');

  // A mixed-case name still reads through the list's case-blind lookup.
  const lower = planBusGroups('BusID,Name,Grouping\n4101,,G\n,SynFlats,G\n', EDITOR_MAPPING, INDEX);
  assert.deepEqual(lower.members.get('G'), [4101, 4103]);

  // A blank id of spaces is blank.
  const spaces = planBusGroups(
    'BusID,Name,Grouping\n4101,,G\n   ,SYNFLATS,G\n',
    EDITOR_MAPPING,
    INDEX,
  );
  assert.deepEqual(spaces.members.get('G'), [4101, 4103]);

  // A hand-made file is not the editor's: its blank id stays a refused row,
  // never a kept group row read from a spreadsheet's Name cell.
  const hand = planBusGroups(
    'Bus Number,Name,Zone\n4101,,Z1\n,SYNFLATS,Z1\n,Total,Z1\n',
    { key: { by: 'id', idColumn: 'Bus Number' }, groupColumn: 'Zone' },
    INDEX,
  );
  assert.deepEqual(hand.members.get('Z1'), [4101]);
  assert.deepEqual(hand.kept, []);
  assert.equal(hand.refusals[0].rows, 2);
  assert.match(hand.refusals[0].reason, /blank bus number cell/);
  ok("only the editor's own header reads a blank id by name; a hand file refuses and counts it");

  const blank = planBusGroups('BusID,Name,Grouping\n4101,,G\n,,G\n', EDITOR_MAPPING, INDEX);
  assert.equal(blank.refusals.length, 1);
  assert.equal(blank.refusals[0].rows, 1);
  ok('a row with a blank id and a blank Name is refused and counted');
}

// -- Bus: the guard on a file

{
  const { guardCell } = await import('../src/lookups/parse.ts');
  const shape = busEditorShape([{ group: '=Peak', name: '=a,b', reason: 'r' }], false);
  // One owner per cell: the shape guards its own text, then quotes it.
  assert.deepEqual(shape.keptRow('=a,b', '=Peak'), ['', '"\'=a,b"', "'=Peak"]);
  assert.deepEqual(shape.row('101', 'G'), ['101', '', 'G'], "a member row is the handler's");
  const text = "BusID,Name,Grouping\n101,,'=Peak\n,\"'=a,b\",'=Peak\n";
  const plan = planBusGroups(text, EDITOR_MAPPING, INDEX);
  assert.deepEqual([...plan.members.keys()], ['=Peak']);
  assert.deepEqual(plan.members.get('=Peak'), [101]);
  assert.deepEqual(
    plan.kept.map(({ group, name }) => [group, name]),
    [['=Peak', '=a,b']],
  );
  // A real name that starts with a quote survives: written with one more.
  assert.equal(guardCell("'=x"), "''=x");
  const quoted = planBusGroups(
    'BusID,Name,Grouping\n4101,,G\n,"\'\'=x",G\n',
    EDITOR_MAPPING,
    INDEX,
  );
  assert.equal(quoted.kept[0].name, "'=x");
  // A name with no guard reads as written.
  assert.equal(
    planBusGroups('BusID,Name,Grouping\n4101,,G\n,PLAIN,G\n', EDITOR_MAPPING, INDEX).kept[0].name,
    'PLAIN',
  );
  ok(
    'a kept name =a,b is written guarded then quoted and reads back =a,b; one guard comes off a file',
  );
}

console.log(`\n${checks} checks passed.`);
