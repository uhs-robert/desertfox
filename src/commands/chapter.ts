import { define } from "../shared/registry/builtin.ts";

define("chapter.go", {
  name: "chapter",
  label: "Go to chapter",
  intent: "Seek the video of a YouTube page to a chapter. The list shows the chapters in play order with their start times, and typing narrows it to the best matches. A pick, a title or a number seeks to that chapter. The play state stays as it is.",
  params: [{ name: "chapter", type: "string", rest: true, main: true, values: { from: "chapters" } }],
  bridge: false,
  runs_in: "content",
  bundle: "site_actions",
});
