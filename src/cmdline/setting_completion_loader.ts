// Loads the setting completion chunk on the first setting completion. A read says the rows are not in yet, and `on_ready` fires when they land so the page completes again.

import type { SettingCompletionApi, SettingRead } from "../shared/completion/sources.ts";
import { SETTING_COMPLETION_FILE, SETTING_COMPLETION_GLOBAL } from "./setting_completion_types.ts";

export function create_setting_completion_loader(doc: Document, on_ready: () => void) {
  let api: SettingCompletionApi | undefined;
  let loading = false;
  let closed = false;
  // The text whose completion saw the load fail. The same text asks again after the refresh, and must not start another load.
  let failed_text: string | undefined;
  const load = async (text: string) => {
    loading = true;
    try {
      await new Promise<void>((resolve, reject) => doc.head.append(Object.assign(doc.createElement("script"), { src: SETTING_COMPLETION_FILE, onload: () => resolve(), onerror: reject })));
      const landed = (globalThis as unknown as Record<string, SettingCompletionApi | undefined>)[SETTING_COMPLETION_GLOBAL];
      // A script that loads without handing over the rows counts as a failed load, or each read would append another tag.
      if (!landed) throw new Error("the setting completion chunk did not set its global");
      api = landed;
    } catch {
      failed_text = text;
    } finally {
      loading = false;
    }
    if (!closed) on_ready();
  };
  return {
    read: (text: string): SettingRead => {
      if (api) return { ready: true, api };
      if (loading) return { ready: false, failed: false };
      if (failed_text === text || closed) return { ready: false, failed: failed_text !== undefined };
      failed_text = undefined;
      void load(text);
      return { ready: false, failed: false };
    },
    // The line closed: a load still on its way refreshes nothing.
    close: () => {
      closed = true;
    },
  };
}
