// The registers: named places that hold text or a recorded list of invocations. The background owns them and every tab reaches them by message, so no page keeps a copy that could
// go stale. A normal window keeps its registers in `storage.local`, except the unnamed one: that keeps only in `storage.session`, under a key of its own, so the last yank is gone after a restart. A private window keeps its own in `storage.session`, apart from the normal ones, and loses them with its last window.
// Text from a page of another add-on reaches no register on disk. A normal window keeps it in `storage.session`, where it hides the register's value on disk until Firefox closes. It never fills the unnamed register that a web page reads.
// Each add-on has an unnamed register of its own instead, in one `storage.session` map per kind of window, that only its own pages, panels and popups read. A yank anywhere else empties the map in the same write as it sets the shared register,
// so the newest yank always wins in an add-on: its own text, or else the shared one.

import { RuntimeRefusal } from "../shared/command.ts";
import type { CommandContext } from "../shared/command.ts";
import type { BoundInvocation } from "../shared/invocation.ts";
import type { Outcome, RegisterItem, RegisterRead, RegisterRequest, RegisterWrite, RegisterYank } from "../shared/messages/content.ts";
import { BLACK_HOLE_REGISTER, CLIPBOARD_REGISTER, clipboard_register, register_kind, register_text, SEARCH_DIRECTION_REGISTER, SEARCH_QUERY_REGISTER, storage_name, text_with_guessed_kind, UNNAMED_REFUSES_ADDON_TEXT, UNNAMED_REGISTER } from "../shared/register_names.ts";
import type { RegisterText } from "../shared/register_names.ts";
import { create_write_queue } from "./store_turns.ts";
import { appended } from "../shared/vim_edit/registers.ts";
import { ADDON_UNNAMED_REGISTERS_PRIVATE_STORAGE_KEY, ADDON_UNNAMED_REGISTERS_STORAGE_KEY, CLIPBOARD_REGISTER_STORAGE_KEY, REGISTER_MEMORY_STORAGE_PREFIX, REGISTER_PRIVATE_STORAGE_PREFIX, REGISTER_STORAGE_PREFIX, UNNAMED_REGISTER_STORAGE_KEY } from "../shared/config/storage_keys.ts";
import { refused_as, warn_and_go } from "../shared/swallow.ts";
import { text_origin_of } from "./text_origin.ts";
import type { TextOrigin } from "./text_origin.ts";

export type RegisterValue = RegisterText | BoundInvocation[];

function within_limit<Value>(job: Promise<Value>, limit_ms = CLIPBOARD_LIMIT_MS): Promise<Value> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => void (timer = setTimeout(() => reject(new RuntimeRefusal("The clipboard did not answer")), limit_ms)));
  return Promise.race([job, late]).finally(() => clearTimeout(timer));
}

export type StoredMacro = { steps: BoundInvocation[]; from_addon: boolean };

export type RegisterArea = Pick<typeof browser.storage.local, "get" | "set" | "remove">;

export type RegisterStoreDeps = {
  local: () => RegisterArea;
  session: () => RegisterArea;
  clipboard: { read: () => Promise<string>; write: (text: string) => Promise<void> };
  // How long a clipboard read or write may take. A program that owns the clipboard and never answers must not hold the registers, so the call fails after it.
  clipboard_limit_ms?: number;
};

const CLIPBOARD_LIMIT_MS = 900;

// A value from before block registers has no `block`. A `block` that is no width leaves the value to the readers, which skip it.
const is_block_width = (block: unknown): boolean => Number.isSafeInteger(block) && (block as number) > 0;
const is_register_text = (value: unknown): value is RegisterText =>
  typeof (value as Partial<RegisterText> | null)?.text === "string" &&
  typeof (value as Partial<RegisterText>).linewise === "boolean" &&
  ((value as Partial<RegisterText>).block === undefined || is_block_width((value as Partial<RegisterText>).block));
const is_register_value = (value: unknown): value is RegisterValue =>
  Array.isArray(value) ? value.every((step) => typeof (step as { id?: unknown } | null)?.id === "string") : is_register_text(value);

// Listed in this order, as vim lists them: the unnamed one, the named ones, then the search.
const LISTED_ORDER = [UNNAMED_REGISTER, ..."abcdefghijklmnopqrstuvwxyz", SEARCH_QUERY_REGISTER, SEARCH_DIRECTION_REGISTER];

