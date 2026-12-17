// The `cmdline_vim.js` chunk: vim mode in the command line's own input. The shared key loop reads the keys, and this file joins it to the line: its list, its history, its note and its mode label.

import type { Register, RegisterWrite } from "../shared/vim_edit/index.ts";
import type { RegisterRead, RegisterYank } from "../shared/messages/content.ts";
import { best_effort, refused_as } from "../shared/swallow.ts";
import { VIM_LABELS } from "../shared/ui/mode_label.ts";
import { step_left } from "../shared/vim_session/direct_adapter.ts";
import { create_key_loop } from "../shared/vim_session/key_loop.ts";
import type { SessionDeps } from "../shared/vim_session/session.ts";
import { is_own_edit } from "../shared/vim_session/own_edit.ts";
import { VIM_CHUNK } from "./vim_types.ts";
import type { LineStep, LineVim, LineVimDeps, VimChunkApi } from "./vim_types.ts";

declare const browser: MessagingBrowser;

// A background that never answers must not hold the line's keys.
const REGISTER_LIMIT_MS = 1000;
// More steps than any list or history has rows, so a count such as `999999j` does not freeze the line.
const MAX_LINE_STEPS = 200;

// The last write on its way to the store. A read waits for it, so `yyp` in one go puts the new text.
let writing: Promise<unknown> = Promise.resolve();

async function read_register(name: string): Promise<Register | undefined> {
  await writing;
  const value = await refused_as(browser.runtime.sendMessage({ type: "register_read", name } satisfies RegisterRead), undefined);
  return value && !Array.isArray(value) && (value.text !== "" || value.linewise) ? value : undefined;
}

function write_registers(wrote: readonly RegisterWrite[]): void {
  const unnamed = wrote.find(({ name }) => name === '"');
  if (!unnamed) return;
  const name = wrote.find((write) => /^[a-z]$/.test(write.name))?.name ?? "";
  const { text, linewise } = unnamed.register;
  writing = best_effort(browser.runtime.sendMessage({ type: "register_yank", name, text, linewise } satisfies RegisterYank));
}

const within_limit = <Value>(answer: Promise<Value>): Promise<Value | undefined> => Promise.race([answer, new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), REGISTER_LIMIT_MS))]);

export function create_line_vim({ input_: input, label_: label, session_: line, matcher_: matcher, keymap_: keymap, render_: render, close_: close, replay_: replay }: LineVimDeps): LineVim {
  let state: "typing" | "normal" = "typing";
  let part: Parameters<SessionDeps["set_part"]>[0];
  // The note of the last refused key. The next key clears it, as a toast goes on its own in a page.
  let shown_note: string | undefined;
  let run_line: (steps: LineStep[]) => void = () => {};

  const note = (message: string) => {
    line.set_message((shown_note = message));
    render();
  };
  // A click beside the input takes the focus from it, and the editing commands act on the focused field alone. Not on every key: a focus call also moves the focus into this frame.
  const edit = (command: string, text?: string) => {
    if (document.activeElement !== input) input.focus();
    return document.execCommand(command, false, text);
  };
  const loop = create_key_loop<HTMLInputElement>({
    matcher,
    focused: () => input,
    as_box: () => input,
    is_secret: () => false,
    show_toast: note,
    // `normal` comes when the session gives up after an error. The line then types.
    set_mode: () => void (state = "typing"),
    set_part: (next) => void (part = next),
    read_register: (name) => within_limit(read_register(name)),
    write_registers,
    exec: edit,
    step_line: (direction, count) => run_line(Array.from({ length: Math.min(count, MAX_LINE_STEPS) }, () => ({ id: "cmdline.history", args: { direction } }))),
  });
  const { session } = loop;

  // List mode and its value prompt have the keys, and vim mode waits under them.
  const is_suspended = () => line.list_stage() === 2;
  const takes_keys = () => state === "normal" && !is_suspended();

  const caret = (): number | undefined => {
    if (!takes_keys()) return undefined;
    const at = input.selectionStart ?? 0;
    if (part === "vim_replace") return at;
    // A selection moves no completion. At the start of the line the caret may sit before the first character, where Escape leaves it.
    if (part !== undefined || (at === 0 && line.get_caret() === 0)) return line.get_caret();
    return at + String.fromCodePoint(input.value.codePointAt(at) ?? 0).length * Number(at < input.value.length);
  };
  // The list follows each edit and each move of the cursor.
  const follow = () => {
    line.set_caret(caret() ?? input.selectionStart ?? input.value.length);
    render();
  };

  // Each key that the line itself binds keeps its meaning there. A plain character is always vim's.
  const is_line_key = (token: string): boolean => {
    const node = [...token].length > 1 ? keymap.modes.cmdline?.children[token] : undefined;
    return node !== undefined && !(node.kind === "leaf" && /^(mode\.escape|vim\.enter)$/.test(node.steps[0]?.invocation.id ?? ""));
  };

  // An AltGr character or a dead key types with no token, so the text itself is stopped.
  input.addEventListener("beforeinput", (event) => {
    if (takes_keys() && event.isTrusted && !is_own_edit() && /^insert(Comp.+)?Text$/.test(event.inputType)) event.preventDefault();
  });
  input.addEventListener("input", session.count_input);
  input.addEventListener("keydown", session.caret_key);
  input.addEventListener("focusout", session.focus_left);
  window.addEventListener("mouseup", session.mouse_up);

  return {
    start_: () => {
      if (takes_keys()) return loop.cancel();
      state = "normal";
      session.start(true);
      follow();
    },
    to_insert_: () => void (state = "typing"),
    press_: (token, run) => {
      if (!takes_keys()) return undefined;
      if (shown_note !== undefined && line.get_message() === shown_note) line.set_message(undefined);
      shown_note = undefined;
      if (is_line_key(token)) {
        loop.cancel();
        return undefined;
      }
      run_line = run;
      const answer = loop.press(token);
      if (answer === "leave") close();
      else if (answer === "pass") return undefined;
      else {
        follow();
        void loop.reading()?.then(() => {
          follow();
          replay();
        });
      }
      return true;
    },
    waits_: (behind_held) => loop.reading() !== undefined || (behind_held && takes_keys()),
    type_key_: (token) => {
      if (is_suspended()) return false;
      const text = token === "<Space>" ? " " : token;
      const command = [...text].length === 1 ? "insertText" : token === "<Backspace>" ? "delete" : token === "<Delete>" ? "forwardDelete" : undefined;
      if (!command) return false;
      const before = input.value;
      edit(command, text);
      return input.value !== before;
    },
    caret_: caret,
    drawn_: (replaced) => {
      // The end of the session drops the undo groups, which no longer fit, and keeps the last change for `.`. The next key starts it again.
      if (replaced) session.exit();
      if (takes_keys() && part === undefined && !is_own_edit() && input.selectionStart === input.selectionEnd && input.selectionStart === line.get_caret()) step_left(input);
      label.textContent = is_suspended() ? (line.in_list_mode() ? "LIST" : "INSERT") : VIM_LABELS[state === "typing" ? "vim_insert" : (part ?? "vim")];
    },
  };
}

(globalThis as Record<string, unknown>)[VIM_CHUNK.global] = { create_line_vim } satisfies VimChunkApi;
