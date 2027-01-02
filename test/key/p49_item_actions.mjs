// Item mode keys on a list of cards: Space toggles the checkbox of the current item (a native one and a role=checkbox div, a role=switch), else folds it (a details summary, an aria-expanded button), and the f hint pass gives the current item's targets the first labels.

import { read_while_held, start_slow_server } from "./held_key_steps.mjs";

export const areas = ["keys", "config", "bundles", "hints"];

export async function run_cases({ run_case, open_page, press_keys, in_active_tab, in_background, poll_until, on_teardown, expect, sleep }) {
  const badge = () => in_active_tab(`document.querySelector("[data-desertfox-mode]")?.getAttribute("data-desertfox-mode") ?? null`);
  const expect_badge = (label) => poll_until(`the ${label} badge`, async () => (await badge()) === label);
  const focused = () => in_active_tab("document.activeElement?.id ?? ''");
  const expect_focus = (wanted) => poll_until(`focus on ${wanted}`, async () => (await focused()) === wanted);
  const toast_text = () => in_active_tab(`[...document.documentElement.children].find((child) => child.style.zIndex === "2147483645")?.openOrClosedShadowRoot?.querySelector(".desertfox-toast")?.textContent ?? ""`);
  const toggled = () => in_active_tab("document.documentElement.dataset.toggled ?? ''");
  const open_boxes = async (id) => {
    await open_page("item_list", `${id}_boxes`, { new_tab: true });
    await press_keys("I");
    await expect_badge("ITEM");
    await expect_focus("c0");
  };

  await run_case("Space toggles the native checkbox of the current item and the role checkbox of the next", async () => {
    await open_boxes("ia_generic");
    await press_keys("-k", "space");
    await poll_until("the native box clicked", async () => (await toggled()) === "box0");
    await press_keys("j");
    await expect_focus("c1");
    await press_keys("-k", "space");
    await poll_until("the role box clicked", async () => (await toggled()) === "box0,box1");
  });

  await run_case("Space clicks a role=switch and leaves a role=switch that carries aria-pressed alone", async () => {
    await open_boxes("ia_switch_boxes");
    await press_keys("-k", "space");
    await poll_until("the refusal notice for the pressed switch", async () => (await toast_text()).includes("Nothing to toggle"));
    expect((await toggled()) === "", "the pressed switch was clicked");
    await press_keys("j");
    await expect_focus("c1");
    await press_keys("-k", "space");
    await poll_until("the switch clicked", async () => (await toggled()) === "box1");
  });

  await run_case("Space in visual mode sets a native checkbox and role=switches to the opposite of the anchor, and leaves the one already there", async () => {
    await open_boxes("ia_mixed_boxes");
    await press_keys("v", "j", "j");
    await expect_badge("VISUAL 3");
    await press_keys("-k", "space");
    const states = () => in_active_tab(`JSON.stringify([document.getElementById("box0").checked, document.getElementById("box1").getAttribute("aria-checked"), document.getElementById("box2").getAttribute("aria-checked")])`);
    await poll_until("every box checked", async () => (await states()) === '[true,"true","true"]');
    await poll_until("two changed", async () => (await toast_text()).includes("2 changed"));
    expect((await toggled()) === "box1,box0" || (await toggled()) === "box0,box1", `the checked switch was clicked: ${await toggled()}`);
  });

  await run_case("Space clicks the label of a hidden checkbox, refuses one with no label, and the visual range skips a hidden box already set", async () => {
    await open_boxes("ia_hidden");
    await press_keys("-k", "space");
    await poll_until("the hidden box flipped through its label", async () => (await toggled()) === "box0");
    await press_keys("j");
    await expect_focus("c1");
    await press_keys("j");
    await expect_focus("c2");
    await press_keys("-k", "space");
    await poll_until("the refusal notice for the label-less box", async () => (await toast_text()).includes("Nothing to toggle"));
    expect((await toggled()) === "box0", `the label-less box was clicked: ${await toggled()}`);
    await open_boxes("ia_hidden");
    await press_keys("v");
    await expect_badge("VISUAL 1");
    await press_keys("j");
    await expect_badge("VISUAL 2");
    await press_keys("-k", "space");
    await poll_until("one changed", async () => (await toast_text()).includes("1 changed"));
    expect((await toggled()) === "box0", `the checked box was clicked: ${await toggled()}`);
  });

  await run_case("Space clicks the label[for] of a hidden checkbox that sits beside its label", async () => {
    await open_boxes("ia_hidden");
    await press_keys("j");
    await expect_focus("c1");
    await press_keys("-k", "space");
    await poll_until("the label[for] box flipped", async () => (await toggled()) === "box1");
  });

  await run_case("Space with no checkbox opens a details of the current item and flips an aria-expanded button of the next", async () => {
    await open_page("item_list", "ia_fold", { new_tab: true });
    await press_keys("I");
    await expect_badge("ITEM");
    await expect_focus("c0");
    const state = () => in_active_tab(`JSON.stringify([document.getElementById("fold0").open, document.getElementById("exp1").getAttribute("aria-expanded")])`);
    await press_keys("-k", "space");
    await poll_until("the details open", async () => (await state()) === '[true,"false"]');
    await press_keys("-k", "space");
    await poll_until("the details closed again", async () => (await state()) === '[false,"false"]');
    await press_keys("j");
    await expect_focus("c1");
    await press_keys("-k", "space");
    await poll_until("the button expanded", async () => (await state()) === '[false,"true"]');
  });

  await run_case("Space plays and pauses a video of the item, and a fold comes first", async () => {
    await open_page("item_list", "ia_media", { new_tab: true });
    await press_keys("I");
    await expect_badge("ITEM");
    await expect_focus("c0");
    const paused = (id) => in_active_tab(`String(document.getElementById("${id}").paused)`);
    await press_keys("-k", "space");
    await poll_until("the video playing", async () => (await paused("vid0")) === "false");
    await press_keys("-k", "space");
    await poll_until("the video paused", async () => (await paused("vid0")) === "true");
    await press_keys("j");
    await expect_focus("c1");
    await press_keys("-k", "space");
    await poll_until("the fold opened and the video left alone", async () => (await in_active_tab(`String(document.getElementById("mfold1").open)`)) === "true" && (await paused("vid1")) === "true");
  });

  const read_while_holding = (...args) => read_while_held({ press_keys, sleep }, ...args);

  // The first hold also loads the bundle, so its repeats wait for the load behind the press.
  await run_case("holding Space or Enter on an item acts once, and a new press acts again", async () => {
    await open_boxes("ia_hold");
    await in_active_tab(`document.getElementById("c0").addEventListener("click", () => (document.documentElement.dataset.toggled += ",link")); 0`);
    const clicks_on = async (target) => (await toggled()).split(",").filter((id) => id === target).length;
    for (const [key, target] of [["space", "box0"], ["Return", "link"]]) {
      for (const name of ["the first", "a second"]) {
        const before = await clicks_on(target);
        const clicks = (await read_while_holding(key, () => clicks_on(target))) - before;
        expect(clicks === 1, `${clicks} clicks on ${target} during ${name} hold of ${key}`);
      }
    }
  });

  await run_case("holding Ctrl+Enter opens one background tab, and a new press opens another", async () => {
    await open_boxes("ia_hold_tab");
    const opened = () => in_background(`browser.tabs.query({}).then((tabs) => tabs.filter((tab) => tab.url.endsWith("ia_hold_tab_boxes#c0")).length)`);
    for (const name of ["the first", "a second"]) {
      const before = await opened();
      const tabs = (await read_while_holding("Return", opened, "ctrl")) - before;
      expect(tabs === 1, `${tabs} tabs opened during ${name} hold of Ctrl+Enter`);
    }
  });

  // The load ends item mode while the old page still shows, and Firefox then gets the repeats.
  const slow = await start_slow_server(on_teardown);
  const requests_while_holding_enter = async () => {
    slow.requests.length = 0;
    return (await read_while_holding("Return", () => [...slow.requests])).join(", ");
  };

  await run_case("holding Enter on an item whose link loads slowly asks for the page once", async () => {
    await open_page("item_list", "ia_slow_link", { new_tab: true });
    await in_active_tab(`document.getElementById("c0").href = ${JSON.stringify(slow.url_of("/item"))}; 0`);
    await press_keys("I");
    await expect_focus("c0");
    const requests = await requests_while_holding_enter();
    expect(requests === "GET /item", `the held Enter sent ${requests}`);
  });

  await run_case("holding Enter on a submit button reached with Tab sends the form once", async () => {
    await open_page("item_list", "ia_slow_form", { new_tab: true });
    await in_active_tab(`(() => {
      const form = Object.assign(document.createElement("form"), { method: "post", action: ${JSON.stringify(slow.url_of("/post"))} });
      form.append(Object.assign(document.createElement("button"), { id: "send", textContent: "send" }));
      document.querySelector(".card").append(form);
      return true;
    })()`);
    await press_keys("I");
    await expect_focus("c0");
    await press_keys("-k", "Tab");
    await expect_focus("send");
    const requests = await requests_while_holding_enter();
    expect(requests === "POST /post", `the held Enter sent ${requests}`);
  });

  await run_case("holding j still walks the items", async () => {
    await open_boxes("ia_hold_walk");
    const reached = await read_while_holding("j", focused);
    expect(Number(reached.slice(1)) >= 3, `holding j reached ${reached}`);
  });

  await run_case("f labels the page, and the current item's targets take the first labels", async () => {
    await open_boxes("ia_scope");
    await press_keys("jj");
    await expect_focus("c2");
    const link_top = Number(await in_active_tab(`document.getElementById("c2").getBoundingClientRect().top`));
    const tops = () => in_active_tab(`JSON.stringify([...document.documentElement.children].flatMap((child) => [...(child.openOrClosedShadowRoot?.querySelectorAll(".desertfox-hint") ?? [])].map((node) => node.getBoundingClientRect().top)))`).then((text) => JSON.parse(text));
    await press_keys("f");
    await poll_until("the labels", async () => (await tops()).length > 3);
    // The card holds its title link and the star span, and they come first.
    const found = await tops();
    expect(Math.abs(found[0] - link_top) < 40, `the first label sits at ${found[0]}, the item's link at ${link_top}`);
    await press_keys("-k", "Escape");
  });
}
