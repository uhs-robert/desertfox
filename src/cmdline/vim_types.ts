// The hand-off between the command line page and its lazy vim chunk (`vim_chunk.ts`). The chunk is a separate script, so it passes its factory through a global of this name.

import type { CompiledKeymap } from "../shared/prefix_tree.ts";
import type { TokenMatcher } from "./key_input.ts";
import type { Session } from "./session.ts";

export const VIM_CHUNK = { file: "cmdline_vim.js", global: "desertfox_cmdline_vim" };

// The label while the line types and Escape enters vim mode. The page draws it at the open, before the chunk is in, so the text does not move when the chunk lands.
export const VIM_TYPING_LABEL = "VIM [I]";

export type LineStep = { id: string; args?: Record<string, unknown> };

export type LineVimDeps = {
  input_: HTMLInputElement;
  session_: Session;
  // The page's own matcher, so the chunk holds no second copy.
  matcher_: TokenMatcher;
  keymap_: CompiledKeymap;
  render_: () => void;
  // Runs the keys that waited for a register.
  replay_: () => void;
};

export type LineVim = {
  // Enters VIM [N] from typing, or goes back to it from an insert or from list mode.
  start_: () => void;
  // True for a key that vim mode took, undefined for a key of the line. `run` carries out steps of the line.
  press_: (token: string, run: (steps: LineStep[]) => void) => true | undefined;
  // Whether the next key must wait: always while a register is read, and behind a held key while the keys are commands and not text.
  waits_: (behind_held: boolean) => boolean;
  // Types a replayed key with the editing command, so `u` still works. False for a key it does not type.
  type_key_: (token: string) => boolean;
  // Where the list ranks the text: after the character under the cursor in VIM [N], so entering the mode changes no row.
  caret_: () => number | undefined;
  // The end of each draw, list mode included: goes on as an insert when list mode ended without `start_`, puts the cursor back on a character after the line moved it, and answers the label of the mode. `replaced` says that the line wrote the text itself (history, completion), which empties the field's undo.
  drawn_: (replaced: boolean) => string;
};

export type VimChunkApi = { create_line_vim: (deps: LineVimDeps) => LineVim };