// Every key a register value can sit under, by area. The unnamed register of a normal window has a key of its own, and only a private window keeps one under a prefix.
const OVERLAID_NAMES = LISTED_ORDER.filter((name) => name !== UNNAMED_REGISTER);
const LOCAL_REGISTER_KEYS = OVERLAID_NAMES.map((name) => REGISTER_STORAGE_PREFIX + name);
const SESSION_REGISTER_HOMES = [[UNNAMED_REGISTER_STORAGE_KEY], OVERLAID_NAMES.map((name) => REGISTER_MEMORY_STORAGE_PREFIX + name), LISTED_ORDER.map((name) => REGISTER_PRIVATE_STORAGE_PREFIX + name)];

// The add-ons that keep an unnamed register at once. The oldest yank makes room.
const MAX_ADDON_UNNAMED_REGISTERS = 32;
const addon_map_key = (is_private: boolean): string => (is_private ? ADDON_UNNAMED_REGISTERS_PRIVATE_STORAGE_KEY : ADDON_UNNAMED_REGISTERS_STORAGE_KEY);
// A map that is no plain object reads as empty, and an entry of a wrong shape is skipped by its reader.
const addon_map_of = (value: unknown): Record<string, unknown> => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

const PREVIEW_CHARS = 40;

// One line for a list row. A macro shows its step count, never its steps.
export function describe_value(value: RegisterValue): string {
  if (Array.isArray(value)) return `${value.length} ${value.length === 1 ? "step" : "steps"}`;
  const line = value.text.replace(/\s+/g, " ").trim();
  return line.length > PREVIEW_CHARS ? `${line.slice(0, PREVIEW_CHARS - 1)}…` : line;
}

