import { CHAT_PROMPTS } from "../shared/browser_module_protocol.ts";
import { define } from "../shared/registry/builtin.ts";
import { WHERE_PARAM } from "./open_target.ts";
import { YANK_REGISTER_PARAM } from "./register_param.ts";

define("visual.act", {
  completion: ["visual", "visual_line"],
  label: "Act on selection",
  intent: "Act on the selection: copy, search, ask or open a menu.",
  params: [
    { name: "action", type: "enum", values: ["yank", "swap", "search", "ask", "menu"], value_labels: { yank: "to copy", swap: "to swap ends", search: "to search", ask: "to ask the chatbot", menu: "to open the context menu" }, description: { yank: "Copy the selection.", swap: "Swap the ends of the selection.", search: "Search for the selection.", ask: "Send the selection to the chatbot you chose in Firefox.", menu: "Open the right-click menu at the selection." } },
    YANK_REGISTER_PARAM,
    // A string with pattern arms and not the shared enum: an optional param cannot carry `when`, and a defaulted enum would make `visual.act yank` print as a flag.
    {
      name: "prompt",
      type: "string",
      optional: true,
      values: CHAT_PROMPTS,
      pattern: "^$",
      pattern_arms: [{ pattern: `^(${CHAT_PROMPTS.join("|")})$`, when: { action: ["ask"] } }],
      description: "Ask with this Firefox prompt, explain when left out.",
    },
  ],
  bridge: false,
  runs_in: "content",
  repeatable: false,
  modes: ["visual", "visual_line"],
  bundle: "caret",
});

define("visual.object", {
  completion: ["visual", "visual_line"],
  label: "Select a text object",
  intent: "Select the word or sentence at the caret, or grow it.",
  params: [
    { name: "object", type: "enum", values: ["word", "sentence"], value_labels: { word: "a word", sentence: "a sentence" }, description: { word: "Select a word.", sentence: "Select a sentence." } },
    { name: "scope", type: "enum", values: ["around", "inner"], default: "around", value_labels: { inner: "without the space" }, description: { inner: "Leave out the space beside it." } },
    { name: "count", type: "int", default: 1, min: 1, description: "Take this many objects." },
  ],
  // A param and not "repeat": each repeat of a one-character object would pick it again, where vim's count grows it.
  count: { param: "count" },
  bridge: false,
  runs_in: "content",
  repeatable: false,
  modes: ["visual", "visual_line"],
  bundle: "caret",
});

define("visual.open", {
  completion: ["visual", "visual_line"],
  label: "Open the selection",
  intent: "Open the selected text as a URL, or search for it.",
  params: [WHERE_PARAM],
  bridge: false,
  runs_in: "content",
  repeatable: false,
  modes: ["visual", "visual_line"],
  bundle: "caret",
});
