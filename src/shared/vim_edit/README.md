# shared/vim_edit

The editing engine of Vim keys in a text field, over a string.
It reads no DOM and calls no browser API. A field adapter reads the field, feeds each key to `vim_key` and lands the edit.
The contract of an adapter is in `docs/design/keys.md`, "Vim mode" (the engine contract).

DesertBird copies this folder with its vendor script, so keep the imports few and inside `src/shared`.
The motions and text objects come from `text_motion.ts` and `text_object.ts`. Never rewrite them here.
The one exception is `word_object.ts`: words under an operator and on a fresh selection follow vim's own walk.
Sentences and a grown selection still use `text_object.ts`.

Start in `index.ts`: `initial_state`, `vim_key(state, key, view)` and `repeat_last(state, view, count)`.

- `types.ts`: the state, the view the adapter reads, the result, the register and the edit.
- `grammar.ts`: the key parser. Counts, registers, `g` and find keys, operators, text objects, the single-key commands and `.`.
- `motion.ts`: where each motion takes the caret over logical lines, `w` and `cw` under an operator, `%`, `{` `}` and the word search `*` `#` `n` `N`.
- `operator.ts`: `d`, `c` and `y` over a span, the span a motion gives, and the whole-row rule of `d`.
- `edits.ts`: `r`, `~`, `J`, `o` and `O`, `case_of` with the keys that change case (`~`, `u`, `U`), and `net_edit`.
- `replace.ts`: Replace mode (`R`). Open it for its keys, its run state and the text that `.` types; the behavior is in `docs/design/keys.md`.
- `word_object.ts`: a port of vim's `current_word` over the whole text, for `aw`, `iw`, `aW` and `iW` under an operator and on a fresh selection.
- `pair_object.ts`: the quote and bracket objects (`i"`, `a(`, `iB`), the paragraph objects (`ip`, `ap`) and the text that makes `iW` see a big word.
- `separator_object.ts`: the separator objects (`i/`, `a.`, `i_` for `/ . - _ , &`) on the caret's row, picked as the targets.vim plugin does.
- `put.ts`: `p` and `P`.
- `visual.ts`: the visual selection span, the visual operators and the shape `.` replays.
- `block.ts`: block visual mode (Ctrl-V): the block rows and columns, `d c y r ~ u U I A O` over them and the insert copy. The `vim_block` bundle holds it, reached through `VimView.block`.
- `registers.ts`: the register file and its write rules.
- `lines.ts`: rows of the text, caret clamping and the text edit helper.
