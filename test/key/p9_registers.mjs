// The `+` register writes the system clipboard from the background, which only a real Firefox can confirm. The `"<reg>` prefix, `"app` and `<C-r><reg>` need real keys.
import { evaluate_in_chrome } from "./rdp.mjs";
import { ALT, CTRL } from "./harness.mjs";

export const areas = ["find", "cmdline", "keys"];

const clipboard_text = `(async () => {
  const transferable = Cc["@mozilla.org/widget/transferable;1"].createInstance(Ci.nsITransferable);
  transferable.init(null);
  transferable.addDataFlavor("text/plain");
  Services.clipboard.getData(transferable, Services.clipboard.kGlobalClipboard, null);
  const data = {};
  try { transferable.getTransferData("text/plain", data); } catch { return ""; }
  return data.value.QueryInterface(Ci.nsISupportsString).data;
})()`;

const set_clipboard = (text) => `(async () => { Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(${JSON.stringify(text)}); })()`;

export async function run_cases({ run_case, open_page, poll_until, rdp, in_background, in_active_tab, press_keys, wait_event, events, expect, settle_focus, wait_takes_keys, sleep }) {
  const send = (message) => in_active_tab(`browser.runtime.sendMessage(${JSON.stringify(message)})`);
  const read_register = (name) => send({ type: "register_read", name });
  await run_case("a register_write to + from a page reaches the system clipboard", async () => {
    await open_page("page", "p9r_one", { new_tab: true });
    await evaluate_in_chrome(rdp, `Services.clipboard.emptyClipboard(Services.clipboard.kGlobalClipboard)`);
    const send = `browser.runtime.sendMessage({ type: "register_write", name: "+", text: "from the plus register" })`;
    await in_background(`browser.tabs.query({ active: true, lastFocusedWindow: true }).then(([tab]) => browser.tabs.executeScript(tab.id, { code: ${JSON.stringify(send)} }))`);
    await poll_until("the clipboard to hold the register text", async () => (await evaluate_in_chrome(rdp, clipboard_text)) === "from the plus register");
  });

  await run_case("<C-r>c in a field types register c", async () => {
    await open_page("field", "p9r_paste", { new_tab: true });
    await settle_focus();
    await send({ type: "register_write", name: "c", text: "from register c" });
    const mark = events.length;
    await press_keys(...CTRL("r"), "c");
    await wait_event(mark, (event) => event.type === "input" && event.page_id === "p9r_paste" && event.value === "from register c", "the field to hold the register text");
  });

  await run_case("Escape then . repeats the pasted text as typed text", async () => {
    await press_keys("-k", "Escape");
    await settle_focus();
    const mark = events.length;
    await press_keys(".");
    await wait_event(mark, (event) => event.type === "input" && event.page_id === "p9r_paste" && event.value === "from register cfrom register c", "the field to hold the text twice");
  });

  // A textarea that holds `rows` in vim mode, in a tab of its own, with the caret at the start.
  const vim_with = async (id, rows) => {
    const label_of = () => events.filter((event) => event.type === "indicator" && event.page_id === id).at(-1)?.label;
    await open_page("field", id, { new_tab: true });
    await poll_until(`INSERT on ${id}`, async () => label_of() === "INSERT");
    await wait_takes_keys(id);
    await in_active_tab(`document.body.insertAdjacentHTML("beforeend", '<textarea id="ta" rows="6" cols="30"></textarea>'); document.getElementById("ta").focus(); 0`);
    for (const [index, row] of rows.entries()) {
      if (index > 0) await press_keys("-k", "Return");
      await press_keys(...row);
    }
    await poll_until("the rows to be typed", async () => (await in_active_tab(`document.getElementById("ta").value`)) === rows.join("\n"));
    await press_keys(...ALT("n"));
    await poll_until(`VIM [N] on ${id}`, async () => label_of() === "VIM [N]");
    await press_keys("g", "g", "0");
    return { label_of, value: () => in_active_tab(`document.getElementById("ta").value`) };
  };

  await run_case("a block yanked in one tab goes in as a block in another", async () => {
    const first = await vim_with("p9r_block_from", ["abcd", "efgh"]);
    await press_keys(...CTRL("v"));
    await poll_until("VIM [VB]", async () => first.label_of() === "VIM [VB]");
    await press_keys("j");
    await poll_until("the block to reach row 2", async () => (await in_active_tab(`document.getElementById("ta").selectionEnd`)) > 5);
    await press_keys("l", '"', "b", "y");
    await poll_until("VIM [N] after the yank", async () => first.label_of() === "VIM [N]");
    await poll_until("the store to hold the block", async () => JSON.stringify(await read_register("b")) === JSON.stringify({ text: "ab\nef", linewise: false, block: 2 }));
    const second = await vim_with("p9r_block_to", ["xy", "zw"]);
    await press_keys('"', "b", "p");
    await poll_until("the block to land in the other tab", async () => (await second.value()) === "xaby\nzefw");
  });


  const clipboard_is = (expected) => poll_until(`the clipboard to hold ${JSON.stringify(expected)}`, async () => (await evaluate_in_chrome(rdp, clipboard_text)) === expected);

  await run_case("plain y, d and p leave the clipboard alone, and p puts the unnamed register", async () => {
    const field = await vim_with("p9r_plain", ["one two three"]);
    await evaluate_in_chrome(rdp, set_clipboard("sentinel"));
    await clipboard_is("sentinel");
    await press_keys("0", "y", "w", "w", "d", "w", "$", "p");
    await poll_until("the unnamed register to be put", async () => (await field.value()) === "one threetwo ");
    await sleep(300);
    expect((await evaluate_in_chrome(rdp, clipboard_text)) === "sentinel", "the clipboard changed");
  });

  await run_case('"+y and "*y write the system clipboard, "+p and "*p put what another program copied, and the kind follows the line break', async () => {
    const field = await vim_with("p9r_clip", ["alpha", "beta"]);
    await press_keys('"', "+", "y", "y");
    await clipboard_is("alpha\n");
    await press_keys("j", '"', "*", "y", "w");
    await clipboard_is("beta");
    await press_keys("g", "g", "0");
    await evaluate_in_chrome(rdp, set_clipboard("from outside"));
    await clipboard_is("from outside");
    await press_keys('"', "+", "p");
    await poll_until("the text at the cursor", async () => (await field.value()) === "afrom outsidelpha\nbeta");
    await press_keys("u");
    await poll_until("the put taken back", async () => (await field.value()) === "alpha\nbeta");
    await evaluate_in_chrome(rdp, set_clipboard("x\ny\n"));
    await clipboard_is("x\ny\n");
    await press_keys('"', "*", "p");
    await poll_until("the lines below the cursor row", async () => (await field.value()) === "alpha\nx\ny\nbeta");
    await press_keys("u");
    await poll_until("the lines taken back", async () => (await field.value()) === "alpha\nbeta");
    await evaluate_in_chrome(rdp, set_clipboard("m\nn"));
    await clipboard_is("m\nn");
    await press_keys("g", "g", "0", '"', "+", "p");
    await poll_until("two rows of characters at the cursor", async () => (await field.value()) === "am\nnlpha\nbeta");
  });

  await run_case('a line yanked with "+yy comes back from "+ as a line even when the clipboard is read later, and a block keeps its width through the clipboard', async () => {
    const first = await vim_with("p9r_clip_block_from", ["abcd", "efgh"]);
    await press_keys(...CTRL("v"));
    await poll_until("VIM [VB]", async () => first.label_of() === "VIM [VB]");
    await press_keys("j");
    await poll_until("the block to reach row 2", async () => (await in_active_tab(`document.getElementById("ta").selectionEnd`)) > 5);
    await press_keys("l", '"', "+", "y");
    await poll_until("VIM [N] after the yank", async () => first.label_of() === "VIM [N]");
    await clipboard_is("ab\nef");
    const second = await vim_with("p9r_clip_block_to", ["xy", "zw"]);
    await press_keys('"', "*", "p");
    await poll_until("the block to land as a block", async () => (await second.value()) === "xaby\nzefw");
    await press_keys("u");
    await poll_until("the block taken back", async () => (await second.value()) === "xy\nzw");
    await evaluate_in_chrome(rdp, set_clipboard("ab\nef\n"));
    await clipboard_is("ab\nef\n");
    await press_keys("g", "g", "0", '"', "+", "p");
    await poll_until("the same text from another program as lines", async () => (await second.value()) === "xy\nab\nef\nzw");
  });

}
