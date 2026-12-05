import { CHAT_PROMPT_PARAM } from "./chat_prompt_param.ts";
import { define } from "../shared/registry/builtin.ts";
import { WHERE_PARAM } from "./open_target.ts";
import { YANK_REGISTER_PARAM } from "./register_param.ts";

define("visual.act", {
  completion: ["visual", "visual_line"],
  label: "Act on selection",
  intent: "Act on the selection: copy it, search it or ask a chatbot.",
  params: [
    { name: "action", type: "enum", values: ["yank", "swap", "search", "ask"], value_labels: { yank: "to copy", swap: "to swap ends", search: "to search", ask: "to ask the chatbot" }, description: { yank: "Copy the selection.", swap: "Swap the ends of the selection.", search: "Search for the selection.", ask: "Send the selection to the chatbot you chose in Firefox." } },
    YANK_REGISTER_PARAM,
    CHAT_PROMPT_PARAM,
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
