import assert from "node:assert/strict";
import { test } from "node:test";
import { STYLE } from "../../src/content/toast.ts";

// Each toast kind frames itself in the color of one theme role.
const KIND_ROLES = { error: "error", warning: "warn", info: "info", success: "ok" };

test("each toast kind takes its frame color from its own role variable", () => {
  assert.match(/\.desertfox-toast \{([^}]*)\}/.exec(STYLE)?.[1] ?? "", /--kind: var\(--desertfox-error, #[0-9a-f]{6}\)/);
  for (const [kind, role] of Object.entries(KIND_ROLES).filter(([kind]) => kind !== "error")) {
    const rule = new RegExp(`\\.desertfox-toast\\.${kind} \\{([^}]*)\\}`).exec(STYLE)?.[1];
    assert.match(rule ?? "", new RegExp(`--kind: var\\(--desertfox-${role}, #[0-9a-f]{6}\\)`), kind);
  }
});

test("the toast text stays on the core colors in every kind", () => {
  assert.doesNotMatch(STYLE.replace(/--kind: var\([^)]*\)/g, ""), /--desertfox-(error|warn|ok|info)/);
});
