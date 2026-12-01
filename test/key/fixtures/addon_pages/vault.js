// The page's own Copy button, and what a case asks for through `data-show` and reads back from the page's attributes.
const root = document.documentElement;
document.getElementById("copy").addEventListener("click", () => (root.dataset.copied = "yes"));

const password = () => Object.assign(document.createElement("input"), { type: "password", value: "made-up-secret-0000", id: "secret" });
const shows = {
  nothing: () => undefined,
  password: (place) => place.append(password()),
  // The page sends every message type DesertFox's page code and module know, each way a page has, and looks for what they leave on its window.
  hostile() {
    const messages = ["run", "register_yank", "register_write", "register_read", "find_scan", "mode_changed", "load_bundle", "page_call", "page_push", "get_selection", "read_keymap_state", "desertfox-browser-module:locked-attach", "desertfox-browser-module:locked-call"].map((type) => ({ type, invocations: [{ id: "tab.new", args: {} }], mode: "normal", name: "a", text: "from the page", tab_id: 1, document_id: 1, attach_id: 1, call_id: 1, message: '{"type":"run","invocations":[{"id":"tab.new"}],"mode":"normal"}' }));
    for (const message of messages) {
      window.postMessage(message, "*");
      window.dispatchEvent(new CustomEvent(message.type, { detail: message }));
      document.dispatchEvent(new CustomEvent(message.type, { detail: message }));
      browser.runtime.sendMessage(message).catch(() => undefined);
      browser.runtime.sendMessage("desertfox@uhs-robert", message).catch(() => undefined);
    }
    for (const key of ["t", "J", "x"]) document.body.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    root.dataset.seen = JSON.stringify(Object.getOwnPropertyNames(window).filter((name) => /desertfox|locked_transport/.test(name)));
    root.dataset.hostile = "done";
  },
};
new MutationObserver(() => {
  const place = document.getElementById("place");
  const fresh = Object.assign(document.createElement("div"), { id: "place" });
  place.replaceWith(fresh);
  shows[root.dataset.show](fresh);
}).observe(root, { attributeFilter: ["data-show"] });
