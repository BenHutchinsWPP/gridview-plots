// src/app/browse-wiring.ts
//
// The browse drawer's side of the root: which tabs are declared from which
// rows, the handlers its clicks land in, and the Selected tab's switches. The
// drawer is global chrome spanning every kind, so this is the one place the
// kinds' tab declarations, retarget answers and group editors meet.
//
// The pins, the render, the ranking buffers and the per-kind variable memory
// are the root's, handed in; this holds only the Selected tab's answers for
// one pin set, a cache rebuilt whenever the pins or the tables move.

import busRules from '../../data/bus/quantity-rules.json' with { type: 'json' };
import generatorRules from '../../data/generator/quantity-rules.json' with { type: 'json' };
import interfaceRules from '../../data/interface/quantity-rules.json' with { type: 'json' };
import { CALC_KIND, CALC_TAB_ID, calcSlotKey } from '../calc/ids';
import type { Calculation } from '../calc/model';
import type { OperandCatalog, PickObject, PickVariable } from '../calc/ui/catalog';
import { mergeUnitChoices, type UnitChoice, type UnitRuleIn } from '../calc/units';
import type { RankMemo } from '../kernels';
import type { LookupTable, LookupVariant } from '../lookups/types';
import type { RangeLimits } from '../series/range';
import type { AreaQuery } from '../tables/area/types';
import { areasIn, groupingNames } from '../tables/area/groupings';
import { combinesAcrossAreas, groupsRefusal as areaGroupsRefusal } from '../tables/area/rules';
import { declareAreaTabs } from '../tables/area/ui/browse';
import { areaAnswers } from '../tables/area/ui/retarget';
import { BUS_GROUP_BY, busesInGroup, busGroupNames } from '../tables/bus/groups';
import {
  busLabel,
  combinesAcrossBuses,
  groupsRefusal as busGroupsRefusal,
} from '../tables/bus/rules';
import { declareBusTabs } from '../tables/bus/ui/browse';
import { busAnswers } from '../tables/bus/ui/retarget';
import { derivedAttribute } from '../tables/generator/derived';
import {
  combinesAcrossGenerators,
  groupsRefusal as generatorGroupsRefusal,
} from '../tables/generator/rules';
import { GENERATOR_GROUP_BY, generatorGroupNames, unitsInGroup } from '../tables/generator/groups';
import { declareGeneratorTabs } from '../tables/generator/ui/browse';
import { generatorAnswers } from '../tables/generator/ui/retarget';
import {
  combinesAcrossInterfaces,
  groupsRefusal as interfaceGroupsRefusal,
} from '../tables/interface/rules';
import {
  INTERFACE_GROUP_BY,
  interfaceGroupNames,
  membersOfGroup,
} from '../tables/interface/groups';
import { declareInterfaceTabs } from '../tables/interface/ui/browse';
import { interfaceAnswers } from '../tables/interface/ui/retarget';
import type { AreaTable } from '../tables/area/types';
import type { BusTable } from '../tables/bus/types';
import type { GeneratorTable } from '../tables/generator/types';
import type { InterfaceTable } from '../tables/interface/types';
import { withRowId, type BrowseRowRef, type SelectionEntry } from '../ui/browse-model';
import { carriedVariable, pairTabs } from '../ui/browse-strip';
import type { DeclaredTab } from './browse-tabs';
import type {
  BrowseDrawer,
  BrowseDrawerHandlers,
  BrowseTabSource,
  HourlyDownload,
  SwitchAnswers,
} from '../ui/browse-drawer';
import {
  caseSwitch,
  percentSwitch,
  retargetCase,
  retargetPercent,
  retargetPin,
  retargetVariable,
  variableSwitch,
  type CaseSwitch,
  type KindAnswers,
  type KindRetarget,
  type KindRetargets,
  type PercentSwitch,
  type RetargetRow,
  type VariableSwitch,
} from '../ui/browse-retarget';
import { identityOf, type BrowseKindRow, type BrowseScopes } from './browse-scope';
import type { CaseViews } from './case-views';
import type { GroupedKind, GroupEditing } from './group-editing';

