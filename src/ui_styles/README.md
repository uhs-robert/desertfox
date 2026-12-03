# ui_styles

Look sheets. A page keeps its layout in its own files and `src/shared/page_base.css`. A look sheet adds colors, lines, brackets, fonts and motion on top.

- `reticle/`: the Reticle look. The build copies the folder's sheet and fonts to `dist/ui_styles/reticle/`.

Rules:

- A page links the sheet last, so it follows the layout it dresses.
- A rule here sets look properties. The only boxes it adds are the bracket and tick layers.
- Behavior is in `docs/design/interfaces_pages.md`.
