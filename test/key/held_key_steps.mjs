// Steps for the pieces that hold a key down: a read while the key is down, and a server whose pages arrive while it still is.
import { createServer } from "node:http";

// Reads while the key is still down: under load Firefox can report one more keydown with no repeat flag as the key goes up, which counts as a new press. The hold repeats the key about 24 times before the read.
export async function read_while_held({ press_keys, sleep }, key, read, ...modifiers) {
  const held = press_keys(...modifiers.flatMap((name) => ["-M", name]), "-P", key, "-s", "2500", "-p", key, ...modifiers.flatMap((name) => ["-m", name]));
  // The read takes longer than a failed press, which would then count as unhandled and end the worker. The await below still throws it.
  held.catch(() => {});
  let seen;
  try {
    await sleep(1500);
    seen = await read();
  } finally {
    await held;
  }
  // A click or a tab that a late repeat starts shows by then.
  await sleep(500);
  return seen;
}

// Answers after 2 s, so a held key repeats about 35 times on the old page. `requests` lists the method and path of each request.
export async function start_slow_server(on_teardown) {
  const requests = [];
  const server = createServer((request, response) => {
    if (request.url !== "/favicon.ico") requests.push(`${request.method} ${request.url}`);
    setTimeout(() => (response.writeHead(200, { "content-type": "text/html" }), response.end(`<!doctype html><title>slow</title><p>${request.url}`)), 2000);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  on_teardown(() => new Promise((resolve) => (server.closeAllConnections(), server.close(resolve))));
  return { requests, url_of: (path) => `http://127.0.0.1:${server.address().port}${path}` };
}
