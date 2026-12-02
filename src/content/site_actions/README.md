# site_actions

The `site_actions` bundle (`site_actions.js`): the handlers that site rows bind to keys, kept out of `content.js`. The content script loads it on the first press.

Behavior is in `docs/design/interfaces_hints.md`, section "Site action files for the site_actions bundle".

- `main.ts`: registers the handlers with the host (`page.send_key`, `page.clipboard`, `chapter.go`) and answers the background's `chapter_list`.

Rules across files:

- `page.item` is not here. It lives in the `item` bundle (`src/content/item/`), because it does not fit this bundle's size limit.
- `send_key.ts`, `clipboard.ts` and `chapters.ts` are in `../lib/`. `src/content/editor/` copies through the second.
