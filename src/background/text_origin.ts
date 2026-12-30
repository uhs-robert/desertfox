// Where a text came from, which decides the stores that may keep it. Text from a page of another add-on goes to no store on disk.
// `addon` is the origin of the add-on whose own page the text came from (`moz-extension://<uuid>`), the key of that add-on's private unnamed register. It is the browser's word for the sender's address, never the message's, and a frame of a web page inside an add-on's tab has none.

export type TextOrigin = { is_private: boolean; from_addon: boolean; addon?: string };

type TextSender = { url?: string | undefined; frameId?: number | undefined; surface_kind?: string | undefined; tab?: { url?: string | undefined; incognito: boolean } | undefined };

const ADDON_ADDRESS = /^moz-extension:/i;

// The address of a page of an add-on, DesertFox included, also as a blob: that it made or as its source.
const addon_part = (address: string): string | undefined => {
  const inner = address.replace(/^(?:(?:view-source|blob):)+/i, "");
  return ADDON_ADDRESS.test(inner) ? inner : undefined;
};

const ADDON_ORIGIN = /^moz-extension:\/\/[^/?#]+/i;

// The origin of the other add-on that the address is a page of, or undefined for a web page, DesertFox's own page or no address.
export function other_addon_origin_of(address: string | undefined, own_base: string): string | undefined {
  const inner = address === undefined ? undefined : addon_part(address);
  return inner === undefined || inner.startsWith(own_base) ? undefined : ADDON_ORIGIN.exec(inner)?.[0].toLowerCase();
}

// DesertFox's own pages start with `own_base` and are no other add-on's.
export function is_other_addon_page(address: string | undefined, own_base: string): boolean {
  const inner = address === undefined ? undefined : addon_part(address);
  return inner !== undefined && !inner.startsWith(own_base);
}

// The origin of a message by what the browser says of its sender, never by the message. Undefined for a sender with no tab.
// A frame also counts by its tab's page, because text crosses frames: the command line is DesertFox's own frame in the page, and a frame that holds the hint keys copies for the page around it.
// A negative frame id is a panel or popup of another add-on (`surfaces.ts`), so neither its address nor its tab can say otherwise.
// A negative frame id takes its add-on from the address the module named for the surface, and a frame takes it from its own address.
// The top frame counts by its own address only: its tab can show the next page by the time the message is read.
// The AI chatbot's page is the exception to the negative frame id: it is a web page, so its text follows the web page rule by its own address, and the context tab it is sent as says nothing of it.
export function text_origin_of(sender: TextSender, own_base: string): TextOrigin | undefined {
  if (!sender.tab) return undefined;
  const is_chat = sender.surface_kind === "chat";
  const is_surface = (sender.frameId ?? 0) < 0 && !is_chat;
  const from_addon = is_surface || is_other_addon_page(sender.url, own_base) || (sender.frameId !== 0 && !is_chat && is_other_addon_page(sender.tab.url, own_base));
  const addon = other_addon_origin_of(sender.url, own_base);
  return { is_private: sender.tab.incognito, from_addon, ...(addon !== undefined && { addon }) };
}

// The origin of the command line panel over a locked page, which has no tab of its own. The background recorded who it opened over, and that record is the only word on it.
export const panel_text_origin = (asker: { incognito: boolean; from_addon?: true | undefined; addon?: string | undefined }): TextOrigin => ({ is_private: asker.incognito, from_addon: asker.from_addon === true, ...(asker.addon !== undefined && { addon: asker.addon }) });

// Asks the browser at use, so the command modules load in Node.
export const in_browser_is_other_addon_page = (address: string | undefined): boolean => is_other_addon_page(address, browser.runtime.getURL(""));
