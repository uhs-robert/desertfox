import { MODULE_FEATURES, MODULE_LEVEL } from "../../src/shared/browser_module_levels.ts";
import type { HelloFeature, ModulePart } from "../../src/shared/browser_module_levels.ts";
import { BROWSER_MODULE_PROTOCOL_VERSION } from "../../src/shared/browser_module_protocol.ts";

// A hello as the extension reads it: a level and the parts that do not run. Every part runs at this build's level unless the test says otherwise. A `level` of null leaves the field out.
export function hello_of({ level = MODULE_LEVEL, off = [] }: { level?: number | null; off?: readonly ModulePart[] } = {}): { v: number; module_version: string; level?: number; off?: ModulePart[] } {
  return { v: BROWSER_MODULE_PROTOCOL_VERSION, module_version: "0.3.0", ...(level !== null && { level }), ...(off.length > 0 && { off: [...off] }) };
}

// Only these parts run, the rest are off.
export const hello_with = (...parts: ModulePart[]): ReturnType<typeof hello_of> => hello_of({ off: (Object.keys(MODULE_FEATURES) as ModulePart[]).filter((part) => !parts.includes(part)) });

// The parts that hold any of these features run, the rest are off.
export const hello_saying = (...features: HelloFeature[]): ReturnType<typeof hello_of> => hello_with(...(Object.keys(MODULE_FEATURES) as ModulePart[]).filter((part) => features.some((feature) => Object.hasOwn(MODULE_FEATURES[part], feature))));
