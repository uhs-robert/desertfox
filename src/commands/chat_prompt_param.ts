import type { ParamDef } from "../shared/index.ts";
import { CHAT_PROMPTS } from "../shared/browser_module_protocol.ts";

export const DEFAULT_CHAT_PROMPT = "explain";

// One of the prompts in Firefox's chatbot menu. Firefox words each one and sends it with the text to the provider the user chose.
// Optional and not defaulted: a default would make `visual.act` print its action as a flag, and `visual.act yank` is typed as a bare word.
export const CHAT_PROMPT_PARAM = {
  name: "prompt",
  type: "enum",
  values: CHAT_PROMPTS,
  optional: true,
  value_labels: { summarize: "to summarize", explain: "to explain", quiz: "to quiz", proofread: "to proofread" },
  description: { summarize: "Ask for a summary.", explain: "Ask for an explanation, the default.", quiz: "Ask for a quiz, where Firefox offers it.", proofread: "Ask for a proofread." },
} as const satisfies ParamDef;