let unitList: readonly UnitChoice[] | undefined;
/** The units a Calculation may carry: what the kinds' rule files know, merged
 * once, then "ratio, no unit". Area's ratio is that last entry. */
export function unitChoices(): readonly UnitChoice[] {
  unitList ??= mergeUnitChoices([
    busRules.units as readonly UnitRuleIn[],
    generatorRules.units as readonly UnitRuleIn[],
    interfaceRules.units as readonly UnitRuleIn[],
  ]);
  return unitList;
}

/** Tabs that show one variable two ways (entity and groups), each naming the
 * other, so a variable picked on one is what the other shows. */
const PAIRED_TABS: Readonly<Record<string, string>> = {
  area: 'area-groups',
  'area-groups': 'area',
  generator: 'generator-groups',
  'generator-groups': 'generator',
  bus: 'bus-groups',
  'bus-groups': 'bus',
  interface: 'interface-groups',
  'interface-groups': 'interface',
};

/** Tabs that answer for only SOME of their kind's quantities, and the rule.
 * A groups tab can only sum, so a quantity its kind will not combine is left
 * out of its dropdown (and not carried over by the pairing). */
const TAB_OFFERS: Readonly<
  Record<string, (variable: string, holders: readonly BrowseKindRow['data'][]) => boolean>
> = {
  'area-groups': combinesAcrossAreas,
  'generator-groups': combinesAcrossGenerators,
  'bus-groups': combinesAcrossBuses,
  'interface-groups': combinesAcrossInterfaces,
};

/** Why a groups tab cannot show a variable, for the entity tab's disabled
 * groups toggle. Keyed like `TAB_OFFERS`, and refused exactly when that
 * predicate refuses. */
const TAB_REFUSALS: Readonly<Record<string, (variable: string) => string>> = {
  'area-groups': areaGroupsRefusal,
  'generator-groups': generatorGroupsRefusal,
  'bus-groups': busGroupsRefusal,
  'interface-groups': interfaceGroupsRefusal,
};

/** One kind's switch answers over its loaded tables, with the rule its
 * groups tab offers by, so a switched group pin never lands on a quantity
 * that tab would refuse. */
function retargetOf<D extends BrowseKindRow['data']>(
  kind: string,
  rows: readonly RetargetRow<D>[],
  answers: KindAnswers<D>,
): KindRetarget<D> {
  return {
    ...answers,
    rows,
    combines: (variable, data) => TAB_OFFERS[PAIRED_TABS[kind] ?? '']?.(variable, [data]) ?? true,
  };
}

/** Calculations as the switch sees them: one table each, in no Case, whose
 * one quantity is its unit. A Calculation pin never moves its variable or
 * Case, but "% of range" reads its unit from here. */
export function calculationRetarget(calcs: readonly Calculation[]): KindRetarget {
  return {
    rows: calcs.map((calc) => ({
      caseId: '',
      slotKey: calcSlotKey(calc.id),
      data: { quantity: calc.unit },
    })),
    subjectIn(ref) {
      const index = calcs.findIndex((calc) => calcSlotKey(calc.id) === ref.slotKey);
      return index < 0 ? null : { axisIndex: index };
    },
    unitOf: (_variable, data) => data.quantity ?? '',
    combines: () => false,
  };
}

/** What the Calculation editor's picker needs from each kind that only the
 * kind knows: its tab label, its entities with presence, and its authored
 * groups. Every answer about a SERIES (has data, unit, sums) comes from the
 * kind's retarget answers, the ones the Selected tab switches by. */
interface PickKind {
  readonly kind: string;
  readonly label: string;
  /** The `groupBy` its groups tab builds its rows with, so an operand's row id
   * is that tab's. */
  readonly groupBy: string;
  entities(data: unknown): readonly { key: string; label?: string; present: boolean }[];
  entityOf(key: string): string | number;
  groupNames(): readonly string[];
  membersIn(group: string): number;
}

