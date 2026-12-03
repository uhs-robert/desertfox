// The which-key panel's sheet. Pure text, so another host can import it.

const CHAMFER_PX = 8;
const chamfer = (cut: number) =>
  `polygon(${cut}px 0, calc(100% - ${cut}px) 0, 100% ${cut}px, 100% calc(100% - ${cut}px), calc(100% - ${cut}px) 100%, ${cut}px 100%, 0 calc(100% - ${cut}px), 0 ${cut}px)`;

// Reticle: a hairline frame with bright corner brackets, a label chip for the title and a system monospace face. The corner shape is the user's `which_key_border`: the brackets follow the square, round or chamfered outline.
// `.bar`: the status bar replaces the mode badge, so the panel needs no room for it.
// --bg and --fg alias the page-wide `--desertfox-*` settings, each with its default as a fallback. The hairline colors are blends of the theme roles. The face repeats `PANEL_MONO` of src/shared/panel_look.ts.
// The fade plays when the host mounts. A redraw replaces the children and leaves the animated element alone.
export const STYLE = `
.desertfox-whichkey {
  --bg: var(--desertfox-bg-core, #0c0e13);
  --fg: var(--desertfox-fg-core, #f5f5dc);
  --primary: var(--desertfox-primary, #7fa3c9);
  --secondary: var(--desertfox-secondary, #f0e68c);
  --surface: color-mix(in srgb, var(--desertfox-bg-mantle, var(--bg)) 40%, var(--bg));
  --hairline: color-mix(in srgb, var(--primary) 40%, var(--bg));
  --dim: color-mix(in srgb, var(--fg) 55%, var(--bg));
  position: fixed; right: 16px; bottom: calc(44px * var(--desertfox-font-scale, 1)); max-width: calc(100vw - 32px);
  font: var(--desertfox-font, calc(14px * var(--desertfox-font-scale, 1)) var(--desertfox-font-family, ui-monospace, "DejaVu Sans Mono", Consolas, "Liberation Mono", monospace));
}
.desertfox-whichkey.bar { bottom: 16px; }
.frame { position: relative; background: var(--hairline); padding: 1px; }
.frame::before { content: ""; position: absolute; inset: 0; border-radius: inherit; background: color-mix(in srgb, var(--primary) 65%, var(--fg));
  mask: linear-gradient(90deg, black 12px, transparent 0 calc(100% - 12px), black 0), linear-gradient(black 12px, transparent 0 calc(100% - 12px), black 0); mask-composite: intersect; }
.body { position: relative; box-sizing: border-box; background: var(--surface); color: var(--fg); padding: 14px 14px 8px; overflow: auto; max-height: calc(100vh - 98px * var(--desertfox-font-scale, 1)); }
.round, .round .body { border-radius: var(--desertfox-radius, 6px); }
.chamfer { clip-path: ${chamfer(CHAMFER_PX)}; }
.chamfer .body { clip-path: ${chamfer(CHAMFER_PX - 1)}; }
.title { position: relative; width: fit-content; height: 12px; margin: 0 12px -1px; padding: 0 4px; z-index: 1;
  background: linear-gradient(transparent 11px, var(--surface) 0 12px, transparent 0); }
.chip { box-sizing: border-box; max-width: calc(100vw - 64px); overflow: hidden; text-overflow: ellipsis; background: var(--surface); color: var(--primary); border: 1px solid var(--hairline); text-transform: uppercase; letter-spacing: .08em; padding: 1px 7px; white-space: nowrap; }
.rows { display: grid; column-gap: 24px; }
.row { display: flex; height: calc(22px * var(--desertfox-font-scale, 1)); line-height: calc(22px * var(--desertfox-font-scale, 1)); white-space: nowrap; overflow: hidden; }
.muted { opacity: .5; }
.divider { grid-column: 1 / -1; height: 1px; margin: calc(10px * var(--desertfox-font-scale, 1)) 0; background: var(--hairline); }
.current .key, .current .label { color: var(--desertfox-accent, #e0a458); }
.key { color: var(--secondary); min-width: 3ch; }
.arrow { color: var(--dim); padding-right: 8px; }
.label { overflow: hidden; text-overflow: ellipsis; }
.group .label { color: var(--primary); font-weight: bold; }
.footer { margin-top: 6px; padding-top: 6px; border-top: 1px solid var(--hairline); text-align: center; color: var(--dim); letter-spacing: .04em; }
.repeat { margin-top: 4px; white-space: nowrap; }
.footer span { color: var(--secondary); font-size: 0.8em; margin: 0 4px 0 14px; }
@keyframes desertfox-fade-in { from { opacity: 0; } }
@media (prefers-reduced-motion: no-preference) { .desertfox-whichkey { animation: desertfox-fade-in 140ms ease-out; } }`;
