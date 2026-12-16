// The warning count that every reload path puts in its message.

import { wait_for_snapshot } from "./browser_deps.ts";
import { best_effort } from "../shared/swallow.ts";
import { read_warnings } from "../shared/config/storage_keys.ts";

export const SNAPSHOT_WAIT_MS = 2000;

// A reload publishes the config and the browser module snapshot lines follow from it a moment later. The count waits for that write, so it matches the lines the Help page shows. A stuck or failed write counts what is stored. `config_count` is the answer when the storage cannot be read.
export async function count_warnings_after_reload(config_count: number, wait_ms: number = SNAPSHOT_WAIT_MS): Promise<number> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const gave_up = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, wait_ms);
  });
  try {
    await Promise.race([best_effort(wait_for_snapshot()), gave_up]);
    return (await read_warnings(browser.storage)).length;
  } catch {
    return config_count;
  } finally {
    clearTimeout(timer);
  }
}
