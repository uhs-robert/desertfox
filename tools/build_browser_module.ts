// Bundles each browser module source in browser_module/sources/ into its desertfox-*.js drop-in, with the src/shared code it imports.
// The output is committed: install.sh copies the drop-ins from the checkout and runs no node. test/tools/build_browser_module.test.ts fails when a committed file differs from a fresh build.
// Usage: node tools/build_browser_module.ts --write | --check

import { build, type Plugin } from "esbuild";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const repo_root = fileURLToPath(new URL("../", import.meta.url));
const module_dir = new URL("../browser_module/", import.meta.url);
export const BROWSER_MODULE_BUNDLES: readonly Bundle[] = [
  { source: "sources/commands.js", output: "desertfox-commands.js" },
  { source: "sources/whichkey.js", output: "desertfox-whichkey.js" },
  { source: "sources/media.js", output: "desertfox-media.js" },
  { source: "sources/grab.js", output: "desertfox-grab.js", timers: true },
  { source: "sources/visual.js", output: "desertfox-visual.js" },
  { source: "sources/item.js", output: "desertfox-item.js" },
];

const banner = (source: string) => `// Generated from browser_module/${source} by tools/build_browser_module.ts (just browser-module). Do not edit: change the source and build again.`;

// `timers`: the feature runs extension code that calls `setTimeout`, which the core's sandbox lacks as a frame script does.
type Bundle = { source: string; output: string; timers?: true };

// An import of `./name.js?frame_script` gives the bundled text of that file as a string. The core loads a frame script from a data: URL of its text, and a generated file cannot hand over a function whose body is the bundle.
const FRAME_SCRIPT_SUFFIX = "?frame_script";
const frame_script_text: Plugin = {
  name: "frame_script_text",
  setup(plugin) {
    plugin.onResolve({ filter: /\?frame_script$/ }, ({ path, resolveDir }) => ({ path: relative(repo_root, join(resolveDir, path.slice(0, -FRAME_SCRIPT_SUFFIX.length))), namespace: "frame_script" }));
    // The path is relative to the repo, so the path comment in the output is the same in every checkout.
    plugin.onLoad({ filter: /.*/, namespace: "frame_script" }, async ({ path }) => ({ contents: `export default ${JSON.stringify(await bundled(join(repo_root, path), undefined, [timer_inject]))};`, loader: "js" }));
  },
};
// A frame script has no timer globals, so the bundled code gets the ones of Timer.sys.mjs.
const timer_inject = fileURLToPath(new URL("sources/frame_timers.js", module_dir));

export const bundle_text = ({ source, timers }: Bundle): Promise<string> => bundled(fileURLToPath(new URL(source, module_dir)), banner(source), timers ? [timer_inject] : []);

// No minify and no property mangling: the file runs with browser privileges, so a user who installs it can read what it does.
async function bundled(entry: string, banner_text: string | undefined, inject: string[]): Promise<string> {
  const result = await build({
    entryPoints: [entry],
    // The path comments in the output are relative to this folder, so a build from any working folder gives the same file.
    absWorkingDir: repo_root,
    bundle: true,
    format: "iife",
    target: "firefox140",
    write: false,
    legalComments: "none",
    charset: "utf8",
    ...(banner_text !== undefined && { banner: { js: banner_text } }),
    inject,
    plugins: [frame_script_text],
    logLevel: "warning",
  });
  return result.outputFiles[0]!.text;
}

export const output_path = ({ output }: Bundle): string => fileURLToPath(new URL(output, module_dir));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const write = process.argv.includes("--write");
  if (write === process.argv.includes("--check")) {
    console.error("usage: node tools/build_browser_module.ts --write | --check");
    process.exit(2);
  }
  let stale = false;
  for (const bundle of BROWSER_MODULE_BUNDLES) {
    const text = await bundle_text(bundle);
    if (existsSync(output_path(bundle)) && readFileSync(output_path(bundle), "utf8") === text) continue;
    if (write) writeFileSync(output_path(bundle), text);
    else {
      console.error(`browser_module/${bundle.output} is stale: run just browser-module`);
      stale = true;
    }
  }
  if (stale) process.exit(1);
}
