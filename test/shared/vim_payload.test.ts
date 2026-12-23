// Registers that carry a payload beside their text, over a fake rich editor: what the capture hook sees, what a put does with the payload, and what is left when a hook or the editor fails.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Put, Register, RegisterWrite, Taken } from "../../src/shared/vim_edit/index.ts";
import type { Exec, TextBox } from "../../src/shared/vim_session/direct_adapter.ts";
import { payload_port } from "../../src/shared/vim_session/payload.ts";
import type { PayloadHooks, Step } from "../../src/shared/vim_session/payload.ts";
import { create_session } from "../../src/shared/vim_session/session.ts";
import { writable_text } from "../../src/shared/vim_rich/text.ts";
import { plain_box } from "../support/plain_box.ts";

const IMAGE = "\ufffc";
type Payload = { copied: string };
type Options = { hooks?: PayloadHooks | undefined; store?: Map<string, Register>; with_payloads?: boolean; exec?: (run: Exec) => Exec };

// A range with an image is worth a payload, as in a rich host.
const capture_images: PayloadHooks = {
  capture: (box, { start, end }, appends_to) => {
    const copied = box.value.slice(start, end);
    if (!copied.includes(IMAGE) && appends_to?.payload === undefined) return undefined;
    return appends_to ? { notice: "Appended as text" } : { payload: { copied } satisfies Payload };
  },
};

function open_editor(text: string, { hooks = capture_images, store = new Map(), with_payloads = true, exec: wrap = (run) => run }: Options = {}) {
  const { box: field, exec: plain_exec, type: type_text } = plain_box(text, 0);
  const box: TextBox = Object.assign(field, { localName: "textarea", writable_: writable_text });
  const exec = wrap(plain_exec);
  const editor = { away: false, pastes: 0, taken: [] as Taken[], puts: [] as Put[] };
  // One native step, as a paste is.
  const paste = (step: Step, pasted: string) => step(() => (editor.pastes++, plain_exec("insertText", pasted)));
  const put_copies = (_box: TextBox, put: Put, step: Step): boolean => {
    const { copied } = put.register.payload as Payload;
    if (put.lead_) step(() => plain_exec("insertText", put.lead_));
    for (let left = put.count_; left--; ) {
      paste(step, copied);
      if (left && put.register.linewise) step(() => plain_exec("insertText", "\n"));
    }
    if (put.tail_) step(() => plain_exec("insertText", put.tail_));
    return true;
  };
  const ports: PayloadHooks = {
    capture: (target, taken, appends_to, to) => (editor.taken.push(taken), hooks.capture?.(target, taken, appends_to, to)),
    put: (target, put, step) => (editor.puts.push(put), (hooks.put ?? put_copies)(target, put, step)),
  };
  const toasts: string[] = [];
  const writes: RegisterWrite[][] = [];
  const other: TextBox = plain_box("other").box;
  const session = create_session<TextBox>({
    focused_: () => (editor.away ? other : box),
    as_box_: (found) => found ?? undefined,
    is_secret_: () => false,
    show_toast_: (message) => toasts.push(message),
    set_mode_: () => {},
    set_part_: () => {},
    block: () => undefined,
    indent: () => ({ width: 2, expand: true }),
    load_block_: () => undefined,
    hold_keys_: () => {},
    drop_held_: () => {},
    read_register_: async (name) => store.get(name),
    write_registers_: (wrote) => {
      writes.push([...wrote]);
      for (const { name, register } of wrote) store.set(name, register);
    },
    exec,
    accept_changed_: true,
    ...(with_payloads && { payloads_: payload_port(ports) }),
  });
  session.start();
  // `"x` goes with the key after it, as a keymap hands both over.
  const press = async (keys: string): Promise<void> => {
    let register: string | undefined;
    let count = "";
    for (const key of keys.match(/"[a-zA-Z_+*]|<[^>]+>|./gs)!) {
      if (/^"[a-zA-Z_+*]$/.test(key)) register = key[1];
      else if (/^[1-9]$/.test(key)) count += key;
      else if (register === undefined && !count && session.on_token(key) === "handled") await new Promise((resolve) => setTimeout(resolve));
      else {
        const outcome = await session.run([key], register, count ? Number(count) : undefined);
        if (!outcome.ok) toasts.push(outcome.message);
        [register, count] = [undefined, ""];
      }
    }
  };
  return { box, editor, store, toasts, writes, press, plain_exec, type_text };
}

const payload_of = (register: Register | undefined) => (register?.payload as Payload | undefined)?.copied;
const quietly = async (run: () => Promise<void>): Promise<void> => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    await run();
  } finally {
    console.warn = warn;
  }
};

