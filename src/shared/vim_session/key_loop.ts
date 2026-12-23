// The key flow of a host with no content script: one token goes to the session while a command is half typed, else to the `vim` section of the keymap, and a `vim.*` leaf becomes engine keys.

import type { MatchResult } from "../keys/index.ts";
import { is_chord } from "../keys/token.ts";
import type { Outcome } from "../messages/content.ts";
import { ANY_KEY } from "../prefix_tree.ts";
import type { LeafStep } from "../prefix_tree.ts";
import { EDIT_KEYS, find_keys, INSERT_KEYS, move_keys, OPERATOR_KEYS, search_keys, VISUAL_KEYS } from "./command_keys.ts";
import type { Args } from "./command_keys.ts";
import { create_session } from "./session.ts";
import type { SavedSession, SessionDeps } from "./session.ts";

// `pass` is a key that vim mode leaves to the host, and `leave` is Escape with nothing half typed.
export type KeyAnswer = "handled" | "pass" | "leave";

export type KeyLoopDeps<Field> = Omit<SessionDeps<Field>, "block" | "load_block_" | "hold_keys_" | "drop_held_" | "indent"> & {
  matcher: { feed: (mode: string, token: string) => MatchResult; reset: () => void };
  // Takes `j` and `k` and their counts, for a field whose lines are somewhere else, such as a list. Without it the engine gets them.
  step_line?: (direction: "next" | "prev", count: number) => void;
};

// The keys each command stands for. The `vim` bundle registers the same ids one by one.
export const COMMAND_KEYS: Record<string, (args: Args) => string[]> = {
  "vim.move": move_keys,
  "vim.find": find_keys,
  "vim.search": search_keys,
  "vim.enter_insert": (args) => [INSERT_KEYS[args.where as string]!],
  "vim.operator": (args) => [OPERATOR_KEYS[args.operator as string]!],
  "vim.edit": (args) => [EDIT_KEYS[args.edit as string]!],
  "vim.replace": (args) => ["r", args.char as string],
  "vim.replace_mode": () => ["R"],
  "vim.put": (args) => [args.where === "before" ? "P" : "p"],
  "vim.visual": (args) => [VISUAL_KEYS[args.kind as string]!],
  "vim.repeat": () => ["."],
  "vim.undo": () => ["u"],
  "vim.redo": () => ["<C-r>"],
};

// The plain keys that a field keeps in vim mode: focus moves, function keys and the keys that move the caret or the page.
const FIELD_KEYS = /^<(?:S-)?(?:Tab|F\d+|PageUp|PageDown|Home|End)>$/;

// `saved` resumes a stored loop: the session's state, the keys of a half-typed binding and the keys of an open hold, which the host has already fed to the matcher.
export function create_key_loop<Field>(deps: KeyLoopDeps<Field>, saved?: { typed_keys: string[]; held_keys: string[]; session: SavedSession }) {
  let reading: Promise<unknown> | undefined;
  let typed_keys = saved?.typed_keys ?? [];
  let held_keys = saved?.held_keys ?? [];
  const hold_keys = (until: Promise<unknown>): void => {
    const held = (reading = until.finally(() => {
      if (reading === held) reading = undefined;
    }));
  };
  const session = create_session<Field>({
    ...deps,
    // Block visual mode, `<`, `>` and the put of a block work on rows and need the `vim_block` code, which a one-line field has no use for.
    block: () => undefined,
    load_block_: () => Promise.resolve({ ok: false, message: "Not available in a one-line field" }),
    indent: () => ({ width: 2, expand: true }),
    hold_keys_: hold_keys,
    drop_held_: () => {},
  }, saved?.session);

  const report = (outcome: Outcome): void => {
    if (!outcome.ok) deps.show_toast_(outcome.message);
  };

  // A command that reads a register answers its promise, which settles once the command has landed.
  function run_step({ invocation: { id, args = {} } }: LeafStep, count: number | undefined): KeyAnswer | Promise<unknown> {
    if (id === "mode.escape") return "leave";
    const keys = COMMAND_KEYS[id];
    if (!keys) return "pass";
    if (id === "vim.move" && args.unit === "line" && deps.step_line) deps.step_line(args.direction === "back" ? "prev" : "next", count ?? 1);
    else {
      const outcome = session.run(keys(args), (args.register as string | undefined) || undefined, count ?? (args.count as number | undefined));
      if (outcome instanceof Promise) return outcome.then(report);
      report(outcome);
    }
    return "handled";
  }

  return {
    session,
    // The keys of a binding typed so far, for a host that shows them or stores them.
    typed_keys: (): readonly string[] => typed_keys,
    // The keys before the Space of a hold that is open, for a host that stores the loop.
    held_keys: (): readonly string[] => held_keys,
    // Set while a command waits for a register. The host must feed no key before it settles, or the key would overtake the command.
    reading: (): Promise<unknown> | undefined => reading,
    press(token: string): KeyAnswer {
      if (session.on_token(token) === "handled") return "handled";
      const was_half_typed = typed_keys.length > 0;
      const result = deps.matcher.feed("vim", token);
      // No macro records or plays in these hosts, so a macro key does nothing. Left pending, it would take the next key as its register.
      const argument = result.kind_ === "pending" && result.node.children[ANY_KEY];
      if (argument && argument.kind === "leaf" && argument.steps[0]!.invocation.id.startsWith("macro.")) {
        deps.matcher.reset();
        typed_keys = held_keys = [];
        return "handled";
      }
      typed_keys = result.kind_ === "pending" ? result.keys : [];
      held_keys = (result.kind_ !== "no_match" && result.held_) || [];
      if (typed_keys.length) return "handled";
      let answer: KeyAnswer = "pass";
      if (result.kind_ === "match")
        for (const step of result.leaf.steps) {
          const run = () => run_step(step, result.count);
          // A step after one that reads a register runs once that one has landed, and the keys after the binding wait for it too.
          const ran = reading ? hold_keys(reading.then(run)) : run();
          // Only a step that ran at once answers for the key. One that waits, or reads, takes it.
          if ((answer = typeof ran === "string" ? ran : "handled") !== "handled") break;
        }
      // Escape after a count, a register name or a first key such as `g` only drops what was typed.
      if (answer === "leave" && was_half_typed) return "handled";
      return answer === "pass" && !is_chord(token) && !FIELD_KEYS.test(token) ? "handled" : answer;
    },
    // Ends a half-typed command or a visual selection, for a key that goes to the host.
    cancel(): void {
      typed_keys = held_keys = [];
      deps.matcher.reset();
      session.on_token("<Escape>");
    },
  };
}

export type KeyLoop = ReturnType<typeof create_key_loop>;
