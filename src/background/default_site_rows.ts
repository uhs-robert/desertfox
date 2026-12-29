// Site rows that ship with DesertFox. The compiler appends them after the user's rows, so a user row wins column by column, and `bind` and `keymap` merge key by key. A row has a name, and the `default_site_rows_off` setting turns every row of that name off. One name can cover several rows when a site has several address forms.

import type { SiteRuleRow } from "../shared/match_pattern.ts";
import type { DEFAULT_SITE_ROW_NAMES } from "../shared/table_constants.ts";
import type { BoundInvocation } from "../shared/invocation.ts";
import type { BindingTable, SiteModeTable } from "../shared/settings_table.ts";

export type DefaultSiteRow = { name: (typeof DEFAULT_SITE_ROW_NAMES)[number]; row: SiteRuleRow };

// Sheets reads the key code of a keydown and ignores the rest, so hjkl send the arrow keys to its grid editor.
const SHEETS_TARGET = "#waffle-rich-text-editor";
const arrow = (key: string, key_code: number, ctrl = false, shift = false): BoundInvocation => ({ id: "page.send_key", args: { key, key_code, target: SHEETS_TARGET, ...(ctrl ? { ctrl } : {}), ...(shift ? { shift } : {}) } });
const clipboard = (action: "cut" | "copy" | "paste"): BoundInvocation => ({ id: "page.clipboard", args: { action, target: SHEETS_TARGET } });
const VISUAL_OFF: BoundInvocation = { id: "mode.site", args: { name: "off" } };
const VISUAL_ON: BoundInvocation = { id: "mode.site", args: { name: "visual" } };
const SHEETS_BIND: BindingTable = {
  h: arrow("ArrowLeft", 37),
  j: arrow("ArrowDown", 40),
  k: arrow("ArrowUp", 38),
  l: arrow("ArrowRight", 39),
  // Ctrl+arrow jumps to the edge of the data, Ctrl+Home to A1.
  gg: arrow("Home", 36, true),
  "<C-h>": arrow("ArrowLeft", 37, true),
  "<C-j>": arrow("ArrowDown", 40, true),
  "<C-k>": arrow("ArrowUp", 38, true),
  "<C-l>": arrow("ArrowRight", 39, true),
  // A synthetic Ctrl+X or Ctrl+V does not cut or paste, so these keys run the page's clipboard action instead.
  x: clipboard("cut"),
  p: clipboard("paste"),
  // `y` copies the cell at all times, so it replaces the yank group on Sheets.
  y: clipboard("copy"),
  v: VISUAL_ON,
  V: VISUAL_ON,
  // Ctrl+End goes to the last cell of the data, and Home from there to column A of that row.
  G: [{ ...arrow("End", 35, true), label: "Bottom of column A", intent: "Go to column A of the last row with data." }, arrow("Home", 36)],
};
// VISUAL extends the selection: the same keys with Shift held, and the clipboard keys act on the range. Each clipboard key leaves the mode first, so a refused clipboard step cannot leave it stuck. Escape ends the mode through the site-mode exit policy and collapses nothing.
const SHEETS_VISUAL: SiteModeTable[string] = {
  label: "VISUAL",
  bind: {
    h: arrow("ArrowLeft", 37, false, true),
    j: arrow("ArrowDown", 40, false, true),
    k: arrow("ArrowUp", 38, false, true),
    l: arrow("ArrowRight", 39, false, true),
    gg: arrow("Home", 36, true, true),
    "<C-h>": arrow("ArrowLeft", 37, true, true),
    "<C-j>": arrow("ArrowDown", 40, true, true),
    "<C-k>": arrow("ArrowUp", 38, true, true),
    "<C-l>": arrow("ArrowRight", 39, true, true),
    G: [{ ...arrow("End", 35, true, true), label: "Extend to the last row", intent: "Extend the selection to the last row with data." }, arrow("Home", 36, false, true)],
    x: [VISUAL_OFF, clipboard("cut")],
    y: [VISUAL_OFF, clipboard("copy")],
    p: [VISUAL_OFF, clipboard("paste")],
  },
};
// Select all, Cut and Paste are Sheets' own, so url.increment must not take <C-a> and <C-x> and mode.pass_next must not take <C-v> on Sheets. A user Sheets row that sets `pass` replaces this column, so it must list all three keys to keep them. A row that sets `only` replaces it too, and there a key left out of `only` goes to the page, so it must leave `<C-a>` and `<C-x>` out. `only` always keeps `<C-v>` for the one-shot pass, so an `only` row cannot free it.
const SHEETS_PASS = "<C-a> <C-x> <C-v>";

