// src/ui/browse-strip.ts
//
// Which tabs the drawer's strip paints, and the mode each kind tab is in. A
// kind and its groups are two drawer tabs (their ids key views, actions and
// filters) but one tab on the strip, with a toggle between them. DOM-free, so
// a suite runs it.

export interface StripSource {
  readonly id: string;
  readonly label: string;
  /** A groups tab names its entity tab. */
  readonly groupsOf?: string;
  /** An entity tab names its groups tab; `refusal` is why they cannot show. */
  readonly groups?: { readonly id: string; readonly refusal?: string };
}

export interface StripTab {
  /** The drawer tab a click on it shows. */
  readonly id: string;
  /** 'Generator' or 'Generator Groups'. */
  readonly label: string;
  readonly active: boolean;
  readonly toggle?: {
    readonly pressed: boolean;
    /** The drawer tab the toggle shows. */
    readonly target: string;
    readonly refusal?: string;
  };
}

const NO_GROUPS = 'No groups can be shown for this variable.';

/**
 * One StripTab per source without `groupsOf`, in source order. `remembered`
 * maps an entity id to the tab id it was last left on. A kind's mode is the
 * active tab when that is its entity or groups tab, else the remembered one;
 * a REMEMBERED groups mode falls back to the entity when the toggle is
 * refused or the groups tab is not listed, so a variable the groups cannot
 * sum never lands on a groups tab that only refuses. The groups tab on screen
 * keeps its mode whatever the refusal says.
 */
export function stripTabs(
  sources: readonly StripSource[],
  activeId: string,
  remembered: ReadonlyMap<string, string>,
): StripTab[] {
  const byId = new Map(sources.map((source) => [source.id, source] as const));
  const tabs: StripTab[] = [];
  for (const source of sources) {
    if (source.groupsOf !== undefined) continue;
    const groups = source.groups;
    const groupsSource = groups === undefined ? undefined : byId.get(groups.id);
    if (groups === undefined) {
      tabs.push({ id: source.id, label: source.label, active: source.id === activeId });
      continue;
    }
    const refusal = groups.refusal ?? (groupsSource === undefined ? NO_GROUPS : undefined);
    const wanted =
      activeId === source.id || activeId === groups.id
        ? activeId
        : (remembered.get(source.id) ?? source.id);
    // A refusal gates only a REMEMBERED groups mode: the groups tab on screen
    // stays pressed and can always be released.
    const pressed =
      groupsSource !== undefined &&
      (activeId === groups.id || (wanted === groups.id && refusal === undefined));
    const shown = pressed && groupsSource ? groupsSource : source;
    tabs.push({
      id: shown.id,
      label: shown.label,
      active: shown.id === activeId,
      toggle: {
        pressed,
        target: pressed ? source.id : groups.id,
        ...(refusal === undefined ? {} : { refusal }),
      },
    });
  }
  return tabs;
}

/** The mode each kind is in, written down for the kinds on screen: the active
 * tab's mode comes back when its kind is clicked again from another tab. */
export function rememberModes(strip: readonly StripTab[], modes: Map<string, string>): void {
  for (const entry of strip) {
    if (!entry.active || !entry.toggle) continue;
    modes.set(entry.toggle.pressed ? entry.toggle.target : entry.id, entry.id);
  }
}

/** Where a click on a tab's toggle goes. On the active kind it flips the
 * mode; on any other kind it only brings that kind up in its own mode. */
export function toggleDestination(entry: StripTab): string | undefined {
  if (!entry.toggle) return undefined;
  return entry.active ? entry.toggle.target : entry.id;
}

/** The notes line for a tab: opened by why its groups are off, unless the
 * tab's own notes already say that. */
export function withGroupsNote(
  active: StripTab | undefined,
  notes: readonly string[],
): readonly string[] {
  const refusal = active?.toggle && !active.toggle.pressed ? active.toggle.refusal : undefined;
  if (refusal === undefined) return notes;
  return [`Groups are off: ${refusal}`, ...notes.filter((note) => note !== refusal)];
}

/** The declared tabs with each side of a kind/groups pair naming the other.
 * `pairOf` maps a tab id to its partner's; `offeredByGroups` is the groups
 * tab's own predicate on a variable, so a refusal is exactly what that tab
 * would not list. */
export function pairTabs<
  T extends { readonly id: string; readonly scope: { readonly variable: string } },
>(
  declared: readonly T[],
  pairOf: Readonly<Record<string, string>>,
  isGroups: (id: string) => boolean,
  offeredByGroups: (groupsId: string, variable: string) => boolean,
  refusalOf: (groupsId: string, variable: string) => string,
): (T & {
  readonly groupsOf?: string;
  readonly groups?: { readonly id: string; readonly refusal?: string };
})[] {
  return declared.map((tab) => {
    const pair = pairOf[tab.id];
    if (pair === undefined) return tab;
    if (isGroups(tab.id)) return { ...tab, groupsOf: pair };
    const refusal = offeredByGroups(pair, tab.scope.variable)
      ? undefined
      : refusalOf(pair, tab.scope.variable);
    return { ...tab, groups: { id: pair, ...(refusal === undefined ? {} : { refusal }) } };
  });
}

/** The variable a tab takes up when it comes on screen: the one its pair was
 * showing, if this tab offers it. Undefined leaves the tab's own. */
export function carriedVariable(
  pairedVariable: string | undefined,
  offered: (variable: string) => boolean,
): string | undefined {
  return pairedVariable !== undefined && offered(pairedVariable) ? pairedVariable : undefined;
}
