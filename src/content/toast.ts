// One short message on the page.

import { LAYERS } from "../shared/layers.ts";
import { corner_mask, fade_in, PANEL_FONT } from "../shared/panel_look.ts";
import type { ToastKind } from "../shared/messages/tab.ts";
import { create_surface, mount_surface } from "./surface.ts";

// Reticle: a hairline box in the kind's color with bright corner brackets over it. The text stays fg_core in every kind.
export const STYLE = `
.desertfox-toast {
  --base: var(--desertfox-bg-core, #0c0e13);
  --kind: var(--desertfox-error, #ffa0a0);
  position: fixed; right: 16px; bottom: calc(48px * var(--desertfox-font-scale, 1)); max-width: 40ch; padding: 8px 12px;
  background: color-mix(in srgb, var(--desertfox-bg-mantle, var(--base)) 40%, var(--base)); color: var(--desertfox-fg-core, #f5f5dc);
  border: 1px solid color-mix(in srgb, var(--kind) 40%, var(--base));
  font: ${PANEL_FONT};
}
.desertfox-toast::after { content: ""; position: absolute; inset: -1px; border: 1px solid var(--kind); pointer-events: none; mask: ${corner_mask("10px")}; }
.desertfox-toast.warning { --kind: var(--desertfox-warn, #f0e68c); }
.desertfox-toast.info { --kind: var(--desertfox-info, #81c0ff); }
.desertfox-toast.success { --kind: var(--desertfox-ok, #a3e39a); }${fade_in(".desertfox-toast")}`;

let surface: ReturnType<typeof create_surface> | undefined;
let hide_timer: ReturnType<typeof setTimeout> | undefined;

// Each kind takes its frame color from one theme role. The text stays fg_core, so the message reads the same in every kind.
export function show_toast(message: string, duration_ms: number, kind: ToastKind = "error"): void {
  surface ??= create_surface("desertfox-toast", STYLE, LAYERS.toast);
  surface.text.textContent = message;
  surface.text.className = `desertfox-toast ${kind}`;
  mount_surface(surface.host);
  clearTimeout(hide_timer);
  hide_timer = setTimeout(() => surface?.host.remove(), duration_ms);
}
