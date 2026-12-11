// The `vim` bundle: vim mode inside a textarea or an input. The key grammar is the engine in `src/shared/vim_edit/`, the edits land through `direct_adapter.ts`, and `session.ts` joins them. Behavior is in `docs/design/keys.md`, section "Vim mode".

import type { PageHostApi } from "../bundle_host.ts";
import { takes_vim_mode } from "../editable.ts";
import { is_secret_field } from "../lib/secret_field.ts";
import type { TextBox } from "./direct_adapter.ts";
import { create_session } from "./session.ts";
import { block_typed_text } from "./typed_text.ts";

type VimWindow = { desertfox_host?: PageHostApi; desertfox_vim_ready?: true };
const page = window as unknown as VimWindow;

const INSERT_KEYS: Record<string, string> = { here: "i", after: "a", line_start: "I", line_end: "A", below: "o", above: "O" };

type Args = Record<string, unknown>;

// A handler for each command: the keys the args stand for go to the session.
function commands(host: PageHostApi): void {
  const session = create_session({
    focused: host.focused_,
    as_box: (element) => (takes_vim_mode(element) && element!.isConnected ? (element as Element & TextBox) : undefined),
    is_secret: is_secret_field,
    show_toast: (message) => host.show_toast_(message),
    set_mode: (mode) => host.set_mode_(mode),
  });
  const run = (keys: (args: Args) => string[]) => (args: Args) => session.run(keys(args));
  host.register_handler_("vim.enter_insert", run((args) => [INSERT_KEYS[args.where as string]!]));
  // The mode began here, or began again. A mode left before the bundle was in has nothing to start.
  host.register_handler_("vim.start", (args) => {
    if (host.get_mode() === "vim") session.start(args.back === 1);
  });
  host.register_sink_("vim", { on_token_: session.on_token, exit: session.exit });
}

// A second run would register again for nothing. With no host, content.js has not started here, and the load it asks for later registers.
const host = page.desertfox_host;
if (!page.desertfox_vim_ready && host) {
  page.desertfox_vim_ready = true;
  block_typed_text(host);
  commands(host);
}
