// Hints over Firefox's own UI, the extension's half. The browser module collects the targets of a window, or of one of Firefox's own pages, and sends their ids, boxes and texts (`browser_module/desertfox-chrome-hints.js`, and `desertfox-devtools.js` for DevTools). This file makes the labels, runs each typed key through the page's hint picker (`src/shared/hints/pick.ts`), and names the target to pick.
// The session lives in `storage.session`, so a restarted background still narrows and picks. Every message carries the session number, so a message of an older session finds nothing.
// The picker is a closure, so the session keeps the keys that changed what shows and replays them into a fresh picker at each key, rather than a copy of the picker's state.

import { CHROME_HINT_MAX_PARTS, CHROME_HINT_PART_BYTES, CHROME_HINT_TEXT_CHARS, MAX_CHROME_HINT_TEXT_PARTS, json_bytes } from "../shared/browser_module_protocol.ts";
import type { ModuleArgs } from "../shared/browser_module_protocol.ts";
import type { PageHintChoice } from "../shared/browser_module_scope.ts";
import { CHROME_HINTS_STORAGE_KEY } from "../shared/config/storage_keys.ts";
import { keep_labels, make_labels } from "../shared/hints/labels.ts";
import { create_picker } from "../shared/hints/pick.ts";
import { keep_chain } from "../shared/swallow.ts";

type SessionStorage = Pick<typeof browser.storage.session, "get" | "set" | "remove">;

// [id, left, top, width, height] in CSS pixels of the window.
export type TargetRow = [number, number, number, number, number];
export type LabelRow = [number, string];
export type TextRow = [number, string];

export type ChromeHintSession = {
  session: number;
  // The browser window the session runs in, or none for one the user started in a dialog, in one of Firefox's other windows or in DevTools, which the extension cannot name.
  window_id?: number;
  // `devtools`: the module's DevTools file holds the session, so draw, pick and clear go on its own kinds. Absent for a session of chrome hints.
  surface?: "devtools";
  // `rapid`: a pick leaves the session open with all labels drawn again. `yank`: a pick copies an address, which the module keeps for the extension to ask for (`yank`) after the pick.
  rapid?: true;
  // Space turns `rapid` on or off in this session. Set only for a page session of a rapid action on a module with `rt`.
  rapid_toggle?: true;
  yank?: true;
  // The notice for a copy the module made itself (`ht`): a fixed phrase, since no text comes back.
  copy_notice?: string;
  // `grab_source`: the source pass of `;gg` or another `;g` key. The pick's answer is the module's token for the target pass, which starts at once.
  grab_source?: true;
  // `one_pick`: a lone target is picked at once with no label, as the item mode list pick of a web page does.
  one_pick?: true;
  // The tab the page session started on, which holds the picks of a copy until the extension reads them.
  tab_id?: number;
  // Each part of the targets as it came, until the labels are made from all of them.
  parts?: number;
  targets: Record<string, TargetRow[]>;
  // The module's count of leading rows of the start's read, as part 0 carried it, until the labels are made.
  first?: number;
  labels?: LabelRow[];
  // Each part of the texts as it came, then all of them once every part is in. A session whose texts never came keeps to labels.
  text_parts?: number;
  texts_in?: Record<string, TextRow[]>;
  texts?: TextRow[];
  // The keys that changed what shows, in order.
  tokens: string[];
  // The `hint_key_line` setting at the first draw.
  key_line?: true;
  // `r` is free for the reload and the module runs it. The module still decides whether this session has one.
  reloads?: true;
  // The read of the targets that the labels are of, and the newest read that came, also one dropped. The start's read is 0.
  read?: number;
  last_read?: number;
  // The read the last `r` asked for, until it comes or another key does. It alone labels anew, as on a page. Any other read keeps the label of each target that stays.
  asked_read?: number;
  // `asked_read` of an earlier `r` too, so no two ask for the same number.
  last_asked?: number;
  // The parts of a read that has not come whole yet. `first` is the module's count of leading rows for that read, as part 0 carried it.
  incoming?: { read: number; parts: number; targets: Record<string, TargetRow[]>; first?: number };
  // What showed before the last read, until a key says the module shows that read. A key typed at the old labels, or after a lost draw, brings them back.
  before?: { read: number; labels: LabelRow[]; tokens: string[]; texts?: TextRow[]; texts_read?: number; shown_labels?: string[] };
  // Every label of the reads since the start or the last `r`, for `keep_labels`.
  shown_labels?: string[];
  // The read the whole `texts` are of.
  texts_read?: number;
  // The last key handled and the last draw sent.
  seq: number;
  gen: number;
};

