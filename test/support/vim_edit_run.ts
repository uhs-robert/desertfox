import { clamp_caret } from "../../src/shared/vim_edit/index.ts";
import { vim_key, initial_state } from "../../src/shared/vim_edit/index.ts";
import { BLOCK_OPS } from "../../src/shared/vim_edit/block.ts";
import type { BlockOps, Indent, VimResult, VimState } from "../../src/shared/vim_edit/index.ts";

// A field under test. `start` marks the caret with `|` before the character it rests on. Keys are single characters or `<Name>` tokens.
export type Field = { text: string; caret: number; anchor: number; state: VimState; results: VimResult[]; inserting: boolean; leave: boolean; view?: { block: BlockOps; indent: Indent } };

export function tokens(keys: string): string[] {
  return keys.match(/<(?:C-.|[A-Z][A-Za-z0-9]*)>|./gsu) ?? [];
}

export function field(start: string, secret = false): Field & { secret: boolean } {
  const at = start.indexOf("|");
  const text = start.replace("|", "");
  return { text, caret: clamp_caret(text, at < 0 ? 0 : at), anchor: at < 0 ? 0 : at, state: initial_state(), results: [], inserting: false, leave: false, secret };
}

function land(f: Field, result: VimResult): void {
  if (result.edit) {
    // Every edit is one replacement of a valid range.
    if (result.edit.start < 0 || result.edit.end < result.edit.start || result.edit.end > f.text.length) throw new Error(`bad edit ${JSON.stringify(result.edit)}`);
    f.text = f.text.slice(0, result.edit.start) + result.edit.insert + f.text.slice(result.edit.end);
  }
  f.state = result.state;
  f.caret = result.caret;
  f.anchor = result.anchor;
  f.inserting = result.insert !== undefined;
  if (result.leave) f.leave = true;
  f.results.push(result);
  if (f.caret < 0 || f.caret > f.text.length) throw new Error(`caret ${f.caret} outside text of ${f.text.length}`);
}

// Feed keys. After a command that enters insert mode, plain characters are typed as text until `<Escape>`, which moves the caret one left as insert mode does.
export function press<T extends Field & { secret?: boolean }>(f: T, keys: string): T {
  for (const key of tokens(keys)) {
    if (f.inserting) {
      if (key === "<Escape>") {
        f.inserting = false;
        const row_start = f.text.lastIndexOf("\n", f.caret - 1) + 1;
        const pair = f.text.charCodeAt(f.caret - 1) >= 0xdc00 && f.text.charCodeAt(f.caret - 1) <= 0xdfff && f.text.charCodeAt(f.caret - 2) >= 0xd800 && f.text.charCodeAt(f.caret - 2) <= 0xdbff;
        f.caret = f.caret > row_start ? f.caret - (pair ? 2 : 1) : f.caret;
        f.anchor = f.caret;
      } else {
        const typed = key === "<Enter>" ? "\n" : key;
        f.text = f.text.slice(0, f.caret) + typed + f.text.slice(f.caret);
        f.caret += typed.length;
      }
      continue;
    }
    const view = { text: f.text, caret: f.caret, anchor: f.anchor, secret: f.secret === true, ...f.view };
    land(f, vim_key(f.state, key, view));
  }
  return f;
}

// The block operations and indent unit that `<` and `>` need in `v` and `V`, as the session passes them.
export const SHIFT_VIEW: { block: BlockOps; indent: Indent } = { block: { ...BLOCK_OPS, draw_: () => {}, clear_: () => {} }, indent: { width: 4, expand: true } };

// The text with `|` before the caret's character.
export const shown = (f: Field): string => f.text.slice(0, f.caret) + "|" + f.text.slice(f.caret);

// Run keys from a start and return what is shown.
export const run = (start: string, keys: string): string => shown(press(field(start), keys));
