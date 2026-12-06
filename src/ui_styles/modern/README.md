# ui_styles/modern

Rounded floating cards, a pill for the selected row, a taller command line row and a card-shaped command line that opens at the center by default.

- `panels.css`: the which-key panel, toast, pill mode badge, pill hint labels and item box. Faces are a system sans stack.
- `cmdline.css`: the command line page. An 8px transparent border around the card is the room its shadow needs. No position or layout, and it declares the row height.
- `pages.css`: cards with soft shadows on Home, New Tab, Commands and Settings.
- `fonts/`: Geist (SIL OFL 1.1, text beside it) for the command line and the pages. Shadow-root panels cannot load it, so they use the system sans stack.
