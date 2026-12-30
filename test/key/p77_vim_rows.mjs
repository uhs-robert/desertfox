// Vim mode over wrapped rows: j, k, gj, gk, g0, g^ and g$ in a narrow textarea and a narrow contenteditable box, and the setting that turns them off. Real key presses, Alt+N as the entry. Set DESERTFOX_SHOT_DIR to also save screenshots of the caret on a wrapped row.
import { ALT } from "./harness.mjs";

export const areas = ["keys", "bundles", "vim"];

// 12 characters to a row, so these wrap into `alpha beta `, `gamma delta ` and `epsilon`, then an empty line, then `zeta eta`.
const LINES = ["alpha beta gamma delta epsilon", "", "zeta eta"];
const STYLE = "display:block;font:16px monospace;width:12ch;padding:0;white-space:pre-wrap;overflow-wrap:break-word";

export async function run_cases({ open_page, press_keys, in_active_tab, wait_takes_keys, poll_until, events, expect, sleep, run_case, run_line, take_shot, in_background, on_teardown }) {
  const label_of = (page_id) => events.filter((event) => event.type === "indicator" && event.page_id === page_id).at(-1)?.label;
  const wait_label = (page_id, label) => poll_until(`${label} on ${page_id}`, async () => label_of(page_id) === label);
  const shot_dir = process.env.DESERTFOX_SHOT_DIR;
  // The caret or selection as indexes into the text, a line break between paragraphs counted in the rich box.
  const selection_of = () =>
    in_active_tab(`(() => {
      const box = document.getElementById("box");
      if (box.localName === "textarea") return box.selectionStart + "-" + box.selectionEnd;
      const index = (node, offset) => {
        let total = 0;
        for (const paragraph of box.children) {
          if (paragraph === node || paragraph.contains(node)) {
            const range = document.createRange();
            range.selectNodeContents(paragraph);
            range.setEnd(node, offset);
            return total + range.toString().length;
          }
          total += paragraph.textContent.length + 1;
        }
        return -1;
      };
      const range = getSelection().getRangeAt(0);
      return index(range.startContainer, range.startOffset) + "-" + index(range.endContainer, range.endOffset);
    })()`);
  const text_of = () => in_active_tab(`((box) => box.localName === "textarea" ? box.value : [...box.children].map((p) => p.textContent).join("\\n"))(document.getElementById("box"))`);
  const wait_selection = (expected) => poll_until(`the selection ${expected}`, async () => (await selection_of()) === expected);
  const wait_caret = (at) => wait_selection(`${at}-${at}`);
  // Each step is keys and where the caret then stands.
  const walk = async (steps) => {
    for (const [keys, at] of steps) {
      await press_keys(...keys);
      await wait_caret(at);
    }
  };
  const unmoved = async (keys, at) => {
    await press_keys(...keys);
    await sleep(250);
    expect((await selection_of()) === `${at}-${at}`, `${keys.join("")} moved the caret to ${await selection_of()}`);
  };

  // The command line closes before the page has the new value, so the keys wait for the stored one and then for its change event.
  const set_wrapped_rows = async (on) => {
    await run_line(`:set -t vim_wrapped_rows ${on}`);
    await poll_until(`vim_wrapped_rows ${on}`, async () => (await in_background(`browser.storage.local.get("desertfox_config_status").then((stored) => stored.desertfox_config_status.settings.vim_wrapped_rows)`)) === on);
    await sleep(200);
  };

  const vim_with = async (id, kind, lines = LINES) => {
    await open_page("field", id, { new_tab: true });
    await wait_label(id, "INSERT");
    await wait_takes_keys(id);
    const html =
      kind === "textarea"
        ? `<textarea id="box" rows="10" style="${STYLE}">${lines.join("\n")}</textarea>`
        : `<div id="box" contenteditable="true" style="${STYLE}">${lines.map((line) => `<p style="margin:0">${line || "<br>"}</p>`).join("")}</div>`;
    await in_active_tab(`document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(html)}); document.getElementById("box").focus(); 0`);
    await wait_label(id, "INSERT");
    await press_keys(...ALT("n"));
    await wait_label(id, "VIM [N]");
    await press_keys("g", "g");
    await wait_caret(0);
  };

  for (const kind of ["textarea", "rich box"]) {
    const id = `vr_${kind === "textarea" ? "ta" : "ce"}`;

    await run_case(`${kind}: j and k move by wrapped row, keep the column over an empty line and stop at the ends`, async () => {
      await vim_with(`${id}_jk`, kind);
      await unmoved(["k"], 0);
      await walk([[["l"], 1], [["l"], 2], [["j"], 13]]);
      if (shot_dir) {
        await sleep(500);
        await take_shot(`${shot_dir}/${id}_second_row.png`);
      }
      await walk([[["j"], 25], [["j"], 31], [["j"], 34]]);
      await unmoved(["j"], 34);
      await walk([[["k"], 31], [["k"], 25], [["k"], 13], [["-k", "Down"], 25], [["-k", "Up"], 13]]);
    });

    await run_case(`${kind}: g0 g^ g$ go to the row's ends and 0 $ to the line's, and counts go by lines`, async () => {
      await vim_with(`${id}_ends`, kind);
      await walk([[["j"], 11], [["g", "$"], 22], [["j"], 29], [["k"], 22], [["g", "0"], 11], [["g", "^"], 11], [["$"], 29], [["0"], 0]]);
      await walk([[["2", "j"], 32], [["2", "k"], 0], [["2", "g", "j"], 23]]);
    });

    await run_case(`${kind}: an operator with more rows than there are only moves the caret`, async () => {
      await vim_with(`${id}_past_end`, kind);
      await walk([[["d", "9", "g", "j"], 32]]);
      expect((await text_of()) === LINES.join("\n"), `the text is ${await text_of()}`);
    });

    await run_case(`${kind}: v moves by rows, V by lines, dj takes lines and dgj takes text up to the row below`, async () => {
      await vim_with(`${id}_ops`, kind);
      await press_keys("v", "j");
      await wait_selection("0-12");
      await press_keys("-k", "Escape");
      await press_keys("g", "g", "V", "j");
      await wait_selection("0-31");
      await press_keys("-k", "Escape");
      await press_keys("g", "g", "d", "g", "j");
      await poll_until("dgj to take the first row", async () => (await text_of()) === "gamma delta epsilon\n\nzeta eta");
      await press_keys(".");
      await poll_until(". to take the next row", async () => (await text_of()) === "epsilon\n\nzeta eta");
      await press_keys("d", "j");
      await poll_until("dj to take two lines", async () => (await text_of()) === "zeta eta");
    });
  }

  await run_case("a macro measures the rows again as it replays", async () => {
    await vim_with("vr_macro", "textarea");
    await press_keys("q", "a", "j", "x", "q");
    await poll_until("the recorded x", async () => (await text_of()).startsWith("alpha beta amma"));
    await press_keys("g", "g");
    await wait_caret(0);
    await press_keys("@", "a");
    await poll_until("the replayed x on the second row", async () => (await text_of()).startsWith("alpha beta mma"));
  });

  await run_case("with vim_wrapped_rows off j goes by lines and gj by rows, and on again j goes by rows", async () => {
    await vim_with("vr_off", "textarea");
    await press_keys("-k", "Escape");
    await set_wrapped_rows(false);
    await in_active_tab(`document.getElementById("box").focus(); 0`);
    await press_keys(...ALT("n"));
    await wait_label("vr_off", "VIM [N]");
    await walk([[["g", "g"], 0], [["j"], 31], [["k"], 0], [["g", "j"], 11]]);
    await press_keys("-k", "Escape");
    await set_wrapped_rows(true);
    await in_active_tab(`document.getElementById("box").focus(); 0`);
    await press_keys(...ALT("n"));
    await wait_label("vr_off", "VIM [N]");
    await walk([[["g", "g"], 0], [["j"], 11]]);
  });

  await run_case("a word that fills a row of fractional width wraps in the mirror as in the box", async () => {
    await vim_with("vr_full", "textarea", ["abcdefghijkl mnopqrstuvwx yz"]);
    await walk([[["j"], 13], [["j"], 26]]);
  });

  // A tab zoom changes the pixel ratio as a display scale does, to a near value (1.579 for 1.6). The textarea's whole-number widths then differ by 1 with no scrollbar.
  for (const [scale, border] of [[1.25, 2], [1.5, 1], [1.6, 1]]) {
    await run_case(`at scale ${scale} a word that fills a row wraps in the mirror as in the box`, async () => {
      const zoom = (factor) => in_background(`browser.tabs.query({ active: true, lastFocusedWindow: true }).then(([tab]) => browser.tabs.setZoom(tab.id, ${factor}))`);
      const id = `vr_scale_${scale * 100}`;
      await vim_with(id, "textarea", ["abcdefghijkl mnopqrstuvwx yz"]);
      on_teardown(() => zoom(1));
      await zoom(scale);
      await poll_until(`a pixel ratio of ${scale}`, async () => Math.abs((await in_active_tab("devicePixelRatio")) - scale) < 0.03);
      await in_active_tab(`document.getElementById("box").style.border = "${border}px solid"; 0`);
      await walk([[["j"], 13], [["j"], 26]]);
      await zoom(1);
    });
  }

  await run_case("a last line aligned to the right is measured where it is drawn", async () => {
    await vim_with("vr_align", "textarea", ["abcdefghijkl", "ab"]);
    await in_active_tab(`document.getElementById("box").style.textAlignLast = "right"; 0`);
    await walk([[["l"], 1], [["j"], 13]]);
  });

  await run_case("a rich box scrolls to the caret, and the page only for a caret outside it", async () => {
    await open_page("field", "vr_reveal", { new_tab: true });
    await wait_label("vr_reveal", "INSERT");
    await wait_takes_keys("vr_reveal");
    const rows = Array.from({ length: 12 }, (_, row) => `<p style="margin:0">${row === 6 ? "<br>" : `row ${row}`}</p>`).join("");
    const html = `<div id="box" contenteditable="true" style="${STYLE};line-height:20px;height:60px;overflow:auto">${rows}</div><div id="long" contenteditable="true" style="line-height:20px;margin-top:20px">${'<p style="margin:0">line</p>'.repeat(80)}</div><div style="height:3000px"></div>`;
    await in_active_tab(`document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(html)}); document.getElementById("box").focus(); 0`);
    await wait_label("vr_reveal", "INSERT");
    await press_keys(...ALT("n"));
    await wait_label("vr_reveal", "VIM [N]");
    // The row the caret is in, whether it shows in the box and on the page, and both scroll positions.
    const seen = (id) =>
      in_active_tab(`((box) => {
        const range = getSelection().getRangeAt(0);
        const node = range.startContainer.nodeType === 3 ? range.startContainer.parentElement : range.startContainer;
        const at = node.getBoundingClientRect();
        const edge = box.getBoundingClientRect();
        return { row: [...box.children].indexOf(node), shows: at.top >= Math.max(0, edge.top) - 1 && at.bottom <= Math.min(innerHeight, edge.bottom) + 1, box: box.scrollTop, page: scrollY };
      })(document.getElementById(${JSON.stringify(id)}))`);
    const wait_seen = async (keys, id, row) => {
      await press_keys(...keys);
      await poll_until(`row ${row} of ${id} in view after ${keys.join("")}`, async () => {
        const now = await seen(id);
        return now.row === row && now.shows;
      });
      return seen(id);
    };
    await wait_seen(["g", "g"], "box", 0);
    for (let row = 1; row < 12; row++) await wait_seen(["j"], "box", row);
    expect((await seen("box")).page === 0, `the page moved: ${(await seen("box")).page}`);
    const bottom = (await seen("box")).box;
    expect((await wait_seen(["k"], "box", 10)).box === bottom, "the box moved for a caret that already showed");
    await wait_seen(["g", "g"], "box", 0);
    await wait_seen(["G"], "box", 11);
    await wait_seen(["5", "k"], "box", 6);
    // A selection that runs upward starts at the caret, so its start is the row to show.
    await wait_seen(["v", "g", "g"], "box", 0);
    await press_keys("-k", "Escape");
    await wait_label("vr_reveal", "VIM [N]");
    await press_keys("-k", "Escape");
    await in_active_tab(`document.getElementById("long").focus({ preventScroll: true }); scrollTo(0, 0); 0`);
    await press_keys(...ALT("n"));
    await wait_label("vr_reveal", "VIM [N]");
    await wait_seen(["g", "g"], "long", 0);
    expect((await wait_seen(["G"], "long", 79)).page > 0, "the page did not move to a caret below it");
    await wait_seen(["g", "g"], "long", 0);
  });

  // Escape leaves the caret where it is on an empty line, so no caret move brings the box back.
  for (const kind of ["textarea", "rich box"])
    await run_case(`${kind}: Escape on an empty line scrolls a box that was scrolled away back to the caret`, async () => {
      const id = kind === "textarea" ? "vr_escape_ta" : "vr_escape_ce";
      await vim_with(id, kind, Array.from({ length: 30 }, (_, row) => `row ${row}`));
      await in_active_tab(`Object.assign(document.getElementById("box").style, { height: "60px", overflow: "auto" }); 0`);
      const scroll_top = () => in_active_tab(`document.getElementById("box").scrollTop`);
      await press_keys("G", "o");
      await wait_label(id, "VIM [I]");
      await poll_until("the box to show the new line", async () => (await scroll_top()) > 300);
      await in_active_tab(`document.getElementById("box").scrollTop = 0; 0`);
      await sleep(200);
      expect((await scroll_top()) === 0, "the box did not stay scrolled away");
      await press_keys("-k", "Escape");
      await wait_label(id, "VIM [N]");
      await poll_until("the box back at the caret", async () => (await scroll_top()) > 300);
    });

  // In a quirks-mode page the body's `scrollLeft` is the page's. The keys alone scroll the page sideways.
  await run_case("an editable body in a quirks-mode page that scrolls sideways keeps the column over a short line", async () => {
    const id = "vr_quirks";
    await open_page("quirks", id, { new_tab: true });
    await wait_takes_keys(id);
    const long = "abcdefghi ".repeat(39);
    const html = [long, "xy", long, long].map((line) => `<p style="margin:0">${line}</p>`).join("");
    await in_active_tab(`document.body.innerHTML = ${JSON.stringify(html)}; document.body.style.cssText = "width:400ch;font:16px monospace"; document.body.contentEditable = "true"; document.body.focus(); getSelection().collapse(document.querySelector("p").firstChild, 0); 0`);
    await wait_label(id, "INSERT");
    await press_keys(...ALT("n"));
    await wait_label(id, "VIM [N]");
    const place = () => in_active_tab(`((s) => [...document.querySelectorAll("p")].indexOf(s.focusNode.parentElement) + ":" + s.focusOffset)(getSelection())`);
    const wait_place = (expected) => poll_until(`the caret at ${expected}`, async () => (await place()) === expected).catch(async (error) => { throw new Error(`${error.message}: ${await place()}`); });
    await press_keys("g", "g", "3", "0", "0", "l");
    await wait_place("0:300");
    expect((await in_active_tab(`document.compatMode + " " + (scrollX > 0)`)) === "BackCompat true", "the page is not a quirks-mode page scrolled sideways");
    for (const expected of ["1:1", "2:300", "3:300"]) {
      await press_keys("j");
      await wait_place(expected);
    }
  });

  await run_case("a textarea scrolled past its first rows still moves by row", async () => {
    const lines = Array.from({ length: 20 }, (_, row) => `row ${row} has words that wrap`);
    await vim_with("vr_scroll", "textarea", lines);
    await in_active_tab(`document.getElementById("box").rows = 3; 0`);
    await press_keys("G");
    await poll_until("the box to scroll", async () => (await in_active_tab(`document.getElementById("box").scrollTop`)) > 100);
    const last_line = lines.join("\n").lastIndexOf("\n") + 1;
    await wait_caret(last_line);
    await press_keys("k");
    await poll_until("the caret one row up", async () => {
      const at = Number((await selection_of()).split("-")[0]);
      return at < last_line && at > last_line - 14;
    });
    if (shot_dir) {
        await sleep(500);
        await take_shot(`${shot_dir}/vr_scrolled.png`);
      }
    await press_keys("j");
    await wait_caret(last_line);
  });
}
