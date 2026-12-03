// The panel that `:browser_module.install` and `:browser_module.update` open (home.html#module/<page>): the command that the user
// pastes into a terminal to install the module of this build's version, and on the update page the module's state first.
// The extension never runs the command. It only shows it.

import { BROWSER_MODULE_PROTOCOL_VERSION, BROWSER_MODULE_STATUS_STORAGE_KEY, type ModuleStatus } from "../shared/browser_module_protocol.ts";
import { MODULE_LEVEL, NEEDED_MODULE_LEVEL } from "../shared/browser_module_levels.ts";
import { host_channel, module_install_command } from "../shared/native_host.ts";
import { module_page_of_hash, type ModulePage } from "../shared/permission_grant.ts";
import { BUTTON_STYLE, command_with_copy, create_panel_controller, element, PANEL_STYLE, read_install_hashes, type PanelController } from "./grant_panel.ts";
import { module_status_text } from "./settings_model.ts";
import { NO_USER_CSS_HOLD, USER_CSS_PAUSED_NOTE, type UserCssHold } from "./user_css_gate.ts";

declare const browser: MessagingBrowser;

export type ModuleFold = { summary: string; lines: string[] };
// `before` comes first, then the command with its Copy button and the folds when there is one, then `after`.
export type ModulePanelModel = { title: string; before: string[]; command?: string; folds: ModuleFold[]; after: string[] };

const INSTALL_INTRO = "The browser module is an optional part for Linux. It runs DesertFox keys on pages an extension cannot reach. It runs with full browser rights, and the files go into the Firefox folder that all users of this machine share.";
const INSTALL_STEP_ONE = "Step 1: copy this command and run it in a terminal. sudo asks for your password.";
const INSTALL_STEPS_AFTER = [
  "Step 2: in about:config, set desertfox.browser_module.enabled to true. If it does not exist, create it as a Boolean.",
  "Step 3: turn on the setting browser_module.",
  "Step 4: restart Firefox.",
];
const UPDATE_STEP_ONE = "Step 1: copy this command and run it in a terminal.";
const UPDATE_STEP_AFTER = "Step 2: restart Firefox at once. Until then, new windows can mix old and new module files. If you already ran the command, restart now.";
const DEVELOPMENT_BUILD = "This is a development install, so there is no checked download. Run this from a checkout: sudo browser_module/install.sh";
const NO_MODULE_HASH = "This build carries no module hash, so there is no checked command. Run sudo browser_module/install.sh from a checkout of the same version.";
export const NEWER_MODULE = "The module is newer than this DesertFox. Update DesertFox. This page shows no command, because the one for this version installs an older module.";

const folds_for = (version: string): ModuleFold[] => [
  { summary: "How the command checks the download", lines: [`This signed build carries the SHA-256 hash of the module for version ${version}. Root writes the download to a folder that only root can open and checks that copy. If the hash differs, the command runs nothing from it.`] },
  {
    summary: "Options, another Firefox folder, uninstall",
    lines: [
      "If the script stops and names an option such as --no-loader, put the option after bash install.sh, before the last quote.",
      "For another Firefox folder, put DESERTFOX_FIREFOX_DIR=/path/to/firefox before bash install.sh.",
      "To remove the module, put --uninstall after bash install.sh, run the command and restart Firefox. Use the same folder as for the install.",
    ],
  },
];

// Profiles share one module, so the command of an older extension downgrades it for every profile. A module of the same
// level with newer files, or one whose level the page cannot read (the setting is off), still gets the command.
function module_is_newer(status: ModuleStatus | undefined): boolean {
  if (status?.result !== "matched" && status?.result !== "mismatch") return false;
  return status.module_v > BROWSER_MODULE_PROTOCOL_VERSION || (status.level ?? 0) > MODULE_LEVEL;
}

function matched_level_line(level: number, version: string): string {
  if (level === 0) return `The module states no level. DesertFox needs level ${NEEDED_MODULE_LEVEL}.`;
  if (level < NEEDED_MODULE_LEVEL) return `The module has level ${level}. DesertFox needs level ${NEEDED_MODULE_LEVEL}.`;
  return `The module has level ${level}, and DesertFox needs no higher level. The command installs the module files of DesertFox ${version}.`;
}

