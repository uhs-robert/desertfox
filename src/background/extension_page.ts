// Kept apart from settings_message.ts so the bundle loader can use it without importing the command modules.

// The manifest's `web_accessible_resources`. Any site can load such a page, so it never counts as an extension page: the sender's tab and frame do not say who loaded it, since a frame in a sidebar panel or a popup has no tab.
// The command line panel is such a page too. `cmdline_panel.ts` knows it by its record instead.
const WEB_ACCESSIBLE_PAGES = ["cmdline.html"];
const is_web_accessible = (url: string) => WEB_ACCESSIBLE_PAGES.some((page) => url.replace(/[?#].*$/, "").endsWith(`/${page}`));

// Only a top-level extension page may ask. A content script runs under the site's address.
export function is_extension_page(sender: { id?: string | undefined; url?: string | undefined; frameId?: number | undefined; tab?: { url?: string | undefined } | undefined }, extension_id: string, origin: string): boolean {
  const under_origin = (url: string | undefined): url is string => url !== undefined && url.startsWith(origin);
  return sender.id === extension_id && under_origin(sender.url) && !is_web_accessible(sender.url) && (sender.frameId ?? 0) === 0 && (sender.tab === undefined || under_origin(sender.tab.url));
}