const PICK_KINDS: readonly PickKind[] = [
  {
    kind: 'area',
    label: 'Area',
    groupBy: 'Group',
    entities(data) {
      const table = data as AreaTable;
      const width = table.metrics.length;
      return table.areas.map((area, i) => ({
        key: area,
        present: table.presence.subarray(i * width, (i + 1) * width).some((byte) => byte === 1),
      }));
    },
    entityOf: (key) => key,
    groupNames: groupingNames,
    membersIn: (group) => areasIn(group).length,
  },
  {
    kind: 'generator',
    label: 'Generator',
    groupBy: GENERATOR_GROUP_BY,
    entities(data) {
      const table = data as GeneratorTable;
      return table.generators.map((name, i) => ({ key: name, present: table.presence[i] === 1 }));
    },
    entityOf: (key) => key,
    groupNames: generatorGroupNames,
    membersIn: (group) => unitsInGroup(group).length,
  },
  {
    kind: 'bus',
    label: 'Bus',
    groupBy: BUS_GROUP_BY,
    entities(data) {
      const table = data as BusTable;
      return Array.from(table.buses, (id, i) => ({
        key: String(id),
        label: busLabel(table.names[i] ?? '', id),
        present: table.presence[i] === 1,
      }));
    },
    entityOf: (key) => Number(key),
    groupNames: busGroupNames,
    membersIn: (group) => busesInGroup(group).length,
  },
  {
    kind: 'interface',
    label: 'Interface',
    groupBy: INTERFACE_GROUP_BY,
    entities(data) {
      const table = data as InterfaceTable;
      return table.interfaces.map((name, i) => ({ key: name, present: table.presence[i] === 1 }));
    },
    entityOf: (key) => key,
    groupNames: interfaceGroupNames,
    membersIn: (group) => membersOfGroup(group).length,
  },
];

const GROUPS_SUFFIX = '-groups';

export interface BrowseWiringHost {
  views: CaseViews;
  /** The drawer's per-kind variable memory and the scoping over it. */
  browse: BrowseScopes;
  /** One buffer for every ranked row of every tab, cut to each table's
   * plane (or outgrown by a longer one, see `fitScratch`). */
  scratch: Float32Array;
  /** Every tab's ranking, kept per cube while its mask and rows hold still. */
  ranks: RankMemo;
  query(): AreaQuery;
  areaMemberships(): ReadonlyMap<string, readonly string[]>;
  generatorMemberships(): ReadonlyMap<string, readonly string[]>;
  busMemberships(): ReadonlyMap<number, readonly string[]>;
  lookupFor(variant: LookupVariant): LookupTable | undefined;
  interfaceRange(
    caseId: string,
    interfaceName: string,
    year: number,
    numYears: number,
  ): RangeLimits;
  /** The drawer these handlers are wired into, created after them. */
  drawer(): BrowseDrawer;
  /** The pins as the render path reads them. */
  pinned(): readonly SelectionEntry[];
  /** The drawer's pins or preview moved; the root keeps them and renders. */
  select(pinned: readonly SelectionEntry[], preview: BrowseRowRef | null): void;
  render(): void;
  downloadHourly(download: HourlyDownload): void;
  editors: Readonly<
    Record<GroupedKind, Pick<GroupEditing<unknown, unknown>, 'addShown' | 'editFromTab'>>
  >;
  /** Area's editor, whose groupings are the root's own. */
  editAreaGroups(): void;
  /** The session's Calculations, in store order (a row's `axisIndex`). */
  calculations(): readonly Calculation[];
  /** The Calculations tab, declared by the root's Calculations half. */
  calculationTab(): DeclaredTab<BrowseTabSource['build']>;
  /** A button on the Calculations tab or in one of its rows. */
  actCalculation(actionId: string, ref?: BrowseRowRef): void;
}

