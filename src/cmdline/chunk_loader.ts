// Loads a lazy page chunk on the first read. A read says the chunk is not in yet, and `on_ready` fires when it lands so the page completes again.

export type ChunkRead<Api> = { ready: true; api: Api } | { ready: false; failed: boolean };
export type ChunkSpec = { file: string; global: string };

export function create_chunk_loader<Api>(doc: Document, spec: ChunkSpec, on_ready: () => void) {
  let api: Api | undefined;
  let loading = false;
  let closed = false;
  // The text whose completion saw the load fail. The same text asks again after the refresh, and must not start another load.
  let failed_text: string | undefined;
  const load = async (text: string) => {
    loading = true;
    try {
      await new Promise<void>((resolve, reject) => doc.head.append(Object.assign(doc.createElement("script"), { src: spec.file, onload: () => resolve(), onerror: reject })));
      const landed = (globalThis as unknown as Record<string, Api | undefined>)[spec.global];
      // A script that loads without handing over its API counts as a failed load, or each read would append another tag.
      if (landed) api = landed;
      else failed_text = text;
    } catch {
      failed_text = text;
    } finally {
      loading = false;
    }
    if (!closed) on_ready();
  };
  return {
    read: (text: string): ChunkRead<Api> => {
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
