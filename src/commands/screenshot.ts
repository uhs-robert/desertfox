import { show_toast_on_tab } from "../background/browser_deps.ts";
import { run_capture } from "../background/capture_actions.ts";
import { capture_deps, capture_tab_of } from "../background/capture_browser.ts";
import { RuntimeRefusal } from "../shared/command.ts";
import { define } from "../shared/registry/builtin.ts";
import { require_tab_id } from "./open_target.ts";

define("page.screenshot", {
  name: "screenshot",
  label: "Screenshot",
  intent: "Capture the visible part of the page as an image. With scope set to page, capture the whole page. The image goes to the clipboard, or to the downloads folder with to set to file.",
  params: [
    { name: "scope", type: "enum", values: ["visible", "page"], default: "visible", value_labels: { page: "of the full page" }, short: { page: "p" }, description: { page: "Capture the whole page." } },
    { name: "to", type: "enum", values: ["clipboard", "file"], default: "clipboard", value_labels: { file: "to a file" }, short: { file: "f" }, description: { file: "Save the image in the downloads folder." } },
  ],
  bridge: false,
  runs_in: "background",
  repeatable: false,
  run: async (ctx, args) => {
    const tab = await capture_tab_of(require_tab_id(ctx));
    if (!tab) throw new RuntimeRefusal("The tab is gone");
    const notice = await run_capture(capture_deps, tab, args.scope, args.to);
    await show_toast_on_tab(ctx, "page.screenshot", notice.message, notice.kind);
  },
});