export type ChromeHintDeps = {
  storage: SessionStorage;
  // A push to the module, which gets no reply.
  push: (kind: string, args: ModuleArgs) => Promise<unknown>;
  // A request to the module and its reply.
  call: (kind: string, args: ModuleArgs) => Promise<{ ok: true; value?: string } | { ok: false; error: string }>;
  letters: () => Promise<readonly string[]>;
  // JSON text of the theme's colors for the labels, or "".
  colors: () => Promise<string>;
  // Tells the user in that window, or the last focused one, why a pick or a start did nothing.
  notify: (window_id: number | undefined, message: string, kind?: "error" | "success") => Promise<void>;
  new_session: () => number;
  // The action of the hint key the module matched on one of Firefox's own pages, from the stored keymap. `rapid_toggle` says the module runs the `rt` feature, so Space can turn rapid on or off.
  page_action: (keys: string) => Promise<PageHintChoice & { rapid_toggle?: true }>;
  // Whether the module reads the targets of a session again (`hint_reload`).
  module_reloads: () => Promise<boolean>;
  // The `hint_key_line` setting.
  key_line: () => Promise<boolean>;
  // Reads the addresses a copy pick of the session kept in the module, then copies them as a page's links are copied: the clipboard and the register.
  yank: (session: number, tab_id: number | undefined) => Promise<{ ok: true } | { ok: false; error: string }>;
  // The tab in front, for a page session to read the picks of from.
  start_tab: () => Promise<number | undefined>;
};

// Room beside a part's rows for the rest of the message.
const ROWS_BYTES = CHROME_HINT_PART_BYTES - 512;
const MAX_ROWS = 400;

// The module's refusal of a start token the user cancelled (Escape, a click, another window) or let expire. The user ended it, so no toast says why.
const STALE_START = "The hint key is stale";
// What a start says when it finds no target.
const NOTHING_TO_HINT = "Nothing to hint here";
// The module's refusal of a read of picks it no longer holds.
const NOTHING_PICKED = "Nothing was picked";

const kind_of = (session: ChromeHintSession, verb: "draw" | "pick" | "clear" | "reload"): string => `${session.surface === "devtools" ? "devtools_hints" : "chrome_hints"}.${verb}`;

const is_whole = (value: unknown): value is number => Number.isSafeInteger(value);
// A start token as the module writes it in a reply's text: a whole number above zero, in at most 10 digits.
export const start_token_of = (value: unknown): number | undefined => (typeof value === "string" && /^[1-9]\d{0,9}$/.test(value) && Number(value) <= 0x7fffffff ? Number(value) : undefined);
const is_part_of = (part: unknown, parts: unknown): boolean => is_whole(parts) && parts >= 1 && parts <= CHROME_HINT_MAX_PARTS && is_whole(part) && part >= 0 && part < parts;

const parsed_rows = (text: string): unknown[] | undefined => {
  try {
    const rows: unknown = JSON.parse(text);
    return Array.isArray(rows) && rows.length <= MAX_ROWS ? rows : undefined;
  } catch {
    return undefined;
  }
};

// The module's targets are foreign input: rows of five whole numbers, the id above zero. A part with any other row is dropped whole.
export function target_rows(text: string): TargetRow[] | undefined {
  const rows = parsed_rows(text);
  return rows?.every((row) => Array.isArray(row) && row.length === 5 && row.every(is_whole) && (row[0] as number) > 0) ? (rows as TargetRow[]) : undefined;
}

