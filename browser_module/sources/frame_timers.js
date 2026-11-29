// The timers of a frame script, which has no timer globals. tools/build_browser_module.ts injects this file into every frame script it bundles, so `setTimeout` in the extension's own code resolves here.
export const { setTimeout, clearTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
