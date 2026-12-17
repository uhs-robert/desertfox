# vim_editor

The `vim_editor` bundle (`vim_editor.js`): vim mode in a code editor that keeps its own text, such as CodeMirror 5. Behavior is in `docs/design/keys.md`, section "Vim mode".
The measured Firefox behavior is in `docs/firefox-behavior.md`, "Page editor objects from a content script".

- `main.ts`: sets `window.desertfox_editor` for the `vim` bundle and answers `vim_editor.ready`, the call that loads this bundle.
- `box.ts`: the adapter type, the refusal test, the `TextBox` the `vim` bundle edits through and the edit commands.
- `find.ts`: from a focused element to its editor root and kind.
- `page_value.ts`: `wrappedJSObject` and `cloneInto`, the only way a page object comes in or goes out.
- `cm5.ts`: the CodeMirror 5 adapter.

Rules across files:

- Import nothing from the `vim` bundle: `vim/main.ts` reads this bundle through the window property, and the shapes on both sides match by their types.
- Never write the editor's hidden textarea. Each edit goes through the editor's own model, so its history and its page code stay in step.
- Pass every position or range that the content script builds through `into_page` in `page_value.ts`, and no page object through any other route.