test("a yank and a delete hand the payload to every register they fill, and the hook sees the range without the last break", async () => {
  const e = open_editor(`a${IMAGE}\nb${IMAGE}\nc${IMAGE}`);
  await e.press("yy");
  assert.deepEqual(e.writes.at(-1)!.map(({ name, register }) => [name, payload_of(register)]), [["0", `a${IMAGE}`], ['"', `a${IMAGE}`]]);
  await e.press('"ayy');
  assert.deepEqual(e.writes.at(-1)!.map(({ name, register }) => [name, payload_of(register)]), [["a", `a${IMAGE}`], ['"', `a${IMAGE}`]]);
  await e.press("dd");
  assert.deepEqual(e.writes.at(-1)!.map(({ name, register }) => [name, payload_of(register)]), [["1", `a${IMAGE}`], ['"', `a${IMAGE}`]]);
  await e.press("lx");
  assert.deepEqual(e.writes.at(-1)!.map(({ name, register }) => [name, payload_of(register)]), [["-", IMAGE], ['"', IMAGE]]);
  assert.deepEqual(e.editor.taken.map(({ start, end, linewise }) => [start, end, linewise]), [[0, 2, true], [0, 2, true], [0, 2, true], [1, 2, false]]);
  assert.deepEqual(e.toasts, []);
});

test("a black hole delete asks for no payload, and a plain line gets none", async () => {
  const e = open_editor("plain\ntext");
  await e.press("yy");
  assert.equal("payload" in e.store.get('"')!, false);
  e.editor.taken.length = 0;
  await e.press('"_dd');
  assert.deepEqual([e.box.value, e.editor.taken], ["text", []]);
});

test("an append keeps text only, and the hook can say why", async () => {
  const e = open_editor(`a${IMAGE}\nplain`);
  await e.press('"ayyj"Ayy');
  assert.deepEqual(e.store.get("a"), { text: `a${IMAGE}\nplain`, linewise: true });
  assert.equal(payload_of(e.store.get('"')), undefined);
  assert.deepEqual(e.toasts, ["Appended as text"]);
});

test("a put of whole rows pastes the payload below, above and by count, and one u takes it back without the typing before it", async () => {
  for (const [keys, landed, breaks] of [["p", `ab\n${IMAGE}x`, ["\n", ""]], ["P", `${IMAGE}x\nab`, ["", "\n"]], ["3p", `ab\n${IMAGE}x\n${IMAGE}x\n${IMAGE}x`, ["\n", ""]]] as const) {
    const store = new Map<string, Register>([['"', { text: `${IMAGE}x`, linewise: true, payload: { copied: `${IMAGE}x` } }]]);
    const e = open_editor("", { store });
    e.type_text("ab");
    await e.press(keys);
    assert.equal(e.box.value, landed, keys);
    assert.deepEqual([e.editor.puts[0]!.lead_, e.editor.puts[0]!.tail_], breaks, keys);
    await e.press("u");
    assert.equal(e.box.value, "ab", keys);
    await e.press("<C-r>");
    assert.equal(e.box.value, landed, keys);
    assert.deepEqual(e.toasts, [], keys);
  }
});

test("a charwise put with a large count is still one undo", async () => {
  const e = open_editor("", { store: new Map([["a", { text: IMAGE, linewise: false, payload: { copied: IMAGE } }]]) });
  e.type_text("ab");
  await e.press('"a40p');
  assert.equal(e.box.value, `ab${IMAGE.repeat(40)}`);
  assert.equal(e.editor.pastes, 40);
  await e.press("u");
  assert.equal(e.box.value, "ab");
});

