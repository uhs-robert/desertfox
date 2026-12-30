# vim_rich

The `vim_rich` bundle (`vim_rich.js`): vim mode in a contenteditable box, such as a chat page's message field. Behavior is in `docs/design/keys.md`, section "Vim mode".
The measured Firefox behavior is in `docs/firefox-behavior.md`, "Edits and undo in contenteditable boxes".

- `main.ts`: sets `window.desertfox_rich` for the `vim` bundle, tells `edit_order.ts` of each edit on the page, and answers `vim_rich.ready`, the call that loads this bundle.
- The box and the flat text live in `src/shared/vim_rich/` (`box.ts`, `text.ts`, `edit_order.ts`), see its README. They take the page's `window` as a parameter, and `main.ts` passes its own.

Rules across files:

- Import nothing from the `vim` bundle: `vim/main.ts` reads this bundle through the window property, and the shapes on both sides match by their types.
- Never write the DOM. Each edit is the page's own editing command, so a framework that owns the DOM stays in step.
