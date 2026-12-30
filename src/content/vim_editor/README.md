# vim_editor

The `vim_editor` bundle (`vim_editor.js`): vim mode in an editor that keeps its own text: CodeMirror, Ace, Monaco and Slate. Behavior is in `docs/design/keys.md`, section "Vim mode".
The measured Firefox behavior is in `docs/firefox-behavior.md`, "Page editor objects from a content script".

- `main.ts`: sets `window.desertfox_editor` for the `vim` bundle and answers `vim_editor.ready`, the call that loads this bundle.
- `box.ts`: the adapter type, the refusal test, the `TextBox` the `vim` bundle edits through and the edit commands.
- `find.ts`: from a focused element to its editor root and the adapter of its kind.
- `page_value.ts`: `wrappedJSObject`, the page's window and `cloneInto`, the only way a page object comes in or goes out.
- `cm5.ts`: the CodeMirror 5 adapter.
- `cm6.ts`: the CodeMirror 6 adapter. Open it when a new version hides the view under another name.
- `ace.ts`: the Ace adapter.
- `monaco.ts`: the Monaco adapter.
- `slate.ts`: the Slate adapter: the document as rows, the cuts of an edit, the way back from a refused one and the drawn place of an index.

Rules across files:

- Import nothing from the `vim` bundle: `vim/main.ts` reads this bundle through the window property, and the shapes on both sides match by their types.
- Never write the editor's hidden textarea or its contenteditable. Each edit goes through the editor's own model, so its history and its page code stay in step.
- Pass every position or range that the content script builds through `into_page` in `page_value.ts`, and no page object through any other route.
- Never pass a callback made here into a page function. Search a page list through a copy of it.
- The own-vim check is not here. It runs in `content.js` (`has_own_vim` in `editable.ts`) before this bundle loads.