test(". puts the payload of the same named register again, with its count", async () => {
  const e = open_editor("ab", { store: new Map([["a", { text: IMAGE, linewise: false, payload: { copied: IMAGE } }]]) });
  await e.press('"a2p');
  await e.press(".");
  assert.equal(e.box.value, `a${IMAGE.repeat(4)}b`);
  assert.equal(e.editor.pastes, 4);
  await e.press("u");
  assert.equal(e.box.value, `a${IMAGE.repeat(2)}b`);
});

test("a visual put swaps payloads: the selection goes to the unnamed register, and whole rows split the line around them", async () => {
  const e = open_editor(`a${IMAGE}b`, { store: new Map([['"', { text: `${IMAGE}row`, linewise: true, payload: { copied: `${IMAGE}row` } }]]) });
  await e.press("lvp");
  assert.equal(e.box.value, `a\n${IMAGE}row\nb`);
  assert.equal(payload_of(e.store.get('"')), IMAGE);
  await e.press("u");
  assert.equal(e.box.value, `a${IMAGE}b`);
});

test("a payload over the same text still lands, and . repeats it", async () => {
  const e = open_editor("link link", { store: new Map([['"', { text: "link", linewise: false, payload: { copied: "link" } }]]) });
  await e.press("veP");
  assert.deepEqual([e.box.value, e.editor.pastes], ["link link", 1]);
  await e.press("w.");
  assert.deepEqual([e.box.value, e.editor.pastes], ["link link", 2]);
});

test("a step in the middle that leaves the text as it is does not stop the undo", async () => {
  const e: ReturnType<typeof open_editor> = open_editor("", {
    store: new Map([['"', { text: `${IMAGE}x`, linewise: true, payload: { copied: `${IMAGE}x` } }]]),
    hooks: {
      put: (_box, put, step) => {
        step(() => e.plain_exec("insertText", "\n"));
        step(() => e.plain_exec("insertText", ""));
        return step(() => e.plain_exec("insertText", (put.register.payload as Payload).copied));
      },
    },
  });
  e.type_text("ab");
  await e.press("p");
  assert.equal(e.box.value, `ab\n${IMAGE}x`);
  await e.press("u");
  assert.equal(e.box.value, "ab");
  await e.press("<C-r>");
  assert.equal(e.box.value, `ab\n${IMAGE}x`);
});

test("a put hook that throws or answers no halfway is taken back, and the text goes in as it does without a payload", async () => {
  for (const [fails, told] of [[() => assert.fail("no clipboard"), ["Only the text was kept"]], [() => false, []]] as const) {
    await quietly(async () => {
      const e: ReturnType<typeof open_editor> = open_editor("", {
        store: new Map([['"', { text: `${IMAGE}x`, linewise: true, payload: { copied: "" } }]]),
        hooks: { put: (_box, _put, step) => (step(() => e.plain_exec("insertText", "\n")), fails()) },
      });
      e.type_text("ab");
      await e.press("p");
      assert.equal(e.box.value, "ab\nx");
      assert.deepEqual(e.toasts, [...told, "An embedded item was left out"]);
      await e.press("u");
      assert.equal(e.box.value, "ab");
    });
  }
});

test("a capture hook that throws costs the payload and not the delete", async () => {
  await quietly(async () => {
    const e = open_editor(`a${IMAGE}\nb`, { hooks: { capture: () => assert.fail("no clipboard") } });
    await e.press("dd");
    assert.equal(e.box.value, "b");
    assert.deepEqual(e.store.get('"'), { text: `a${IMAGE}`, linewise: true });
    assert.deepEqual(e.toasts, ["Only the text was kept"]);
  });
});

