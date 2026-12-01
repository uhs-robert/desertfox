// A close that Firefox holds, as it does while a page asks whether to leave. The test settles it.
export function held_close() {
  let settle!: { resolve: () => void; reject: (error: Error) => void };
  const promise = new Promise<void>((resolve, reject) => (settle = { resolve, reject }));
  return { run: () => promise, ...settle };
}
