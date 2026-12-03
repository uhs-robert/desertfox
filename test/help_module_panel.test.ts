import assert from "node:assert/strict";
import { test } from "node:test";
import "../src/background/command_modules.ts";
import { module_panel_key, module_panel_model, NEWER_MODULE } from "../src/help/module_panel.ts";
import { MODULE_LEVEL, NEEDED_MODULE_LEVEL } from "../src/shared/browser_module_levels.ts";
import type { ModuleStatus } from "../src/shared/browser_module_protocol.ts";
import { module_install_command } from "../src/shared/native_host.ts";
import { module_hash, module_page_of_hash } from "../src/shared/permission_grant.ts";
import { registry } from "../src/shared/registry/builtin.ts";

const HASH = "e".repeat(64);
const MATCHED: ModuleStatus = { result: "matched", module_version: "0.3", module_v: 1 };
const OLDER: ModuleStatus = { result: "mismatch", module_version: "0.2", module_v: 0 };
const NEWER: ModuleStatus = { result: "mismatch", module_version: "0.9", module_v: 2 };

const body_of = (command: string): string => command.split(" | sudo sh -c '")[1]!.slice(0, -1);

test("the command pipes the release tar into root's shell, which checks its own copy before it unpacks and runs it", () => {
  assert.equal(
    module_install_command("1.0.2.95", HASH),
    "curl -fsSL https://github.com/uhs-robert/desertfox/releases/download/v1.0.2.95/desertfox-module.tar | sudo sh -c " +
      `'d=$(mktemp -d) || exit 1; clean() { rm -rf -- "$d"; }; trap clean EXIT; cd "$d" && cat > b.tar && echo "${HASH}  b.tar" | sha256sum -c && tar -xf b.tar --no-same-owner && bash install.sh'`,
  );
  assert.match(module_install_command("1.0.3", HASH), /download\/v1\.0\.3\/desertfox-module\.tar \| sudo sh -c '/);
});

test("an option goes after bash install.sh, inside the quotes, and no body holds a single quote, a backslash or a line break", () => {
  assert.match(module_install_command("1.0.3", HASH, "--uninstall"), /bash install\.sh --uninstall'$/);
  for (const option of [undefined, "--uninstall", "--no-loader", "--run-existing"] as const) {
    const command = module_install_command("1.0.3.4", HASH, option);
    const body = body_of(command);
    assert.ok(!body.includes("'") && !body.includes("\\") && !command.includes("\n"), command);
  }
});

test("the install page of a signed build shows the checked command, the two folds and steps 2 to 4", () => {
  for (const status of [undefined, { result: "waiting" } as const, MATCHED, OLDER]) {
    const model = module_panel_model("install", "1.0.3", HASH, status);
    assert.equal(model.title, "Install the browser module");
    assert.equal(model.command, module_install_command("1.0.3", HASH));
    assert.match(model.before[0]!, /optional part for Linux.*full browser rights/);
    assert.match(model.before[1]!, /^Step 1: copy this command/);
    assert.deepEqual(model.folds.map((fold) => fold.summary), ["How the command checks the download", "Options, another Firefox folder, uninstall"]);
    assert.match(model.folds[0]!.lines[0]!, /module for version 1\.0\.3\./);
    assert.deepEqual(model.after.map((line) => line.slice(0, 7)), ["Step 2:", "Step 3:", "Step 4:"]);
  }
});

test("a development build and a build without the module hash name the checkout instead of a command", () => {
  for (const page of ["install", "update"] as const) {
    const development = module_panel_model(page, "main", undefined, MATCHED);
    assert.equal(development.command, undefined);
    assert.ok(development.before.some((line) => /development install.*sudo browser_module\/install\.sh/.test(line)), page);
    const unhashed = module_panel_model(page, "1.0.3", undefined, MATCHED);
    assert.equal(unhashed.command, undefined);
    assert.ok(unhashed.before.some((line) => /no module hash/.test(line)), page);
    assert.deepEqual(unhashed.folds, []);
  }
});

test("neither page offers a command to a module newer than this DesertFox", () => {
  for (const page of ["install", "update"] as const) {
    const model = module_panel_model(page, "1.0.3", HASH, NEWER);
    assert.equal(model.command, undefined, page);
    assert.ok(model.before.includes(NEWER_MODULE), page);
    assert.deepEqual(model.after, [], page);
  }
});

test("a module of a higher level than this DesertFox gets no command, and one of this level or with no level does", () => {
  const matched_at = (level: number): ModuleStatus => ({ result: "matched", module_version: "0.3", module_v: 1, level });
  const higher = matched_at(MODULE_LEVEL + 1);
  for (const page of ["install", "update"] as const) {
    assert.equal(module_panel_model(page, "1.0.3", HASH, higher).command, undefined, page);
    assert.ok(module_panel_model(page, "1.0.3", HASH, higher).before.includes(NEWER_MODULE), page);
    for (const status of [matched_at(MODULE_LEVEL), MATCHED]) assert.equal(module_panel_model(page, "1.0.3", HASH, status).command, module_install_command("1.0.3", HASH), page);
  }
});

test("the update page says the module's state, and offers the command only to a module that answered and is not newer", () => {
  const cases: [ModuleStatus | undefined, RegExp, boolean][] = [
    [{ ...MATCHED, level: NEEDED_MODULE_LEVEL }, new RegExp(`^The module has level ${NEEDED_MODULE_LEVEL}, and DesertFox needs no higher level\\. The command installs the module files of DesertFox 1\\.0\\.3\\.$`), true],
    [{ ...MATCHED, level: NEEDED_MODULE_LEVEL - 1 }, new RegExp(`^The module has level ${NEEDED_MODULE_LEVEL - 1}\\. DesertFox needs level ${NEEDED_MODULE_LEVEL}\\.$`), true],
    [MATCHED, new RegExp(`^The module states no level\\. DesertFox needs level ${NEEDED_MODULE_LEVEL}\\.$`), true],
    [OLDER, /^The module speaks an older version of the channel\.$/, true],
    [NEWER, /^The module is newer than this DesertFox\./, false],
    [{ result: "waiting" }, /^No module is connected\. .*Otherwise run :browser_module\.install\.$/, false],
    [undefined, /^The setting browser_module is off/, false],
    [{ result: "invalid", problem: "hello is too large" }, /^DesertFox ignored the module's hello: hello is too large\.$/, false],
  ];
  for (const [status, line, offers] of cases) {
    const model = module_panel_model("update", "1.0.3", HASH, status);
    assert.equal(model.title, "Update the browser module");
    assert.match(model.before[0]!, line);
    assert.equal(model.command !== undefined, offers, String(line));
    if (offers) assert.match(model.after[0]!, /^Step 2: restart Firefox at once\./);
  }
});

test("each command opens its own page with a fresh nonce, and the route accepts only the two pages", () => {
  assert.notEqual(module_hash("install", 1), module_hash("install", 2));
  assert.equal(module_page_of_hash(module_hash("update", 7)), "update");
  assert.equal(module_page_of_hash("#module/install"), "install");
  for (const hash of ["", "#/", "#module/", "#module/remove", "#modules/install", "#grant/nativeMessaging"]) {
    assert.equal(module_page_of_hash(hash), undefined, hash);
    assert.equal(module_panel_key(hash), undefined, hash);
  }
  assert.notEqual(module_panel_key(module_hash("update", 1)), module_panel_key(module_hash("update", 2)), "a second run builds the panel again");
  for (const id of ["browser_module.install", "browser_module.update"]) assert.equal(registry.find(id)?.runs_in, "background", id);
});