// Sheets cancels a cell edit on Escape, so `escape_to_page` lets its own handler see the key.
// The cell editor stays focused, parked with no width, while a cell is only selected, so it counts as a field only once it has width. The id stands for the site: a rule on zero width alone would also catch the hidden field a web terminal types into.
// The second pattern is the address form of a Google Workspace domain.
// Google Maps pans on arrow keys, real or synthetic, only while its map element has focus. Maps focuses its search box as it loads, so `focus_on_load` hands the focus to the map in its place. hjkl focus the map and send arrows there, so they pan again after Escape blurs it. The guard leaves j and k to scroll the place panel when it has focus. The aria-label of the map is localized, so the selector skips it. The matcher cannot name every google.<country> host, so the rows cover google.com alone.
const MAPS_TARGET = 'div[role="application"][tabindex="0"]';
const map_arrow = (key: string, key_code: number): BoundInvocation => ({ id: "page.send_key", args: { key, key_code, target: MAPS_TARGET, focus: true }, when_focus: MAPS_TARGET });
const MAPS_BIND: BindingTable = { h: map_arrow("ArrowLeft", 37), j: map_arrow("ArrowDown", 40), k: map_arrow("ArrowUp", 38), l: map_arrow("ArrowRight", 39) };

// Result pages that j and k walk item by item through `page.item` in item mode (the `item` keymap column, so j and k scroll in normal mode). Each row names the item and, where the item is not itself the link, the link inside it that takes focus, so Enter opens it. Selectors checked on live pages.
const item_step = (selector: string, link: string | undefined, direction: "down" | "up" | "left" | "right" | "first" | "last" | "current", hover = false, extent = ""): BoundInvocation => ({ id: "page.item", args: { selector, ...(link ? { link } : {}), direction, ...(hover ? { hover } : {}), ...(extent ? { extent } : {}) } });
// gg and G go to the first and last item. `page.item` does nothing for them on a page that shows no item, so `when_present` hands those pages the plain scroll to the top and bottom.
const end_binds = (selector: string, link: string | undefined, hover = false, extent = ""): BindingTable => ({
  gg: { ...item_step(selector, link, "first", hover, extent), when_present: selector },
  G: { ...item_step(selector, link, "last", hover, extent), when_present: selector },
});
const item_binds = (selector: string, link?: string, hover = false, extent = ""): BindingTable => ({ j: item_step(selector, link, "down", hover, extent), k: item_step(selector, link, "up", hover, extent), ...end_binds(selector, link, hover, extent) });
// A result is the block that holds a title link, so the box spans site, address, title and snippet. `.MjjYud` is a generated class, but the block is its own nesting level in every layout read, and when the class changes the selector matches nothing and j and k scroll as usual.
const GOOGLE_ITEMS = item_binds("#search div.MjjYud:has(a > h3)", "a:has(> h3)");
const DDG_ITEMS = item_binds('article[data-testid="result"]', 'a[data-testid="result-title-a"]');
const BING_ITEMS = item_binds("li.b_algo", "h2 a");
// A comment is a `tr.athing.comtr` with its depth in the `indent` attribute of its `td.ind`. The fold control is the `a.togg` of its head, and a folded row has the class `coll`. The tree keys shadow the sideways scroll of h and l on a thread page only: the guard leaves them to the plain scroll where no comment shows.
const HACKERNEWS_COMMENTS = "tr.comtr";
// The link j names for a story. A comment has none, so a landing focuses the row, and the tree keys land the same way.
const HACKERNEWS_LINK = ".titleline > a";
const hackernews_tree = (action: "parent" | "child" | "next" | "prev" | "fold" | "unfold" | "toggle", intent: string): BoundInvocation => ({
  id: "page.tree",
  intent,
  args: { action, selector: HACKERNEWS_COMMENTS, link: HACKERNEWS_LINK, depth: "indent", depth_from: "inside", depth_at: "td.ind", fold: "a.togg", folded: "tr.coll" },
  when_present: HACKERNEWS_COMMENTS,
});
const HACKERNEWS_ITEMS = {
  ...item_binds("tr.athing", HACKERNEWS_LINK),
  h: hackernews_tree("parent", "Go to the parent comment"),
  l: hackernews_tree("child", "Go to the first reply, or unfold a folded comment"),
  "}": hackernews_tree("next", "Go to the next sibling comment"),
  "{": hackernews_tree("prev", "Go to the previous sibling comment"),
  za: hackernews_tree("toggle", "Fold or unfold the comment"),
  zc: hackernews_tree("fold", "Fold the thread, or the parent of a comment with no replies"),
  zo: hackernews_tree("unfold", "Unfold the comment"),
};
const GRID_DIRECTIONS = { h: "left", j: "down", k: "up", l: "right" } as const;
// A grid of tiles has no row of text to read, so h and l step along a row of tiles and j and k step down and up the grid.
// `hover` is for a grid of video thumbnails: the box starts the tile's preview (the `item_hover` setting turns it off).
const grid_binds = (selector: string, link?: string, hover = false): BindingTable => ({ ...Object.fromEntries(Object.entries(GRID_DIRECTIONS).map(([key, direction]) => [key, item_step(selector, link, direction, hover)])), ...end_binds(selector, link, hover) });
// Kagi's tile is a focusable div that holds the picture link. Brave's tile is a button with no link, so it takes the focus itself.
const KAGI_IMAGE_TILES = grid_binds("._0_image_item", "a._0_img_link_el");

