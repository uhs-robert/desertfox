// The `vim_block` bundle: block visual mode (Ctrl-V) of vim mode. The block operations are pure (`src/shared/vim_edit/block.ts`). This bundle adds the drawing of the block, and the `vim` bundle reads both through `window.desertfox_block`. Its first block key loads this bundle. Behavior is in `docs/design/keys.md`, section "Vim mode".

import type { BlockOps } from "../../shared/vim_edit/index.ts";
import { BLOCK_OPS, block_parts } from "../../shared/vim_edit/block.ts";
import { row_of } from "../../shared/vim_edit/lines.ts";
import type { PageHostApi } from "../bundle_host.ts";
import { create_block_overlay } from "./overlay.ts";

type BlockWindow = { desertfox_host?: PageHostApi; desertfox_block?: BlockOps };
const page = window as unknown as BlockWindow;

function start(host: PageHostApi): void {
  const overlay = create_block_overlay();
  page.desertfox_block = {
    ...BLOCK_OPS,
    // The native selection shows the caret's row of the block, and the overlay shows the other rows. A box with no layout to mirror (an input, or a box of one row) shows the caret's row only.
    draw_: (box, ends) => {
      const { first_row, parts } = block_parts(box.value, ends);
      const caret_part = parts[row_of(box.value, ends.caret) - first_row];
      box.setSelectionRange(caret_part?.[0] ?? ends.caret, caret_part?.[1] ?? ends.caret);
      const field = host.focused_();
      const others = parts.filter((part, row) => part && first_row + row !== row_of(box.value, ends.caret)) as [number, number][];
      if (field instanceof HTMLTextAreaElement && parts.length > 1) overlay.show_(field, others);
      else overlay.clear_();
    },
    clear_: overlay.clear_,
  };
  // The `vim` bundle calls it to load this bundle. Loading is all it does.
  host.register_handler_("vim_block.ready", () => {});
}

const host = page.desertfox_host;
if (!page.desertfox_block && host) start(host);
