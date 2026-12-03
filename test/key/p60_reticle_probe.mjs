// A probe, not a test of product code: what Firefox does with a bundled font and a registered property in a closed shadow root, and with a moz-extension: font under a page CSP of font-src 'none'.
// It records numbers and fails only when the page cannot be measured. The results are in docs/firefox-behavior.md. The moz-extension: rows read false unless the font is in web_accessible_resources, which no build sets.
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const areas = ["help"];

const font_file = join(dirname(fileURLToPath(import.meta.url)), "../../src/newtab/fonts/DSEG7Classic-Regular.ttf");
const PAGE = "<!doctype html><title>reticle probe</title><body><p>probe</p>";

// Runs in the content script world. `font_url` is where the probe font comes from. Each width is the width of the same digits in the probe font and in a plain monospace stack: a font that loaded makes the two differ.
const MEASURE = (font_url) => `(async () => {
  const measure_font = async (rule_root, text_root, family_name) => {
    const style = document.createElement("style");
    style.textContent = '@font-face { font-family: "' + family_name + '"; src: url("' + ${JSON.stringify(font_url)} + '"); }';
    const probe = document.createElement("span");
    probe.textContent = "88:88";
    probe.style.cssText = "position:absolute;font-size:40px;font-family:'" + family_name + "', monospace;";
    const control = probe.cloneNode(true);
    control.style.fontFamily = "monospace";
    rule_root.append(style);
    text_root.append(probe, control);
    let loaded = false;
    for (let at = 0; at < 10 && !loaded; at++) {
      await new Promise((done) => setTimeout(done, 100));
      loaded = Math.abs(probe.getBoundingClientRect().width - control.getBoundingClientRect().width) > 1;
    }
    const widths = [probe.getBoundingClientRect().width, control.getBoundingClientRect().width];
    style.remove(); probe.remove(); control.remove();
    return { loaded, widths };
  };
  const host = document.createElement("div");
  document.body.append(host);
  const closed_root = host.attachShadow({ mode: "closed" });
  const in_shadow = await measure_font(closed_root, closed_root, "ProbeShadow");
  const in_document = await measure_font(document.body, document.body, "ProbeDocument");
  const rule_in_document_text_in_shadow = await measure_font(document.body, closed_root, "ProbeSplit");

  // A property registered by an @property rule, animated halfway through a quarter: a registered <number> reads 25, an unregistered one jumps and reads an empty string or 100.
  const read_property = async (root, name, with_rule) => {
    const style = document.createElement("style");
    style.textContent = (with_rule ? "@property " + name + " { syntax: '<number>'; inherits: false; initial-value: 0; }" : "") + " @keyframes grow_" + name.slice(2) + " { to { " + name + ": 100; } } .anim_" + name.slice(2) + " { animation: grow_" + name.slice(2) + " 1s linear -0.25s paused both; }";
    const node = document.createElement("div");
    node.className = "anim_" + name.slice(2);
    root.append(style, node);
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    const value = getComputedStyle(node).getPropertyValue(name);
    style.remove(); node.remove();
    return value;
  };
  const property_in_shadow = await read_property(closed_root, "--probe-shadow", true);
  const property_in_document = await read_property(document.body, "--probe-document", true);
  const property_unregistered = await read_property(document.body, "--probe-none", false);
  let property_by_api = "no CSS.registerProperty";
  if (typeof CSS !== "undefined" && CSS.registerProperty) {
    try {
      CSS.registerProperty({ name: "--probe-api", syntax: "<number>", inherits: false, initialValue: "0" });
      property_by_api = await read_property(closed_root, "--probe-api", false);
    } catch (error) { property_by_api = "threw " + error.message; }
  }
  host.remove();
  return { in_shadow, in_document, rule_in_document_text_in_shadow, property_in_shadow, property_in_document, property_unregistered, property_by_api, csp: document.querySelector("meta[http-equiv]")?.content ?? null };
})()`;

export async function run_cases({ run_case, expect, poll_until, in_background, in_active_tab, extension_id, on_teardown }) {
  const font = readFileSync(font_file);
  const server = createServer((request, response) => {
    if (request.url === "/font.ttf") return response.writeHead(200, { "content-type": "font/ttf", "access-control-allow-origin": "*" }).end(font);
    const csp = request.url === "/csp" ? { "content-security-policy": "font-src 'none'" } : {};
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", ...csp }).end(PAGE);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  on_teardown(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const extension_font = `moz-extension://${await in_background(`new URL(browser.runtime.getURL("DSEG7Classic-Regular.ttf")).host`)}/DSEG7Classic-Regular.ttf`;

  async function open(path) {
    await in_background(`(async () => { const tab = await browser.tabs.create({ url: ${JSON.stringify(origin + path)}, active: true }); return tab.id; })()`);
    await poll_until("the probe page to be ready", () => in_active_tab(`document.readyState === "complete" && !!document.body && location.pathname === ${JSON.stringify(path)}`).catch(() => false), { timeout_ms: 10000 });
  }
  const close_probe_tabs = () => in_background(`(async () => { for (const tab of await browser.tabs.query({})) if (tab.url.startsWith(${JSON.stringify(origin)})) await browser.tabs.remove(tab.id); })()`);

  const results = {};
  for (const [name, path, font_url] of [
    ["extension font, no CSP", "/plain", extension_font],
    ["extension font, font-src none", "/csp", extension_font],
    ["page font, no CSP", "/plain", `${origin}/font.ttf`],
    ["page font, font-src none", "/csp", `${origin}/font.ttf`],
  ]) {
    await run_case(`probe: ${name}`, async () => {
      await open(path);
      const result = await in_active_tab(MEASURE(font_url));
      results[name] = result;
      console.log(`RETICLE_PROBE ${name}: ${JSON.stringify(result)}`);
      expect(result && typeof result.in_shadow?.loaded === "boolean", `the probe measured nothing: ${JSON.stringify(result)}`);
      await close_probe_tabs();
    });
  }
}
