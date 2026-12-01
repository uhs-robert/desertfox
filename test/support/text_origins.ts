// The origins of a text that the stores take: a page of a normal window, of a private one, and another add-on's page in a normal window.
import type { TextOrigin } from "../../src/background/text_origin.ts";

export const NORMAL: TextOrigin = { is_private: false, from_addon: false };
export const PRIVATE: TextOrigin = { is_private: true, from_addon: false };
export const ADDON: TextOrigin = { is_private: false, from_addon: true };
