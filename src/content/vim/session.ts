// Vim mode in one frame: the engine's state, the box it works on and the path from a key to a landed edit. The engine in `src/shared/vim_edit/` knows no DOM, and the direct adapter knows no keys. This file joins them.

import { vim_key, initial_state } from "../../shared/vim_edit/index.ts";
import type { VimResult, VimState, Register, RegisterWrite } from "../../shared/vim_edit/index.ts";
import { is_chord } from "../../shared/keys/token.ts";
import type { Outcome } from "../../shared/messages/content.ts";
import { land_edit, place_caret, read_box, real_exec, walk_history } from "./direct_adapter.ts";
import type { Exec, Landing, TextBox } from "./direct_adapter.ts";

export type SessionDeps = {
  // The focused element, looked at again for every key because the page can move the focus or remove the box between two keys.
  focused: () => Element | null;
  // The box the mode can work on: a textarea or an input of a type with a caret API, still in the page.
  as_box: (element: Element | null) => (Element & TextBox) | undefined;
  is_secret: (box: Element) => boolean;
  show_toast: (message: string) => void;
  set_mode: (mode: "insert" | "normal") => void;
  // Keys typed while a register is read wait for the answer, so they cannot overtake the command.
  hold_keys: (until: Promise<unknown>) => void;
  read_register: (name: string) => Promise<Register | undefined>;
  write_registers: (wrote: readonly RegisterWrite[]) => void;
  exec?: Exec;
};