const BRAVE_IMAGE_TILES = grid_binds("button.image-result");

// The tile is a figure, which holds the picture and its caption link.
const DDG_IMAGE_TILES = grid_binds("figure", "a[href]");
// A Google image tile is a div with a picture button (focusable) and a caption link.
const GOOGLE_IMAGE_TILES = grid_binds('div[data-attrid="images universal"]', '[role="button"]');
// The Videos tab puts every video in one `.MjjYud` block, so the web row's selector boxes them all as one item. Each video is the innermost block with a data-hveid that holds a title link. The next pages load below `#search`, so the selector looks in `#center_col`.
const GOOGLE_VIDEO_ITEMS = item_binds("#center_col div.MjjYud div[data-hveid]:has(a > h3):not(:has(div[data-hveid] a > h3))", "a:has(> h3)", true);
// The News tab opens with a two-by-two grid of top stories above the list, so h and l reach the right column. Only the stories carry data-news-doc-id.
const GOOGLE_NEWS_ITEMS = grid_binds("#rso [data-news-doc-id]", "a[href]");
// A short video tile has no h3, so the web row matches nothing there. Its first link is the thumbnail or the caption, which open the same video. The next pages load below `#rso`.
const GOOGLE_SHORT_VIDEO_TILES = grid_binds("#center_col div.MjjYud:has(a[href])", "a[href]", true);
// A Shopping tile holds no link: its role=button opens the product panel on Enter.
const GOOGLE_SHOPPING_TILES = grid_binds("[data-cid][data-pid]", '[role="button"]');
// The video tile is a link around an article, so it takes the focus itself.
const DDG_VIDEO_TILES = grid_binds('[data-testid="zci-videos"] a:has(> article)', undefined, true);
const DDG_NEWS_ITEMS = item_binds('[data-testid="news-vertical"] li > article', "a:has(h2)");
const WIKIPEDIA_ITEMS = item_binds("li.mw-search-result", ".mw-search-result-heading a");
const LOBSTERS_ITEMS = item_binds("ol.stories > li.story", "a.u-url");
// Amazon lays results out as a grid whose columns depend on the width, and full-width widgets split it into runs. Sponsored results carry `.AdHolder`. Only the amazon.com domain is covered because a match pattern cannot wildcard the top-level domain. The title link is the anchor around the `h2`. The image link comes first in the DOM, and a bare `a[href]` would pick it.
const AMAZON_ITEMS = grid_binds('div[data-component-type="s-search-result"]:not(.AdHolder)', "a:has(> h2)");
const STARTPAGE_ITEMS = item_binds("div.result:has(a.result-title)", "a.result-title");
const ARXIV_ITEMS = item_binds("li.arxiv-result", "p.list-title > a");
const STACKOVERFLOW_ITEMS = item_binds("div.s-post-summary", "h3 a.s-link");
const TILDES_ITEMS = item_binds("article.topic", "h1.topic-title > a");
// Reddit unloads posts far above the view, so gg would stop at the first post still drawn and not at the top of the feed. The row leaves gg out and keeps G, which follows the loading to the end. Item mode's own gg then runs: the finder's first item, which can also be a post still drawn, or the scroll to the top where the finder reads no list. The descendant combinator reaches the later pages, which sit in `faceplate-batch`. Ads are `shreddit-ad-post`, which the selector does not match. A thread page holds no `shreddit-feed`, so j and k scroll there.
// A user overview page mixes posts and `shreddit-profile-comment`, so both are items. A comment holds a permalink overlay instead of a full-post link, so Enter opens the comment. A post lists its full-post link first, so the post keeps that link.
const { gg: _gg, ...REDDIT_ITEMS } = item_binds("shreddit-feed shreddit-post, shreddit-feed shreddit-profile-comment", 'a[slot="full-post-link"], a[href*="/comment/"]');
// A comment head is the author line of a `shreddit-comment`, `shreddit-comment > details > summary`, and the summary is also the fold control: a click toggles the native `details`, and a folded comment is `details:not([open])`, a parent of the item. The depth is on the closest `shreddit-comment`. The replies of a folded comment keep their boxes but fail `checkVisibility()`, so they drop out of the walk. Replies that the page has not loaded (`faceplate-partial.more-comments-partial`) are not items.
// The summary holds the author's profile link, which Enter would open. The `link` names a link no head holds, so Enter says there is none, as on a Hacker News comment. A thread page does not start item mode: the user presses I, which offers this list.
const REDDIT_COMMENTS = "shreddit-comment > details > summary";
const REDDIT_COMMENT_LINK = 'a[slot="full-post-link"]';
// The comment's text is the head's cousin: the head's parent holds a grid whose second-level div holds `[slot=comment]`. Replies sit in a sibling of that wrapper, so the scoped path never reaches a reply's text when the comment's own is missing. The box and the long-comment rule then cover the author line and the text, not the action row.
const REDDIT_COMMENT_EXTENT = ":scope > div > div > [slot=comment]";
const reddit_tree = (action: "parent" | "child" | "next" | "prev" | "fold" | "unfold" | "toggle", intent: string): BoundInvocation => ({
  id: "page.tree",
  intent,
  args: { action, selector: REDDIT_COMMENTS, link: REDDIT_COMMENT_LINK, depth: "depth", depth_from: "above", depth_at: "shreddit-comment", fold: "summary", folded: "details:not([open])", extent: REDDIT_COMMENT_EXTENT },
  when_present: REDDIT_COMMENTS,
});
const REDDIT_THREAD_ITEMS = {
  ...item_binds(REDDIT_COMMENTS, REDDIT_COMMENT_LINK, false, REDDIT_COMMENT_EXTENT),
  h: reddit_tree("parent", "Go to the parent comment"),
  l: reddit_tree("child", "Go to the first reply, or unfold a folded comment"),
  "}": reddit_tree("next", "Go to the next sibling comment"),
  "{": reddit_tree("prev", "Go to the previous sibling comment"),
  za: reddit_tree("toggle", "Fold or unfold the comment"),
  zc: reddit_tree("fold", "Fold the thread, or the parent of a comment with no replies"),
  zo: reddit_tree("unfold", "Unfold the comment"),
};
// Old reddit (old.reddit.com) renders `div.thing.comment` with its text in `> .entry` and its replies in a sibling `.child`. The item is the entry, so a parent's box stops above its replies (an `extent` can only grow a box, never shrink it). The tagline of the entry holds the fold control `a.expand` ("[-]" or "[+]"). Space and za press that control only: a `target` that misses is a refusal, so the vote arrows (`div.arrow`) are never pressed. A collapsed comment hides its buttons, where the permalink `a.bylink` sits, so the link selector misses it and the entry takes the focus itself. The depth is not an attribute, so the tree keys (h, l, {, }, zc, zo) are not bound. The row covers thread pages only, and a listing page keeps its plain keys.
const OLD_REDDIT_COMMENTS = ".thing.comment > .entry";
const OLD_REDDIT_FOLD: BoundInvocation = { id: "page.item_action", args: { action: "toggle", target: "a.expand" }, intent: "Fold or unfold the comment" };
const OLD_REDDIT_ITEMS: BindingTable = { ...item_binds(OLD_REDDIT_COMMENTS, ".noncollapsed > .entry a.bylink"), "<Space>": OLD_REDDIT_FOLD, za: OLD_REDDIT_FOLD };
// Drive keeps its own selection, and Enter opens the selected file. `item_select = "arrows"` (`item_select.ts`) turns these plain `page.item` moves into Drive's own arrow keys, so j, k, h and l move the selection, scroll Drive's panel and draw more rows, and gg and G go to the ends with no arrow, so Drive's selection stays where it was. `current` takes the focus into the files from the view toggle or from nowhere, so an arrow never lands on the toggle. The pattern leaves the docs editors on docs.google.com and a file preview (drive.google.com/file/*) out.
// Drive draws both views as a role=grid. The grid view puts every file in one role=row as a role=gridcell, the list view makes each file a role=row (a table row). Only the file itself carries data-id at that level: its thumbnail parts inside carry data-id too, so the selectors name the role.
const DRIVE_GRID_ITEM = '[role="grid"] [role="gridcell"][data-id]';
const DRIVE_LIST_ITEM = '[role="grid"] [role="row"][data-id]';
const DRIVE_ANY_ITEM = `${DRIVE_GRID_ITEM}, ${DRIVE_LIST_ITEM}`;
// Each key runs only while the page shows a file of its view, so a page with no file keeps the plain scroll.
const drive_move = (guard: string, direction: "down" | "up" | "left" | "right", intent: string): BoundInvocation => ({ ...item_step(guard, undefined, direction), when_present: guard, intent });
// Enter opens the selected file, but the sent Enter is not trusted, so a focused control ignores it. The guard fails while a dialog holds focus (rename, share, move) or while focus sits on a button, link or role=button inside a file (Tab in item mode puts it there), or on any link of the page (a page search puts it there), and `otherwise = "page"` gives the real key to that control instead of the mode's own open. A mounted dialog that is hidden holds no focus and does not count.
const DRIVE_FOCUSED_CONTROL = ':is(button, a[href], [role="button"]):focus';
const DRIVE_FILES_WITHOUT_FOCUSED_CONTROL = [DRIVE_GRID_ITEM, DRIVE_LIST_ITEM].map((item) => `body:not(:has([role="dialog"]:focus-within, a[href]:focus)):not(:has(${item} ${DRIVE_FOCUSED_CONTROL})) ${item}`).join(", ");
// A list has one file per row, so h and l keep the plain sideways scroll there, which a narrow window needs.
const DRIVE_BIND: BindingTable = {
  j: drive_move(DRIVE_ANY_ITEM, "down", "Move to the file below (scrolls the page when no file shows)"),
  k: drive_move(DRIVE_ANY_ITEM, "up", "Move to the file above (scrolls the page when no file shows)"),
  ...end_binds(DRIVE_ANY_ITEM, undefined),
  h: drive_move(DRIVE_GRID_ITEM, "left", "Move to the file on the left (scrolls sideways in the list view)"),
  l: drive_move(DRIVE_GRID_ITEM, "right", "Move to the file on the right (scrolls sideways in the list view)"),
  // An Enter the row does not bind reaches the page at once, so one typed right behind G reaches the page before G finishes, at the focus G has not yet reached. A bound Enter waits for the end key and opens what Drive has selected.
  "<Enter>": { id: "page.send_key", args: { key: "Enter", key_code: 13 }, when_present: DRIVE_FILES_WITHOUT_FOCUSED_CONTROL, otherwise: "page", intent: "Open the selected file" },
};

