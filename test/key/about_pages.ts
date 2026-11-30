// Every about: page of Firefox 161, by what DesertFox's hints do there. `p55_page_hints` walks the running Firefox's about: pages and fails on a name missing here, and `test/browser_module/about_pages.test.ts` checks this list against the module's own tables without a Firefox.
// A new Firefox page lands in "left_out" or a labelled group only after someone reads its source for text it shows, files it writes, prompts it skips and the process it runs in.

// Labelled in the parent process, from `PAGE_HINT_PAGES` in desertfox-chrome-hints.js.
export const PARENT_PAGES = ["addons", "config", "debugging", "downloads", "firefoxview", "logging", "memory", "networking", "opentabs", "policies", "preferences", "processes", "profiles", "profiling", "serviceworkers", "settings", "support", "telemetry", "unloads", "webrtc", "about", "crashes"];
// Labelled in the privilegedabout content process by the frame script, from `PRIVILEGED_PAGES` in desertfox-content-hints.js.
export const CONTENT_PAGES = ["privatebrowsing", "home", "newtab", "protections", "certificate", "logins", "studies", "translations"];
// Labelled through another route: the error pages, the PDF viewer, Reader View and the DevTools toolbox.
export const OTHER_ROUTES = ["neterror", "certerror", "httpsonlyerror", "blocked", "pdf", "reader", "devtools-toolbox"];
// Never labelled, each with the reason.
export const LEFT_OUT: Record<string, string> = {
  compat: "an extension page (moz-extension principal in the extension process), which neither route reaches",
  cache: "a null-principal page in the parent process that lists cached addresses, so it fails the system principal check",
  "cache-entry": "same as about:cache, and it shows a hex dump of a cached response",
  crashparent: "opening it crashes a process",
  crashcontent: "opening it crashes a process",
  crashgpu: "opening it crashes a process",
  crashextensions: "opening it crashes a process",
  sessionrestore: "its buttons restore or drop a session",
  welcome: "a one-shot page whose buttons change the browser",
  welcomeback: "a one-shot page whose buttons restore or drop a session",
  restartrequired: "its button restarts Firefox",
  tabcrashed: "its buttons send a crash report or restore a tab",
  framecrashed: "its buttons send a crash report or restore a frame",
  messagepreview: "internal, not reviewed",
  asrouter: "internal, not reviewed",
  referrals: "internal, not reviewed",
  restricted: "internal, not reviewed",
  aichatcontent: "new and unstable, not reviewed",
  smartpage: "new and unstable, not reviewed",
  smartwindowtasks: "new and unstable, not reviewed",
  smartformfillreview: "new and unstable, not reviewed",
  webauthn: "lists saved passkeys by site and deletes them, not reviewed",
  profilemanager: "profile pages with Delete, not reviewed",
  editprofile: "profile pages with Delete, not reviewed",
  newprofile: "profile pages with Delete, not reviewed",
  deleteprofile: "profile pages with Delete, not reviewed",
  loginsimportreport: "lists the logins an import took, not reviewed",
  fingerprintingprotection: "a developer page with few controls, not reviewed",
  glean: "a developer page, not reviewed",
  "url-classifier": "a developer page, not reviewed",
  checkerboard: "a developer page with a null principal, not reviewed",
  "sync-log": "file links only",
  keyboard: "not reviewed",
  buildconfig: "text, nothing to click",
  license: "text, nothing to click",
  rights: "text, nothing to click",
  credits: "text, nothing to click",
  mozilla: "text, nothing to click",
  robots: "an easter egg, nothing to click",
  logo: "an image",
  blank: "not a page",
  srcdoc: "not a page",
  performance: "redirects to about:processes",
};
