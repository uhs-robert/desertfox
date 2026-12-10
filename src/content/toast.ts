// One short message on the page.

import { LAYERS } from "../shared/layers.ts";
import type { MessagingBrowser } from "../shared/messages/map.ts";
import type { ToastKind } from "../shared/messages/tab.ts";
import { plain_notice_text } from "../shared/ui/plain_notice.ts";
import { create_surface, mount_surface } from "./surface.ts";

// Structure only: the place and the size. The look is in the ui style's `panels.css`.
export const STYLE = `
.desertfox-toast { position: fixed; right: 16px; bottom: calc(48px * var(--desertfox-font-scale, 1)); max-width: 40ch; padding: 8px 12px; }`;

declare const browser: MessagingBrowser;

let surface: ReturnType<typeof create_surface> | undefined;
let hide_timer: ReturnType<typeof setTimeout> | undefined;

// Each kind takes its frame color from one theme role. The text stays fg_core, so the message reads the same in every kind.
export function show_toast(message: string, duration_ms: number, kind: ToastKind = "error", copied_chars?: number): void {
  surface ??= create_surface("desertfox-toast", STYLE, LAYERS.toast);
  surface.text.textContent = browser.runtime.in_addon_page ? plain_notice_text(message, kind, copied_chars) : message;
  surface.text.className = `desertfox-toast ${kind}`;
  mount_surface(surface.host);
  clearTimeout(hide_timer);
  hide_timer = setTimeout(() => surface?.host.remove(), duration_ms);
}