// YouTube reads keys on its player, which takes the key code of a keydown, so the media-mode keys it lacks send YouTube's own: ]] and [[ the chapter keys (Ctrl+Right and Ctrl+Left), M the miniplayer (i), and / the search box. `/` first leaves full screen when the page is in it (`media fullscreen` toggles on the same fact, `:fullscreen`, and waits for the exit) and then sends the key, because YouTube ignores `/` while the player or the video itself is the full screen element. Inside YouTube's own full screen `/` reaches the search box, but the row leaves full screen there too. YouTube's own class on the player lags the exit, so it is no guard. A video with no chapters ignores the chapter keys. `]s` and `[s` open the command line on `chapter `, which lists the chapters and seeks to the one picked. A single `]` or `[` binds nothing, so a bracket waits for its second key. The same keys sit in normal mode behind `a`, as for every media key.
const YOUTUBE_PLAYER = "#movie_player";
const youtube_key = (key: string, key_code: number, label: string, intent: string, ctrl = false): BoundInvocation => ({ id: "page.send_key", args: { key, key_code, target: YOUTUBE_PLAYER, ...(ctrl ? { ctrl } : {}) }, label, intent });
const YOUTUBE_SEARCH = youtube_key("/", 191, "Search", "Focus the search box");
const CHAPTER_SEARCH: BoundInvocation = { id: "cmdline.open", args: { text: "chapter " }, label: "Search chapters", intent: "Open the command line with the chapters of the video listed, and seek to the one picked" };
const YOUTUBE_KEYS: BindingTable = {
  "]]": youtube_key("ArrowRight", 39, "Next chapter", "Go to the next chapter (YouTube's Ctrl+Right). A video with no chapters does nothing", true),
  "[[": youtube_key("ArrowLeft", 37, "Previous chapter", "Go to the start of this chapter, or to the previous one near its start (YouTube's Ctrl+Left). A video with no chapters does nothing", true),
  "]s": CHAPTER_SEARCH,
  "[s": CHAPTER_SEARCH,
  M: youtube_key("i", 73, "Toggle the miniplayer", "Open or close the miniplayer (YouTube's i)"),
  "/": [
    [{ id: "media.act", args: { action: "fullscreen" }, label: "Search", intent: "Leave full screen when the page is in it, then focus the search box", when_present: ":fullscreen" }, YOUTUBE_SEARCH],
    [YOUTUBE_SEARCH],
  ],
};
const YOUTUBE_TWINS: BindingTable = Object.fromEntries(Object.entries(YOUTUBE_KEYS).map(([key, binding]) => [`a${key}`, binding]));

