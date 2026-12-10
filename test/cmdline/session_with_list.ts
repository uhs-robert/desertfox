// A session whose list chunk is already in, as it is once the page has loaded `cmdline_list.js`. Tests of the session itself use this. The tests of the chunk's lifecycle pass their own `list_chunk`.

import { create_list_ops } from "../../src/cmdline/list_ops.ts";
import { create_session as create_bare_session } from "../../src/cmdline/session.ts";
import type { SessionDeps } from "../../src/cmdline/session.ts";

export const create_session = (deps: Omit<SessionDeps, "list_chunk"> & Partial<Pick<SessionDeps, "list_chunk">>) => create_bare_session({ list_chunk: () => ({ ready: true, api: { create_list_ops } }), ...deps });