// The module's texts are foreign input too: rows of an id and a short text with no control or format character. A part with any other row is dropped whole.
const is_hint_text = (text: unknown): text is string => typeof text === "string" && text !== "" && [...text].length <= CHROME_HINT_TEXT_CHARS && !/[\p{Cc}\p{Cf}]/u.test(text);
export function text_rows(text: string): TextRow[] | undefined {
  const rows = parsed_rows(text);
  return rows?.every((row) => Array.isArray(row) && row.length === 2 && is_whole(row[0]) && row[0] > 0 && is_hint_text(row[1])) ? (rows as TextRow[]) : undefined;
}

// Reading order: by row, then left to right. Boxes whose tops are within a few pixels share a row.
const ROW_PX = 8;
export const reading_order = (rows: readonly TargetRow[]): TargetRow[] => [...rows].sort((a, b) => Math.floor(a[2] / ROW_PX) - Math.floor(b[2] / ROW_PX) || a[1] - b[1]);

// The leading rows keep the order the module sent them in, so they take the shortest labels. The rest follow in reading order. A `first` that is no whole number from 0 to the row count is ignored, as an older module sends none.
export function ranked_order(rows: readonly TargetRow[], first: unknown): TargetRow[] {
  const leading = is_whole(first) && first >= 0 && first <= rows.length ? first : 0;
  return [...rows.slice(0, leading), ...reading_order(rows.slice(leading))];
}

// Label rows in parts that each fit a draw message. A part travels as text inside the message, so its size is that of the text as JSON, with each quote escaped.
export function label_parts(rows: readonly LabelRow[]): LabelRow[][] {
  const parts: LabelRow[][] = [[]];
  for (const row of rows) {
    const last = parts.at(-1)!;
    if (last.length > 0 && (json_bytes(JSON.stringify([...last, row])) ?? Infinity) > ROWS_BYTES) parts.push([row]);
    else last.push(row);
  }
  return parts;
}

// What the module shows: the labels that still match, and in text mode the typed text and the id Enter picks.
export type HintView = { typed: string; ids: number[]; query?: string; active?: number };
// `rapid_toggle`: the user typed Space in label mode, and `view` is the draw as it stands.
// `reload`: the user typed `r` with nothing typed, where no label starts with it.
export type KeyStep = { view: HintView; tokens: string[] } | { pick: number } | { rapid_toggle: true; view: HintView } | { reload: true } | undefined;

// The keys the picker takes besides one character. Tab turns labels on a page, which the module does, so only text mode reads it here. Space in label mode is the rapid toggle.
const PICKER_TOKENS = new Set(["<Tab>", "<S-Tab>", "<Enter>", "<Space>", "<Backspace>"]);
const OLDER_MODULE_KEYS: Record<string, string> = { Backspace: "<Backspace>", Enter: "<Enter>", Tab: "<Tab>", " ": "<Space>" };
const MAX_TOKENS = 64;
// What a text copy of the module says once it worked. The text itself never comes back.
const COPY_NOTICES: Readonly<Record<string, string>> = { copy_text: "Copied text", copy_html: "Copied HTML", copy_selector: "Copied selector", copy_image: "Copied image" };
// The actions where Space offers rapid. `tab` never repeats: its pick selects the new tab, and a tab switch ends a page session.
const RAPID_TOGGLE_ACTIONS: readonly string[] = ["background", "yank"];
const is_char_token = (token: string): boolean => [...token].length === 1 && !/[\s\p{Cc}\p{Cf}]/u.test(token);

// The key token of a `chrome_hints.key`: its `token`, or for an older module that sends only the event's key, the token of that key. Undefined for a key the picker never takes.
export function token_of_key(args: ModuleArgs): string | undefined {
  const token = typeof args.token === "string" ? args.token : typeof args.key === "string" ? (OLDER_MODULE_KEYS[args.key] ?? args.key) : undefined;
  return token !== undefined && (is_char_token(token) || PICKER_TOKENS.has(token)) ? token : undefined;
}