export function create_register_store(deps: RegisterStoreDeps) {
  const clipboard = {
    read: () => within_limit(deps.clipboard.read(), deps.clipboard_limit_ms),
    write: (text: string) => within_limit(deps.clipboard.write(text), deps.clipboard_limit_ms),
  };

  const refuse_unknown = (name: string): never => {
    throw new RuntimeRefusal(`No register named ${name}`);
  };

  // The values of these registers under one prefix of one area, by name. A name with no value has no entry.
  async function values_in(area: RegisterArea, prefix: string, names: readonly string[]): Promise<Map<string, RegisterValue>> {
    const stored = await area.get(names.map((name) => prefix + storage_name(name)));
    return new Map(names.flatMap((name) => {
      const value: unknown = stored[prefix + storage_name(name)];
      return is_register_value(value) ? [[name, value] as const] : [];
    }));
  }
  const values_in_memory = (names: readonly string[]) => values_in(deps.session(), REGISTER_MEMORY_STORAGE_PREFIX, names);

  // The unnamed register of a normal window: one key in `storage.session`, with no disk layer to hide and no add-on text.
  async function unnamed_value(): Promise<RegisterText | undefined> {
    const value: unknown = (await deps.session().get(UNNAMED_REGISTER_STORAGE_KEY))[UNNAMED_REGISTER_STORAGE_KEY];
    return is_register_text(value) ? value : undefined;
  }

  // The unnamed register as `addon` reads it: its own text when it yanked after the last yank anywhere else, else the shared register. One `get`, so a yank in between never shows half.
  async function unnamed_for_addon(addon: string, is_private: boolean): Promise<RegisterText | undefined> {
    const shared_key = is_private ? REGISTER_PRIVATE_STORAGE_PREFIX + storage_name(UNNAMED_REGISTER) : UNNAMED_REGISTER_STORAGE_KEY;
    const stored = await deps.session().get([shared_key, addon_map_key(is_private)]);
    const own = Object.hasOwn(addon_map_of(stored[addon_map_key(is_private)]), addon) ? addon_map_of(stored[addon_map_key(is_private)])[addon] : undefined;
    if (is_register_text(own)) return own;
    return is_register_text(stored[shared_key]) ? stored[shared_key] : undefined;
  }

  // `hides_disk`: the value is in memory because it came from another add-on's page.
  async function stored_values(names: readonly string[], is_private: boolean): Promise<Map<string, { value: RegisterValue; hides_disk: boolean }>> {
    if (is_private) return new Map([...(await values_in(deps.session(), REGISTER_PRIVATE_STORAGE_PREFIX, names))].map(([name, value]) => [name, { value, hides_disk: false }]));
    // Memory first, not at once: a write from a web page sets the disk and then drops the value in memory, so the reverse order could miss both.
    const overlaid = names.filter((name) => name !== UNNAMED_REGISTER);
    const in_memory = await values_in_memory(overlaid);
    const on_disk = await values_in(deps.local(), REGISTER_STORAGE_PREFIX, overlaid);
    const unnamed = names.includes(UNNAMED_REGISTER) ? await unnamed_value() : undefined;
    return new Map(names.flatMap((name) => {
      if (name === UNNAMED_REGISTER) return unnamed === undefined ? [] : [[name, { value: unnamed, hides_disk: false }] as const];
      const value = in_memory.get(name) ?? on_disk.get(name);
      return value === undefined ? [] : [[name, { value, hides_disk: in_memory.has(name) }] as const];
    }));
  }

  async function last_clipboard_write(): Promise<RegisterText | undefined> {
    const value: unknown = (await deps.session().get(CLIPBOARD_REGISTER_STORAGE_KEY))[CLIPBOARD_REGISTER_STORAGE_KEY];
    if (!is_register_text(value)) return undefined;
    const { is_private: _, ...register } = value as RegisterText & { is_private?: true };
    return register;
  }

  // A record is kept only for a vim write to the clipboard. A private window's record goes with its last window, as its registers do.
  // The clipboard now holds the text of a sender that wrote it itself, so the record of an older write must not stand for it. It is dropped, not replaced, so a copy keeps no text here.
  const forget_clipboard_write = () => deps.session().remove(CLIPBOARD_REGISTER_STORAGE_KEY);
  const remember_clipboard_write = (value: RegisterText, is_private: boolean) => deps.session().set({ [CLIPBOARD_REGISTER_STORAGE_KEY]: { ...value, ...(is_private && { is_private: true }) } });

  const read_stored = async (name: string, is_private: boolean) => (await stored_values([name], is_private)).get(name)?.value;

  const in_turn = create_write_queue();

  // Versions before the register kind stored text alone, with a line break after a register of whole lines. Rewrites each such value in its own area, and leaves a value of any
  // other shape to the readers, which skip it. Safe to repeat: a second run finds no plain text.
  async function store_kind_with_old_text(area: RegisterArea, keys: readonly string[]): Promise<void> {
    const stored = await area.get([...keys]);
    const rewritten = Object.entries(stored).flatMap(([key, value]) => (typeof value === "string" ? [[key, text_with_guessed_kind(value)] as const] : []));
    if (rewritten.length > 0) await area.set(Object.fromEntries(rewritten));
  }
  let migration: Promise<void> | undefined;
  // Once per background start, in the write queue, and every store call waits for it, so no read sees old text and no write is rewritten after it lands. Each home runs on its
  // own, so a refused one leaves the others migrated. A refusal refuses every call that waited on that run, because an append would read the old text as empty and replace it.
  // It also drops the run, so the next call tries again.
  const kind_migrated = (): Promise<void> =>
    (migration ??= in_turn(async () => {
      const homes: [RegisterArea, readonly string[]][] = [[deps.local(), LOCAL_REGISTER_KEYS], ...SESSION_REGISTER_HOMES.map((keys) => [deps.session(), keys] as [RegisterArea, readonly string[]])];
      const refused = (await Promise.allSettled(homes.map(([area, keys]) => store_kind_with_old_text(area, keys)))).find((result) => result.status === "rejected");
      if (refused) {
        migration = undefined;
        throw new RuntimeRefusal(`The registers could not take their new shape, so they wait. Try again. (${refused.reason instanceof Error ? refused.reason.message : String(refused.reason)})`);
      }
    }));
  const after_migration = <Args extends unknown[], Result>(job: (...args: Args) => Promise<Result>) => async (...args: Args): Promise<Result> => {
    await kind_migrated();
    return job(...args);
  };

  // `addon`: the add-on whose own page asks, which reads the unnamed register as its own.
  async function read(name: string, is_private: boolean, addon?: string): Promise<RegisterValue | undefined> {
    const kind = register_kind(name);
    if (kind === undefined) return refuse_unknown(name);
    if (kind === "black_hole") return undefined;
    // In the write queue, so a read sees the text of a write that is still on its way together with its kind.
    if (kind === "clipboard") return in_turn(async () => clipboard_register(await clipboard.read(), await last_clipboard_write()));
    if (kind === "unnamed" && addon !== undefined) return unnamed_for_addon(addon, is_private);
    return read_stored(name, is_private);
  }

  // What a play reads. `from_addon` goes with each step it runs, so a recorder keeps the step off the disk too.
  async function read_macro(name: string, is_private: boolean): Promise<StoredMacro | undefined> {
    const held = (await stored_values([name], is_private)).get(name);
    return held && Array.isArray(held.value) ? { steps: held.value, from_addon: held.hides_disk } : undefined;
  }

  // The named register first, so a refused one leaves the unnamed register as it was.
  // `writes_clipboard` is false for a sender that wrote the clipboard itself, as every copy command does, whatever register it names. A clipboard that refuses still leaves the text in the unnamed register, and the refusal comes after.
  async function yank_now(name: string, text: RegisterText, origin: TextOrigin, writes_clipboard: boolean): Promise<void> {
    if (name === BLACK_HOLE_REGISTER) return;
    if (!writes_clipboard) await forget_clipboard_write();
    let clipboard_refusal: unknown;
    if (register_kind(name) === "clipboard") {
      try {
        if (writes_clipboard) await write_now(name, text, origin);
      } catch (error) {
        clipboard_refusal = error;
      }
    } else if (name !== "" && name !== UNNAMED_REGISTER) await write_now(name, text, origin);
    if (!origin.from_addon) await write_now(UNNAMED_REGISTER, text, origin);
    else if (origin.addon !== undefined) await write_addon_unnamed(origin.addon, text, origin.is_private);
    if (clipboard_refusal !== undefined) throw clipboard_refusal;
  }

  // The add-on's own text goes in its entry. The newest yank is the last key, and the oldest one leaves at the cap.
  async function write_addon_unnamed(addon: string, text: RegisterValue, is_private: boolean): Promise<void> {
    if (Array.isArray(text)) throw new RuntimeRefusal(UNNAMED_REFUSES_ADDON_TEXT);
    const key = addon_map_key(is_private);
    const map = addon_map_of((await deps.session().get(key))[key]);
    const { [addon]: _, ...others } = map;
    const kept = Object.entries(others).slice(-(MAX_ADDON_UNNAMED_REGISTERS - 1));
    await deps.session().set({ [key]: Object.fromEntries([...kept, [addon, text]]) });
  }

  async function write_now(name: string, value: RegisterValue, { is_private, from_addon }: TextOrigin): Promise<void> {
    const kind = register_kind(name);
    if (kind === undefined) return refuse_unknown(name);
    if (kind === "black_hole") return;
    if (kind === "clipboard") {
      if (Array.isArray(value)) throw new RuntimeRefusal("The clipboard register holds text only");
      await clipboard.write(register_text(value));
      return remember_clipboard_write(value, is_private);
    }
    // Only a yank fills an add-on's own register. A plain write is the external editor's refused text, which goes to the clipboard.
    if (from_addon && kind === "unnamed") throw new RuntimeRefusal(UNNAMED_REFUSES_ADDON_TEXT);
    let kept = value;
    if (kind === "append") {
      const before = await read_stored(name, is_private);
      if (before !== undefined && Array.isArray(before) !== Array.isArray(value)) throw new RuntimeRefusal(`Register ${storage_name(name)} holds ${Array.isArray(before) ? "a macro" : "text"}, so ${Array.isArray(value) ? "steps" : "text"} cannot join it`);
      if (Array.isArray(before)) kept = [...before, ...(value as BoundInvocation[])];
      else kept = appended(before, value as RegisterText);
    }
    const register = storage_name(name);
    // The shared unnamed register and the empty map of the add-ons go in one `set`, so no read sees the new text beside an add-on's older one.
    if (is_private) return deps.session().set({ [REGISTER_PRIVATE_STORAGE_PREFIX + register]: kept, ...(kind === "unnamed" && { [ADDON_UNNAMED_REGISTERS_PRIVATE_STORAGE_KEY]: {} }) });
    if (kind === "unnamed") return deps.session().set({ [UNNAMED_REGISTER_STORAGE_KEY]: kept, [ADDON_UNNAMED_REGISTERS_STORAGE_KEY]: {} });
    const held_in_memory = (await values_in_memory([name])).has(name);
    // What an append joins stays where it was, so a web page's text that joins another add-on's goes to memory with it.
    if (from_addon || (kind === "append" && held_in_memory)) return deps.session().set({ [REGISTER_MEMORY_STORAGE_PREFIX + register]: kept });
    await deps.local().set({ [REGISTER_STORAGE_PREFIX + register]: kept });
    if (held_in_memory) await deps.session().remove(REGISTER_MEMORY_STORAGE_PREFIX + register);
  }

  // Every name listed and offered for completion, with a short preview. `+` shows the clipboard and `_` never has a value, so it is left out.
  async function items(is_private: boolean): Promise<RegisterItem[]> {
    const rows: RegisterItem[] = [...(await stored_values(LISTED_ORDER, is_private))].map(([name, { value }]) => ({ name, description: describe_value(value) }));
    const text = await refused_as(clipboard.read(), "");
    return text === "" ? rows : [...rows, { name: CLIPBOARD_REGISTER, description: describe_value(clipboard_register(text, undefined)) }];
  }

  // The letters that hold a macro, for which-key under the macro keys. A text register is not listed.
  async function macro_items(is_private: boolean): Promise<RegisterItem[]> {
    const stored = await stored_values([..."abcdefghijklmnopqrstuvwxyz"], is_private);
    return [...stored].flatMap(([name, { value }]) => (Array.isArray(value) ? [{ name, description: describe_value(value) }] : []));
  }

  return {
    read: after_migration(read),
    // In the queue, so a play pressed right after the stop of a recording reads the macro that stop is still writing.
    read_macro: after_migration((name: string, is_private: boolean) => in_turn(() => read_macro(name, is_private))),
    macro_items: after_migration(macro_items),
    write: after_migration((name: string, value: RegisterValue, origin: TextOrigin) => in_turn(() => write_now(name, value, origin))),
    yank: after_migration((name: string, text: RegisterText, origin: TextOrigin, writes_clipboard?: boolean) => in_turn(() => yank_now(name, text, origin, writes_clipboard === true))),
    items: after_migration(items),
    // Called at each start, so a stored value takes the new shape even before anything reads it.
    kind_migrated,
    // Removes the unnamed register's old value on disk, kept by versions that wrote it there. Safe to repeat, and it never touches the value in memory.
    drop_unnamed_from_disk: () => deps.local().remove(REGISTER_STORAGE_PREFIX + storage_name(UNNAMED_REGISTER)),
    // Drops every private register unless a private window is open. The window check runs in the queue, so a write from a window that just opened is never deleted.
    clear_private_without_window: (has_private_window: () => Promise<boolean>) =>
      in_turn(async () => {
        if (await has_private_window()) return;
        const area = deps.session();
        const private_keys = Object.keys(await area.get(null)).filter((key) => key.startsWith(REGISTER_PRIVATE_STORAGE_PREFIX) || key === ADDON_UNNAMED_REGISTERS_PRIVATE_STORAGE_KEY);
        const record: unknown = (await area.get(CLIPBOARD_REGISTER_STORAGE_KEY))[CLIPBOARD_REGISTER_STORAGE_KEY];
        if ((record as { is_private?: unknown } | undefined)?.is_private === true) private_keys.push(CLIPBOARD_REGISTER_STORAGE_KEY);
        if (private_keys.length > 0) await area.remove(private_keys);
      }),
  };
}

