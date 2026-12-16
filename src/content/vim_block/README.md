# vim_block

The `vim_block` bundle (`vim_block.js`): block visual mode (Ctrl-V) of vim mode in a textarea or an input. Behavior is in `docs/design/keys.md`, section "Vim mode".

- `main.ts`: sets `window.desertfox_block` for the `vim` bundle (the block operations of `src/shared/vim_edit/block.ts` plus the drawing) and answers `vim_block.ready`, the call that loads this bundle.
- `overlay.ts`: draws the rows of the block that the native selection cannot show, as tinted rectangles over a textarea, measured with a hidden mirror of its text.

Rules across files:

- Import nothing from the `vim` bundle: `vim/main.ts` reads this bundle through the window property, and the shapes on both sides match by their types.
- The block rules themselves are pure and live in `src/shared/vim_edit/block.ts`, so the engine folder stays free of the DOM.
