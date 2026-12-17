// Applies a command's count rule to an invocation. The content bundle has no
// registry, so the rule arrives on the `LeafStep` that ran.

import type { CheckedArgs, CountBehavior } from "../shared/index.ts";

// The content commands that take their whole count in `args.count` (`counts_itself` in the registry). The content script has no registry, and the router does this for a run it makes: this is the same rule for a run that does not pass the router, as `*` does. A test keeps the list equal to the registry.
export const COUNTS_ITSELF_IN_CONTENT: ReadonlySet<string> = new Set(["find.next", "find.prev", "find.open"]);

// One entry per run: "repeat" yields `count` copies of the args, or one run with the count in its args for a command that counts itself.
export function args_for_count(args: CheckedArgs, count: number | undefined, rule: CountBehavior, counts_itself = false): CheckedArgs[] {
  if (count === undefined || rule === "ignore") return [args];
  if (rule === "repeat") return counts_itself ? [count > 1 ? { ...args, count } : args] : Array.from({ length: count }, () => args);
  return [{ ...args, [rule.param]: count }];
}