// What a typed key does, by the rules of hints on a page: the earlier `tokens` replay into a fresh picker, then `token` goes in. `texts` holds the text of each label's target, by the label's index.
// Undefined: nothing changes, so the key is not kept. `/` with no text to type against is such a key, as is any key once the session kept MAX_TOKENS besides the Tabs at the end.
export function key_step(labels: readonly LabelRow[], texts: readonly (string | undefined)[], tokens: readonly string[], token: string): KeyStep {
  if (tokens.length - turns_at_end(tokens) >= MAX_TOKENS) return undefined;
  const picker = create_picker(labels.map(([, label]) => label), () => texts);
  const id_of = (index: number): number => labels[index]![0];
  let before: HintView = { typed: "", ids: labels.map(([id]) => id) };
  const view_after = (kept: string): HintView | number | "rapid" | "reload" | undefined => {
    const outcome = picker.on_token_(kept);
    if (outcome.kind === "rapid" || outcome.kind === "reload") return outcome.kind;
    if (outcome.kind !== "handled") return undefined;
    if (outcome.picked !== undefined) return id_of(outcome.picked);
    const ids = outcome.still_possible_.map(id_of);
    return outcome.text === undefined ? { typed: outcome.typed, ids } : { typed: "", ids, query: outcome.text, ...(outcome.active !== undefined && { active: id_of(outcome.active) }) };
  };
  for (const kept of tokens) {
    const view = view_after(kept);
    if (typeof view === "object") before = view;
  }
  if (token === "/" && !picker.in_text_mode_() && !texts.some((text) => text !== undefined)) return undefined;
  const after = view_after(token);
  if (after === "reload") return { reload: true };
  if (after === "rapid") return { rapid_toggle: true, view: before };
  if (typeof after === "number") return { pick: after };
  if (after === undefined || JSON.stringify(after) === JSON.stringify(before)) return undefined;
  return { view: after, tokens: kept_after(tokens, token, after.ids.length) };
}

const is_turn = (token: string): boolean => token === "<Tab>" || token === "<S-Tab>";
const turns_at_end = (tokens: readonly string[]): number => tokens.length - (tokens.findLastIndex((token) => !is_turn(token)) + 1);

// Tab and Shift-Tab only move the active match round the `matches`, and the next key kept after them sets it back to the best one. So the history keeps the Tabs only at its end, as the shortest run to the same match.
function kept_after(tokens: readonly string[], token: string, matches: number): string[] {
  const before_turns = tokens.slice(0, tokens.length - turns_at_end(tokens));
  if (!is_turn(token)) return [...before_turns, token];
  const forward = [...tokens.slice(before_turns.length), token].reduce((sum, turn) => sum + (turn === "<Tab>" ? 1 : -1), 0);
  const net = ((forward % matches) + matches) % matches;
  return [...before_turns, ...(net <= matches / 2 ? Array<string>(net).fill("<Tab>") : Array<string>(matches - net).fill("<S-Tab>"))];
}

// The module names the read it shows with each key (0 when left out). False when that is neither the read the labels are of nor the one before it, so the key cannot be read.
function follow_shown_read(session: ChromeHintSession, shown: unknown): boolean {
  const read = is_whole(shown) ? shown : 0;
  const { before } = session;
  delete session.before;
  if (read === (session.read ?? 0)) return true;
  if (read !== before?.read) return false;
  session.read = before.read;
  session.labels = before.labels;
  session.tokens = before.tokens;
  delete session.texts;
  delete session.texts_read;
  delete session.shown_labels;
  if (before.texts) session.texts = before.texts;
  if (before.texts_read !== undefined) session.texts_read = before.texts_read;
  if (before.shown_labels) session.shown_labels = before.shown_labels;
  return true;
}

// The texts by label, once every part came. A target with no text is undefined, which text mode skips.
const texts_by_label = (session: ChromeHintSession): (string | undefined)[] => {
  const by_id = new Map(session.texts ?? []);
  return session.labels!.map(([id]) => by_id.get(id));
};

