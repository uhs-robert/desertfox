import { counts_as_visible } from "./tab_visible.ts";

// Names for native tab groups. Firefox allows empty and repeated titles, so a title alone cannot always pick one group.
// A label is the title when no other group in the list shares it, else the title with the group id as a suffix (`#12`).

export type NamedGroup = { id: number; title: string };

// The groups an add can join: those with a tab the window shows. A hidden tab is another workspace's, so a group that lives only there
// is left out, and a group that spans workspaces stays. A window with no workspaces hides nothing, so every group with a tab stays.
export function groups_with_shown_tab<Group extends { id: number }>(groups: readonly Group[], tabs: readonly { group_id: number; active: boolean; hidden: boolean }[]): Group[] {
  const shown = new Set(tabs.filter(counts_as_visible).map((tab) => tab.group_id));
  return groups.filter((group) => shown.has(group.id));
}

export type GroupMatch = { kind: "found"; id: number } | { kind: "none" } | { kind: "ambiguous"; ids: number[] };

// A generated label that equals another group's literal title or label gets the suffix again, so every label picks one group.
export function group_labels(groups: readonly NamedGroup[]): Map<number, string> {
  const uses = new Map<string, number>();
  for (const group of groups) uses.set(group.title.trim(), (uses.get(group.title.trim()) ?? 0) + 1);
  const is_plain = (group: NamedGroup) => group.title.trim() !== "" && uses.get(group.title.trim()) === 1;
  const labels = new Map<number, string>(groups.filter(is_plain).map((group) => [group.id, group.title.trim()]));
  const taken = new Set(labels.values());
  for (const group of groups.filter((candidate) => !is_plain(candidate)).toSorted((a, b) => a.id - b.id)) {
    let label = `${group.title.trim()} #${group.id}`.trim();
    while (taken.has(label)) label = `${label} #${group.id}`;
    taken.add(label);
    labels.set(group.id, label);
  }
  return labels;
}

// A typed label picks its group. A bare title picks the group only when one group has it.
export function find_group(groups: readonly NamedGroup[], typed: string): GroupMatch {
  const text = typed.trim();
  if (text === "") return { kind: "none" };
  const by_label = [...group_labels(groups)].find(([, label]) => label === text);
  if (by_label) return { kind: "found", id: by_label[0] };
  const by_title = groups.filter((group) => group.title.trim() === text);
  if (by_title.length === 1) return { kind: "found", id: by_title[0]!.id };
  return by_title.length > 1 ? { kind: "ambiguous", ids: by_title.map((group) => group.id) } : { kind: "none" };
}
