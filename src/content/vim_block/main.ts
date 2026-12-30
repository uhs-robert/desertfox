// The `vim_block` bundle: block visual mode (Ctrl-V) of vim mode. The block operations are pure (`src/shared/vim_edit/block.ts`). This bundle adds the drawing of the block, and the `vim` bundle reads both through `window.desertfox_block`. Its first block key loads this bundle. Behavior is in `docs/design/keys.md`, section "Vim mode".

import type { BlockOps } from "../../shared/vim_edit/index.ts";
import { BLOCK_OPS } from "../../shared/vim_edit/block.ts";
import { draw_block } from "../../shared/vim_edit/block_draw.ts";
import type { PageHostApi } from "../bundle_host.ts";
import { create_block_overlay } from "./overlay.ts";
import type { RangeSource } from "../lib/text_boxes.ts";

type BlockWindow = { desertfox_host?: PageHostApi; desertfox_block?: BlockOps };
const page = window as unknown as BlockWindow;

function start(host: PageHostApi): void {
  const overlay = create_block_overlay();
  page.desertfox_block = {
    ...BLOCK_OPS,
    // The native selection shows the caret's row of the block, and the overlay shows the other rows. An input or a box of one row shows the caret's row only. A textarea draws the others from a mirror, and a contenteditable box from DOM ranges.
    draw_: (box, ends) =>
      draw_block(box, ends, ({ first_row, caret_row, parts }) => {
        const others = parts.filter((part, row) => part && first_row + row !== caret_row) as [number, number][];
        // A property read, not an `in` test: the build renames `edge_at_`, and a string would not match.
        const drawn_box = box instanceof HTMLTextAreaElement ? box : (box as unknown as RangeSource).edge_at_ ? (box as unknown as RangeSource) : undefined;
        if (drawn_box && parts.length > 1) overlay.show_(drawn_box, others);
        else overlay.clear_();
      }),
    clear_: overlay.clear_,
  };
  // The `vim` bundle calls it to load this bundle. Loading is all it does.
  host.register_handler_("vim_block.ready", () => {});
}

const host = page.desertfox_host;
if (!page.desertfox_block && host) start(host);
