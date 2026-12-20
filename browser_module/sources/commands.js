// DesertFox browser module, the commands feature: normal-mode key sequences and counts on locked pages, matched against the state's pruned tree. See docs/design/browser_module.md, "Keys on locked pages".
// tools/build_browser_module.ts bundles this file with the extension's own matcher, token and tree check into browser_module/desertfox-commands.js, so a key event and the keymap meet in one form on both sides.
// A forward leaf goes to the extension as a `run` request with the matched keys and the count. A native leaf runs here, through the command a feature file defined.
// It also holds the per-tab ignore, insert and pass-next states, defines page.stop and the mode commands, and answers address_bar.open, the command line's stand-in on a page with no DesertFox page code.
// With the focus in a text field the core calls `field_key`, not `key`. It is the one place that decides which keys a field does not give the page, and by default none. `<C-r>` is one of its rows: it asks the extension for a register's text and the page keys frame script writes it.
// After a forward leaf that opens the command line (the tree's `line_keys`) it holds the window's keys until the line has the focus, so a key typed meanwhile never runs on the page.
// The same walk serves a feature that holds the window's keys itself, such as the sidebar's one-shot prefix: `once_walk`, which the core hands out as `key_walk`. `held_keys.take` gives the extension the text a line key's hold kept, for a line that opens without the module.
// The one-shot prefix on a locked page is this file's own: its chord arms one sequence of that walk, in a text field too (`once_key`).
// Where hints cannot run now (the locked pages feature's rule), it claims the tree's `hint_keys` too, and sends the first one per document as a `run`, which the extension refuses with the reason.
// On a page chrome hints label themselves (the rule says "page_hints"), each hint key starts those hints instead, through the core's `page_hints`.
// While a macro records, it reports the keys the mode features run (`core.macro_report`) as `macro.mode_step`, and it answers `macro.mode_replay_step` through the mode feature whose mode holds the window (`core.mode_replays`).
// It answers `macro.replay_step`, a native step of a macro replayed on a locked page, matched against the same tree. While a replay holds the tab (the state's `replay`), it holds the keys the tree binds and sends Escape as `macro.replay_stop`.
// It lends the same matcher for the keymap modes (`share_keymap_modes`), so a surface such as the popup walk matches the state's rows of its mode as a page matches the tree.

import { is_key_token, MACRO_MODES, MAX_COUNT, MAX_HELD_KEY_CHARS, MAX_LINE_KEYS, MAX_SEQUENCE_KEYS, MODE_REPLAY_NOT_HERE, replay_of, validate_scope_tree } from "../../src/shared/browser_module_protocol.ts";
import { START_MODE_ENTRIES } from "../../src/shared/browser_module_mode_entries.ts";
import { MARK_ADD_KEY, MARK_JUMP_KEY } from "../../src/shared/mark_names.ts";
import { matcher_keymap_of, rows_matcher_keymap_of } from "../../src/shared/browser_module_scope.ts";
import { create_matcher } from "../../src/shared/keys/matcher.ts";
import { event_to_token } from "../../src/shared/keys/token.ts";

const scope = globalThis;
const core = Services.desertfox_browser_module;
if (typeof core === "object" && core !== null) {
  if (typeof scope.gBrowser === "object" && scope.gBrowser !== null) {
    try {
      core.adopt(Components.stack.filename.split(" -> ").pop());
    } catch (error) {
      Components.utils.reportError(`DesertFox browser module: the commands feature failed to load: ${error}`);
    }
  } else if (typeof core.take_keys !== "function" || typeof core.run_command !== "function" || typeof core.may_act !== "function") {
    core.log_once("the core cannot hand keys to a feature, so the commands feature stays off");
  } else {
    // In the sandbox an error goes on to the core's `adopt`, which turns the module off for the session.
    define(core);
  }
}

