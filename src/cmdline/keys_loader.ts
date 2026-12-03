// Loads the keys panel chunk on first use and keeps what the page wants shown until the chunk arrives, so a key that comes while it loads is not lost or drawn late.

import { KEYS_PANEL_FILE, KEYS_PANEL_GLOBAL } from "./keys_panel_types.ts";
import type { KeysPanel, KeysPanelDeps } from "./keys_panel_types.ts";

export function create_keys_loader(doc: Document, deps: KeysPanelDeps, reported: (loaded: boolean) => void): KeysPanel {
  let panel: KeysPanel | undefined;
  let loading = false;
  let wants_all = false;
  let wants_prefix: string[] | undefined;
  const apply = () => {
    if (wants_all) panel?.show_all_();
    wants_all = false;
    if (wants_prefix) panel?.follow_prefix_(wants_prefix);
  };
  const load = async () => {
    if (panel || loading) return;
    loading = true;
    try {
      await new Promise<void>((resolve, reject) => doc.head.append(Object.assign(doc.createElement("script"), { src: KEYS_PANEL_FILE, onload: () => resolve(), onerror: reject })));
      panel = (globalThis as unknown as Record<string, ((deps: KeysPanelDeps) => KeysPanel) | undefined>)[KEYS_PANEL_GLOBAL]!(deps);
    } catch {
      wants_all = false;
      wants_prefix = undefined;
      reported(false);
      return;
    } finally {
      loading = false;
    }
    reported(true);
    apply();
  };
  return {
    show_all_: () => {
      wants_all = true;
      if (panel) panel.show_all_();
      else void load();
    },
    follow_prefix_: (typed) => {
      wants_prefix = typed;
      if (panel) panel.follow_prefix_(typed);
      else if (typed && deps.keymap_?.which_key_delay_ms) void load();
    },
    close_: () => {
      wants_all = false;
      wants_prefix = undefined;
      panel?.close_();
    },
    is_open_: () => (panel ? panel.is_open_() : wants_all),
    // No panel is drawn until the chunk is in, so nothing is shown while it loads.
    is_shown_: () => panel?.is_shown_() ?? false,
  };
}