export type RegisterStore = ReturnType<typeof create_register_store>;

// Calls the browser at use, so the command modules load in Node for the commands.json build.
export const browser_register_store = create_register_store({
  local: () => browser.storage.local,
  session: () => browser.storage.session,
  clipboard: { read: () => navigator.clipboard.readText(), write: (text) => navigator.clipboard.writeText(text) },
});

// Whether the window a command runs in is private, which picks the area its registers live in.
export const is_private_context = async (ctx: CommandContext): Promise<boolean> => ctx.window_id !== undefined && (await browser.windows.get(ctx.window_id)).incognito;

// A register message from a content script. The page's privacy and whether it is another add-on's are the sender's, never the message's. Only a tab sends these.
type RegisterSender = Parameters<typeof text_origin_of>[0];
// `panel_origin` is the origin of the command line panel over a locked page (`panel_text_origin`), which the caller passes only for a sender with no tab.
export function answer_register_request(store: RegisterStore, request: RegisterRead, sender: RegisterSender, own_base: string, panel_origin?: TextOrigin): Promise<RegisterValue | undefined>;
export function answer_register_request(store: RegisterStore, request: RegisterWrite | RegisterYank, sender: RegisterSender, own_base: string, panel_origin?: TextOrigin): Promise<Outcome | undefined>;
export async function answer_register_request(store: RegisterStore, request: RegisterRequest, sender: RegisterSender, own_base: string, panel_origin?: TextOrigin): Promise<RegisterValue | undefined | { ok: boolean; message?: string }> {
  const origin = text_origin_of(sender, own_base) ?? (sender.tab === undefined ? panel_origin : undefined);
  if (!origin || typeof request.name !== "string") return undefined;
  if (request.type === "register_read") return store.read(request.name, origin.is_private, origin.addon).catch(warn_and_go("register_store.read"));
  if (typeof request.text !== "string") return { ok: false, message: "A register write needs text" };
  const block = request.type === "register_yank" && request.linewise !== true && is_block_width(request.block) ? { block: request.block } : {};
  const text = { text: request.text, linewise: request.linewise === true, ...block };
  const writing = request.type === "register_yank" ? store.yank(request.name, text, origin, request.written !== true) : store.write(request.name, text, origin);
  return writing.then(
    () => ({ ok: true }),
    (error: unknown) => ({ ok: false, message: error instanceof Error ? error.message : String(error) }),
  );
}