function define(core) {
  const { PrivateBrowsingUtils } = ChromeUtils.importESModule("resource://gre/modules/PrivateBrowsingUtils.sys.mjs");
  // The module's own keys. The tree has no mode or command line leaves, because those need DesertFox's page code, so these two are fixed: DesertFox's default for ignore mode both ways, and the command line key.
  const IGNORE_TOGGLE_KEY = "<S-Escape>";
  const ADDRESS_BAR_KEY = ":";
  // The text the omnibox keyword of src/background/omnibox.ts starts with.
  const OMNIBOX_PREFIX = "df ";
  // A count repeats a native command at most this often, so a typed 999999 cannot hold the window.
  const MAX_NATIVE_REPEAT = 100;
  // The line takes the focus in a few hundred milliseconds. A hold that outlives this drops its keys, and the keys after it go where the focus is.
  const LINE_HOLD_MS = 1500;

  // The matcher of each window and what it was fed on. A key on another tab or document, or a new tree, starts a fresh one, so a half-typed sequence never finishes elsewhere.
  let walks = new WeakMap();
  // The keymap modes' walks, per window: the mode, the text of its rows and the matcher. Another mode or new rows start a fresh walk, so a half-typed sequence never finishes on rows it did not begin on.
  // Kept apart from `walks`, because set_pending_keys resets the taker's walk of the window and must not end the mode's own.
  let mode_walks = new WeakMap();
  // The text of each tree the core handed over, so a state rewrite with the same tree keeps the sequence under way.
  const tree_texts = new WeakMap();
  // Per tab browser, the document each mode flag was set in. A load makes a new document, which ends it.
  // Ignore and insert pass every key to the page (insert still takes its leave keys), and pass-next passes the one next key.
  const ignored = new WeakMap();
  const inserted = new WeakMap();
  const pass_armed = new WeakMap();
  // `<C-r>` in a field waits for the register name, per browser, in the document it was typed in.
  let paste_armed = new WeakMap();
  // The status bar reads the mode off the tab's <browser> element, so the module needs no message to it. The document id ends the display on a load, when no key has run yet to clear it.
  const MODE_ATTRIBUTE = "desertfox-module-mode";
  const MODE_DOCUMENT_ATTRIBUTE = "desertfox-module-document";

  // Per window, the hold after a key that opens the command line: the tab browser it was typed on and the keys typed since, as tokens.
  // A claimed hold (`claim_line_keys`) belongs to the line's opener: every key of its windows goes to it (`line_key`), and no guard's reset ends it. It can stand for two windows, while the focus moves from a DevTools window to the browser window.
  const holds = new Map();
  // Per window, the holds that Escape ended while no line was open. The request of each is still on its way, so the line it asks for must not open (`take_cancelled_line`).
  const cancelled_holds = new WeakMap();

  const is_set = (flags, browser) => flags.get(browser) === browser.innerWindowID;
  const is_ignored = (browser) => is_set(ignored, browser);
  const is_inserted = (browser) => is_set(inserted, browser);
  const is_pass_armed = (browser) => is_set(pass_armed, browser);
  const is_paste_armed = (browser) => is_set(paste_armed, browser);

  // The browsers that carry the mode attributes now, so a shut down can clear them: a new module instance starts with empty flags and must not leave a badge behind.
  const marked_browsers = new Set();

  function show_mode(browser) {
    const shown = is_inserted(browser) ? "insert" : is_ignored(browser) ? "ignore" : is_pass_armed(browser) ? "pass" : undefined;
    if (shown === undefined) {
      browser.removeAttribute(MODE_ATTRIBUTE);
      browser.removeAttribute(MODE_DOCUMENT_ATTRIBUTE);
      marked_browsers.delete(browser);
    } else {
      // A closed tab never leaves its mode, so its browser would stay in the set: drop those as a mode starts.
      for (const each of marked_browsers) if (each.isConnected === false) marked_browsers.delete(each);
      marked_browsers.add(browser);
      browser.setAttribute(MODE_ATTRIBUTE, shown);
      browser.setAttribute(MODE_DOCUMENT_ATTRIBUTE, String(browser.innerWindowID));
    }
  }

  core.on_shut_down(() => {
    for (const browser of marked_browsers) {
      browser.removeAttribute(MODE_ATTRIBUTE);
      browser.removeAttribute(MODE_DOCUMENT_ATTRIBUTE);
    }
    marked_browsers.clear();
  });

  function set_flag(flags, browser, on) {
    if (on) flags.set(browser, browser.innerWindowID);
    else flags.delete(browser);
    show_mode(browser);
  }

  // The modes exclude each other: only one tab state shows at a time.
  function enter_mode(win, browser, flags) {
    // A leaf that changes the mode ends the sequence and any hold, as on a web page.
    reset_walk(win);
    for (const each of [ignored, inserted, pass_armed]) each.delete(browser);
    set_flag(flags, browser, true);
  }

  // A hint key leaf, which only says why hints do not run here. Per tab browser, the document whose first hint key was sent, so the reason shows once per document.
  const NOTICE_LEAF = "notice";
  const noticed = new WeakMap();
  const hint_notice_of = (browser, win) => core.locked_page_rule?.()?.hint_notice(browser, win);
  // A hint key leaf on a page chrome hints label: every press starts them.
  const PAGE_HINT_LEAF = "page_hint";
  const PAGE_HINTS = "page_hints";

  // Each hint key path becomes a notice leaf, or a page hint leaf where the rule says so, unless the tree binds a key on its way, so a tree binding always wins.
  function with_hint_leaves(tree, leaf) {
    for (const path of Array.isArray(tree.hint_keys) ? tree.hint_keys : []) {
      const tokens = path.split(" ");
      let node = tree;
      for (const [index, token] of tokens.entries()) {
        const child = Object.hasOwn(node.children, token) ? node.children[token] : undefined;
        const last = index === tokens.length - 1;
        if (child === undefined) {
          const added = last ? leaf : { children: {} };
          // Defined, not assigned, so a `__proto__` token stays a key and sets no prototype.
          Object.defineProperty(node.children, token, { value: added, enumerable: true, writable: true, configurable: true });
          node = added;
        } else if (!last && typeof child === "object" && "children" in child) node = child;
        else break;
      }
    }
    return tree;
  }

  function end_hold(win) {
    const hold = holds.get(win);
    if (!hold) return;
    hold.stop();
    for (const [each, held] of [...holds]) if (held === hold) holds.delete(each);
  }
  // Escape before the line exists.
  function cancel_line(win, hold) {
    end_hold(win);
    cancelled_holds.set(win, [...(cancelled_holds.get(win) ?? []), hold]);
  }
  // One cancelled line, once: true when the line that asks to open now is one the user gave up on the same tab. Each request uses up one, so in `:` Escape `:` the second line opens.
  function take_cancelled_line(win) {
    const browser = win.gBrowser?.selectedBrowser;
    const [cancelled, ...later] = (cancelled_holds.get(win) ?? []).filter((hold) => hold.ends_at > Date.now() && hold.browser === browser);
    cancelled_holds.set(win, later);
    return cancelled !== undefined;
  }
  // The request that `hold` waited for is over. A panel or an address bar that opened took the keys before this, so a hold still on has no line, and a cancel not used up has no line left to stop.
  function settle_hold(win, hold) {
    if (holds.get(win) === hold) end_hold(win);
    cancelled_holds.set(win, (cancelled_holds.get(win) ?? []).filter((each) => each !== hold));
  }
  // For a key or a walk that only leaves the page's own sequence behind.
  function end_unclaimed_hold(win) {
    if (!holds.get(win)?.claimed) end_hold(win);
  }

  // It ends when the line takes the keys, when the user leaves the tab or the window, on Escape, and LINE_HOLD_MS after the key that opened it. The keys of a hold that ends without a line go nowhere.
  // `before` is a hold that this one carries on, with its keys and its end.
  function start_hold(win, browser, before) {
    end_hold(win);
    const end = () => end_hold(win);
    const ends_at = before?.ends_at ?? Date.now() + LINE_HOLD_MS;
    const timer = win.setTimeout(end, Math.max(0, ends_at - Date.now()));
    const tabs = win.gBrowser?.tabContainer;
    tabs?.addEventListener("TabSelect", end);
    win.addEventListener("deactivate", end);
    const hold = {
      browser,
      inner: browser?.innerWindowID,
      tokens: before?.tokens ?? [],
      ends_at,
      claimed: false,
      stop: () => {
        win.clearTimeout(timer);
        tabs?.removeEventListener("TabSelect", end);
        win.removeEventListener("deactivate", end);
      },
    };
    holds.set(win, hold);
    return hold;
  }

  // Shift with Space or Backspace types what the plain key types, and the line's page reads only the plain token as text.
  const SHIFTED_TEXT_KEYS = { "<S-Space>": "<Space>", "<S-Backspace>": "<Backspace>" };

  // The key goes nowhere but the hold. A full hold drops the later keys, so the line never starts with a hole in its text.
  function hold_key(hold, event) {
    const typed = event_to_token(event);
    const token = Object.hasOwn(SHIFTED_TEXT_KEYS, typed) ? SHIFTED_TEXT_KEYS[typed] : typed;
    if (hold.tokens.length < MAX_LINE_KEYS && is_key_token(token)) hold.tokens.push(token);
  }

  // The keys typed since the hold began, once. It ends the hold, so the next key goes where the focus is.
  function take_line_keys(win) {
    const hold = holds.get(win);
    if (!hold) return [];
    hold.taken = true;
    end_hold(win);
    return hold.tokens;
  }

  // The same as text, for a line that opens without the module and for the address bar: only a key that types a character counts, and Backspace takes one back.
  function take_line_text(win) {
    cancelled_holds.delete(win);
    const text = [];
    for (const token of take_line_keys(win)) {
      if (token === "<Backspace>") text.pop();
      else if (text.length < MAX_HELD_KEY_CHARS && (token === "<Space>" || [...token].length === 1)) text.push(token === "<Space>" ? " " : token);
    }
    return text.join("");
  }

  // The opener of a line takes over the hold of the key that asked for it, or starts one where the page's walk saw no such key. `from` is the window the key was typed in when the line opens in another one: the keys of both then go to the one hold.
  // `on_escape` runs when Escape ends the hold. A claim without it comes before the line exists, and Escape then cancels the line. `keeps(event)` says whether a key is still the line's: one typed where the user moved the focus to is not, and it ends the hold.
  function claim_line_keys(win, { from, on_escape, keeps } = {}) {
    const before = holds.get(win) ?? holds.get(from);
    if (before) {
      end_hold(holds.get(win) === before ? win : from);
      // The walk that started it goes on as it does once a line took its keys.
      before.taken = true;
    }
    const hold = Object.assign(start_hold(win, win.gBrowser?.selectedBrowser, before), { claimed: true, on_escape, keeps });
    if (from !== undefined) holds.set(from, hold);
    const is_on = () => holds.get(win) === hold;
    return { take: () => (is_on() ? take_line_keys(win) : []), end: () => settle_hold(win, hold) };
  }

  // A key of a window with a claimed hold, wherever its focus is. True when the hold took it.
  function line_key(win, event) {
    const hold = holds.get(win);
    if (!hold?.claimed) return false;
    const is_ours = hold.keeps?.(event) !== false;
    if (is_ours && event.key !== "Escape") {
      hold_key(hold, event);
      return true;
    }
    if (is_ours && !hold.on_escape) cancel_line(win, hold);
    else end_hold(win);
    if (is_ours) hold.on_escape?.();
    return is_ours;
  }

  function tree_text(tree) {
    let text = tree_texts.get(tree);
    if (text === undefined) {
      const checked = validate_scope_tree(tree);
      text = checked.ok ? JSON.stringify(checked.value) : "";
      if (!checked.ok) core.log_once(`the key tree was refused: ${checked.problem}`);
      tree_texts.set(tree, text);
    }
    return text;
  }

  // `more_hint_keys` are key paths that become hint leaves beside the tree's own `hint_keys`.
  function new_walk(win, browser, text, notice, more_hint_keys) {
    const parsed = JSON.parse(text);
    if (Array.isArray(more_hint_keys)) parsed.hint_keys = [...(Array.isArray(parsed.hint_keys) ? parsed.hint_keys : []), ...more_hint_keys.filter((path) => typeof path === "string" && path !== "")];
    const tree = notice === undefined ? parsed : with_hint_leaves(parsed, notice === PAGE_HINTS ? PAGE_HINT_LEAF : NOTICE_LEAF);
    const line_keys = new Set(Array.isArray(tree.line_keys) ? tree.line_keys : []);
    const find_keys = new Set(Array.isArray(tree.find_keys) ? tree.find_keys : []);
    const fresh = { text, notice, browser, inner: browser.innerWindowID, matcher: create_matcher(matcher_keymap_of(tree)), line_keys, find_keys, sends_register: tree.register_keys === true, records_keys: tree.records_keys === true, records_private_keys: tree.records_private_keys === true, pending: undefined, typed: [], held: false, once: false };
    walks.set(win, fresh);
    return fresh;
  }

  // A change of the notice, such as browser_module_pages turning on, starts a fresh walk, so the hint keys go to the page at once. A one-shot walk is never reused for a page key.
  function walk_for(win, browser, text, notice) {
    const walk = walks.get(win);
    if (!walk?.once && walk?.text === text && walk.notice === notice && walk.browser === browser && walk.inner === browser.innerWindowID) return walk;
    return new_walk(win, browser, text, notice);
  }

  // The walk keeps the typed keys of the binding itself (`walk.typed`, the group's keys while a hold is on), because on a match inside a hold the matcher's `keys` leave out the leaf. The count and the register go in the request apart from them.
  const REGISTER_PREFIX = '"';

  // The keys a capture leaf takes by command, as `CAPTURE_NATIVES` in the protocol names the arg.
  const CAPTURE_KEYS = { "mark.add": MARK_ADD_KEY, "mark.jump": MARK_JUMP_KEY };

  // `typed` is the key that matched. A capture leaf takes it as its arg, and a key that fits no mark is spent: it reaches neither the command nor the page.
  // `run` is the core's `run_command`, or the one a walk's caller gave, which runs the command on its own target.
  const captures = ({ native, capture }, typed) => capture === undefined || (Object.hasOwn(CAPTURE_KEYS, native) && CAPTURE_KEYS[native].test(typed));
  function run_native(leaf, result, context, typed, run = core.run_command) {
    if (!captures(leaf, typed)) return true;
    const { native, args, times } = native_call(leaf, result.count, typed);
    for (let time = 0; time < times; time++) {
      if (!run(native, args, { window: context.window, browser: context.browser, tab: context.tab, repeat: context.event.repeat })) return false;
    }
    return true;
  }

  // The command, args and number of runs of a native leaf for the count and the key typed.
  function native_call({ native, count_rule, capture, args: leaf_args }, count, typed) {
    const args = capture === undefined ? leaf_args : { ...leaf_args, [capture]: typed };
    const counted = count !== undefined && typeof count_rule === "object" ? { ...args, [count_rule.param]: count } : args;
    return { native, args: counted, times: count !== undefined && count_rule === "repeat" ? Math.min(count, MAX_NATIVE_REPEAT) : 1 };
  }

  // The register tokens go first in `keys`: the extension matches the whole text again and fills the register into the steps that take one.
  function forward(result, path, walk, win, on_reply, repeat) {
    const keys = path.join(" ");
    const register_tokens = result.register_keys_ === undefined ? [] : [REGISTER_PREFIX, ...result.register_keys_.slice(REGISTER_PREFIX.length)];
    let hold;
    const on_line_reply = (reply) => {
      if (hold) settle_hold(win, hold);
      on_reply?.(reply);
    };
    const opens_line = walk.line_keys.has(keys);
    const sent = core.send("run", { keys: [...register_tokens, ...path].join(" "), count: result.count ?? 0, ...(repeat && { repeat: 1 }) }, opens_line ? on_line_reply : on_reply);
    if (!sent.ok) core.log_once(`a key was not sent to DesertFox: ${sent.problem}`);
    else if (opens_line) hold = start_hold(win, walk.browser);
    return sent.ok;
  }

  // The key stays claimed whatever the start says, so a hint key never reaches the page there.
  function start_page_hints(result, path, context) {
    core.page_hints?.()?.start({ window: context.window, browser: context.browser, event: context.event, keys: path.join(" "), count: result.count ?? 0 });
    return true;
  }

  // The key stays claimed after the first, so a hint key never reaches the page while hints cannot run. A send that failed leaves the document unmarked, so the next hint key tries again.
  function notice_once(path, browser) {
    if (noticed.get(browser) === browser.innerWindowID) return true;
    const sent = core.send("run", { keys: path.join(" "), count: 0 });
    if (sent.ok) noticed.set(browser, browser.innerWindowID);
    else core.log_once(`a hint key was not sent to DesertFox: ${sent.problem}`);
    return true;
  }

  // The leave and send keys of insert mode, from the state's table. Without a table (an older extension) only the plain Escape leaves, as it always did.
  const insert_row_of = (context, token) => (context.insert_keys === undefined ? (token === "<Escape>" ? "mode.escape" : undefined) : context.insert_keys.get(token));

  // The key after `<C-r>`: one key names a register, as in vim, and any other key ends the wait and is consumed. The extension answers with the text of a text register only, and the page's frame script writes it into the field that still has the focus.
  const REGISTER_NAME = /^[A-Za-z"*+_/]$/;
  // The same cap as REGISTER_TEXT_CHARS in the protocol: the extension cuts the text, and a longer one is dropped here.
  const MAX_REGISTER_CHARS = 2000;
  const PASTE_MESSAGE = "desertfox-browser-module:paste";
  const PASTE_ARM_MESSAGE = "desertfox-browser-module:paste-arm";

  function paste_register(context, token) {
    const { window: win, browser } = context;
    paste_armed.delete(browser);
    if (!REGISTER_NAME.test(token)) return true;
    const inner = browser.innerWindowID;
    const tab_id = selected_tab_id(win);
    const sent = core.send("register.read", { tab_id, name: token }, (reply) => {
      if (!reply.ok || typeof reply.value !== "string" || [...reply.value].length > MAX_REGISTER_CHARS) return;
      // The user may have left the tab or the page while the extension read the register.
      try {
        if (browser.innerWindowID !== inner || selected_tab_id(win) !== tab_id) return;
        browser.messageManager.sendAsyncMessage(PASTE_MESSAGE, { inner, text: reply.value });
      } catch (_) {
        // A window that closed has nothing to paste into.
      }
    });
    if (!sent.ok) core.log_once(`a register was not asked for: ${sent.problem}`);
    return true;
  }

  // ---- Insert mode sequences in a text field, such as `jk` bound to `mode.escape` (the state's `insert_keys` rows with `keys`). The module cannot take a key back from a page, so it holds the first keys of a sequence itself and types them when the sequence breaks or the wait ends, as the page code does (docs/design/keys.md, "Insert mode sequences").
  // The module keeps no matcher walk for this: the insert table is a handful of paths, and holds, counts and which-key panels of the normal walk must not apply in a field.
  const HELD_ARM_MESSAGE = "desertfox-browser-module:held-arm";
  const HELD_TYPE_MESSAGE = "desertfox-browser-module:held-type";
  // Per window, the keys held now: { win, browser, inner, field, tokens, texts, timer, stop }. `texts` holds what each key types, "" for a named key or a chord.
  const insert_holds = new Map();

  // The text a key types: the character the user typed, so a non-Latin letter that matched as `j` types as itself.
  const typed_text_of = (event) => (event.ctrlKey || event.altKey || event.metaKey || [...event.key].length !== 1 ? "" : event.key);

  // Ends the hold without typing and returns it.
  function drop_held(win) {
    const hold = insert_holds.get(win);
    if (!hold) return undefined;
    insert_holds.delete(win);
    hold.stop();
    return hold;
  }

  const in_process_document = (browser) => (browser.isRemoteBrowser ? null : browser.contentDocument);

  // Types what a dropped hold kept, into the field the first key was held in and nowhere else. A page in this process takes the text at once: the key that broke the sequence reaches the page right after, and a message to its frame script would land after that key. A page of another process gets the message, which its frame script checks against the field it armed.
  // `then` is the printable key that broke the sequence on a page of another process. It rides in the same message and goes into whichever field has the focus, even when the held text is refused there.
  function type_held(hold, then = "") {
    const text = hold.texts.join("");
    const { win, browser } = hold;
    if ((text === "" && then === "") || win.closed || win.gBrowser.selectedBrowser !== browser || browser.innerWindowID !== hold.inner || !core.may_act(win)) return;
    try {
      const doc = in_process_document(browser);
      if (!doc) return void browser.messageManager.sendAsyncMessage(HELD_TYPE_MESSAGE, { inner: hold.inner, text, ...(then !== "" && { then }) });
      const field = core.deep_active(doc);
      if (field && field === hold.field && !field.readOnly && !field.disabled) doc.execCommand("insertText", false, text.replace(/[\p{Cc}\p{Cf}]/gu, ""));
    } catch (_) {
      // A page that went away has no field to type into.
    }
  }

  function flush_held(win) {
    const hold = drop_held(win);
    if (hold) type_held(hold);
  }

  function hold_keys(context, token, ms) {
    const { window: win, browser, event } = context;
    let hold = insert_holds.get(win);
    if (!hold) {
      const end = () => drop_held(win);
      hold = { win, browser, inner: browser.innerWindowID, field: event.originalTarget, tokens: [], texts: [], timer: undefined };
      hold.stop = () => {
        win.clearTimeout(hold.timer);
        win.gBrowser.tabContainer.removeEventListener("TabSelect", end);
        win.removeEventListener("deactivate", end);
      };
      win.gBrowser.tabContainer.addEventListener("TabSelect", end);
      win.addEventListener("deactivate", end);
      insert_holds.set(win, hold);
      try {
        browser.messageManager.sendAsyncMessage(HELD_ARM_MESSAGE, { inner: hold.inner });
      } catch (_) {
        // A page that went away has no field to remember.
      }
    }
    if (token !== undefined) {
      hold.tokens.push(token);
      hold.texts.push(typed_text_of(event));
    }
    win.clearTimeout(hold.timer);
    if (ms !== undefined && hold.tokens.length > 0) {
      const mine = hold;
      hold.timer = win.setTimeout(() => insert_holds.get(win) === mine && flush_held(win), ms);
    }
  }

  const is_path_start = (seqs, path) => seqs.some((row) => row.keys.length > path.length && path.every((key, index) => row.keys[index] === key));
  const sequence_ending = (seqs, path) => seqs.find((row) => row.keys.length === path.length && row.keys.every((key, index) => key === path[index]));

  // A key in a field, against the sequences. Undefined when the key is no part of one, so the other rows decide. True when a held or finished sequence spent the key. A key that breaks a sequence types the held keys first and then goes on as a key of its own: false for the page, or whatever its row does.
  function insert_sequence_key(context, token) {
    const { window: win, browser } = context;
    const seqs = context.insert_seqs;
    let hold = insert_holds.get(win);
    // The tab, the document or the field changed since the first key was held, so the held keys belong to a place the user has left. A key's target is the field itself on a page in this process and the tab's browser on a page of another process, where the frame script checks the field when it types.
    if (hold && (hold.browser !== browser || hold.inner !== browser.innerWindowID || hold.field !== context.event.originalTarget)) {
      drop_held(win);
      hold = undefined;
    }
    if (!seqs?.length) {
      drop_held(win);
      return undefined;
    }
    if (hold && token === "<Backspace>") {
      hold.tokens.pop();
      hold.texts.pop();
      if (hold.tokens.length === 0) drop_held(win);
      else hold_keys(context, undefined, context.insert_timeout_ms);
      return true;
    }
    const path = [...(hold?.tokens ?? []), token];
    const ended = sequence_ending(seqs, path);
    if (ended) {
      const kept = drop_held(win);
      if (run_insert_id(context, ended.id)) return true;
      // The command could not run here (a field that keeps its focus), so the keys are text.
      if (kept) type_held(kept);
      return false;
    }
    if (is_path_start(seqs, path)) {
      hold_keys(context, token, context.insert_timeout_ms);
      return true;
    }
    if (!hold) return undefined;
    const broken = drop_held(win);
    const text = typed_text_of(context.event);
    // A page of another process reads a printable key before the message lands, so the key goes in the message, behind the held text, and never to the page.
    if (text !== "" && !in_process_document(browser) && !is_path_start(seqs, [token]) && insert_row_of(context, token) === undefined) {
      type_held(broken, text);
      return true;
    }
    type_held(broken);
    if (is_path_start(seqs, [token])) {
      hold_keys(context, token, context.insert_timeout_ms);
      return true;
    }
    return undefined;
  }

  function reset_walk(win) {
    reset_normal_walk(win);
    drop_held(win);
  }

  // The normal-mode walk and a line key's hold only. A key in a field goes on from here with the keys of an insert sequence still held.
  function reset_normal_walk(win) {
    walks.delete(win);
    end_unclaimed_hold(win);
  }

  // A key in insert mode, with or without a field. A leave key ends the mode and drops the focus from a field, and the key is consumed, as in a web page. Every other key goes to the page.
  function insert_key(context, token) {
    const row = insert_row_of(context, token);
    // As on a web page, an Escape no row binds still leaves insert mode, and the page gets the key.
    if (row === undefined && token === "<Escape>") {
      set_flag(inserted, context.browser, false);
      return false;
    }
    return row !== undefined && run_insert_id(context, row);
  }

  // What the insert table's command does, for a key of one token or the last key of a sequence. True when the key is spent.
  function run_insert_id(context, id) {
    if (id === "mode.escape") {
      if (!is_inserted(context.browser)) return core.blur_field(context);
      set_flag(inserted, context.browser, false);
      if (context.in_field) core.blur_field(context);
      reset_walk(context.window);
      return true;
    }
    if (id === "help.whichkey") return show_which_key(context);
    return id === "page.send_key" && core.send_escape(context);
  }

  // The tab's mode for the first key of a walk whose caller asks for it (`modes`), as `take_key` reads it on a page: true when the mode took the key, false when the key passes to Firefox, undefined in normal mode.
  function mode_key(context, token) {
    const { browser } = context;
    if (is_pass_armed(browser)) {
      set_flag(pass_armed, browser, false);
      return false;
    }
    if (is_inserted(browser)) return insert_key(context, token);
    if (!is_ignored(browser)) return undefined;
    if (token !== IGNORE_TOGGLE_KEY) return false;
    set_flag(ignored, browser, false);
    return true;
  }

  // A key while a line key's hold is on: it goes to the line's text, and Escape ends the hold. Undefined when no hold takes the key.
  function line_hold_key(win, browser, event) {
    const hold = holds.get(win);
    if (!hold) return undefined;
    // A load in the tab made a new document: its keys are its own, not the old line's.
    if (hold.browser === browser && hold.inner !== browser.innerWindowID) {
      end_hold(win);
      return undefined;
    }
    if (hold.browser === browser && event.key !== "Escape") {
      hold_key(hold, event);
      return true;
    }
    if (event.key === "Escape") {
      cancel_line(win, hold);
      return true;
    }
    end_hold(win);
    return undefined;
  }

  // The key goes to Firefox when nothing draws the list. A user who binds a plain character here loses that character in a field, as on a web page.
  function show_which_key(context) {
    return core.show_root_list(context.window) === true;
  }

  function take_key(context) {
    const { window: win, browser, event, tree } = context;
    const token = event_to_token(event);
    if (token === null) return undefined;
    if (token === "<Escape>" && stop_replay(win, browser, event)) return true;
    // A key outside a field ends the wait: the user left the field.
    paste_armed.delete(browser);
    drop_held(win);
    const held = line_hold_key(win, browser, event);
    if (held !== undefined) return held;
    // <C-v>: the next key goes to the page, and a count or half-typed sequence before it is dropped. The one-shot chord too, as on a web page.
    if (is_pass_armed(browser)) {
      end_once(win);
      set_flag(pass_armed, browser, false);
      walks.delete(win);
      return false;
    }
    // Ahead of the other mode branches, so the one-shot runs from insert and ignore mode too, and the mode stays.
    const once = once_key(context, token);
    if (once !== undefined) return once;
    if (is_inserted(browser)) return insert_key(context, token);
    if (is_ignored(browser)) {
      if (token !== IGNORE_TOGGLE_KEY) return false;
      set_flag(ignored, browser, false);
      return true;
    }
    const text = tree === undefined ? "" : tree_text(tree);
    const walk = text === "" ? undefined : walk_for(win, browser, text, hint_notice_of(browser, win));
    if (hold_for_replay(context, walk, token)) return true;
    // With no tree the single-key rows decide, and a row wins over the module's own keys as a tree binding does.
    if (!walk && context.row_runs) return undefined;
    const idle = walk === undefined || walk.pending === undefined;
    // The tree wins over the module's own keys, so a user who binds them gets the binding.
    if (idle && token === IGNORE_TOGGLE_KEY && !walk?.matcher.binds_after_("normal", [], token)) {
      set_flag(ignored, browser, true);
      return true;
    }
    if (idle && token === ADDRESS_BAR_KEY && !walk?.matcher.binds_after_("normal", [], token)) return open_address_bar(win, OMNIBOX_PREFIX).ok;
    if (!walk) return undefined;

    // The key that opened a hold repeats while it is down, and the matcher would take the repeat as the Space that ends the hold.
    if (event.repeat && walk.held && token === "<Space>") return true;
    const { result, path } = advance(walk, token);
    if (result.kind_ === "pending") return true;
    // The Space that ends a hold is spent, so it does not scroll the page.
    if (result.kind_ === "no_match") return result.ended_ === true;
    if (result.kind_ !== "match") return false;
    return run_leaf(result, path, walk, context, token);
  }

  // One key of a walk. Inside a hold the matcher's `keys` drop the leaf, so the walk's typed group is used. Elsewhere the keys of the binding alone come from the matcher, which drops a broken prefix when it retries the key as a first key.
  function advance(walk, token) {
    const result = walk.matcher.feed("normal", token);
    const path = result.kind_ !== "match" ? [] : result.held_ !== undefined ? [...walk.typed, token] : result.keys.slice(String(result.count ?? "").length + (result.register_keys_?.length ?? 0));
    walk.pending = undefined;
    walk.held = result.held_ !== undefined;
    walk.typed = (result.kind_ === "pending" ? result.typed_ : result.held_) ?? [];
    // In a hold the group stays after each leaf, so its panel stays up.
    if (result.kind_ === "pending" || (result.kind_ === "match" && walk.held)) walk.pending = { keys: [...walk.typed], ...(result.count !== undefined && { count: result.count }), ...(walk.held && { held: true }) };
    return { result, path };
  }

  // A counted tab switch goes to the extension, whose one call lands on the target tab with Firefox's own rules (hidden tabs, collapsed groups, wrap). A loop of native switches stops at MAX_NATIVE_REPEAT and selects every tab on the way.
  // It is sent as any forwarded key is: no second send and no native run, whatever the answer. A key typed before the answer races it as it does behind every forwarded key.
  const FORWARDED_COUNT_KEYS = new Set(["tab.next", "tab.prev"]);
  const forwards_count = (leaf, result, walk) => typeof leaf === "object" && leaf !== null && FORWARDED_COUNT_KEYS.has(leaf.native) && result.count > 1 && result.register_keys_ === undefined && walk.caller?.run_native === undefined;

  // Returns whether the leaf ran, or was spent on purpose.
  function run_leaf(result, path, walk, context, token, on_reply) {
    const leaf = result.leaf.scope;
    if (forwards_count(leaf, result, walk)) return forward(result, path, walk, context.window, on_reply, context.event.repeat === true);
    if (leaf === "forward") {
      if (walk.caller?.forward?.(path.join(" "), result.count ?? 0, result.register_keys_ !== undefined) === true) return true;
      // Find is refused in private tabs, so Firefox keeps the key and its quick find works there.
      if (walk.find_keys.has(path.join(" ")) && PrivateBrowsingUtils.isWindowPrivate(context.window)) return false;
      // Without the tree's flag the extension takes no register, so the keys do nothing as before.
      if (result.register_keys_ !== undefined && !walk.sends_register) return true;
      return forward(result, path, walk, context.window, on_reply, context.event.repeat === true);
    }
    // A hint key with a register does nothing, as before: a hint yank takes no register on a locked page.
    if (result.register_keys_ !== undefined && (leaf === NOTICE_LEAF || leaf === PAGE_HINT_LEAF)) return true;
    if (leaf === NOTICE_LEAF) return notice_once(path, context.browser);
    if (leaf === PAGE_HINT_LEAF && walk.caller?.hint_start) {
      walk.caller.hint_start(path.join(" "), result.count ?? 0, context.event);
      return true;
    }
    if (leaf === PAGE_HINT_LEAF) return start_page_hints(result, path, context);
    // A caller's own runner (the print dialog) runs the leaf away from the tab, so it records nothing.
    const records = walk.caller?.run_native === undefined && (PrivateBrowsingUtils.isWindowPrivate(context.window) ? walk.records_private_keys : walk.records_keys);
    // Read before the leaf runs: J selects the next tab, and the extension matches the keys by the rules of the page they were typed on.
    const tab_id = records ? typed_on_tab(context.window) : undefined;
    const ran = run_native(leaf, result, context, token, walk.caller?.run_native);
    if (ran && tab_id !== undefined && captures(leaf, token)) report_step(result, path, context, tab_id);
    return ran;
  }

  // The key still runs: a lost step must not turn into a refused key.
  const recorded_tab_id = (tab) => {
    try {
      return tab_id_of(tab);
    } catch (error) {
      core.log_once(`a key was not recorded in the macro: ${error}`);
      return undefined;
    }
  };
  const typed_on_tab = (win) => recorded_tab_id(win.gBrowser.selectedTab);

  // While a macro records in the window's privacy (the tree's `records_keys` or `records_private_keys`), each native leaf that ran goes to the extension as a `macro.step`, which rebuilds the steps from its own keymap. Only the first press counts, as on a web page, and at most MACRO_STEPS_PER_SECOND a second.
  const MACRO_STEPS_PER_SECOND = 20;
  let macro_window = { at: 0, sent: 0 };
  function take_macro_slot() {
    const now = Date.now();
    if (now - macro_window.at >= 1000) macro_window = { at: now, sent: 0 };
    if (macro_window.sent >= MACRO_STEPS_PER_SECOND) return false;
    macro_window.sent += 1;
    return true;
  }
  function report_step(result, path, context, tab_id) {
    if (context.event.repeat || result.register_keys_ !== undefined || !take_macro_slot()) return;
    const sent = core.send("macro.step", { keys: path.join(" "), count: result.count ?? 0, tab_id });
    if (!sent.ok) core.log_once(`a key was not recorded in the macro: ${sent.problem}`);
  }

  // A key of a mode feature's own row ran (the media mode's `l`). The feature owns its prefix, count and fallthrough, so the extension only finds the row's leaf in its keymap's mode. The first press only, in the same window of MACRO_STEPS_PER_SECOND as the native keys.
  // The tab is the one the key was typed on, read from its <browser>, so a row that switched tabs still records by the page it ran on.
  function report_mode_step(win, browser, mode, keys, count, event) {
    if (event?.repeat || !MACRO_MODES.includes(mode) || !Array.isArray(keys) || keys.length === 0 || keys.length > MAX_SEQUENCE_KEYS || !keys.every(is_key_token)) return;
    if (!Number.isInteger(count) || count < 0 || count > MAX_COUNT) return;
    const tree = core.walk_tree(win);
    if ((PrivateBrowsingUtils.isWindowPrivate(win) ? tree?.records_private_keys : tree?.records_keys) !== true) return;
    const tab_id = recorded_tab_id(win.gBrowser.getTabForBrowser(browser));
    if (tab_id === undefined || !take_macro_slot()) return;
    const sent = core.send("macro.mode_step", { mode, keys: keys.join(" "), count, tab_id });
    if (!sent.ok) core.log_once(`a mode key was not recorded in the macro: ${sent.problem}`);
  }
  core.share_macro_report?.(report_mode_step);

  // One key sequence of the selected tab's tree, fed from a place that holds the window's keys itself: the sidebar's one-shot prefix and its e group. The core's `key_walk` hands it out.
  // It is the page's walk, so counts, registers, Space holds and the which-key prefix panels work as on a locked page. Hint keys are no leaves here unless `hint_leaves` asks: they bind nothing, and the caller says why.
  // With `hint_leaves` they act as on the page, for the locked page's own one-shot.
  // `on_line_taken` runs when the extension takes the text of the walk's line hold for a line it opens in the page (`held_keys.take`).
  // A caller that runs the walk outside the tab's page (the print dialog) can take over three of its leaves. `run_native(id, args, context)` runs a native leaf in place of the core's `run_command`.
  // `modes: true` lets the tab's insert, ignore and pass-next modes take the first key, as on the page, so a feed in such a mode gives "mode" (with `taken`) and runs no leaf.
  // `forward(keys, count, has_register)` sees a forward leaf before it goes to the extension, with a register typed before it too, and returns true when it ran the leaf itself or spent it. `hint_start(keys, count, event)` makes the hint keys leaves that call it, with `hint_paths` as more such key paths, and the key stays claimed.
  // `return_focus_to` is the element that had the focus as the sequence began. After the leaf the focus goes back to it (`return_focus`): a native leaf at once, a forwarded one when the extension answers.
  // A leaf on the state's `focus_keys` or one that opens the line leaves the focus where it went, and so does an answer that comes once the sequence was cancelled or a newer one started.
  // feed(event) gives { kind }: "pending" for a key that goes on, "ran" (with `keys`, `forward` for a leaf the extension runs, and `held` while a hold keeps the group open), "line" after a key that opens the command line,
  // "held" for a key typed while the line opens, which goes to the line's text, "none" (with `keys`, the binding's tokens typed) for a key that binds nothing, and "ended" once the walk is over without a leaf: a Space that ended a hold, or a reset, a tab switch or a load since.
  function once_walk({ window: win, browser, tree }, { group, on_reply, on_line_taken, hint_leaves, return_focus_to, run_native: native_runner, forward: forward_hook, hint_start, hint_paths, modes } = {}) {
    const text = tree === undefined ? "" : tree_text(tree);
    if (text === "") return undefined;
    reset_walk(win);
    const caller_hints = typeof hint_start === "function";
    const walk = new_walk(win, browser, text, caller_hints ? PAGE_HINTS : hint_leaves === true ? hint_notice_of(browser, win) : undefined, caller_hints ? hint_paths : undefined);
    walk.once = true;
    walk.caller = {
      ...(typeof native_runner === "function" && { run_native: native_runner }),
      ...(typeof forward_hook === "function" && { forward: forward_hook }),
      ...(caller_hints && { hint_start }),
    };
    // The binding's own tokens, for the refusal: a count or register prefix leaves no tokens in the matcher's group.
    const binding_tokens = [];
    let line_hold;
    // `finished`: the leaf ran and no hold keeps the group open. An end before that cancels the sequence.
    let finished = false;
    let cancelled = false;
    // The user's own mouse press moves the focus on purpose, so a return that was due before it must not undo it. `user_presses` counts them, and a send keeps the count it saw. `pending_returns` keeps the listener on only while a return waits.
    let user_presses = 0;
    let pending_returns = 0;
    const on_user_press = (event) => void (event.isTrusted && user_presses++);
    // A walk that ended at its leaf still waits for the answer, so its end cannot stop the listener. The answer settles it: the core fails a call that waits past its cap, and a newer walk stops this one. A replaced walk's next key is "ended" before any send, so it never listens again.
    const watch_presses = () => {
      if (pending_returns++ === 0) win.addEventListener("mousedown", on_user_press, true);
    };
    const unwatch_presses = () => {
      pending_returns = 0;
      win.removeEventListener("mousedown", on_user_press, true);
    };
    const settle_return = () => --pending_returns <= 0 && unwatch_presses();
    const may_return_focus = () => return_focus_to !== undefined && latest_once_walks.get(win) === handle && !cancelled;
    const return_focus_soon = (presses) =>
      win.setTimeout(() => {
        if (may_return_focus() && presses === user_presses) return_focus(win, return_focus_to, browser, walk.inner);
        settle_return();
      }, 0);
    // Each send decides for itself, so in a Space hold the late answer to a `focus_keys` leaf moves no focus after a later leaf.
    const reply_for = (refocus) => {
      const presses = user_presses;
      return (reply) => {
        on_reply?.(reply);
        if (!refocus) return;
        if (may_return_focus()) return_focus_soon(presses);
        else settle_return();
      };
    };
    const still_on_its_page = () => walks.get(win) === walk && win.gBrowser.selectedBrowser === browser && browser.innerWindowID === walk.inner;
    function feed(event) {
      if (line_hold !== undefined) {
        // Once the line took its text, keys still wait for it. A reset, a tab switch or the hold's time ends the wait.
        const holding = holds.get(win) === line_hold;
        if (!still_on_its_page() || (!holding && !line_hold.taken)) return { kind: "ended" };
        if (holding && event.key === "Escape") cancel_line(win, line_hold);
        else if (holding) hold_key(line_hold, event);
        return { kind: "held" };
      }
      const token = event_to_token(event);
      if (token === null) return { kind: "pending" };
      if (!still_on_its_page()) return { kind: "ended" };
      if (event.repeat && walk.held && token === "<Space>") return { kind: "pending" };
      if (modes === true && walk.pending === undefined) {
        // Escape always leaves insert mode here and is spent: the page's rule passes an unbound Escape on, which in a dialog would close it.
        const insert_keys = { get: (key) => core.insert_row?.(win, key) ?? (key === "<Escape>" ? "mode.escape" : undefined) };
        const taken = mode_key({ window: win, browser, tab: win.gBrowser.getTabForBrowser(browser), event, in_field: false, insert_keys }, token);
        if (taken !== undefined) return { kind: "mode", taken: taken === true };
      }
      const { result, path } = advance(walk, token);
      if (result.kind_ !== "pending" || result.typed_.length > 0) binding_tokens.push(token);
      if (result.kind_ === "pending") return { kind: "pending" };
      if (result.kind_ !== "match") return result.ended_ === true ? { kind: "ended" } : { kind: "none", keys: binding_tokens.join(" ") };
      const context = { window: win, browser, tab: win.gBrowser.getTabForBrowser(browser), event };
      const keys = path.join(" ");
      const forward = result.leaf.scope === "forward" || forwards_count(result.leaf.scope, result, walk);
      const refocus = forward && !walk.line_keys.has(keys) && !core.focus_keys(win).includes(keys);
      const returns = return_focus_to !== undefined && (refocus || !forward);
      if (returns) watch_presses();
      if (!run_leaf(result, path, walk, context, token, reply_for(refocus))) {
        if (returns) settle_return();
        return { kind: "ended" };
      }
      if (forward && walk.line_keys.has(keys) && holds.get(win)?.browser === browser) {
        line_hold = holds.get(win);
        line_hold.on_taken = on_line_taken;
        finished = true;
        return { kind: "line", keys };
      }
      finished = !walk.held;
      if (!forward && return_focus_to !== undefined) return_focus_soon(user_presses);
      return { kind: "ran", keys, held: walk.held, forward };
    }
    // The line's hold outlives the walk: the line takes its text when it opens.
    const end = () => {
      if (!finished) {
        cancelled = true;
        unwatch_presses();
      }
      if (walks.get(win) === walk) walks.delete(win);
    };
    const handle = { feed, end, stop_watching: unwatch_presses };
    if (group !== undefined) {
      binding_tokens.push(group);
      if (advance(walk, group).result.kind_ !== "pending") {
        end();
        return undefined;
      }
    }
    // A newer walk takes over the window's focus return, so the older one stops listening.
    latest_once_walks.get(win)?.stop_watching();
    latest_once_walks.set(win, handle);
    return handle;
  }

  // Per window, the one-shot walk started last, even one that has ended.
  const latest_once_walks = new WeakMap();

  // The focus goes back to `element`, unless the leaf put it in a text field, the user left the window, the module may no longer act there, or `element` is in a page or a docked toolbox that is no longer shown.
  function return_focus(win, element, browser, inner) {
    if (!element?.isConnected || win.closed || Services.focus?.activeWindow !== win || !core.may_act(win)) return;
    const in_page = element === browser || element.ownerDocument?.defaultView?.browsingContext?.top?.embedderElement === browser;
    if (in_page && (win.gBrowser.selectedBrowser !== browser || browser.innerWindowID !== inner)) return;
    if (!in_page && win.gBrowser.selectedBrowser !== browser && docked_in_tab(win, element, browser)) return;
    const now = core.focused_element(win);
    if (now === element || core.is_field(now) || core.ime_in_field(win) || typeof element.focus !== "function") return;
    element.focus();
  }

  // Whether `element` sits in a toolbox docked in the tab of `browser`, which hides with that tab: the outermost frame above it is in the tab's browser container.
  function docked_in_tab(win, element, browser) {
    let frame = null;
    let doc = element.ownerDocument;
    for (let depth = 0; doc && depth < 8; depth++) {
      const above = doc.defaultView?.frameElement ?? doc.defaultView?.browsingContext?.embedderElement;
      if (!above) break;
      frame = above;
      doc = above.ownerDocument;
    }
    return frame !== null && win.gBrowser.getBrowserContainer?.(browser)?.contains(frame) === true;
  }

  // ---- The one-shot normal command on a locked page. Its chord (`mode.normal_once`, the state's `normal_once_keys`) arms one key sequence of the page's walk, from `core.key_walk`, in a text field too.
  // Only the user's own keydown arms it, never a request, so nothing else can make a field give up its keys. The arm is bound to the window, the tab and its document, and it ends on its own, so a key typed much later is the page's again.
  const ONCE_IDLE_MS = 3000;
  // Per window: the walk, the tab browser and document it was armed on, the chords that end it, and whether a field had the focus.
  const onces = new Map();

  function end_once(win) {
    const once = onces.get(win);
    if (!once) return;
    onces.delete(win);
    once.stop();
    once.walk.end();
  }

  function once_timer(win, once) {
    win.clearTimeout(once.timer);
    once.timer = win.setTimeout(() => onces.get(win) === once && end_once(win), ONCE_IDLE_MS);
  }

  // `on_key` in the core already let only a trusted keydown through, and none the module sent itself or an input method is composing.
  function arm_once(context, token) {
    const { window: win, browser, event } = context;
    if (!event.isTrusted || event.repeat || typeof core.key_walk !== "function" || typeof core.normal_once_keys !== "function") return false;
    const chords = core.normal_once_keys(win);
    if (!chords.includes(token) || core.keys_held_by(win) !== undefined || win.gBrowser.selectedBrowser !== browser) return false;
    const once = { browser, inner: browser.innerWindowID, chords, in_field: context.in_field };
    once.walk = core.key_walk(win, { hint_leaves: true, once: true, return_focus_to: core.focused_element?.(win) });
    if (!once.walk) return false;
    paste_armed.delete(browser);
    const end = () => onces.get(win) === once && end_once(win);
    win.gBrowser.tabContainer.addEventListener("TabSelect", end);
    win.addEventListener("deactivate", end);
    once.stop = () => {
      win.clearTimeout(once.timer);
      win.gBrowser.tabContainer.removeEventListener("TabSelect", end);
      win.removeEventListener("deactivate", end);
    };
    onces.set(win, once);
    once_timer(win, once);
    return true;
  }

  // The chord's keydown is spent but goes on with its default prevented, so neither the page nor the Firefox shortcut acts on it. Firefox's menu bar must see a key after Alt, or it reads Alt as pressed alone and opens.
  function chord_spent(event) {
    event.preventDefault();
    return false;
  }

  // The chord arms the one-shot, and while it is armed every key goes to its walk and none to the page. Undefined for a key that neither arms nor meets an arm.
  function once_key(context, token) {
    const { window: win, browser, event } = context;
    const armed = onces.get(win);
    if (armed && (armed.browser !== browser || armed.inner !== browser.innerWindowID)) end_once(win);
    const once = onces.get(win);
    if (!once) return arm_once(context, token) ? chord_spent(event) : undefined;
    if (once.chords.includes(token)) {
      // The auto-repeat of the chord that armed it ends nothing.
      if (!event.repeat) end_once(win);
      return chord_spent(event);
    }
    if (token === "<Escape>") {
      end_once(win);
      return true;
    }
    const step = once.walk.feed(event);
    if (step.kind === "pending") {
      once_timer(win, once);
      return true;
    }
    if (step.kind === "ran") {
      if (step.held) once_timer(win, once);
      else end_once(win);
      return true;
    }
    // After a line key the line's own hold goes on and takes the keys typed until the line opens.
    end_once(win);
    // A key the tree lacks goes out as a `run`, so the extension says why it does not run here. Not from a text field: the key is a character the user typed there, and it must reach neither the extension nor a refusal toast.
    if (step.kind === "none" && !once.in_field && !context.in_field) {
      const refused = core.send("run", { keys: step.keys, count: 0 });
      if (!refused.ok) core.log_once(`a key was not sent to DesertFox: ${refused.problem}`);
    }
    return true;
  }

  // Keys in a field. The core calls this, not `key`, while a text field has the focus, because the page types there. It returns true for a key it took, and false to leave the key to the page, which is the default for every key.
  // Only the insert table's rows, a line key's hold and the one-shot are taken here: the leave key blurs the field and a send key sends the page a plain Escape. The walk resets, as a key the guards refuse resets it, so a half-typed sequence never ends in a field.
  function field_key(context) {
    const { window: win, browser, event } = context;
    const token = event_to_token(event);
    if (token === null) return undefined;
    // The field still gets its Escape, as on a web page, where the field's keys are never held.
    if (token === "<Escape>") stop_replay(win, browser, event);
    // Another feature holds every key of the window, Escape included.
    if (core.keys_held_by(win) !== undefined) {
      reset_walk(win);
      end_once(win);
      return false;
    }
    const held = line_hold_key(win, browser, event);
    if (held !== undefined) return held;
    // The key that ends pass-next goes to the page, as every key does here, the one-shot chord too.
    if (is_pass_armed(browser)) {
      reset_walk(win);
      end_once(win);
      set_flag(pass_armed, browser, false);
      return false;
    }
    const once = once_key(context, token);
    if (once !== undefined) return once;
    reset_normal_walk(win);
    if (is_ignored(browser)) {
      drop_held(win);
      // As on a web page, the ignore leave key ends the mode in a field too.
      if (token !== IGNORE_TOGGLE_KEY) return false;
      set_flag(ignored, browser, false);
      return true;
    }
    // The register name after <C-r> is not a sequence key, as on a web page. No hold exists here, since <C-r> broke any before it.
    if (is_paste_armed(browser)) {
      drop_held(win);
      return paste_register(context, token);
    }
    const sequenced = insert_sequence_key(context, token);
    if (sequenced !== undefined) return sequenced;
    if (insert_row_of(context, token) === "register.paste") {
      paste_armed.set(browser, browser.innerWindowID);
      // The frame script keeps the field that has the focus now, so the text lands there or nowhere.
      try {
        browser.messageManager.sendAsyncMessage(PASTE_ARM_MESSAGE, { inner: browser.innerWindowID });
      } catch (_) {
        // A page that went away has no field to remember.
      }
      return true;
    }
    if (is_inserted(browser)) return insert_key(context, token);
    const row = insert_row_of(context, token);
    return row !== undefined && run_insert_id(context, row);
  }

  function pending_in(win) {
    const walk = walks.get(win);
    const browser = win?.gBrowser?.selectedBrowser;
    if (!walk?.pending || walk.browser !== browser || walk.inner !== browser.innerWindowID) return undefined;
    return { keys: [...walk.pending.keys], ...(walk.pending.count !== undefined && { count: walk.pending.count }), ...(walk.pending.held && { held: true }) };
  }

  // The text goes into the field and nothing else happens: the user reads it, edits it and presses Enter. It is never submitted here.
  // It can hold the selection or clipboard text a prompt takes, so it starts no query. Setting `value` only sets the field (UrlbarInputBase setValue fires no input event).
  // `search(text)` would fire one, and the query it starts reaches the remote search suggestions (UrlbarProviderSearchSuggestions does not skip an omnibox keyword).
  function open_address_bar(win, text) {
    const bar = win?.gURLBar;
    if (!bar || typeof bar.focus !== "function") return { ok: false, error: "This Firefox has no address bar to open" };
    bar.focus();
    bar.value = (text + take_line_text(win)).replace(/[\p{Cc}\p{Cf}]/gu, "");
    return { ok: true };
  }

  // The window with the focus: the key that asked came from it. `may_act` holds the pref, the toolbar switch and private window access.
  function focused_window() {
    const win = Services.focus?.activeWindow;
    if (!win || win.closed || win.document?.documentElement?.getAttribute("windowtype") !== "navigator:browser" || !core.may_act(win)) return undefined;
    return win;
  }

  const tab_id_of = (tab) => ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs").ExtensionParent.apiManager.global.tabTracker.getId(tab);
  const selected_tab_id = (win) => tab_id_of(win.gBrowser.selectedTab);

  core.define_command("page.stop", { args: {}, run: ({ browser }) => browser.stop() });
  core.define_command("mode.insert", { args: {}, run: ({ window, browser }) => enter_mode(window, browser, inserted) });
  core.define_command("mode.pass_next", { args: {}, run: ({ window, browser }) => enter_mode(window, browser, pass_armed) });
  core.define_command("mode.set", { args: { mode: { type: "enum", values: ["ignore", "insert"] } }, run: ({ window, browser, args }) => enter_mode(window, browser, args.mode === "insert" ? inserted : ignored) });
  // The start of a typed `:mode` line (`mode.start`), which has no key press to run the mode's command from. The extension sends this request only from the run of a line its command line panel ended, as it does `page_hints.start_line`.
  // The module checks what a key press shows instead: the tab is the selected one of the window in front. The line's panel closes as the line ends and holds the focus until it does, so the start waits for the panel to go, then puts the focus on the page, which caret mode reads.
  const LINE_PANEL_ID = "desertfox-cmdline-panel";
  const LINE_PANEL_WAIT_MS = 1000;
  function line_panel_closed(win) {
    return new Promise((resolve) => {
      const panel = win.document.getElementById(LINE_PANEL_ID);
      if (!panel || panel.state === "closed") return resolve();
      const done = () => {
        panel.removeEventListener("popuphidden", done);
        win.clearTimeout(timer);
        resolve();
      };
      const timer = win.setTimeout(done, LINE_PANEL_WAIT_MS);
      panel.addEventListener("popuphidden", done);
    });
  }
  core.register_kind("mode.start", async ({ tab_id, mode }) => {
    // The request check lets only a mode of START_MODES through, so the entry exists.
    const entry = START_MODE_ENTRIES[mode];
    const asked = shown_tab(tab_id);
    if (!asked.ok) return asked;
    const { win, tab } = asked;
    await line_panel_closed(win);
    const shown = shown_tab(tab_id);
    if (!shown.ok || shown.win !== win || Services.focus.activeWindow !== win) return { ok: false, error: "The tab is no longer selected" };
    const browser = tab.linkedBrowser;
    const visual = entry.native !== "mode.set";
    // Caret and visual mode run on a parent-process about: page only, and their command stays silent anywhere else.
    const page = browser.currentURI?.scheme === "about" ? browser.contentWindow?.document : undefined;
    if (visual && !page) return { ok: false, error: "Caret and visual mode do not run on this page" };
    browser.focus();
    // The panel gave the focus back to the field it opened from (the search box of about:preferences and about:config), and a mode refuses to start in a field.
    if (visual) {
      const field = core.deep_active(page);
      if (core.is_field(field)) field.blur();
    }
    if (core.run_command(entry.native, entry.args, { window: win, browser, tab, repeat: false, instant: true }) === false) return { ok: false, error: "That mode does not start here" };
    // The command stays silent when it cannot start (no text to start on, a field that kept the focus).
    return visual && core.mode_owner(win) === undefined ? { ok: false, error: "The mode did not start on this page" } : { ok: true };
  });
  // The extension asks for it after a one-shot key that opens the command line in a page with DesertFox's page code, where the line opens without the module. Only the window in front, and only the text a line key's hold kept.
  // The line then opens in the page, so the one-shot walk that held the keys lets the window go (`on_line_taken`).
  core.register_kind("held_keys.take", () => {
    const win = focused_window();
    if (!win) return { ok: true, value: "" };
    const hold = holds.get(win);
    const typed = take_line_text(win);
    hold?.on_taken?.();
    return { ok: true, value: typed };
  });
  core.register_kind("address_bar.open", ({ text, tab_id }) => {
    const win = focused_window();
    if (!win) return { ok: false, error: "No Firefox window has the focus" };
    // The user switched windows or tabs after the key: the text belongs to the tab that asked.
    if (tab_id !== undefined && selected_tab_id(win) !== tab_id) return { ok: false, error: "The tab that asked is no longer selected" };
    return open_address_bar(win, OMNIBOX_PREFIX + text);
  });
  // One native step of a macro replay on a tab with no DesertFox page code. The extension found the keys in its own keymap for the page, and they run only when they reach a native leaf of this module's tree for the tab, so a request runs nothing the tab's own keys do not.
  // The step scrolls at once, as a replay step does on a web page, so a mark after it saves where it ended, and it still counts as a first press, so `gg` pushes its jump. It sends no `macro.step`, because a replay records nothing.
  // Each run that returns a promise (a mark or jump key) is awaited before the next and before the answer, so the next step never overtakes it, and its refusal is the answer's error.
  core.register_kind("macro.replay_step", async ({ tab_id, keys, count }) => {
    const shown = shown_tab(tab_id);
    if (!shown.ok) return shown;
    const { win, tab } = shown;
    const tree = core.walk_tree(win);
    const text = tree === undefined ? "" : tree_text(tree);
    const tokens = keys.split(" ");
    if (text === "" || tokens.length > MAX_SEQUENCE_KEYS || count < 0 || count > MAX_COUNT) return { ok: false, error: "The keys do not run here" };
    const matcher = create_matcher(matcher_keymap_of(JSON.parse(text)));
    for (const [index, token] of tokens.entries()) {
      const result = matcher.feed("normal", token);
      const last = index === tokens.length - 1;
      if (!last && result.kind_ === "pending" && result.count === undefined && result.held_ === undefined) continue;
      const leaf = result.kind_ === "match" ? result.leaf.scope : undefined;
      const native = last && result.count === undefined && result.held_ === undefined && result.keys?.length === tokens.length && typeof leaf === "object" && leaf !== null && typeof leaf.native === "string";
      if (!native || !captures(leaf, token)) break;
      const call = native_call(leaf, count === 0 ? undefined : count, token);
      for (let time = 0; time < call.times; time++) {
        const ran = core.run_command(call.native, call.args, { window: win, browser: tab.linkedBrowser, tab, repeat: false, instant: true });
        const settled = typeof ran?.then === "function" ? await ran : ran;
        if (settled === false) return { ok: false, error: "The step did not run" };
        if (settled?.ok === false) return { ok: false, error: typeof settled.error === "string" ? settled.error : "The step did not run" };
      }
      return { ok: true };
    }
    return { ok: false, error: "The keys do not run here" };
  });

  // One mode key step of a macro replay on a tab with no DesertFox page code. The extension sends the row of each mode that runs the step, and only the feature whose mode holds the window runs one, its own row of the mode it is in. No command id crosses, and the feature runs nothing its own table does not hold.
  // A step none of whose modes a feature here replays (one that failed to start) is answered MODE_REPLAY_NOT_HERE, so the extension stops the replay as it would without the module.
  const MAX_MODE_REPLAY_ROWS = MACRO_MODES.length;
  function replay_rows_of(text) {
    const lines = text.split("\n");
    if (lines.length > MAX_MODE_REPLAY_ROWS) return undefined;
    const rows = new Map();
    for (const line of lines) {
      const colon = line.indexOf(":");
      const mode = line.slice(0, colon);
      const keys = line.slice(colon + 1).split(" ");
      if (colon < 0 || !MACRO_MODES.includes(mode) || rows.has(mode) || keys.length > MAX_SEQUENCE_KEYS || !keys.every(is_key_token)) return undefined;
      rows.set(mode, keys);
    }
    return rows;
  }
  const mode_name = (mode) => mode.replace("_", " ");
  if (typeof core.mode_replays === "function") core.register_kind("macro.mode_replay_step", async ({ tab_id, rows, count }) => {
    const shown = shown_tab(tab_id);
    if (!shown.ok) return shown;
    const { win, tab } = shown;
    const candidates = replay_rows_of(rows);
    if (!candidates || count < 0 || count > MAX_COUNT) return { ok: false, error: "The keys do not run here" };
    const replays = core.mode_replays();
    const replayed = [...candidates.keys()].filter((mode) => [...replays.values()].some((replay) => replay.modes.includes(mode)));
    if (replayed.length === 0) return { ok: false, error: MODE_REPLAY_NOT_HERE };
    // The feature picks the row of the mode it is in now: the visual feature holds caret, visual and line visual mode under one owner.
    const live = replays.get(core.mode_owner(win));
    const own = new Map([...candidates].filter(([mode]) => live?.modes.includes(mode)));
    if (own.size === 0) return { ok: false, error: `Not in ${mode_name(replayed[0])} mode` };
    const ran = await live.run({ window: win, browser: tab.linkedBrowser, tab, rows: own, count });
    return ran?.ok === true ? { ok: true } : { ok: false, error: typeof ran?.error === "string" ? ran.error : "The step did not run" };
  });

  // A macro replay that reached the selected tab (the state's `replay`) holds the keys the tree binds, as a page holds them (`replay_hold`). They run in order once the replay finished every step. They are dropped when it stopped or failed, when the background restarted (its state has no field), and when the tab is not shown or has loaded another page at the end.
  // A key the tree does not bind goes to the page at once, as on a web page, and so does every key in a field.
  const MODULE_STATE_KEY = "desertfox_browser_module_state";
  // A key held down repeats, so a tab holds at most this many and drops the rest.
  const MAX_REPLAY_HELD = 64;
  let replay;
  // Per tab browser: { win, inner, tab_id, keys: [{ token, event, insert_keys }] }. A break has no token.
  const replay_holds = new Map();

  function replay_tab_of(win) {
    if (!replay || replay.finished) return undefined;
    try {
      const tab_id = selected_tab_id(win);
      return replay.tabs.includes(tab_id) ? tab_id : undefined;
    } catch (_) {
      return undefined;
    }
  }

  // Escape drops what the tab held and asks the extension to stop. Its auto-repeat asks nothing more. Returns whether a replay holds the tab, so the key is spent.
  function stop_replay(win, browser, event) {
    const tab_id = replay_tab_of(win);
    if (tab_id === undefined) return false;
    replay_holds.delete(browser);
    if (event.repeat) return true;
    const sent = core.send("macro.replay_stop", { tab_id });
    if (!sent.ok) core.log_once(`Escape did not reach the macro replay: ${sent.problem}`);
    return true;
  }

  // The parts of a key event `take_key` reads, kept past the event. It came from a trusted keydown, so it stays trusted for the one-shot chord check.
  const kept_event = (event) => ({ key: event.key, code: event.code, keyCode: event.keyCode, ctrlKey: event.ctrlKey, shiftKey: event.shiftKey, altKey: event.altKey, metaKey: event.metaKey, repeat: event.repeat, isTrusted: true, target: event.target, originalTarget: event.originalTarget, preventDefault() {}, stopPropagation() {} });

  // Holds the key when the tree binds it after the keys held since the last break, as `waits_for_replay` decides on a web page. Backspace and every key after it are held too, to match the web page, which holds them because there Backspace edits the sequence. The module walk has no Backspace of its own.
  // A key that goes to the page behind held keys leaves a break, as the page's SEQUENCE_BREAK does, so `g`, an unbound key, `g` never runs `gg`.
  function hold_for_replay(context, walk, token) {
    const { window: win, browser, event } = context;
    const tab_id = replay_tab_of(win);
    if (tab_id === undefined) return false;
    let hold = replay_holds.get(browser);
    if (hold?.inner !== browser.innerWindowID) hold = undefined;
    const keys = hold?.keys ?? [];
    const ahead = keys.slice(keys.findLastIndex((held) => held.token === undefined) + 1).map((held) => held.token);
    const waits = token === "<Backspace>" || keys.some((held) => held.token === "<Backspace>") || token === IGNORE_TOGGLE_KEY || token === ADDRESS_BAR_KEY || walk?.matcher.binds_after_("normal", ahead, token) === true;
    if (!waits) {
      if (keys.length > 0 && keys.at(-1).token !== undefined && keys.length < MAX_REPLAY_HELD) keys.push({ token: undefined });
      return false;
    }
    if (!hold) {
      hold = { win, inner: browser.innerWindowID, tab_id, keys: [] };
      replay_holds.set(browser, hold);
    }
    if (hold.keys.length < MAX_REPLAY_HELD) hold.keys.push({ token, event: kept_event(event), insert_keys: context.insert_keys });
    return true;
  }

  // The held keys run as typed, while the tab still shows the page they were typed on. A break ends the sequence under way.
  function run_held(browser, hold) {
    const { win } = hold;
    for (const { token, event, insert_keys } of hold.keys) {
      if (win.closed || win.gBrowser.selectedBrowser !== browser || browser.innerWindowID !== hold.inner || !core.may_act(win) || core.keys_held_by(win) !== undefined || core.ime_in_field?.(win) === true) return;
      if (token === undefined) walks.delete(win);
      else take_key({ window: win, browser, tab: win.gBrowser.selectedTab, event, tree: core.walk_tree(win), row_runs: false, in_field: false, insert_keys });
    }
  }

  function replay_changed(field) {
    replay = field;
    for (const [browser, hold] of [...replay_holds]) {
      const listed = replay?.tabs.includes(hold.tab_id) === true;
      if (listed && !replay.finished) continue;
      replay_holds.delete(browser);
      if (listed) run_held(browser, hold);
    }
  }
  if (typeof core.watch_session === "function") {
    core.watch_session([MODULE_STATE_KEY], (_key, state) => replay_changed(state?.enabled === true ? replay_of(state.replay) : undefined));
    core.on_shut_down(() => replay_changed(undefined));
    core.set_hello_flag("commands", true);
  }

  // The tab of `tab_id` when it is the selected tab of a window the module may act in, so a late request never runs on a tab the user left.
  function shown_tab(tab_id) {
    let tab = null;
    try {
      tab = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs").ExtensionParent.apiManager.global.tabTracker.getTab(tab_id, null);
    } catch (_) {
      tab = null;
    }
    if (!tab || tab.closing) return { ok: false, error: "The tab is gone" };
    // Not `tab.ownerGlobal`: the window as the sandbox sees it through that path hides `gBrowser`.
    const win = [...Services.wm.getEnumerator("navigator:browser")].find((each) => !!each && !each.closed && each.gBrowser?.getTabForBrowser(tab.linkedBrowser) === tab);
    if (!win || !core.may_act(win)) return { ok: false, error: "The browser module may not act in this window" };
    if (win.gBrowser.selectedTab !== tab) return { ok: false, error: "The tab is no longer selected" };
    return { ok: true, win, tab };
  }

  const end_every_once = () => {
    for (const win of [...onces.keys()]) end_once(win);
  };
  // A new DesertFox may bind other chords, and a stale arm must not eat its keys.
  core.on_hello?.(end_every_once);
  core.on_shut_down(end_every_once);
  core.on_shut_down(() => {
    for (const win of [...insert_holds.keys()]) drop_held(win);
  });
  core.take_keys({
    key: take_key,
    reset: (win) => {
      if (win) end_once(win);
      else end_every_once();
      if (win) {
        drop_held(win);
        walks.delete(win);
        paste_armed.delete(win.gBrowser?.selectedBrowser);
      } else {
        for (const held_win of [...insert_holds.keys()]) drop_held(held_win);
        walks = new WeakMap();
        paste_armed = new WeakMap();
        mode_walks = new WeakMap();
      }
      if (win) end_unclaimed_hold(win);
      else for (const held_win of [...holds.keys()]) end_hold(held_win);
      // The module or its switch went off: what a replay held is dropped, as a page drops it when the background goes.
      if (!win) replay_holds.clear();
    },
    pending: pending_in,
    claim_line_keys,
    take_cancelled_line,
    line_key,
    walk: once_walk,
    ignores: is_ignored,
    passes_next: is_pass_armed,
    holds_line: (win) => holds.has(win),
    replays: (win) => replay_tab_of(win) !== undefined,
    field_key,
  });

  // A keymap mode's half-typed keys go to the core under their own source, apart from its other panel sets.
  const pending_source = (mode) => `keymap:${mode}`;
  function end_mode_walk(win, mode) {
    const walk = mode_walks.get(win);
    if (!walk || (mode !== undefined && walk.mode !== mode)) return;
    mode_walks.delete(win);
    core.set_pending_keys(win, pending_source(walk.mode), undefined);
  }
  // The mode name is no count mode of the matcher, so a digit or `"` is a plain key here.
  function feed_mode(win, mode, event) {
    const token = event_to_token(event);
    if (token === null) return undefined;
    const rows = core.keymap_mode_rows(win, mode);
    if (!rows) return void end_mode_walk(win);
    const text = JSON.stringify(rows);
    let walk = mode_walks.get(win);
    // Another key in the window or another feature's keys took the core's pending keys, so the panel is gone: a half-typed sequence starts again rather than finish unseen.
    const lost_panel = walk?.pending === true && core.module_pending(win)?.source !== pending_source(mode);
    if (walk?.mode !== mode || walk.text !== text || lost_panel) {
      end_mode_walk(win);
      walk = { mode, text, matcher: create_matcher(rows_matcher_keymap_of(mode, rows)), pending: false };
      mode_walks.set(win, walk);
    }
    const result = walk.matcher.feed(mode, token);
    // A match inside a hold keeps its group open, and the panel with it.
    const held_match = result.kind_ === "match" && result.held_?.length > 0;
    walk.pending = result.kind_ === "pending" || held_match;
    if (walk.pending) core.set_pending_keys(win, pending_source(mode), result.keys, { held: result.held_ !== undefined });
    else core.set_pending_keys(win, pending_source(mode), undefined);
    if (result.kind_ === "pending") return { pending: true };
    return result.kind_ === "match" ? { op: result.leaf.op } : undefined;
  }
  core.share_keymap_modes?.({ feed: feed_mode, reset: end_mode_walk });
}