test("a delete the box refuses after the capture fills no register and shows no notice", async () => {
  const hooks: PayloadHooks = { capture: () => ({ payload: { copied: IMAGE }, notice: "Too large" }) };
  const e = open_editor(`a${IMAGE}\nb`, { hooks, exec: (run) => (command, text) => command === "delete" || run(command, text) });
  await e.press("dd");
  assert.equal(e.box.value, `a${IMAGE}\nb`);
  assert.deepEqual(e.writes, []);
  assert.deepEqual(e.toasts, ["The field did not take the edit"]);
  e.box.readOnly = true;
  e.editor.taken.length = 0;
  await e.press("dd");
  assert.deepEqual([e.editor.taken, e.writes], [[], []]);
});

test("a capture that moves the caret changes neither the delete nor the caret of a yank", async () => {
  const hooks: PayloadHooks = { capture: (box) => (box.setSelectionRange(box.value.length, box.value.length), { payload: { copied: "x" } }) };
  const e = open_editor("one\ntwo\nthree", { hooks });
  await e.press("jlyy");
  assert.deepEqual([e.box.selectionStart, e.box.selectionEnd], [5, 5]);
  await e.press("dd");
  assert.equal(e.box.value, "one\nthree");
});

test("a capture that loses the focus stops the delete, so nothing lands in the other field", async () => {
  const e: ReturnType<typeof open_editor> = open_editor("one\ntwo", { hooks: { capture: () => ((e.editor.away = true), { payload: {} }) } });
  await e.press("dd");
  assert.equal(e.box.value, "one\ntwo");
  assert.deepEqual([e.writes, e.toasts], [[], ["The focus left the field"]]);
});

test("a put that loses the focus is not walked back in the other field", async () => {
  const ran: string[] = [];
  const e: ReturnType<typeof open_editor> = open_editor("one", {
    store: new Map([['"', { text: IMAGE, linewise: false, payload: { copied: IMAGE } }]]),
    hooks: { put: () => !(e.editor.away = true) },
    exec: (run) => (command, text) => (ran.push(command), run(command, text)),
  });
  await e.press("p");
  assert.deepEqual([e.box.value, ran, e.toasts], ["one", [], ["The focus left the field"]]);
});

test("a put that lands with more blank lines stands, and one that changes a word goes in as text", async () => {
  for (const [pasted, landed, toasts] of [
    [`\n\n${IMAGE}x\n`, `ab\n\n${IMAGE}x\n`, []],
    [`\n${IMAGE}other`, "ab\nx", ["Only the text was kept", "An embedded item was left out"]],
  ] as const) {
    const e: ReturnType<typeof open_editor> = open_editor("", {
      store: new Map([['"', { text: `${IMAGE}x`, linewise: true, payload: {} }]]),
      hooks: { put: (_box, _put, step) => step(() => e.plain_exec("insertText", pasted)) },
    });
    e.type_text("ab");
    await e.press("p");
    assert.equal(e.box.value, landed);
    assert.deepEqual(e.toasts, toasts);
    await e.press("u");
    assert.equal(e.box.value, "ab");
  }
});

test("a put merged into the typing before it keeps that typing and is refused", async () => {
  const e: ReturnType<typeof open_editor> = open_editor("", {
    store: new Map([['"', { text: IMAGE, linewise: false, payload: {} }]]),
    hooks: {
      put: (_box, _put, step) => {
        step(() => {
          e.plain_exec("undo");
          return e.plain_exec("insertText", "abX");
        });
        return false;
      },
    },
  });
  e.type_text("ab");
  await e.press("p");
  assert.equal(e.box.value, "abX");
  assert.deepEqual(e.toasts, ["The field changed the edit"]);
});

test("a register filled in one box puts its payload in another, and only text in one without the hooks", async () => {
  const first = open_editor(`a${IMAGE}\nb`);
  await first.press("dd");
  const second = open_editor("two", { store: first.store });
  await second.press("p");
  assert.deepEqual([second.box.value, second.editor.pastes], [`two\na${IMAGE}`, 1]);
  const text_only = open_editor("two", { store: first.store, with_payloads: false });
  await text_only.press("p");
  assert.deepEqual([text_only.box.value, text_only.toasts], ["two\na", ["An embedded item was left out"]]);
});

