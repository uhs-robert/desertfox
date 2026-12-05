import { browser_module_call, module_is_matched, NEEDS_MODULE, NEEDS_NEWER_MODULE, read_module_hello } from "../background/browser_module_call.ts";
import { has_hello_feature, MAX_CHAT_TEXT_CHARS } from "../shared/browser_module_protocol.ts";
import { RuntimeRefusal } from "../shared/command.ts";
import { CHAT_PROMPT_PARAM, DEFAULT_CHAT_PROMPT } from "./chat_prompt_param.ts";
import { define } from "../shared/registry/builtin.ts";
import { ignore_refusal } from "../shared/swallow.ts";

export const CHAT_PRIVATE_REFUSAL = "Asking the chatbot is off in private windows";
export const CHAT_NO_TEXT_REFUSAL = "Select some text first";
export const chat_too_long_refusal = (chars: number): string => `The chatbot takes at most ${MAX_CHAT_TEXT_CHARS} selected characters, and ${chars} are selected`;

// Line breaks stay, since a prompt about a poem or a list needs them. Tabs become spaces. Other control and format characters go. The text is data for the chatbot, never code or an address.
export const cleaned_chat_text = (text: string): string =>
  text
    .replace(/\r\n?|[\u2028\u2029]/g, "\n")
    .replace(/\t/g, " ")
    .replace(/[\p{Cc}\p{Cf}]/gu, (each) => (each === "\n" ? each : ""))
    .trim();

// The text goes only to a module that says it asks the chatbot. An older module would refuse the kind too, but the hello says so first and names the fix.
async function ask_chat(tab_id: number | undefined, prompt: string, text: string): Promise<void> {
  if (tab_id === undefined) throw new RuntimeRefusal("No page to ask about");
  // A tab that cannot be read is not proof of a normal tab, so the ask fails closed.
  const tab = await ignore_refusal(browser.tabs.get(tab_id));
  if (tab === undefined) throw new RuntimeRefusal("The tab is gone");
  if (tab.incognito === true) throw new RuntimeRefusal(CHAT_PRIVATE_REFUSAL);
  const cleaned = cleaned_chat_text(text);
  if (cleaned === "") throw new RuntimeRefusal(CHAT_NO_TEXT_REFUSAL);
  const chars = [...cleaned].length;
  if (chars > MAX_CHAT_TEXT_CHARS) throw new RuntimeRefusal(chat_too_long_refusal(chars));
  if (!(await module_is_matched())) throw new RuntimeRefusal(NEEDS_MODULE);
  if (!has_hello_feature(await read_module_hello(), "chat_ask")) throw new RuntimeRefusal(NEEDS_NEWER_MODULE);
  const result = await browser_module_call.call("ai_chat.ask", { prompt, text: cleaned });
  if (!result.ok) throw new RuntimeRefusal(result.error);
}

define("ai_chat.ask", {
  label: "Ask the chatbot",
  intent: "Ask the chatbot you chose in Firefox about some text. Firefox sends the text and one of its prompts to that chatbot's provider, and some providers submit it at once. Refused in a private window. Needs the browser module.",
  params: [
    CHAT_PROMPT_PARAM,
    { name: "text", type: "string", main: true, rest: true, description: "Ask about this text, at most 8192 characters." },
  ],
  bridge: false,
  runs_in: "background",
  run: (ctx, args) => ask_chat(ctx.tab_id, (args.prompt as string) || DEFAULT_CHAT_PROMPT, args.text as string),
});