export function createBrowseWiring(host: BrowseWiringHost) {
  const { views, browse, scratch: browseScratch, ranks: browseRanks } = host;

  /** Each kind's answers to the Selected tab's switch, over every loaded
   * table (not the enabled scope: a pin's Case may be switched off). */
  function pinRetargets(): KindRetargets {
    return {
      area: retargetOf('area', views.areaRows(), areaAnswers),
      bus: retargetOf('bus', views.busRows(), busAnswers),
      generator: retargetOf('generator', views.generatorRows(), generatorAnswers),
      interface: retargetOf('interface', views.interfaceRows(), interfaceAnswers),
      [CALC_KIND]: calculationRetarget(host.calculations()),
    };
  }

  /** What the Calculation editor may pick: the Cases, each one's kind tabs,
   * their objects and the variables each answers for. Built over the same
   * retarget answers the Selected tab switches by, so an operand is exactly a
   * row some tab builds, and a group is named, never frozen to its members. */
  function operandCatalog(): OperandCatalog {
    // Every method reads the loaded tables itself: a catalog kept while a drop
    // or a group edit happens never mixes old tables with new groups.
    const rowsIn = (kind: string, caseId: string) =>
      (pinRetargets()[kind]?.rows ?? []).filter((row) => row.caseId === caseId);
    /** The kind a tab id belongs to, and whether it is the groups tab. */
    const tabOf = (tableId: string) => {
      const group = tableId.endsWith(GROUPS_SUFFIX);
      const kind = PICK_KINDS.find(
        (entry) => entry.kind === (group ? tableId.slice(0, -GROUPS_SUFFIX.length) : tableId),
      );
      return kind === undefined ? undefined : { kind, group };
    };
    const tableLabel = (kind: string, group: boolean) => {
      const label = PICK_KINDS.find((entry) => entry.kind === kind)?.label ?? kind;
      return group ? `${label} Groups` : label;
    };

    /** What an object answers in a Case: its variables, and when there are
     * none, why. A quantity two tables of the Case hold is listed once, with a
     * refusal, since its operand would name only one of them. */
    function answers(
      caseId: string,
      tableId: string,
      objectKey: string,
    ): { list: PickVariable[]; refusal?: string } {
      const tab = tabOf(tableId);
      const owner = views.caseChoices().find((entry) => entry.id === caseId);
      const retarget = tab === undefined ? undefined : pinRetargets()[tab.kind.kind];
      if (tab === undefined || owner === undefined || retarget === undefined) return { list: [] };
      const entity = tab.group ? objectKey : tab.kind.entityOf(objectKey);
      const quantitiesOf = (data: (typeof retarget.rows)[number]['data']) =>
        data.metrics ?? (data.quantity ? [data.quantity] : []);
      const rows = retarget.rows.filter((row) => row.caseId === caseId);
      const list: PickVariable[] = [];
      let refused: string | undefined;
      let summable = false;
      for (const row of rows) {
        for (const variable of quantitiesOf(row.data)) {
          if (tab.group && !retarget.combines(variable, row.data)) {
            refused ??= TAB_REFUSALS[tableId]?.(variable);
            continue;
          }
          summable = true;
          const probe = withRowId({
            kind: tab.kind.kind,
            caseId,
            slotKey: row.slotKey,
            entity,
            variable,
            unit: '',
            axisIndex: -1,
            ...(tab.group ? { groupBy: tab.kind.groupBy, groupValue: objectKey } : {}),
          });
          const at = retarget.subjectIn(probe, row.data, variable);
          if (at === null) continue;
          if (list.some((entry) => entry.variable === variable)) continue;
          const unit = retarget.unitOf(variable, row.data);
          const holders = rows.filter((other) => quantitiesOf(other.data).includes(variable));
          list.push({
            variable,
            unit,
            operand: {
              caseId,
              caseName: owner.name,
              kind: tab.kind.kind,
              slotKey: row.slotKey,
              variable,
              unit,
              entity,
              ...(at.label !== undefined && !tab.group ? { label: at.label } : {}),
              ...(tab.group ? { groupBy: tab.kind.groupBy, groupValue: objectKey } : {}),
            },
            ...(holders.length > 1
              ? {
                  refusal: `${variable} is held by more than one ${tab.kind.label} table in this Case, so it names no one series.`,
                }
              : {}),
          });
        }
      }
      if (list.length > 0 || !tab.group) return { list };
      return {
        list,
        refusal:
          refused !== undefined && !summable
            ? refused
            : `No member of ${objectKey} has data in this Case.`,
      };
    }

    return {
      cases: () =>
        views.caseChoices().map((entry) => ({
          id: entry.id,
          name: entry.name,
          label: entry.label,
          span: views.spanOfCase(entry.id),
        })),
      tables(caseId) {
        const out: { id: string; label: string }[] = [];
        for (const pick of PICK_KINDS) {
          if (rowsIn(pick.kind, caseId).length === 0) continue;
          out.push({ id: pick.kind, label: pick.label });
          if (pick.groupNames().length > 0) {
            out.push({ id: pick.kind + GROUPS_SUFFIX, label: `${pick.label} Groups` });
          }
        }
        return out;
      },
      objects(caseId, tableId) {
        const tab = tabOf(tableId);
        if (tab === undefined) return [];
        if (tab.group) {
          return tab.kind.groupNames().map<PickObject>((name) => {
            const n = tab.kind.membersIn(name);
            const { refusal } = answers(caseId, tableId, name);
            return {
              key: name,
              label: name,
              group: true,
              detail: `${n} member${n === 1 ? '' : 's'}`,
              ...(refusal !== undefined ? { refusal } : {}),
            };
          });
        }
        const seen = new Map<string, PickObject>();
        for (const row of rowsIn(tab.kind.kind, caseId)) {
          for (const entity of tab.kind.entities(row.data)) {
            if (entity.present && !seen.has(entity.key)) {
              seen.set(entity.key, {
                key: entity.key,
                label: entity.label ?? entity.key,
                group: false,
              });
            }
          }
        }
        return [...seen.values()];
      },
      variables: (caseId, tableId, objectKey) => answers(caseId, tableId, objectKey).list,
      tableLabel,
    };
  }

  /** The Selected tab's switches, held while the pins and every table they
   * could move to hold still: the drawer asks on every draw, and a group's
   * answer can scan a whole axis. */
  let selectedSwitches:
    | {
        pins: readonly SelectionEntry[];
        key: string;
        variable: VariableSwitch;
        percent: PercentSwitch;
        case: CaseSwitch;
        /** One pin's own switches, by row id, filled as its row paints. */
        row(rowId: string): SwitchAnswers;
      }
    | undefined;

  function switchesFor(signature: string) {
    const pinned = host.pinned();
    const tables = [
      ...views.areaRows(),
      ...views.busRows(),
      ...views.generatorRows(),
      ...views.interfaceRows(),
    ]
      .map((row) => identityOf(row.data))
      .join(',');
    // Labels too: a rename in Contents relabels the Case options.
    const cases = views.caseChoices();
    const named = cases.map((entry) => `${entry.id}=${entry.label}`).join(',');
    const calcs = host
      .calculations()
      .map((calc) => `${calc.id}=${calc.unit}`)
      .join(',');
    const key = `${signature}\u0001${tables}\u0001${named}\u0001${calcs}`;
    if (selectedSwitches?.pins !== pinned || selectedSwitches.key !== key) {
      const refs = pinned.map((entry) => entry.ref);
      const kinds = pinRetargets();
      const rows = new Map<string, SwitchAnswers>();
      selectedSwitches = {
        pins: pinned,
        key,
        variable: variableSwitch(refs, kinds),
        percent: percentSwitch(refs, kinds),
        case: caseSwitch(refs, kinds, cases),
        row(rowId) {
          let held = rows.get(rowId);
          if (!held) {
            const one = refs.filter((ref) => ref.id === rowId);
            held = {
              case: caseSwitch(one, kinds, cases),
              variable: variableSwitch(one, kinds),
              percent: percentSwitch(one, kinds),
            };
            rows.set(rowId, held);
          }
          return held;
        },
      };
    }
    return selectedSwitches;
  }

  /** Every browse tab, loaded or not, each declared in its own kind's
   * directory. Every tab is scoped by the same loaded cases and the same hour
   * filter, so a number in the drawer means the same thing whichever tab it
   * is under. */
  function declareBrowseTabs() {
    const { cases, filters } = host.query();
    const scopedCases = new Map(
      views
        .caseChoices()
        .map((entry) => [entry.id, { name: entry.name, label: entry.label }] as const),
    );
    const scope = <T extends BrowseKindRow>(
      rows: readonly T[],
      kind: string,
      pairedWith?: string,
    ) => browse.scope(rows, kind, cases, filters, scopedCases, pairedWith, TAB_OFFERS[kind]);
    const area = scope(views.areaRows(), 'area');
    const areaGroups = scope(views.areaRows(), 'area-groups', 'area');
    const generator = scope(views.generatorRows(), 'generator');
    const generatorGroups = scope(views.generatorRows(), 'generator-groups', 'generator');
    const bus = scope(views.busRows(), 'bus');
    const busGroups = scope(views.busRows(), 'bus-groups', 'bus');
    const iface = scope(views.interfaceRows(), 'interface');
    const ifaceGroups = scope(views.interfaceRows(), 'interface-groups', 'interface');

    const areaMemberships = host.areaMemberships();

    // Bar order: each kind's entity tab then its groups tab. Empty tabs are
    // hidden but stay in the signature, since a kind losing its last table
    // changes what a rebuild produces.
    const declared = [
      ...declareAreaTabs(area, areaGroups, browseScratch, browseRanks, areaMemberships),
      ...declareGeneratorTabs(
        generator,
        generatorGroups,
        host.lookupFor('generatorlist'),
        browseScratch,
        browseRanks,
        areaMemberships,
        host.generatorMemberships(),
      ),
      ...declareBusTabs(
        bus,
        busGroups,
        host.lookupFor('buslist'),
        browseScratch,
        browseRanks,
        areaMemberships,
        host.busMemberships(),
      ),
      ...declareInterfaceTabs(iface, ifaceGroups, browseScratch, browseRanks, host.interfaceRange),
      host.calculationTab(),
    ];
    // The strip shows each kind and its groups as one tab, so each side names
    // the other; the kinds' own declarations keep their ids and labels.
    return pairTabs(
      declared,
      PAIRED_TABS,
      (id) => TAB_OFFERS[id] !== undefined,
      (groupsId, variable) => browse.offered(groupsId, variable),
      (groupsId, variable) => TAB_REFUSALS[groupsId]?.(variable) ?? '',
    );
  }

  const handlers: BrowseDrawerHandlers = {
    resolveColor(ref) {
      if (ref.kind === 'generator' && ref.groupBy) {
        // Every derived attribute carries its own palette, so no branch is
        // needed here.
        return derivedAttribute(ref.groupBy)?.color(String(ref.groupValue ?? ref.entity));
      }
      return undefined;
    },
    onSelectionChange(pinned, preview) {
      // A pinned row is a `SeriesSpec`, and the kind that owns the axis
      // resolves it into a line.
      host.select(pinned, preview);
    },
    onVariableChange(variable) {
      // A view control: re-list and re-rank, never clear the selection (pins
      // span variables). It moves the ACTIVE kind's variable and its paired
      // groups tab's, nothing else.
      const active = host.drawer().activeTabId();
      browse.set(active, variable);
      const paired = PAIRED_TABS[active];
      // A paired tab that cannot offer this quantity keeps its own, rather
      // than silently falling back to its first quantity.
      if (paired !== undefined && browse.offered(paired, variable)) {
        browse.set(paired, variable);
      }
      host.render();
    },
    onDownloadHourly(download) {
      host.downloadHourly(download);
    },
    onAction(tabId, actionId, shown) {
      const { editors } = host;
      if (tabId === CALC_TAB_ID) {
        host.actCalculation(actionId);
        return;
      }
      if (actionId === 'add-shown-to-group') {
        // Routed by the tab it was clicked on, never by the rows: two kinds
        // offer this button and a row's `kind` is the only other thing that
        // could say which, which would make an empty table unroutable.
        if (tabId === 'bus') editors.bus.addShown(shown);
        else if (tabId === 'interface') editors.interface.addShown(shown);
        else editors.generator.addShown(shown);
        return;
      }
      if (actionId !== 'edit-groups') return;
      // The filtering happened on the ENTITY tab, so ask the drawer for that
      // tab's survivors. Undefined adds no dropdown entry.
      if (tabId === 'generator-groups') {
        editors.generator.editFromTab(host.drawer().filteredRows('generator'));
        return;
      }
      if (tabId === 'bus-groups') {
        editors.bus.editFromTab(host.drawer().filteredRows('bus'));
        return;
      }
      if (tabId === 'interface-groups') {
        editors.interface.editFromTab(host.drawer().filteredRows('interface'));
        return;
      }
      host.editAreaGroups();
    },
    onRowAction(tabId, actionId, ref) {
      if (tabId === CALC_TAB_ID) host.actCalculation(actionId, ref);
    },
    onSelectedVariableChange(variable) {
      const browseDrawer = host.drawer();
      const next = retargetVariable(browseDrawer.selection(), variable, pinRetargets());
      // Each pinned kind's tabs follow where their scope offers it, so the
      // next tick matches the pins. An entity tab's id is its kind's name.
      // Set before the pins land: that is the one render.
      for (const kind of new Set(next.map((entry) => entry.ref.kind))) {
        if (kind === CALC_KIND) continue;
        for (const tab of [kind, PAIRED_TABS[kind]]) {
          if (tab !== undefined && browse.offered(tab, variable)) browse.set(tab, variable);
        }
      }
      browseDrawer.replacePins(next, true);
    },
    onSelectedRowChange(rowId, field, value) {
      // One pin, through the same rules as the Switch all row given only
      // itself. The drawer's modes and the kind tabs stay put: they answer to
      // the whole selection.
      const browseDrawer = host.drawer();
      const kinds = pinRetargets();
      const move =
        field === 'case'
          ? (one: readonly SelectionEntry[]) => retargetCase(one, value, views.caseChoices(), kinds)
          : field === 'variable'
            ? (one: readonly SelectionEntry[]) => retargetVariable(one, value, kinds)
            : (one: readonly SelectionEntry[]) => retargetPercent(one, value === 'pct', kinds);
      browseDrawer.replacePins(
        retargetPin(browseDrawer.selection(), rowId, move),
        field !== 'case',
      );
    },
    onSelectedCaseChange(caseId) {
      const browseDrawer = host.drawer();
      browseDrawer.replacePins(
        retargetCase(browseDrawer.selection(), caseId, views.caseChoices(), pinRetargets()),
        false,
      );
    },
    onSelectedPercent(on) {
      // The drawer's mode follows before the pins land, so the next tick
      // matches them in one render.
      const browseDrawer = host.drawer();
      browseDrawer.setPerUnit(on);
      browseDrawer.replacePins(retargetPercent(browseDrawer.selection(), on, pinRetargets()), true);
    },
    onTabChange(tabId) {
      // One variable per kind across the toggle: the tab now shown takes the
      // one its pair was showing when it can answer for it.
      const paired = PAIRED_TABS[tabId];
      const carried = carriedVariable(
        paired === undefined ? undefined : browse.variable(paired),
        (variable) => browse.offered(tabId, variable),
      );
      if (carried !== undefined) browse.set(tabId, carried);
      // The variable dropdown belongs to the kind on screen, so a tab switch
      // is a re-render like any other view change. It moves no selection.
      host.render();
    },
    onPerUnitChange() {
      host.render();
    },
  };

  return {
    handlers,
    operandCatalog,
    declareTabs: declareBrowseTabs,
    /** The Selected tab's switches for the drawer's current build. */
    switches: switchesFor,
  };
}