const plain_link = (): Map<string, Register> => new Map([['"', { text: "link", linewise: false, payload: { copied: "link" } }]]);

test("a put over the same text is undone by one u, which leaves the edit before it", async () => {
  const native: string[] = [];
  const e = open_editor("xlink", { store: plain_link(), exec: (run) => (command, text) => (native.push(command), run(command, text)) });
  await e.press('"_x');
  assert.equal(e.box.value, "link");
  await e.press("veP");
  assert.deepEqual([e.box.value, e.editor.pastes, e.box.selectionStart], ["link", 1, 3]);
  native.length = 0;
  await e.press("u");
  assert.deepEqual([e.box.value, native, e.toasts], ["link", ["undo"], []]);
  await e.press("u");
  assert.deepEqual([e.box.value, e.toasts], ["xlink", []]);
});

test("a put over the same text that fails halfway is refused, and fills no register", async () => {
  const e: ReturnType<typeof open_editor> = open_editor("link link", {
    store: plain_link(),
    hooks: { put: (_box, _put, step) => (step(() => e.plain_exec("delete")), !(e.editor.away = true)) },
  });
  await e.press("vep");
  assert.deepEqual([e.writes.flat(), e.toasts], [[], ["The field changed the edit"]]);
});

test("a capture that loses the focus stops a put over the same text", async () => {
  const e: ReturnType<typeof open_editor> = open_editor("link link", { store: plain_link(), hooks: { capture: () => ((e.editor.away = true), undefined) } });
  await e.press("vep");
  assert.deepEqual([e.editor.puts, e.writes.flat(), e.toasts], [[], [], ["The focus left the field"]]);
});

test("a bold made after a put is undone alone, and the next u takes the put", async () => {
  const e = open_editor("ab", { store: new Map([['"', { text: IMAGE, linewise: false, payload: { copied: IMAGE } }]]) });
  await e.press("p");
  // A native step that changes no text.
  e.plain_exec("insertText", "");
  await e.press("u");
  assert.equal(e.box.value, `a${IMAGE}b`);
  await e.press("u");
  assert.deepEqual([e.box.value, e.toasts], ["ab", []]);
});

test("without the hooks, a put of a payload register over the same text leaves . alone", async () => {
  const e = open_editor("xlink word", { store: plain_link(), with_payloads: false });
  await e.press('"_xvePw.');
  assert.equal(e.box.value, "link ord");
});

test("a put over the same text that the hook declines leaves . alone too", async () => {
  const e = open_editor("xlink word", { store: plain_link(), hooks: { put: () => false } });
  await e.press('"_xvePw.');
  assert.equal(e.box.value, "link ord");
});

// Counts the native steps that stand, the ones that change no text included.
const count_steps = () => {
  const native = { standing: 0 };
  const exec = (run: Exec): Exec => (command, text) => {
    const did = run(command, text);
    if (did) native.standing += command === "undo" ? -1 : 1;
    return did;
  };
  return { native, exec };
};

test("a put over the same text that fails after its paste takes the paste back", async () => {
  for (const ends of [() => assert.fail("lost the clipboard"), () => false]) {
    for (const edits of [["link"], ["", "link"], ["link", "linkX"]]) {
      await quietly(async () => {
        const { native, exec } = count_steps();
        const e: ReturnType<typeof open_editor> = open_editor("", {
          store: plain_link(),
          exec,
          hooks: {
            put: (box, _put, step) => {
              for (const text of edits) step(() => (box.setSelectionRange(0, box.value.length), exec(e.plain_exec)("insertText", text)));
              return ends();
            },
          },
        });
        e.type_text("link");
        await e.press("0veP");
        assert.deepEqual([e.box.value, native.standing], ["link", 0], edits.join());
      });
    }
  }
});

