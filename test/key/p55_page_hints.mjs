// Which Firefox pages the module labels, checked against this Firefox (browser_module/desertfox-chrome-hints.js, the page place): the allowlist's pages run in the parent process, and about:cache and about:cache-entry run under a principal of their own.
// Every about: page of this Firefox is also in the reviewed list of test/key/about_pages.ts.
import { module_steps } from "./browser_module_steps.mjs";
import { CONTENT_PAGES, LEFT_OUT, OTHER_ROUTES, PARENT_PAGES } from "./about_pages.ts";

export const areas = ["hints", "keys"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, sleep } = context;
  const steps = module_steps(context);
  const { chrome, session_value, open_tab, close_selected_tab, home } = steps;

  // The chrome-hints part runs page_hints and cmdline_hints: the hello says it while the part is not in `off`.
  const chrome_hints_on = async () => {
    const hello = await session_value("desertfox_browser_module_hello");
    return hello?.v !== undefined && !(hello.off ?? []).includes("chrome-hints");
  };

  await setup("turn the module on", async () => {
    await steps.turn_on_module();
    await poll_until("the state to say the extension answers page hints", async () => (await session_value("desertfox_browser_module_state"))?.page_hints === true, { timeout_ms: 5000 });
    await poll_until("the hello to say the module runs page hints", chrome_hints_on, { timeout_ms: 5000 });
  });

  await run_case("the allowlist's pages run in the parent process", async () => {
    await home("ph_process");
    const where = {};
    for (const url of ["about:preferences", "about:settings", "about:addons", "about:downloads", "about:config", "about:newtab"]) {
      await open_tab(url);
      await sleep(300);
      where[url] = await chrome(`(async () => { const b = ${W}.gBrowser.selectedBrowser; return { remote: b.isRemoteBrowser, type: b.remoteType ?? null, labelled: Services.desertfox_browser_module.page_hints()?.handles(b) ?? false }; })()`);
      await close_selected_tab();
    }
    console.log(`page processes: ${JSON.stringify(where)}`);
    for (const url of ["about:preferences", "about:settings", "about:addons", "about:downloads", "about:config"]) expect(where[url].remote === false && where[url].labelled === true, `${url} is not a labelled parent-process page: ${JSON.stringify(where[url])}`);
    // The start pages run in a content process and the frame script labels them, so the parent route is not the one that does.
    expect(where["about:newtab"].remote === true && where["about:newtab"].labelled === true, `about:newtab is not a labelled content-process page: ${JSON.stringify(where["about:newtab"])}`);
  });

  await run_case("the later pages of the allowlist run in the parent process, including about:memory, about:crashes and about:profiling, which have the system principal", async () => {
    await home("ph_process_more");
    const where = {};
    for (const url of ["about:firefoxview", "about:policies", "about:unloads", "about:telemetry", "about:support", "about:profiles", "about:processes", "about:debugging", "about:memory", "about:crashes", "about:profiling", "about:networking", "about:webrtc", "about:logging", "about:serviceworkers", "about:about"]) {
      await open_tab(url);
      await sleep(300);
      where[url] = await chrome(`(async () => { const b = ${W}.gBrowser.selectedBrowser; return { remote: b.isRemoteBrowser, system: b.contentPrincipal.isSystemPrincipal, labelled: Services.desertfox_browser_module.page_hints()?.handles(b) ?? false }; })()`);
      await close_selected_tab();
    }
    console.log(`more page processes: ${JSON.stringify(where)}`);
    for (const url of ["about:firefoxview", "about:policies", "about:unloads", "about:telemetry", "about:support", "about:profiles", "about:processes", "about:debugging", "about:memory", "about:crashes", "about:profiling", "about:networking", "about:webrtc", "about:logging", "about:serviceworkers", "about:about"]) expect(where[url].remote === false && where[url].system === true && where[url].labelled === true, `${url} is not a labelled parent-process page with the system principal: ${JSON.stringify(where[url])}`);
  });

  // One way: a name of this Firefox that the reviewed list lacks fails, a name of the list that this Firefox lacks does not (a later Firefox drops pages). Names only, no page opens, so no crash page runs.
  await run_case("every about: page of this Firefox is in the reviewed list", async () => {
    const names = await chrome(`(async () => { const found = []; for (const id in Cc) { const match = /^@mozilla.org\\/network\\/protocol\\/about;1\\?what=(.*)$/.exec(id); if (match) found.push(match[1].toLowerCase()); } return found.sort(); })()`);
    expect(names.length > 40, `the walk found only ${names.length} about: pages`);
    const reviewed = new Set([...PARENT_PAGES, ...CONTENT_PAGES, ...OTHER_ROUTES, ...Object.keys(LEFT_OUT)]);
    const unreviewed = names.filter((name) => !reviewed.has(name));
    expect(unreviewed.length === 0, `about:${unreviewed.join(", about:")} not reviewed: read the page's source in this Firefox, then add the name to test/key/about_pages.ts (a labelled group with its row, or LEFT_OUT with the reason)`);
  });

  await run_case("about:cache and about:cache-entry get labels under their own about: principal, and the other pages of that kind get none", async () => {
    await home("ph_cache_process");
    const where = {};
    for (const url of ["about:cache", "about:cache?storage=memory", "about:cache-entry?storage=memory&context=&eid=&uri=https://key.test/", "about:license", "about:buildconfig", "about:checkerboard", "view-source:about:cache"]) {
      await open_tab(url);
      await sleep(300);
      where[url] = await chrome(`(async () => { const b = ${W}.gBrowser.selectedBrowser; return { remote: b.isRemoteBrowser, own: b.contentPrincipal.isContentPrincipal && b.contentPrincipal.spec === b.contentDocument?.documentURI, labelled: Services.desertfox_browser_module.page_hints()?.handles(b) ?? false }; })()`);
      await close_selected_tab();
    }
    console.log(`cache page principals: ${JSON.stringify(where)}`);
    for (const [url, { remote, own, labelled }] of Object.entries(where)) expect(remote === false && own === true && labelled === url.startsWith("about:cache"), `${url}: ${JSON.stringify(where[url])}`);
  });
}
