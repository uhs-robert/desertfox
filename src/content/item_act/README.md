# item_act

The `item_act` bundle (`item_act.js`): the item mode actions, kept out of `content.js`, `item.js` and `hints.js`.

Behavior is in `docs/design/bundles.md`, section "Item action files for the item_act bundle".

- `main.ts`: registers `page.item_action` (`toggle`, `open`, `toggle_range`, `open_range`, `open_background`) and `page.item_focus`.
- `focus.ts`: the focus ring behind `page.item_focus`.
- `checkbox.ts`: `checkbox_in`, which finds the checkbox of an item: a native checkbox, else a role=checkbox or role=switch without `aria-pressed`.
- `media.ts`: `toggle_media_in`, the play or pause step of Space.
- `fold.ts`: `fold_control_in` and `toggle_control_in`, the control Space clicks.
- `first_shown.ts`: the shared search for the first shown match in an item.

Rules across files:

- The content script loads the bundle on the first Space, Enter or Tab of item mode.
- `main.ts` asks the item bundle for the current item and range (`item.current`, `item.range`). It clicks with `click_like_a_hint` (`src/content/lib/actions.ts`).