// Each row that names its items in the `item` column marks its sites with `item_navigator = "shipped"`, so they start in item mode under the default global value `shipped` and under true, and not under false. A user row with its own value comes first in the table and decides the site.
export const DEFAULT_SITE_ROWS: readonly DefaultSiteRow[] = [
  { name: "sheets", row: { site: "https://docs.google.com/spreadsheets/*", bind: SHEETS_BIND, modes: { visual: SHEETS_VISUAL }, pass: SHEETS_PASS, escape_to_page: true, editable_remove: [SHEETS_TARGET], editable_remove_unsized: true } },
  { name: "sheets", row: { site: "https://docs.google.com/a/*/spreadsheets/*", bind: SHEETS_BIND, modes: { visual: SHEETS_VISUAL }, pass: SHEETS_PASS, escape_to_page: true, editable_remove: [SHEETS_TARGET], editable_remove_unsized: true } },
  { name: "maps", row: { site: "https://www.google.com/maps*", bind: MAPS_BIND, focus_on_load: MAPS_TARGET } },
  { name: "maps", row: { site: "https://google.com/maps*", bind: MAPS_BIND, focus_on_load: MAPS_TARGET } },
  // The Google image rows sit before the `google` row, which matches the same address (a pattern cannot exclude udm=2). The two patterns end the udm value at an ampersand or at the end, so udm=28 stays out.
  { name: "google_images", row: { site: "https://www.google.com/search*udm=2&*", keymap: { item: GOOGLE_IMAGE_TILES }, item_navigator: "shipped" } },
  { name: "google_images", row: { site: "https://www.google.com/search*udm=2", keymap: { item: GOOGLE_IMAGE_TILES }, item_navigator: "shipped" } },
  // Each vertical row below sits before the `google` row for the same reason. Videos is udm=7 from the tab bar and udm=vids, where Google sends an old tbm=vid address. Books and Forums keep the web row, whose blocks fit them.
  { name: "google_videos", row: { site: "https://www.google.com/search*udm=7&*", keymap: { item: GOOGLE_VIDEO_ITEMS }, item_navigator: "shipped" } },
  { name: "google_videos", row: { site: "https://www.google.com/search*udm=7", keymap: { item: GOOGLE_VIDEO_ITEMS }, item_navigator: "shipped" } },
  { name: "google_videos", row: { site: "https://www.google.com/search*udm=vids&*", keymap: { item: GOOGLE_VIDEO_ITEMS }, item_navigator: "shipped" } },
  { name: "google_videos", row: { site: "https://www.google.com/search*udm=vids", keymap: { item: GOOGLE_VIDEO_ITEMS }, item_navigator: "shipped" } },
  { name: "google_news", row: { site: "https://www.google.com/search*tbm=nws&*", keymap: { item: GOOGLE_NEWS_ITEMS }, item_navigator: "shipped" } },
  { name: "google_news", row: { site: "https://www.google.com/search*tbm=nws", keymap: { item: GOOGLE_NEWS_ITEMS }, item_navigator: "shipped" } },
  { name: "google_short_videos", row: { site: "https://www.google.com/search*udm=short_vids&*", keymap: { item: GOOGLE_SHORT_VIDEO_TILES }, item_navigator: "shipped" } },
  { name: "google_short_videos", row: { site: "https://www.google.com/search*udm=short_vids", keymap: { item: GOOGLE_SHORT_VIDEO_TILES }, item_navigator: "shipped" } },
  { name: "google_shopping", row: { site: "https://www.google.com/search*udm=28&*", keymap: { item: GOOGLE_SHOPPING_TILES }, item_navigator: "shipped" } },
  { name: "google_shopping", row: { site: "https://www.google.com/search*udm=28", keymap: { item: GOOGLE_SHOPPING_TILES }, item_navigator: "shipped" } },
  // The vertical rows sit before the `ddg` row. The first row that binds a key decides it, so on the image vertical (iax=images), for one, its row wins over `ddg`, which matches the same address. Shopping is all ads, so it has no row.
  { name: "ddg_images", row: { site: "https://duckduckgo.com/?*iax=images*", keymap: { item: DDG_IMAGE_TILES }, item_navigator: "shipped" } },
  { name: "ddg_videos", row: { site: "https://duckduckgo.com/?*iax=videos*", keymap: { item: DDG_VIDEO_TILES }, item_navigator: "shipped" } },
  { name: "ddg_news", row: { site: "https://duckduckgo.com/?*iar=news*", keymap: { item: DDG_NEWS_ITEMS }, item_navigator: "shipped" } },
  // DuckDuckGo's own j and k stop at the last result and never reach the More results button, so j and k walk the results through `page.item`. The ad blocks are `article[data-testid="ad"]`, so they stay out.
  // Its results and verticals all sit at `/?q=...` and a search from its home page loads that address afresh, so its settings and help pages keep j and k as scroll. The image, video and news verticals have their own rows above.
  { name: "ddg", row: { site: "https://duckduckgo.com/?*", keymap: { item: DDG_ITEMS }, item_navigator: "shipped" } },
  // Kagi moves its own result highlight on j and k, so the keys go to the page. h, l, v and ' stay ours.
  { name: "kagi_images", row: { site: "https://kagi.com/images*", keymap: { item: KAGI_IMAGE_TILES }, item_navigator: "shipped" } },
  { name: "kagi", row: { site: "https://kagi.com/search*", pass: "j k" } },
  // Brave moves its highlight on arrow keys only, so j and k send them to the focused element.
  { name: "brave_images", row: { site: "https://search.brave.com/images*", keymap: { item: BRAVE_IMAGE_TILES }, item_navigator: "shipped" } },
  { name: "brave", row: { site: "https://search.brave.com/search*", bind: { j: { id: "page.send_key", args: { key: "ArrowDown", key_code: 40 } }, k: { id: "page.send_key", args: { key: "ArrowUp", key_code: 38 } } } } },
  // Google result pages on www.google.com only, as the Maps rows. The result blocks that hold a title link are the items, so People also ask and the sidebar stay out.
  { name: "google", row: { site: "https://www.google.com/search*", keymap: { item: GOOGLE_ITEMS }, item_navigator: "shipped" } },
  { name: "bing", row: { site: "https://www.bing.com/search*", keymap: { item: BING_ITEMS }, item_navigator: "shipped" } },
  // Hacker News has no keys of its own. A comment has no title link, so it takes the focus itself.
  { name: "hackernews", row: { site: "https://news.ycombinator.com/*", keymap: { item: HACKERNEWS_ITEMS }, item_navigator: "shipped" } },
  { name: "wikipedia", row: { site: "https://*.wikipedia.org/w/index.php?*search=*", keymap: { item: WIKIPEDIA_ITEMS }, item_navigator: "shipped" } },
  { name: "wikipedia", row: { site: "https://*.wikipedia.org/wiki/Special:Search*", keymap: { item: WIKIPEDIA_ITEMS }, item_navigator: "shipped" } },
  // Lobsters has no keys of its own. A story page holds one story header, so the rows cover the story lists only.
  { name: "lobsters", row: { site: "https://lobste.rs/", keymap: { item: LOBSTERS_ITEMS }, item_navigator: "shipped" } },
  { name: "lobsters", row: { site: "https://lobste.rs/newest*", keymap: { item: LOBSTERS_ITEMS }, item_navigator: "shipped" } },
  { name: "lobsters", row: { site: "https://lobste.rs/active*", keymap: { item: LOBSTERS_ITEMS }, item_navigator: "shipped" } },
  { name: "lobsters", row: { site: "https://lobste.rs/t/*", keymap: { item: LOBSTERS_ITEMS }, item_navigator: "shipped" } },
  { name: "lobsters", row: { site: "https://lobste.rs/page/*", keymap: { item: LOBSTERS_ITEMS }, item_navigator: "shipped" } },
  { name: "lobsters", row: { site: "https://lobste.rs/recent*", keymap: { item: LOBSTERS_ITEMS }, item_navigator: "shipped" } },
  { name: "lobsters", row: { site: "https://lobste.rs/top*", keymap: { item: LOBSTERS_ITEMS }, item_navigator: "shipped" } },
  { name: "lobsters", row: { site: "https://lobste.rs/domains/*", keymap: { item: LOBSTERS_ITEMS }, item_navigator: "shipped" } },
  { name: "lobsters", row: { site: "https://lobste.rs/search*", keymap: { item: LOBSTERS_ITEMS }, item_navigator: "shipped" } },
  { name: "archwiki", row: { site: "https://wiki.archlinux.org/index.php?*search=*", keymap: { item: WIKIPEDIA_ITEMS }, item_navigator: "shipped" } },
  // Startpage's knowledge panel is also a `div.result`, so the item needs a title link.
  { name: "startpage", row: { site: "https://www.startpage.com/sp/search*", keymap: { item: STARTPAGE_ITEMS }, item_navigator: "shipped" } },
  { name: "arxiv", row: { site: "https://arxiv.org/search/*", keymap: { item: ARXIV_ITEMS }, item_navigator: "shipped" } },
  // A question page holds no post summary, so the pattern may cover every /questions address.
  { name: "stackoverflow", row: { site: "https://stackoverflow.com/questions*", keymap: { item: STACKOVERFLOW_ITEMS }, item_navigator: "shipped" } },
  // Tildes has no keys of its own logged out. A topic page holds no `article.topic`, so j and k scroll there.
  { name: "tildes", row: { site: "https://tildes.net/*", keymap: { item: TILDES_ITEMS }, item_navigator: "shipped" } },
  { name: "amazon", row: { site: "https://www.amazon.com/s?*", keymap: { item: AMAZON_ITEMS }, item_navigator: "shipped" } },
  { name: "amazon", row: { site: "https://www.amazon.com/s/*", keymap: { item: AMAZON_ITEMS }, item_navigator: "shipped" } },
  // A thread page comes before the feed rows and has its own name, so `default_site_rows_off` turns feeds and threads off one at a time. `item_navigator = false` keeps item mode off on the page.
  { name: "reddit_thread", row: { site: "https://www.reddit.com/r/*/comments/*", keymap: { item: REDDIT_THREAD_ITEMS }, item_navigator: false } },
  { name: "reddit_thread", row: { site: "https://reddit.com/r/*/comments/*", keymap: { item: REDDIT_THREAD_ITEMS }, item_navigator: false } },
  { name: "old_reddit", row: { site: "https://old.reddit.com/r/*/comments/*", keymap: { item: OLD_REDDIT_ITEMS }, item_navigator: false } },
  { name: "reddit", row: { site: "https://www.reddit.com/*", keymap: { item: REDDIT_ITEMS }, item_navigator: "shipped" } },
  { name: "reddit", row: { site: "https://reddit.com/*", keymap: { item: REDDIT_ITEMS }, item_navigator: "shipped" } },
  { name: "drive", row: { site: "https://drive.google.com/drive/*", keymap: { item: DRIVE_BIND }, item_navigator: "shipped", item_select: "arrows" } },
  { name: "youtube", row: { site: "https://www.youtube.com/*", bind: YOUTUBE_TWINS, keymap: { media: YOUTUBE_KEYS } } },
];

export const default_rows_left_on = (rows: readonly DefaultSiteRow[], off_names: readonly string[]): DefaultSiteRow[] => rows.filter(({ name }) => !off_names.includes(name));
