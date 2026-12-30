// The one rule for which tabs a tab command counts: hidden tabs are skipped, and the active tab always counts.
export const counts_as_visible = (tab: { active: boolean; hidden: boolean }): boolean => tab.active || !tab.hidden;

// A tab Firefox's own tab switch stops on (`advanceSelectedTab`): shown, and not in a collapsed tab group unless it is the active tab. The rest of a collapsed
// group, its remembered tab included, is skipped. The close of a tab picks its next tab by this rule too. Tab numbers and tab lists keep `counts_as_visible`.
export const is_switch_stop = (tab: { active: boolean; hidden: boolean; group_id?: number }, collapsed_group_ids: ReadonlySet<number>): boolean =>
  counts_as_visible(tab) && (tab.active || !collapsed_group_ids.has(tab.group_id ?? -1));

// Firefox closes a window when its last shown tab closes, hidden tabs and all, so a close keeps the window only while this is false.
export const closes_every_shown_tab = (tabs: readonly { id: number; active: boolean; hidden: boolean }[], closing_ids: readonly number[]): boolean =>
  tabs.filter(counts_as_visible).every((tab) => closing_ids.includes(tab.id));

// A tab's place among the tabs its window shows, counted from 1 in strip order, which is what `tab.goto N` and the strip count.
// A hidden tab has no place. Both tab lists (the background's `listed_tabs` and the line's model client) number through this one function, so a pick resolves to the tab it names.
export function visible_places<T>(tabs: readonly T[], read: (tab: T) => { window_id: number | undefined; index: number; active: boolean; hidden: boolean }): Map<T, number> {
  const places = new Map<T, number>();
  const counts = new Map<number | undefined, number>();
  for (const tab of tabs.toSorted((a, b) => read(a).index - read(b).index)) {
    const { window_id, active, hidden } = read(tab);
    if (!counts_as_visible({ active, hidden })) continue;
    const place = (counts.get(window_id) ?? 0) + 1;
    counts.set(window_id, place);
    places.set(tab, place);
  }
  return places;
}
