// The one rule for which tabs a tab command counts: hidden tabs are skipped, and the active tab always counts.
export const counts_as_visible = (tab: { active: boolean; hidden: boolean }): boolean => tab.active || !tab.hidden;
