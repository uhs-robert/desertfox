// The compiled default keymap, with a user's own sections over it.

import "../../src/background/command_modules.ts";
import { compile_config } from "../../src/background/compile.ts";
import { empty_config } from "../../src/shared/config/config_load.ts";
import { DEFAULT_KEYMAP } from "../../src/shared/keys/default_keymap.ts";
import type { KeymapConfig } from "../../src/shared/keymap.ts";
import { registry } from "../../src/shared/registry/builtin.ts";

export const compiled_default_keymap = (keymap: KeymapConfig = {}) =>
  compile_config({ config: { ...empty_config(), keymap }, default_keymap: DEFAULT_KEYMAP, get_command: (id) => registry.get(id), enum_sources: {} }).compiled;
