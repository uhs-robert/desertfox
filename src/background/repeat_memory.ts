// The request `.` replays, in `storage.session` so a background restart keeps it. A private window has its own slot, cleared when the last private window closes.

import type { CommandDef } from "../shared/command.ts";
import type { BoundInvocation } from "../shared/invocation.ts";
import { apply_count } from "./count.ts";
import { print_command } from "../shared/registry/print_command.ts";
import { REPEAT_PRIVATE_STORAGE_KEY, REPEAT_STORAGE_KEY } from "../shared/config/storage_keys.ts";
import { keep_chain } from "../shared/swallow.ts";

type SessionStorage = Pick<typeof browser.storage.session, "get" | "set" | "remove">;

export type RepeatMemory = {
  save: (invocations: BoundInvocation[], is_private: boolean, from_addon: boolean) => Promise<void>;
  load: (is_private: boolean) => Promise<BoundInvocation[] | undefined>;
};

// `from_addon`: the request took a step from another add-on's page. A macro that records its replay on a web page must not put that step on disk.
export type StoredRequest = { invocations: BoundInvocation[]; from_addon: boolean };

// `in_turn` runs a job in the queue that owns every write to the slot. The job gets the memory without its own queueing, because a write inside a job must not wait for the job itself.
export type QueuedRepeatMemory = RepeatMemory & {
  in_turn: <Result>(job: (unqueued: RepeatMemory) => Promise<Result>) => Promise<Result>;
  load_request: (is_private: boolean) => Promise<StoredRequest | undefined>;
  clear_private_without_window: () => Promise<void>;
};

export const no_repeat_memory: RepeatMemory = { save: async () => undefined, load: async () => undefined };

const slot_key = (is_private: boolean) => (is_private ? REPEAT_PRIVATE_STORAGE_KEY : REPEAT_STORAGE_KEY);

// Every write goes through one queue, entered before the job's first await. So the last key press wins, a `.` typed next waits for the write,
// and a private write cannot land after the clear. The window check runs inside the job, so a window that just opened keeps its slot.
export function create_repeat_memory(storage: SessionStorage, has_private_window: () => Promise<boolean> = async () => true): QueuedRepeatMemory {
  let queue: Promise<unknown> = Promise.resolve();
  const in_turn = <Result>(job: () => Promise<Result>): Promise<Result> => {
    const turn = queue.then(job, job);
    queue = keep_chain(turn);
    return turn;
  };
  // The slot holds the bare list, or the whole request when it came from another add-on's page.
  const load_request = async (is_private: boolean): Promise<StoredRequest | undefined> => {
    const stored: unknown = (await storage.get(slot_key(is_private)))[slot_key(is_private)];
    if (Array.isArray(stored)) return { invocations: stored as BoundInvocation[], from_addon: false };
    const invocations = (stored as StoredRequest | undefined)?.invocations;
    return Array.isArray(invocations) ? { invocations, from_addon: true } : undefined;
  };
  const unqueued: RepeatMemory = {
    save: async (invocations, is_private, from_addon) => {
      // A private command that finishes after its last window closed must not outlive it.
      if (is_private && !(await has_private_window())) return;
      await storage.set({ [slot_key(is_private)]: from_addon ? ({ invocations, from_addon } satisfies StoredRequest) : invocations });
    },
    load: async (is_private) => (await load_request(is_private))?.invocations,
  };
  return {
    in_turn: (job) => in_turn(() => job(unqueued)),
    save: (invocations, is_private, from_addon) => in_turn(() => unqueued.save(invocations, is_private, from_addon)),
    load: (is_private) => in_turn(() => unqueued.load(is_private)),
    load_request: (is_private) => in_turn(() => load_request(is_private)),
    clear_private_without_window: () =>
      in_turn(async () => {
        if (await has_private_window()) return;
        await storage.remove(REPEAT_PRIVATE_STORAGE_KEY);
      }),
  };
}

// A key binding's prompt and label are not part of what ran.
export const as_stored = ({ id, args, count }: BoundInvocation): BoundInvocation => ({ id, ...(args === undefined ? {} : { args }), ...(count === undefined ? {} : { count }) });

const PREVIEW_CHARS = 48;

// What `.` would run, as the command line that does the same (a count the command line cannot spell shows as a `5× ` prefix), or the label, with the same prefix, for a command with no name to type. Steps join with ` | `.
// Reads the normal slot only: a private window's step stays out of the panel, which any page in the tab can ask for.
export async function repeat_preview(memory: Pick<RepeatMemory, "load">, find_command: (id: string) => CommandDef | undefined): Promise<string | undefined> {
  const steps = await memory.load(false);
  if (!steps?.length) return undefined;
  const line = steps
    .map((step) => {
      const command = find_command(step.id);
      if (command === undefined) return step.id;
      if (command.name === undefined) {
        // A label has no argument slot, so a count that maps to an arg shows as the same prefix.
        const count = typeof command.count === "object" ? step.count : apply_count(command, step).times;
        return count !== undefined && count > 1 ? `${count}\u00d7 ${command.label}` : command.label;
      }
      const { args, times } = apply_count(command, step);
      const text = `:${print_command(command, args ?? {}, { flags: "long" })}`;
      return times > 1 ? `${times}\u00d7 ${text}` : text;
    })
    .join(" | ")
    .replace(/\s+/g, " ");
  return line.length > PREVIEW_CHARS ? `${line.slice(0, PREVIEW_CHARS - 1)}\u2026` : line;
}

// The answer to `read_repeat_preview`: nothing for a private tab or with the setting off.
export const answer_repeat_preview = async ({ is_private, enabled }: { is_private: boolean; enabled: boolean }, memory: Pick<RepeatMemory, "load">, find_command: (id: string) => CommandDef | undefined): Promise<string | undefined> =>
  is_private || !enabled ? undefined : repeat_preview(memory, find_command);