export function create_chrome_hints(deps: ChromeHintDeps) {
  let chain: Promise<unknown> = Promise.resolve();
  const in_turn = <T>(step: () => Promise<T>): Promise<T> => {
    const run = chain.then(step);
    chain = keep_chain(run);
    return run;
  };
  const read = async (): Promise<ChromeHintSession | undefined> => (await deps.storage.get(CHROME_HINTS_STORAGE_KEY))[CHROME_HINTS_STORAGE_KEY] as ChromeHintSession | undefined;
  const write = (session: ChromeHintSession) => deps.storage.set({ [CHROME_HINTS_STORAGE_KEY]: session });
  const drop = () => deps.storage.remove(CHROME_HINTS_STORAGE_KEY);
  const current = async (number: unknown): Promise<ChromeHintSession | undefined> => {
    const session = await read();
    return session !== undefined && session.session === number ? session : undefined;
  };

  // One whole draw: the labels that still match what was typed, with the typed text of text mode, the active match and the key line.
  async function send_draw(session: ChromeHintSession, view: HintView): Promise<void> {
    const by_id = new Map(session.labels!);
    const parts = label_parts(view.ids.map((id) => [id, by_id.get(id)!]));
    const text_fields = { ...(view.query !== undefined && { query: view.query }), ...(view.active !== undefined && { active: view.active }), ...(session.key_line && { key_line: 1 }), ...(session.rapid_toggle && { rapid: session.rapid ? 1 : 0 }), ...(session.read && { read: session.read }), ...(session.reloads && { reload: 1 }) };
    for (const [part, rows] of parts.entries()) await deps.push(kind_of(session, "draw"), { session: session.session, gen: session.gen, part, parts: parts.length, typed: view.typed, labels: JSON.stringify(rows), ...text_fields });
  }

  async function pick(session: ChromeHintSession, id: number): Promise<void> {
    // A grab's target pass counts as started when the source is picked, so a newer start during the pick's wait makes the pass stale.
    const grab_asked_at = session.grab_source ? ++starts : undefined;
    const result = await deps.call(kind_of(session, "pick"), { session: session.session, id, ...(session.rapid_toggle && { rapid: session.rapid ? 1 : 0 }) });
    if (!result.ok) return deps.notify(session.window_id, result.error);
    if (grab_asked_at !== undefined) return start_grab_target(session, result.value, grab_asked_at);
    if (session.copy_notice) return deps.notify(session.window_id, session.copy_notice, "success");
    if (!session.yank) return;
    const copied = await deps.yank(session.session, session.tab_id);
    // A rapid session reads after each pick, and a read that follows a quicker one finds the list already taken, which the clipboard already holds.
    if (!copied.ok && !((session.rapid || session.rapid_toggle) && copied.error === NOTHING_PICKED)) await deps.notify(session.window_id, copied.error);
  }

  // The target pass of `;gg`, on the token the source pick answered with. The answer is foreign input: only a whole number counts.
  async function start_grab_target(session: ChromeHintSession, value: string | undefined, asked_at: number): Promise<void> {
    const start = start_token_of(value);
    if (start === undefined) return deps.notify(session.window_id, "The grab did not start");
    const result = await start_page_session(start, { ok: true, action: "grab", filter: "drop" }, asked_at);
    if (!result.ok && result.error !== STALE_START) await deps.notify(session.window_id, result.error);
  }

  // Counts every start, so a start that waits before `begin` can tell that a newer one came meanwhile.
  let starts = 0;

  async function begin(fields: { window_id?: number; surface?: "devtools"; grab_source?: true; rapid?: true; rapid_toggle?: true; yank?: true; copy_notice?: string; tab_id?: number }, collect: (session: number, colors: string) => Promise<{ ok: true } | { ok: false; error: string }>): Promise<{ ok: true } | { ok: false; error: string }> {
    starts++;
    const session: ChromeHintSession = { session: deps.new_session(), ...fields, targets: {}, tokens: [], seq: 0, gen: 0 };
    const previous = await in_turn(async () => {
      const replaced = await read();
      await write(session);
      return replaced;
    });
    // The module ends the older session only when the newer one collects. A refused collect would leave it showing, with no stored session to narrow it.
    if (previous) await deps.push(kind_of(previous, "clear"), { session: previous.session });
    const colors = await deps.colors();
    // A newer start can store its session while the colors load. This one then sends nothing and reports no failure, so its collect never replaces the newer session in the module. The check and the send share one turn, so no start comes between them.
    const replaced_by_newer = async () => {
      const stored = await read();
      return stored !== undefined && stored.session !== session.session;
    };
    const sent = await in_turn(async () => ((await replaced_by_newer()) ? undefined : { reply: collect(session.session, colors) }));
    if (!sent) return { ok: true };
    const result = await sent.reply;
    if (!result.ok) {
      // A collect whose reply was lost can still have started a session in chrome, which would hold the keys until Escape.
      await deps.push(kind_of(session, "clear"), { session: session.session });
      await in_turn(async () => (await current(session.session)) && (await drop()));
    }
    return result;
  }

  // Starts the page session for a start token the module minted and the action chosen for it. The collect's own failure comes back for the caller to show.
  async function start_page_session(start: number, chosen: Extract<PageHintChoice, { ok: true }> & { rapid_toggle?: true }, asked_at: number): Promise<{ ok: true } | { ok: false; error: string }> {
    const yank = chosen.action === "yank" && chosen.filter !== undefined;
    const copy_notice = COPY_NOTICES[chosen.action];
    const tab_id = yank ? await deps.start_tab() : undefined;
    // A newer start began during the read, and this one would replace its session.
    if (starts !== asked_at) return { ok: false, error: STALE_START };
    // The module keeps a content page's session open after a pick only when its collect said rapid, so a toggleable session asks for it and each pick then says whether it stays.
    const toggles = chosen.rapid_toggle === true && RAPID_TOGGLE_ACTIONS.includes(chosen.action);
    const grab_source = chosen.action === "grab" && chosen.filter !== "drop";
    const fields = { ...(grab_source && { grab_source: true as const }), ...(chosen.action === "item" && { one_pick: true as const }), ...(chosen.rapid && { rapid: true as const }), ...(toggles && { rapid_toggle: true as const }), ...(yank && { yank: true as const }), ...(copy_notice !== undefined && { copy_notice }), ...(tab_id !== undefined && { tab_id }) };
    const extra = { ...(chosen.filter !== undefined && { filter: chosen.filter }), ...((chosen.rapid || toggles) && { rapid: 1 }) };
    return begin(fields, (session, colors) => deps.call("page_hints.collect", { session, start, action: chosen.action, colors, ...extra }));
  }

  // Tells the user why a start the module asked for did not open, and throws, so the reply tells the module too.
  async function refuse(result: { ok: true } | { ok: false; error: string }): Promise<void> {
    if (result.ok || result.error === STALE_START) return;
    await deps.notify(undefined, result.error);
    throw new Error(result.error);
  }

  async function reload(session: ChromeHintSession): Promise<void> {
    const result = await deps.call(kind_of(session, "reload"), { session: session.session, read: session.asked_read! });
    if (!result.ok) await deps.notify(session.window_id, result.error);
  }

  // A part of a read after the start's. A whole read draws at once, with labels for the targets that came. A read the session no longer waits for is dropped whole.
  async function take_read(session: ChromeHintSession, read: unknown, rows: TargetRow[], part: number, parts: number, first: unknown): Promise<void> {
    if (!is_whole(read) || read <= (session.last_read ?? 0) || (session.incoming && session.incoming.read > read)) return;
    const incoming = session.incoming?.read === read ? session.incoming : { read, parts, targets: {} as Record<string, TargetRow[]> };
    if (incoming.parts !== parts) return;
    incoming.targets[String(part)] = rows;
    if (part === 0 && is_whole(first)) incoming.first = first;
    session.incoming = incoming;
    const all = Array.from({ length: parts }, (_, index) => incoming.targets[String(index)]);
    if (all.some((each) => each === undefined)) return void (await write(session));
    delete session.incoming;
    session.last_read = read;
    const asked = session.asked_read === read;
    const ordered = ranked_order(all.flat() as TargetRow[], incoming.first);
    const wanted = asked || (session.asked_read === undefined && !session.tokens?.length);
    if (!wanted || ordered.length === 0) return void (await write(session));
    delete session.asked_read;
    const ids = ordered.map(([id]) => id);
    const letters = await deps.letters();
    const shown = asked ? [] : (session.shown_labels ?? session.labels!.map(([, label]) => label));
    const labels = asked ? make_labels(ids.length, letters) : keep_labels(new Map(session.labels), ids, letters, shown);
    session.before = { read: session.read ?? 0, labels: session.labels!, tokens: session.tokens, ...(session.texts && { texts: session.texts }), ...(session.texts_read !== undefined && { texts_read: session.texts_read }), ...(session.shown_labels && { shown_labels: session.shown_labels }) };
    session.shown_labels = [...new Set([...shown, ...labels])];
    session.labels = ids.map((id, index) => [id, labels[index]!]);
    session.read = read;
    session.tokens = [];
    // The texts of the read come after its targets. Until then the targets that stay keep theirs.
    delete session.text_parts;
    delete session.texts_in;
    if (letters.includes("r")) delete session.reloads;
    session.gen++;
    await write(session);
    await send_draw(session, { typed: "", ids });
  }

  const handlers = {
    // Once every part is in, the labels go out. A part that never comes leaves the session without labels, and the module ends it.
    "chrome_hints.targets": (args: ModuleArgs): Promise<void> =>
      in_turn(async () => {
        const session = await current(args.session);
        const rows = typeof args.targets === "string" ? target_rows(args.targets) : undefined;
        if (!session || !rows || !is_part_of(args.part, args.parts)) return;
        if (session.labels && args.read !== undefined) return take_read(session, args.read, rows, args.part as number, args.parts as number, args.first);
        if (session.labels || args.read !== undefined) return;
        if (session.parts !== undefined && session.parts !== args.parts) return;
        session.parts = args.parts as number;
        session.targets[String(args.part)] = rows;
        if (args.part === 0 && is_whole(args.first)) session.first = args.first;
        const all = Array.from({ length: session.parts }, (_, part) => session.targets[String(part)]);
        if (all.some((part) => part === undefined)) return void (await write(session));
        const ordered = ranked_order(all.flat() as TargetRow[], session.first);
        delete session.first;
        const letters = await deps.letters();
        const labels = make_labels(ordered.length, letters);
        session.labels = ordered.map(([id], index) => [id, labels[index]!]);
        session.targets = {};
        // A start with no target draws nothing, since the module ends a session at an empty draw. Its late read labels the first targets.
        session.gen = ordered.length === 0 ? 0 : 1;
        if (session.one_pick && ordered.length === 1) {
          await drop();
          // Not awaited in the turn, as a typed pick: the next session's messages must not wait for this reply.
          void pick(session, ordered[0]![0]);
          return;
        }
        if (await deps.key_line()) session.key_line = true;
        if (!letters.includes("r") && (await deps.module_reloads())) session.reloads = true;
        await write(session);
        if (ordered.length > 0) await send_draw(session, { typed: "", ids: session.labels.map(([id]) => id) });
      }),
    // Once every part is in, text mode can rank the targets. A part read twice only sets the same rows again.
    "chrome_hints.texts": (args: ModuleArgs): Promise<void> =>
      in_turn(async () => {
        const session = await current(args.session);
        const rows = typeof args.texts === "string" ? text_rows(args.texts) : undefined;
        if (!session || !rows || (args.read ?? 0) !== (session.read ?? 0) || (session.texts && (session.texts_read ?? 0) === (session.read ?? 0)) || !is_part_of(args.part, args.parts) || (args.parts as number) > MAX_CHROME_HINT_TEXT_PARTS) return;
        if (session.text_parts !== undefined && session.text_parts !== args.parts) return;
        session.text_parts = args.parts as number;
        const texts_in = { ...session.texts_in, [String(args.part)]: rows };
        const all = Array.from({ length: session.text_parts }, (_, part) => texts_in[String(part)]);
        if (all.some((part) => part === undefined)) session.texts_in = texts_in;
        else {
          session.texts = all.flat() as TextRow[];
          if (session.read) session.texts_read = session.read;
          delete session.texts_in;
        }
        await write(session);
      }),
    "chrome_hints.key": (args: ModuleArgs): Promise<void> =>
      in_turn(async () => {
        const session = await current(args.session);
        if (!session?.labels || !is_whole(args.seq) || (args.seq as number) <= session.seq) return;
        session.seq = args.seq as number;
        delete session.asked_read;
        delete session.incoming;
        if (!follow_shown_read(session, args.read)) {
          // No later key could be read either, and the session would hold the window's keys.
          await drop();
          await deps.push(kind_of(session, "clear"), { session: session.session });
          return;
        }
        const token = token_of_key(args);
        // A session stored by a build before hint mode keys has no `tokens`.
        const step = token === undefined ? undefined : key_step(session.labels, texts_by_label(session), session.tokens ?? [], token);
        if (step === undefined) return void (await write(session));
        if ("reload" in step) {
          // A DevTools session says with its key that it reads again. A module with `hint_reload` can have DevTools code that does not.
          const reloads = session.reloads && (session.surface !== "devtools" || args.read !== undefined);
          if (reloads) session.asked_read = session.last_asked = Math.max(session.last_read ?? 0, session.last_asked ?? 0) + 1;
          await write(session);
          // Not awaited in the turn, as a pick: the read's targets must not wait for this reply.
          if (reloads) void reload(session);
          return;
        }
        if ("rapid_toggle" in step) {
          // Space does nothing where the action has no rapid form or the module cannot follow, as on a session of the DevTools or of the chrome hints.
          if (!session.rapid_toggle) return void (await write(session));
          if (session.rapid) delete session.rapid;
          else session.rapid = true;
          session.gen++;
          await write(session);
          await send_draw(session, step.view);
          return;
        }
        if ("pick" in step && session.rapid) {
          // The pick is sent before the draw that shows every label again, so the module has taken the pick when it draws.
          void pick(session, step.pick);
          session.tokens = [];
          session.gen++;
          await write(session);
          await send_draw(session, { typed: "", ids: session.labels.map(([label_id]) => label_id) });
          return;
        }
        if ("pick" in step) {
          await drop();
          // Not awaited in the turn: the next session's messages must not wait for this reply.
          void pick(session, step.pick);
          return;
        }
        session.tokens = step.tokens;
        session.gen++;
        await write(session);
        await send_draw(session, step.view);
      }),
    "chrome_hints.end": (args: ModuleArgs): Promise<void> =>
      in_turn(async () => {
        const session = await current(args.session);
        if (!session) return;
        await drop();
        // A start that waited for the late read and found nothing ends with the notice a start with no target gives.
        if (args.empty === 1) await deps.notify(session.window_id, NOTHING_TO_HINT);
      }),
    // The module heard the user's binding with the focus in chrome. Its token goes back as it came: only the module knows the window it belongs to.
    "chrome_hints.want": async (args: ModuleArgs): Promise<void> => {
      if (!is_whole(args.start)) return;
      const start = args.start;
      const result = await begin({}, (session, colors) => deps.call("chrome_hints.collect_here", { session, start, colors }));
      await refuse(result);
    },
    // The module heard a hint key on one of Firefox's own pages. As with `want`, its token goes back as it came, with the action of the key's binding.
    // A refusal throws, so the reply tells the module to end its start at once and give the keys back.
    "page_hints.want": async (args: ModuleArgs): Promise<void> => {
      if (!is_whole(args.start) || typeof args.keys !== "string") return;
      const start = args.start;
      const asked_at = ++starts;
      const chosen = await deps.page_action(args.keys);
      // A newer start began while the action loaded, and this one would replace its session. The throw ends this start in the module.
      if (starts !== asked_at) throw new Error(STALE_START);
      if (!chosen.ok) {
        await deps.notify(undefined, chosen.problem);
        throw new Error(chosen.problem);
      }
      await refuse(await start_page_session(start, chosen, asked_at));
    },
    // The module heard the hint key in DevTools. As with `want`, its token goes back as it came.
    "devtools_hints.ask": async (args: ModuleArgs): Promise<void> => {
      if (!is_whole(args.ask)) return;
      const ask = args.ask;
      const result = await begin({ surface: "devtools" }, (session, colors) => deps.call("devtools_hints.collect", { session, ask, colors }));
      await refuse(result);
    },
  };

  return {
    handlers,
    // Starts a session in the window. A second start ends the first.
    start: (window_id: number) => begin({ window_id }, (session, colors) => deps.call("chrome_hints.collect", { session, window_id, colors })),
    // Starts the session of a typed `hint` line, for the token the module minted for the line's tab (`page_hints.start_line`).
    start_line: (start: number, chosen: Parameters<typeof start_page_session>[1]) => start_page_session(start, chosen, ++starts),
  };
}

export type ChromeHints = ReturnType<typeof create_chrome_hints>;
