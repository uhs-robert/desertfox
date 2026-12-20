# vim_block

The `vim_block` bundle (`vim_block.js`): block visual mode (Ctrl-V) of vim mode in a textarea, an input or a contenteditable box. Behavior is in `docs/design/keys.md`, section "Vim mode".

- `main.ts`: sets `window.desertfox_block` (the block operations and the drawing, through `draw_block` of `src/shared/vim_edit/block_draw.ts`) for the `vim` bundle and answers `vim_block.ready`, the call that loads this bundle.
- `overlay.ts`: draws the block rows that the native selection cannot show, as tinted rectangles. A textarea uses a mirror of its text, a contenteditable box uses DOM ranges.

Rules across files:

- Import nothing from the `vim` bundle: `vim/main.ts` reads this bundle through the window property, and the shapes on both sides match by their types.
- The block rules themselves are pure and live in `src/shared/vim_edit/block.ts`, so the engine folder stays free of the DOM.
