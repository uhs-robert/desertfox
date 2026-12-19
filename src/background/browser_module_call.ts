// One call from the extension to the browser module and its answer. `send` writes the request and returns its id. The module's reply comes back later through `hear`. Every command the extension starts on the module goes through `call`.
import type { ModuleArgs, ModuleHello, ModuleReply, ModuleStatus } from "../shared/browser_module_protocol.ts";
import { refused_as } from "../shared/swallow.ts";
import { BROWSER_MODULE_HELLO_STORAGE_KEY, BROWSER_MODULE_STATUS_STORAGE_KEY, EXTENSION_TO_MODULE_KINDS, takes_window_keys, validate_module_hello } from "../shared/browser_module_protocol.ts";

export const NEEDS_MODULE = "Needs the browser module";
export const NEEDS_NEWER_MODULE = "Needs a newer browser module. Run :browser_module.update, then restart Firefox";
// The fixed words of a core that does not list the kind, or lists it with no file that answers it.
export const KIND_UNKNOWN: readonly string[] = ["the kind is not on the allow list", "no handler for this kind"];
export const MODULE_ANSWER_MS = 2000;

// `value` is the module's text answer, foreign input for the caller to check.
// `unanswered` marks a request that was written but got no reply: the answer time ran out or the module went away. Whether the module ran it is unknown, so a caller must not redo it some other way.
export type CallResult = { ok: true; value?: string } | { ok: false; error: string; unanswered?: true };

export type ModuleCallDeps = {
  send: (kind: string, args: ModuleArgs, on_id?: (id: string) => void) => Promise<{ ok: true; id: string } | { ok: false; problem: string }>;
  // Takes a request back out of the module's list.
  withdraw: (id: string) => Promise<void>;
  // What the hello check last found. Only a matched module can answer.
  read_status: () => Promise<ModuleStatus | undefined>;
  // Runs `run` once after `ms`. The returned function cancels it.
  later: (run: () => void, ms: number) => () => void;
};

export function create_module_call(deps: ModuleCallDeps) {
  const waiting = new Map<string, (result: CallResult) => void>();

  // An entry settles once: it leaves the map first, so a second reply, a late one or a clear finds nothing.
  const settle = (id: string, result: CallResult, withdraw = false): void => {
    const done = waiting.get(id);
    waiting.delete(id);
    // A call the module never answered must not run later, after the user saw it refused.
    if (done && withdraw) void refused_as(deps.withdraw(id), undefined);
    done?.(result);
  };

  return {
    hear(reply: ModuleReply): void {
      settle(reply.reply_to, reply.ok ? { ok: true, ...(reply.value !== undefined && { value: reply.value }) } : { ok: false, error: reply.error ?? "The browser module refused" });
    },
    // The module is gone or off: every call still waiting ends with NEEDS_MODULE.
    clear(): void {
      for (const id of [...waiting.keys()]) settle(id, { ok: false, error: NEEDS_MODULE, unanswered: true }, true);
    },
    // Hears each change of the status key. Anything but a matched module ends the waiting calls.
    status_changed(status: ModuleStatus | undefined): void {
      if (!is_matched(status)) this.clear();
    },
    // `answer_ms` is for a kind whose answer waits on the page, longer than the module's own waits, so the call never gives up on a step the module still runs.
    async call(kind: string, args: ModuleArgs = {}, answer_ms = MODULE_ANSWER_MS): Promise<CallResult> {
      if (EXTENSION_TO_MODULE_KINDS[kind]?.reply === false) return { ok: false, error: `${kind} is a push and never gets a reply` };
      if (!is_matched(await deps.read_status())) return { ok: false, error: NEEDS_MODULE };
      return new Promise<CallResult>((resolve) => {
        let id: string | undefined;
        // The wait is registered before the request is written, so a reply that comes at once finds it.
        const on_id = (made: string): void => {
          id = made;
          const cancel = deps.later(() => settle(made, { ok: false, error: NEEDS_MODULE, unanswered: true }, true), answer_ms);
          waiting.set(made, (result) => {
            cancel();
            // The module keeps an answer with typed keys in its list until the request is gone.
            if (EXTENSION_TO_MODULE_KINDS[kind]?.scrub) void refused_as(deps.withdraw(made), undefined);
            resolve(result);
          });
        };
        void refused_as(deps.send(kind, args, on_id), undefined).then((sent) => {
          if (sent?.ok) return;
          const failed = { ok: false, error: NEEDS_MODULE } as const;
          if (id === undefined) resolve(failed);
          else settle(id, failed, true);
        });
      });
    },
  };
}

export type ModuleCall = ReturnType<typeof create_module_call>;

// The background builds the module channel once, and the commands reach it through this handle. Until `attach_browser_module` runs, a call finds no module.
let channel_send: ModuleCallDeps["send"] = async () => ({ ok: false, problem: NEEDS_MODULE });
let channel_withdraw: ModuleCallDeps["withdraw"] = async () => undefined;

// A push gets no reply, so it skips the wait of `call`. Refused like a call when no channel is attached.
export const browser_module_push = (kind: string, args: ModuleArgs): ReturnType<ModuleCallDeps["send"]> => channel_send(kind, args);

export function attach_browser_module(channel: Pick<ModuleCallDeps, "send" | "withdraw">): void {
  channel_send = channel.send;
  channel_withdraw = channel.withdraw;
}

async function read_module_status(): Promise<ModuleStatus | undefined> {
  return (await browser.storage.session.get(BROWSER_MODULE_STATUS_STORAGE_KEY))[BROWSER_MODULE_STATUS_STORAGE_KEY] as ModuleStatus | undefined;
}

const is_matched = (status: ModuleStatus | undefined): boolean => status?.result === "matched";

// Whether a call can reach the module now. A hello alone does not say so: it stays in storage when the setting turns off.
export const module_is_matched = async (): Promise<boolean> => is_matched(await read_module_status());

// Whether the connected module takes the keymap's window table, for the lists that show keys.
export const module_holds_window_keys = async (): Promise<boolean> => takes_window_keys(await read_module_status());

export const browser_module_call = create_module_call({
  send: (kind, args, on_id) => channel_send(kind, args, on_id),
  withdraw: (id) => channel_withdraw(id),
  read_status: read_module_status,
  later: (run, ms) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
});

// The module's last hello, so a command can ask which features it runs. Undefined when there is none or it is not valid.
export async function read_module_hello(): Promise<ModuleHello | undefined> {
  const hello = validate_module_hello((await browser.storage.session.get(BROWSER_MODULE_HELLO_STORAGE_KEY))[BROWSER_MODULE_HELLO_STORAGE_KEY]);
  return hello.ok ? hello.value : undefined;
}
