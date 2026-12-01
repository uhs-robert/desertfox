// The default item keys on a stand-in role=tree (the `aria_tree` page of the test server): l and h walk to the first child and the parent through a role=none wrapper, } and { to the siblings, za, zc and zo fold by ArrowLeft and ArrowRight with the key code the page reads.

export const areas = ["keys", "config", "bundles"];

export async function run_cases({ run_line, run_case, open_page, press_keys, in_active_tab, poll_until, expect, sleep }) {
  const focused = () => in_active_tab("document.activeElement?.closest('[role=treeitem]')?.id ?? ''");
  const expect_focus = (wanted) => poll_until(`focus on ${wanted}`, async () => (await focused()) === wanted);
  const keys = () => in_active_tab("document.documentElement.dataset.keys ?? ''");
  const expect_keys = (wanted) => poll_until(`the keys ${wanted}`, async () => (await keys()) === wanted);
  const expanded = (id) => in_active_tab(`document.getElementById("${id}").getAttribute("aria-expanded")`);
  // I picks the tree, the one list on the page, and lands on its first item.
  const open_tree = async (id, lands = true) => {
    await open_page("aria_tree", `aria_${id}`, { new_tab: true });
    await run_line("mode item");
    await poll_until("item mode", async () => (await in_active_tab(`document.querySelector("[data-desertfox-mode]")?.getAttribute("data-desertfox-mode")`)) === "ITEM");
    await press_keys("I");
    if (lands) await expect_focus("t0");
  };

  await run_case("l goes to the first child and h to the parent through a role=none wrapper, } and { to the siblings", async () => {
    await open_tree("walk");
    await press_keys("l");
    await expect_focus("t1");
    await press_keys("l");
    await expect_focus("t2");
    await press_keys("h");
    await expect_focus("t1");
    await press_keys("}");
    await expect_focus("t3");
    await press_keys("{");
    await expect_focus("t1");
    await press_keys("h");
    await expect_keys("37:t1,");
    await expect_focus("t1");
    await press_keys("h");
    await expect_focus("t0");
    await press_keys("2}");
    await expect_focus("t6");
    expect((await keys()) === "37:t1,", `a move sent the keys ${await keys()}`);
  });

  await run_case("za folds and unfolds by the arrows with the key code the page reads", async () => {
    await open_tree("fold");
    await press_keys("za");
    await expect_keys("37:t0,");
    await poll_until("t0 folded", async () => (await expanded("t0")) === "false");
    await press_keys("j");
    await expect_focus("t4");
    await press_keys("k");
    await expect_focus("t0");
    await press_keys("zo");
    await expect_keys("37:t0,39:t0,");
    await poll_until("t0 open", async () => (await expanded("t0")) === "true");
    await press_keys("zo");
    await sleep(200);
    expect((await keys()) === "37:t0,39:t0,", `zo on an open item sent ${await keys()}`);
  });

  await run_case("zc on a branch that just opened, before its children show, folds that branch", async () => {
    await open_tree("lazy");
    await press_keys("}");
    await expect_focus("t4");
    await press_keys("l");
    await expect_keys("39:t4,");
    await press_keys("zc");
    await expect_keys("39:t4,37:t4,");
    await poll_until("t4 folded", async () => (await expanded("t4")) === "false");
    await expect_focus("t4");
  });
}
