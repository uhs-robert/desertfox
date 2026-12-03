// Gives the page's font set the faces of a ui style's panels, from the packaged files' raw bytes. A closed shadow root cannot load an @font-face, and an address in the page would need web_accessible_resources. The face has a private family name, so no page text switches to it, and no extension address shows in the page. The content script's fetch of its own file is not subject to the page's CSP.
// Each bundle that draws a panel holds its own copy of this file, so a face already in the page's font set counts as loaded.

import { UI_STYLE_FONTS } from "../shared/ui_style_fonts.ts";
import type { PanelFont } from "../shared/ui_style_fonts.ts";
import type { UiStyleName } from "../shared/ui_style_names.ts";

// The reads under way, by family, so two calls at once fetch a face once.
const pending = new Map<string, Promise<void>>();

// The DOM lib types FontFaceSet without its set methods.
const font_set = () => document.fonts as unknown as Set<FontFace>;
const in_font_set = (family: string) => [...font_set()].some((face) => face.family === family);

async function add_face({ family, file, weight }: PanelFont): Promise<void> {
  try {
    const face = new FontFace(family, await (await fetch(browser.runtime.getURL(file))).arrayBuffer(), { weight });
    await face.load();
    // Another bundle's copy may have added the family while this one loaded.
    if (!in_font_set(family)) font_set().add(face);
  } catch (error) {
    console.warn(`desertfox: panel font ${family}`, error);
  }
}

// Resolves when every face of the style is in the page's font set or has failed. A panel whose face failed draws with the next family of its stack, and a later call reads the face again. That call comes at the next change of the stored theme record on that page, or at a reload.
export async function load_style_fonts(style_name: string | undefined): Promise<void> {
  if (typeof browser === "undefined" || style_name === undefined || !Object.hasOwn(UI_STYLE_FONTS, style_name)) return;
  await Promise.all(
    UI_STYLE_FONTS[style_name as UiStyleName].map(async (font) => {
      if (in_font_set(font.family)) return;
      const read = pending.get(font.family) ?? add_face(font).finally(() => pending.delete(font.family));
      pending.set(font.family, read);
      await read;
    }),
  );
}
