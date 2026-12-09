// The list view: a window of at most ten rows over the ranked rows, with no scroll bar. It draws rows only.
// Widths belong to the page's CSS: the name takes what it needs up to its share of the row, the description keeps a floor and the args collapse to "…".

import { mark_key } from "../shared/completion/sources.ts";
import type { Row, TabMarks } from "../shared/completion/sources.ts";
import type { Ranked } from "../shared/score.ts";

export const MAX_ROWS = 10;
// A heading is a sentence, so its rows may use more of the line. The page sends the whole text, so this is where a long heading is cut.
const MAX_HEADING_COLUMNS = 100;
// The share of the row that the name may take (style.ts reads it). The `ch` width only says what the name needs.
const NAME_SHARE = "60%";
const HEADING_NAME_SHARE = "85%";
// How far each level below the shallowest one moves a heading name in.
const INDENT_COLUMNS = 1.2;
// The triangle before the name of a current row takes this much of the name column (style.ts).
const MARK_COLUMNS = 2;

// Moves the window the least that keeps the selected row inside it.
export function window_top(top: number, selected: number, count: number): number {
  const kept = selected < 0 ? top : selected < top ? selected : selected >= top + MAX_ROWS ? selected - MAX_ROWS + 1 : top;
  return Math.max(0, Math.min(kept, count - MAX_ROWS));
}

function cell(class_name: string, text = ""): HTMLElement {
  const element = document.createElement("span");
  element.className = `desertfox-cmdline-${class_name}`;
  element.textContent = text;
  return element;
}

const marked = (row: Row, marks: ReadonlySet<string>): boolean => {
  const key = mark_key(row);
  return key !== undefined && marks.has(key);
};

// The name with the matched letters in bold.
function name_cell(row: Ranked<Row>, has_help: (id: string) => boolean): HTMLElement {
  const name = cell("name");
  // Only a command row has help. The page reads `data-help` on click.
  if (row.id !== undefined && has_help(row.id)) {
    name.className += " desertfox-cmdline-link";
    name.dataset.help = row.id;
  }
  if (row.indent) name.style.paddingLeft = `${row.indent * INDENT_COLUMNS}ch`;
  const hits = new Set(row.positions);
  let run = "";
  let run_hit = false;
  const flush = () => {
    if (run === "") return;
    const part = run_hit ? document.createElement("b") : document.createElement("span");
    part.textContent = run;
    name.append(part);
    run = "";
  };
  [...row.name].forEach((char, index) => {
    if (hits.has(index) !== run_hit) {
      flush();
      run_hit = !run_hit;
    }
    run += char;
  });
  flush();
  return name;
}

// Every flag icon takes this much width, so the name column starts at the same place in every row.
const FLAG_WIDTH_PX = 14;

// Image nodes live for the line, so a redraw on each keystroke moves nodes instead of fetching again. Rows with the same favicon each get their own node, in row order.
// A node that failed once stays hidden.
function create_image_pool() {
  const nodes = new Map<string, HTMLImageElement[]>();
  const taken = new Map<string, number>();
  return {
    start_draw: () => taken.clear(),
    take: (url: string): HTMLImageElement => {
      const index = taken.get(url) ?? 0;
      taken.set(url, index + 1);
      const same_url = nodes.get(url) ?? [];
      nodes.set(url, same_url);
      if (!same_url[index]) {
        const image = document.createElement("img");
        image.src = url;
        same_url[index] = image;
      }
      return same_url[index];
    },
  };
}

type Images = ReturnType<typeof create_image_pool>;

function image_cell(class_name: string, url: string, images: Images, on_error: (holder: HTMLElement) => void): HTMLElement {
  const holder = cell(class_name);
  const image = images.take(url);
  image.onerror = () => {
    image.hidden = true;
    on_error(holder);
  };
  if (image.hidden) on_error(holder);
  holder.append(image);
  return holder;
}

function status_cell(marks: Pick<TabMarks, "status" | "flags">): HTMLElement {
  const status = cell("tab-status");
  status.append(cell(`tab-mark${marks.status ? ` desertfox-cmdline-flag desertfox-cmdline-flag-${marks.status === "%" ? "current" : "last"}` : ""}`), ...marks.flags.map((flag) => cell(`flag desertfox-cmdline-flag-${flag}`)));
  return status;
}

// The icon is a mask over the container color, because an image of the icon would draw black: Firefox's icons take their fill from the page, which an <img> cannot give.
// The <img> stays, hidden, only to learn whether the icon loads. A container without a loadable icon keeps its color as a dot.
function container_cell(marks: TabMarks, images: Images): HTMLElement {
  if (!marks.container) return cell("container");
  const holder = image_cell("container", marks.container.icon, images, (failed) => void (failed.className += " desertfox-cmdline-container-dot"));
  holder.style.setProperty("--desertfox-container-color", marks.container.color);
  holder.style.setProperty("--desertfox-container-icon", `url(${JSON.stringify(marks.container.icon)})`);
  return holder;
}