test("a put over the same text that edited nothing takes back nothing older", async () => {
  const nothing: Required<PayloadHooks>["put"][] = [
    () => false,
    () => assert.fail("lost the clipboard"),
    // The editor says that it did nothing, or fails.
    (_box, _put, step) => step(() => false),
    (_box, _put, step) => step(() => assert.fail("no paste")),
  ];
  for (const put of nothing) {
    await quietly(async () => {
      const { native, exec } = count_steps();
      const e = open_editor("", { store: plain_link(), exec, hooks: { put } });
      e.type_text("link");
      // A bold, which changes no text.
      exec(e.plain_exec)("insertText", "");
      await e.press("0veP");
      assert.deepEqual([e.box.value, native.standing], ["link", 1]);
    });
  }
  // An editor that does nothing and does not say so: the typing before it comes back.
  const e = open_editor("", { store: plain_link(), hooks: { put: (_box, _put, step) => (step(() => true), false) } });
  e.type_text("link");
  await e.press("0veP");
  assert.equal(e.box.value, "link");
});

test("the capture hook is told every register the key writes, so a host can fill the clipboard before the edit", async () => {
  const seen: string[][] = [];
  const e = open_editor(`a${IMAGE}\nb`, { hooks: { capture: (_box, _taken, _appends_to, to) => (seen.push([...to]), { payload: { copied: to.includes("+") ? "for the clipboard" : "no" } }) } });
  await e.press('"+yy');
  await e.press('"*yy');
  await e.press('"ayy');
  await e.press("yy");
  await e.press("dd");
  await e.press("lx");
  assert.deepEqual(seen, [["+", '"'], ["+", '"'], ["a", '"'], ["0", '"'], ["1", '"'], ["-", '"']]);
  assert.equal(payload_of(e.store.get("+")), "for the clipboard");
  assert.equal(payload_of(e.store.get("a")), "no");
});

test('a put from the clipboard register hands the put hook the payload the register carries, and "+ never reads the unnamed one', async () => {
  const e = open_editor(`a${IMAGE}\nb`, { hooks: { capture: () => ({ payload: { copied: "rich" } }) } });
  await e.press('"+yy');
  e.store.set('"', { text: "plain", linewise: false });
  await e.press('"+p');
  assert.equal(e.editor.puts.at(-1)!.register.text, `a${IMAGE}`);
});

test("Ctrl+R does not land a put that was taken back, when the text after it changes nothing or the page refuses it", async () => {
  for (const [keys, cancels] of [["veP", false], ["P", true]] as const) {
    let cancelled = false;
    const e: ReturnType<typeof open_editor> = open_editor("link", {
      store: new Map([['"', { text: "link", linewise: false, payload: { copied: "link" } }]]),
      hooks: { put: (_box, _put, step) => (step(() => e.plain_exec("insertText", "half")), (cancelled = cancels), false) },
      exec: (run) => (command, text) => (cancelled && command === "insertText") || run(command, text),
    });
    await e.press(keys);
    assert.equal(e.box.value, "link", keys);
    await e.press("<C-r>");
    assert.equal(e.box.value, "link", keys);
    assert.equal(e.toasts.at(-1), "Nothing to redo", keys);
  }
});

test("a put over the same text that is taken back leaves nothing to redo", async () => {
  const e: ReturnType<typeof open_editor> = open_editor("link", {
    store: new Map([['"', { text: "link", linewise: false, payload: { copied: "link" } }]]),
    hooks: { put: (_box, _put, step) => (step(() => e.plain_exec("insertText", "half")), step(() => (e.box.setSelectionRange(0, 4), e.plain_exec("insertText", "link"))), false) },
  });
  await e.press("veP<C-r>");
  assert.equal(e.box.value, "link");
  assert.equal(e.toasts.at(-1), "Nothing to redo");
});

test("an edit the page cancels leaves the redo of the command before it", async () => {
  let cancels = false;
  const e = open_editor("abc", { exec: (run) => (command, text) => (cancels && command === "delete") || run(command, text) });
  await e.press("xu");
  cancels = true;
  await e.press("x");
  assert.deepEqual(e.toasts, ["The field did not take the edit"]);
  await e.press("<C-r>");
  assert.equal(e.box.value, "bc");
});