// The update page's line about the module, and whether a command may follow it. The command needs a module that answered.
function update_state(status: ModuleStatus | undefined, version: string): { line: string; offers_command: boolean } {
  if (status === undefined) return { line: "The setting browser_module is off, so DesertFox does not know the module. Turn it on, or run :browser_module.install.", offers_command: false };
  switch (status.result) {
    case "waiting": return { line: "No module is connected. If you installed it, restart Firefox and check desertfox.browser_module.enabled in about:config. Otherwise run :browser_module.install.", offers_command: false };
    case "invalid": return { line: module_status_text(status), offers_command: false };
    case "matched": return module_is_newer(status) ? { line: NEWER_MODULE, offers_command: false } : { line: matched_level_line(status.level ?? 0, version), offers_command: true };
    case "mismatch": return module_is_newer(status) ? { line: NEWER_MODULE, offers_command: false } : { line: "The module speaks an older version of the channel.", offers_command: true };
  }
}

// `channel` is `host_channel` of this build: "main" for a development install. `module_tar` is the signed hash, when the build carries one.
// `status` is the module status in session storage, undefined while the setting browser_module is off.
export function module_panel_model(page: ModulePage, channel: string, module_tar: string | undefined, status: ModuleStatus | undefined): ModulePanelModel {
  const step_one = (lead: string): Pick<ModulePanelModel, "before" | "command" | "folds"> => {
    if (channel === "main") return { before: [DEVELOPMENT_BUILD], folds: [] };
    if (module_tar === undefined) return { before: [NO_MODULE_HASH], folds: [] };
    return { before: [lead], command: module_install_command(channel, module_tar), folds: folds_for(channel) };
  };
  if (page === "install") {
    const title = "Install the browser module";
    if (module_is_newer(status)) return { title, before: [INSTALL_INTRO, NEWER_MODULE], folds: [], after: [] };
    const step = step_one(INSTALL_STEP_ONE);
    return { title, ...step, before: [INSTALL_INTRO, ...step.before], after: INSTALL_STEPS_AFTER };
  }
  const title = "Update the browser module";
  const state = update_state(status, channel);
  if (!state.offers_command) return { title, before: [state.line], folds: [], after: [] };
  const step = step_one(UPDATE_STEP_ONE);
  return { title, ...step, before: [state.line, ...step.before], after: [UPDATE_STEP_AFTER] };
}

const read_module_status = async (): Promise<ModuleStatus | undefined> => (await browser.storage.session.get(BROWSER_MODULE_STATUS_STORAGE_KEY))[BROWSER_MODULE_STATUS_STORAGE_KEY] as ModuleStatus | undefined;

async function build_panel(page: ModulePage, on_close: () => void): Promise<HTMLElement> {
  const version = browser.runtime.getManifest().version;
  const channel = host_channel((await browser.management.getSelf()).installType, version);
  const module_tar = channel === "main" ? undefined : (await read_install_hashes(version))?.module_tar;
  const model = module_panel_model(page, channel, module_tar, await read_module_status());

  const panel = element("section", undefined, PANEL_STYLE);
  panel.setAttribute("aria-label", model.title);
  const close = element("button", "Close", `${BUTTON_STYLE};float:right`);
  close.addEventListener("click", on_close);
  panel.append(close, element("h2", model.title, "margin:0 0 .5rem;font-size:1.1rem"), ...model.before.map((line) => element("p", line)));
  if (model.command !== undefined) panel.append(...command_with_copy(model.command));
  for (const fold of model.folds) {
    const details = element("details", undefined, "margin:.5rem 0 0");
    details.append(element("summary", fold.summary), ...fold.lines.map((line) => element("p", line)));
    panel.append(details);
  }
  panel.append(...model.after.map((line) => element("p", line)), element("p", USER_CSS_PAUSED_NOTE, "margin:.75rem 0 0;opacity:.7;font-size:.9em"));
  return panel;
}

// The whole hash, nonce included, so a second run of the command reads the module's state again.
export const module_panel_key = (hash: string): string | undefined => (module_page_of_hash(hash) === undefined ? undefined : hash);

// Mounted like the grant panel, outside the body, and it holds the user CSS off too, so no style rule can hide part of a command that runs as root.
export function mount_module_panel(user_css_hold: UserCssHold = NO_USER_CSS_HOLD): void {
  const controller: PanelController = create_panel_controller<HTMLElement>({
    wanted: () => module_panel_key(location.hash),
    build: () => build_panel(module_page_of_hash(location.hash)!, () => controller.close()),
    show: (panel) => {
      user_css_hold.set(true);
      document.documentElement.append(panel);
    },
    hide: (panel) => {
      user_css_hold.set(false);
      panel.remove();
    },
  });
  window.addEventListener("hashchange", () => void controller.sync());
  void controller.sync();
}
