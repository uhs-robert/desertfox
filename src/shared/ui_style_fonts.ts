// The font files each ui style asks the in-page panels to load, by style. A closed shadow root cannot load an @font-face, and a font address in the page would need web_accessible_resources, whose per-install host tells sites which add-on is present. So the content script reads the packaged file and hands the page the bytes (`src/content/panel_fonts.ts`), under a private family name that no page text uses.
// A style with no entry draws with system faces only. A test ties each file to the style's folder and each family to the style's panels.css.

import type { UiStyleName } from "./ui_style_names.ts";

export type PanelFont = { family: string; file: string; weight: string };

export const UI_STYLE_FONTS: Record<UiStyleName, readonly PanelFont[]> = {
  reticle: [
    { family: "desertfox-reticle-mono", file: "ui_styles/reticle/fonts/ShareTechMono-Regular.ttf", weight: "400" },
    { family: "desertfox-reticle-sans", file: "ui_styles/reticle/fonts/Jura-Variable.woff2", weight: "300 700" },
  ],
  neovim: [],
  terminal: [],
  modern: [],
};
