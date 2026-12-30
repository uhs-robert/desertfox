// The warning count that every reload path puts in its message.

import { wait_for_snapshot } from "./browser_deps.ts";
import { warn_and_go } from "../shared/swallow.ts";
import { read_warnings } from "../shared/config/storage_keys.ts";

export const SNAPSHOT_WAIT_MS = 2000;

// A reload publishes the config and the browser module snapshot lines follow from it a moment later. The count waits for that write, so it matches the lines the Help page shows. A stuck or failed write counts what is stored. `config_count` is the answer when the storage cannot be read.
export async function count_warnings_after_reload(config_count: number, wait_ms: number = SNAPSHOT_WAIT_MS): Promise<number> {
  const wait_failed = warn_and_go("reload warning count: the snapshot write failed, counting what is stored");
  let timer: ReturnType<typeof setTimeout> | undefined;
  const gave_up = new Promise<void>((resolve) => {
    timer = setTimeout(() => (wait_failed(`no answer in ${wait_ms} ms`), resolve()), wait_ms);
  });
  try {
    await Promise.race([wait_for_snapshot().catch(wait_failed), gave_up]);
    return (await read_warnings(browser.storage)).length;
  } catch (error) {
    wait_failed(error);
    return config_count;
  } finally {
    clearTimeout(timer);
  }
}
