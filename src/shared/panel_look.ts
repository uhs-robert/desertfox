// The Reticle pieces that the in-page panels share (toast, mode badge, hints, item box). The which-key sheet repeats them as literals, because DesertBird vendors it and it may import nothing. test/theme/panel_look.test.ts keeps the copies equal.

// A system monospace face close to Share Tech Mono. The pages ship that font, but a page's font rules do not reach a closed shadow root and a page's CSP can refuse an extension font, so panels use what the system has.
export const PANEL_MONO = `ui-monospace, "DejaVu Sans Mono", Consolas, "Liberation Mono", monospace`;

// The outer var() is the user's `--desertfox-font`. A `font_family` setting replaces only the monospace default.
export const PANEL_FONT = `var(--desertfox-font, calc(14px * var(--desertfox-font-scale, 1)) var(--desertfox-font-family, ${PANEL_MONO}))`;

// A mask that shows only the four corner squares of a box. Over a border it leaves corner brackets. Two bands, one across each axis, are intersected.
export const corner_mask = (arm: string) =>
  `linear-gradient(90deg, black ${arm}, transparent 0 calc(100% - ${arm}), black 0), linear-gradient(black ${arm}, transparent 0 calc(100% - ${arm}), black 0); mask-composite: intersect`;

// An opacity fade and nothing else, in no-preference motion only. A rule on the surface's own element plays when the host mounts, so a redraw inside an open panel does not replay it.
export const fade_in = (selector: string) => `
@keyframes desertfox-fade-in { from { opacity: 0; } }
@media (prefers-reduced-motion: no-preference) { ${selector} { animation: desertfox-fade-in 140ms ease-out; } }`;
