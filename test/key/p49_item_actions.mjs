// Item mode keys on a list of cards: Space toggles the checkbox of the current item (a native one and a role=checkbox div), else folds it (a details summary, an aria-expanded button), and the f hint pass gives the current item's targets the first labels.

export const areas = ["keys", "config", "bundles", "hints"];

export async function run_cases({ run_case, open_page, press_keys, in_active_tab, poll_until, expect }) {
  const badge = () => in_active_tab(`document.querySelector("[data-desertfox-mode]")?.getAttribute("data-desertfox-mode") ?? null`);
  const expect_badge = (label) => poll_until(`the ${label} badge`, async () => (await badge()) === label);
  const focused = () => in_active_tab("document.activeElement?.id ?? ''");
  const expect_focus = (wanted) => poll_until(`focus on ${wanted}`, async () => (await focused()) === wanted);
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
