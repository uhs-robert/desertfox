// Where a text came from, which decides the stores that may keep it. Text from a page of another add-on goes to no store on disk.

export type TextOrigin = { is_private: boolean; from_addon: boolean };

type TextSender = { url?: string | undefined; frameId?: number | undefined; tab?: { url?: string | undefined; incognito: boolean } | undefined };

const ADDON_ADDRESS = /^moz-extension:/i;

// The address of a page of an add-on, DesertFox included, also as a blob: that it made or as its source.
const addon_part = (address: string): string | undefined => {
  const inner = address.replace(/^(?:(?:view-source|blob):)+/i, "");
  return ADDON_ADDRESS.test(inner) ? inner : undefined;
};

// DesertFox's own pages start with `own_base` and are no other add-on's.
export function is_other_addon_page(address: string | undefined, own_base: string): boolean {
  const inner = address === undefined ? undefined : addon_part(address);
  return inner !== undefined && !inner.startsWith(own_base);
}

// The origin of a message by what the browser says of its sender, never by the message. Undefined for a sender with no tab.
// A frame also counts by its tab's page, because text crosses frames: the command line is DesertFox's own frame in the page, and a frame that holds the hint keys copies for the page around it.
// A negative frame id is a panel or popup of another add-on (`surfaces.ts`), so neither its address nor its tab can say otherwise.
// The top frame counts by its own address only: its tab can show the next page by the time the message is read.
export function text_origin_of(sender: TextSender, own_base: string): TextOrigin | undefined {
  if (!sender.tab) return undefined;
  const is_surface = (sender.frameId ?? 0) < 0;
  const from_addon = is_surface || is_other_addon_page(sender.url, own_base) || (sender.frameId !== 0 && is_other_addon_page(sender.tab.url, own_base));
  return { is_private: sender.tab.incognito, from_addon };
}

// Asks the browser at use, so the command modules load in Node.
export const in_browser_is_other_addon_page = (address: string | undefined): boolean => is_other_addon_page(address, browser.runtime.getURL(""));
