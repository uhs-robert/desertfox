// One short message on the page.

import { LAYERS } from "../shared/layers.ts";
import type { MessagingBrowser } from "../shared/messages/map.ts";
import type { ToastKind } from "../shared/messages/tab.ts";
import { create_surface, mount_surface } from "./surface.ts";

// Structure only: the place and the size. The look is in the ui style's `panels.css`.
export const STYLE = `
.desertfox-toast { position: fixed; right: 16px; bottom: calc(48px * var(--desertfox-font-scale, 1)); max-width: 40ch; padding: 8px 12px; }`;

declare const browser: MessagingBrowser;

let surface: ReturnType<typeof create_surface> | undefined;
let hide_timer: ReturnType<typeof setTimeout> | undefined;

const PLAIN_NOTICE: Record<ToastKind, string> = { error: "Failed", warning: "Refused", info: "Done", success: "Done" };
const COPIED_PREFIX = "Copied ";
// The place of a find match holds numbers only (`describe_match`), and the add-on can count the matches itself.
const MATCH_PLACE = /^\d+ of \d+(?:, wrapped)?(?: \((?:not a regex|too slow as a regex), searched as text\))?$/;

// The text of a notice on the tab page of another add-on, whose script reads this toast. A caller's message can hold a copied text, a name or an address, and the message alone does not say which part. So only two shapes of notice keep their words (the copy count, as the module's `copied_chars` notice says it, and a find match's place) and every other notice shows its kind in a word.
export function plain_notice_text(message: string, kind: ToastKind): string {
  if (MATCH_PLACE.test(message)) return message;
  if (!message.startsWith(COPIED_PREFIX)) return PLAIN_NOTICE[kind];
  const count = message.length - COPIED_PREFIX.length;
  return `Copied ${count} character${count === 1 ? "" : "s"}`;
}

// Each kind takes its frame color from one theme role. The text stays fg_core, so the message reads the same in every kind.
export function show_toast(message: string, duration_ms: number, kind: ToastKind = "error"): void {
  surface ??= create_surface("desertfox-toast", STYLE, LAYERS.toast);
  surface.text.textContent = browser.runtime.in_addon_page ? plain_notice_text(message, kind) : message;
  surface.text.className = `desertfox-toast ${kind}`;
  mount_surface(surface.host);
  clearTimeout(hide_timer);
  hide_timer = setTimeout(() => surface?.host.remove(), duration_ms);
}