// A tab without a loadable favicon keeps the plain glyph that every favicon cell draws behind its image.
const favicon_cell = (marks: Pick<TabMarks, "favicon">, images: Images): HTMLElement => (marks.favicon ? image_cell("favicon", marks.favicon, images, () => {}) : cell("favicon"));

// `keys_of` gives the keys cell text of a command id. `has_help` says whether the name links to a help card.
export function create_list(element: HTMLElement, keys_of: (id: string) => string = () => "", has_help: (id: string) => boolean = () => true) {
  let top = 0;
  let drawn: readonly Ranked<Row>[] | undefined;
  let drawn_selected = -1;
  let drawn_loading = false;
  let drawn_marks: ReadonlySet<string> = new Set();
  const images = create_image_pool();
  // `scroll_rows` moves the window for a wheel scroll, which leaves the selection where it is.
  const draw = (rows: readonly Ranked<Row>[], selected: number, loading: boolean, marks: ReadonlySet<string>, scroll_rows: number) => {
    const held_height = element.offsetHeight;
    const holding = loading && rows.length === 0;
    element.style.minHeight = holding ? `${held_height}px` : "";
    element.hidden = rows.length === 0 && !holding;
    // A new ranking starts at the top. The same one, previewed, keeps the window. The window follows the selection only
    // when it moved, so a wheel scroll is not undone by the next redraw.
    const same_ranking = rows === drawn;
    const follows = !same_ranking || selected !== drawn_selected;
    top = window_top(same_ranking ? top + scroll_rows : 0, follows ? selected : -1, rows.length);
    drawn = rows;
    drawn_selected = selected;
    drawn_loading = loading;
    drawn_marks = marks;
    const visible = rows.slice(top, top + MAX_ROWS);
    const name_columns = visible.map((row) => row.name.length + (row.indent ?? 0) * INDENT_COLUMNS + (row.current ? MARK_COLUMNS : 0));
    const has_headings = visible.some((row) => row.indent !== undefined);
    const name_need = Math.max(...name_columns, 0);
    element.style.setProperty("--desertfox-name-width", `${has_headings ? Math.min(MAX_HEADING_COLUMNS, name_need) : name_need}ch`);
    element.style.setProperty("--desertfox-name-share", has_headings ? HEADING_NAME_SHARE : NAME_SHARE);
    const keys = visible.map((row) => (row.id === undefined ? "" : keys_of(row.id)));
    element.style.setProperty("--desertfox-keys-width", `${Math.max(...keys.map((text) => text.length), 0)}ch`);
    const flag_count = Math.max(...visible.map((row) => (row.tab ?? row.lead)?.flags.length ?? 0), 0);
    element.style.setProperty("--desertfox-flags-width", `${flag_count * FLAG_WIDTH_PX}px`);
    images.start_draw();
    element.replaceChildren(
      ...visible.map((row, offset) => {
        const item = cell(`item${top + offset === selected ? " desertfox-cmdline-selected" : ""}${row.unavailable || row.muted ? " desertfox-cmdline-unavailable" : ""}${(row.tab ?? row.lead)?.status === "%" || row.current ? " desertfox-cmdline-item-current" : ""}${row.current ? " desertfox-cmdline-item-here" : ""}${row.tab?.flags.includes("discarded") ? " desertfox-cmdline-item-discarded" : ""}${marked(row, marks) ? " desertfox-cmdline-item-selected" : ""}`);
        // The absolute index, because a click picks by it and the window may be scrolled.
        item.dataset.index = String(top + offset);
        const args = cell("args");
        args.append(cell("args-full", row.args), cell("args-short", row.args ? "…" : ""));
        if (row.tab) item.append(status_cell(row.tab), container_cell(row.tab, images), favicon_cell(row.tab, images), ...(row.tab.window_number === undefined ? [] : [cell("tab-window", String(row.tab.window_number || ""))]));
        if (row.lead) item.append(status_cell(row.lead), favicon_cell(row.lead, images), cell("lead-num", String(row.lead.num)));
        item.append(name_cell(row, has_help), cell("description", row.description), args, ...(row.tag && !row.lead ? [cell("tag", row.tag)] : []), cell("keys", keys[offset]));
        return item;
      }),
    );
  };
  return {
    // While a live source loads there are no rows. The area keeps its last height, empty, so the frame does not shrink
    // and show the page behind it for a few frames.
    render: (rows: readonly Ranked<Row>[], selected: number, loading = false, marks: ReadonlySet<string> = new Set()) => draw(rows, selected, loading, marks, 0),
    // Scrolls the view by whole rows, negative up. The selection stays.
    scroll: (row_count: number) => {
      if (drawn) draw(drawn, drawn_selected, drawn_loading, drawn_marks, row_count);
    },
  };
}
