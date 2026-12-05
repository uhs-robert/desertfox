import { RuntimeRefusal } from "../shared/command.ts";
import type { CommandContext } from "../shared/command.ts";
import { define } from "../shared/registry/builtin.ts";
import { show_toast_on_tab } from "../background/browser_deps.ts";
import { parse_link_list, rejected_lines, web_addresses_of } from "../shared/copy/parse_link_list.ts";
import { text_to_open } from "./open.ts";
import { open_many } from "./open_target.ts";
import type { OpenOptions } from "./open_target.ts";
import { OPEN_REGISTER_PARAM } from "./register_param.ts";

export type OpenTabsListDeps = {
  read_text: (ctx: CommandContext, register: string) => Promise<string>;
  open_many: (ctx: CommandContext, urls: readonly string[], where: "background", report: (failed: number) => Promise<void>, options: OpenOptions) => Promise<void>;
  toast: (ctx: CommandContext, kind: "success" | "warning", message: string) => Promise<void>;
};

const count_of = (count: number) => `${count} ${count === 1 ? "tab" : "tabs"}`;

export function make_open_tabs_list_handler(deps: OpenTabsListDeps) {
  return async (ctx: CommandContext, args: { register?: string }): Promise<void> => {
    const text = await deps.read_text(ctx, args.register ?? "");
    const links = parse_link_list(text);
    const urls = web_addresses_of(links);
    if (urls.length === 0) throw new RuntimeRefusal("No web addresses to open");
    const report = async (failed: number) => {
      if (failed === urls.length) throw new RuntimeRefusal("None of the addresses could be opened");
      // The lines that gave no new web address: no address, another scheme, or an address that came twice.
      const skipped = rejected_lines(text) + links.length - urls.length + failed;
      await deps.toast(ctx, skipped > 0 ? "warning" : "success", `Opened ${count_of(urls.length - failed)}${skipped > 0 ? `, skipped ${skipped}` : ""}`);
    };
    await deps.open_many(ctx, urls, "background", report, { unloaded: true });
  };
}

const handler = make_open_tabs_list_handler({
  read_text: (ctx, register) => text_to_open(ctx, register),
  open_many: (ctx, urls, where, report, options) => open_many(ctx, urls, where, report, options),
  toast: (ctx, kind, message) => show_toast_on_tab(ctx, "open_tabs_list", message, kind),
});

// bridge: false, and never listed in `bridge_run.ts`: a page can write the clipboard, so the text is untrusted and the command reads it only from a key the user pressed.
define("open.tabs_list", {
  name: "pastetabs",
  label: "Open tabs from a list",
  intent: "Open a copied tab list as background tabs. It reads the clipboard or a register, such as a list that copytabs made. Each tab loads when you select it, and an address that Firefox cannot open unloaded loads at once. Only http and https addresses open, and an address that comes twice opens once.",
  params: [OPEN_REGISTER_PARAM],
  bridge: false,
  runs_in: "background",
  run: (ctx, args) => handler(ctx, args),
});