const DONE: Outcome = { ok: true };
// Not an error: the command found nothing to act on, so the keys after it may go on.
const NO_BOX: Outcome = { ok: true, cancelled: true };
// The names the engine takes after `"` and the store knows: a letter, the unnamed register and the black hole.
const ENGINE_REGISTER = /^[a-zA-Z"_]$/;
// Focus moves and function keys are no part of a half-typed command. They go on to the page.
const PAGE_KEYS = /^<(?:S-)?(?:Tab|F\d+)>$/;
// The chords that are keys of the engine, not of the page.
const ENGINE_CHORDS = /^<C-[r[]>$/;

export function create_session(deps: SessionDeps) {
  const exec = deps.exec ?? real_exec;
  let state: VimState = initial_state();
  let box: (Element & TextBox) | undefined;
  // Counts every start and exit, so an answer from the store that comes late finds the session it was asked for gone.
  let epoch = 0;

  // A new command starts clean. The registers, the last find and the last change stay for the next one.
  const fresh = (): VimState => ({ ...initial_state(), registers: state.registers, last_find: state.last_find, last_change: state.last_change });

  const leave = (mode: "insert" | "normal"): void => {
    state = fresh();
    deps.set_mode(mode);
  };

  // The box of this key. A key that finds none ends the mode. Another box than the last key's starts over, so a half-typed command of one box never acts on the next.
  function current_box(): (Element & TextBox) | undefined {
    const found = deps.as_box(deps.focused());
    if (!found) {
      leave("normal");
      return undefined;
    }
    if (found !== box) {
      box = found;
      state = fresh();
    }
    return found;
  }

  function refuse(landing: Extract<Landing, { ok: false }>): Outcome {
    // A page that cancels or rewrites the edit owns the box, and nothing is tried again. The session stays in vim mode with no half-typed command, so the keys that follow do not type into that page, and the toast says what happened.
    if (landing.why === "refused") state = fresh();
    return { ok: false, message: landing.message };
  }

  function walk(target: Element & TextBox, result: VimResult): Outcome {
    const { kind, count } = result.request!;
    return walk_history(target, kind, count, exec) > 0 ? DONE : { ok: false, message: `Nothing to ${kind}` };
  }

  function apply(target: Element & TextBox, result: VimResult, caret_before: number): Outcome {
    if (result.status !== "") return DONE;
    if (result.edit) {
      const landing = land_edit(target, result.edit, exec);
      if (!landing.ok) return refuse(landing);
    }
    deps.write_registers(result.wrote);
    try {
      // A single-line box drops the line breaks of an edit, so the caret the engine computed moves left by the breaks before it.
      const caret = result.edit && target.localName === "input" ? result.caret - (result.edit.insert.slice(0, Math.max(0, result.caret - result.edit.start)).match(/[\r\n]/g)?.length ?? 0) : result.caret;
      if (result.edit || result.caret !== caret_before || target.selectionEnd !== target.selectionStart) place_caret(target, caret, result.insert ? "insert" : "normal");
    } catch {
      // The page changed the type of the box to one with no caret API.
      leave("insert");
      return { ok: false, message: "The field has no cursor to place" };
    }
    // The page can blur the box while the edit runs, and insert mode with no field would end only on Escape.
    if (result.insert && deps.focused() === target) deps.set_mode("insert");
    return DONE;
  }

  function feed(token: string): Outcome {
    const target = current_box();
    if (!target) return NO_BOX;
    const view = read_box(target, deps.is_secret(target));
    const result = vim_key(state, token, view);
    state = result.state;
    return result.request ? walk(target, result) : apply(target, result, view.caret);
  }

  function feed_all(tokens: readonly string[]): Outcome {
    for (const token of tokens) {
      const outcome = feed(token);
      if (!outcome.ok || outcome.cancelled) return outcome;
    }
    return DONE;
  }

  // The engine reads a register it has been given. The store holds the truth, so the register a command reads comes from there first.
  const set_register = (name: string, register: Register | undefined): void => {
    const registers: Record<string, Register> = { ...state.registers };
    if (register) registers[name] = register;
    else delete registers[name];
    state = { ...state, registers };
  };

  return {
    // The mode began or the box changed. The engine starts clean. `back` is the return from an insert: the caret steps left of where the insert ended, but not past the start of its row.
    start: (back?: boolean): void => {
      epoch++;
      box = deps.as_box(deps.focused());
      state = fresh();
      const at = box?.selectionStart ?? 0;
      if (back && box && at > 0 && box.value[at - 1] !== "\n") place_caret(box, at - (/[\udc00-\udfff]/.test(box.value[at - 1]!) && /[\ud800-\udbff]/.test(box.value[at - 2] ?? "") ? 2 : 1));
    },
    // Every way out of the mode ends here, so no half-typed command outlives it.
    exit: (): void => {
      epoch++;
      state = fresh();
      box = undefined;
    },
    // One command of the keymap: a register, a count and the keys of the command, in the order the engine reads them.
    // A put, or any command with a named register, reads the store first and so answers a promise. The keys after it wait.
    run(keys: readonly string[], register: string | undefined, count: number | undefined): Outcome | Promise<Outcome> {
      if (register !== undefined && !ENGINE_REGISTER.test(register)) return { ok: false, message: `Register ${register} is not available in a text box` };
      const tokens = [...(register === undefined ? [] : ['"', register]), ...(count ? [...String(count)] : []), ...keys];
      const target = deps.as_box(deps.focused());
      const reads = register === undefined ? (/^[pP]$/.test(keys.at(-1)!) ? '"' : undefined) : register.toLowerCase();
      if (!target || reads === undefined || reads === "_" || deps.is_secret(target)) return feed_all(tokens);
      const asked = epoch;
      // An answer that finds the session ended, or another box focused, edits nothing.
      const answered = deps.read_register(reads).then((stored) => (asked !== epoch || deps.as_box(deps.focused()) !== target ? NO_BOX : (set_register(reads, stored), feed_all(tokens))));
      deps.hold_keys(answered);
      return answered;
    },
    // The sink of the mode: a key after an operator, a text object or a find goes to the engine. With nothing half-typed the keymap reads it.
    on_token: (token: string): "handled" | "pass" => {
      // A box that is gone ended the mode, and the key goes with it: the keymap would read it in the mode it left for.
      if (!current_box()) return "handled";
      if (state.parse.typed.length === 0 || PAGE_KEYS.test(token) || (is_chord(token) && !ENGINE_CHORDS.test(token))) return "pass";
      const outcome = feed_all([token]);
      if (!outcome.ok) deps.show_toast(outcome.message);
      return "handled";
    },
  };
}
