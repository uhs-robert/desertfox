// The chapters of the video in a tab's top frame, as the rows of the `chapter` list. The reader lives in the `site_actions` bundle, which the first ask loads.

import { clock } from "../shared/media.ts";
import type { ChapterItem, SessionItem } from "../shared/messages/content.ts";
import { refused_as } from "../shared/swallow.ts";

export type ChapterDeps = {
  load_bundle: (tab_id: number) => Promise<unknown>;
  ask: (tab_id: number) => Promise<ChapterItem[] | undefined>;
};

// A video with no chapters lists one dim row that says so, which no pick can take. A page that refuses the bundle, or a tab that closed meanwhile, counts as a video with no chapters.
export async function ask_chapters(deps: ChapterDeps, tab_id: number): Promise<SessionItem[]> {
  const chapters = (await refused_as(deps.load_bundle(tab_id).then(() => deps.ask(tab_id)), undefined)) ?? [];
  return chapters.length === 0 ? [{ name: "This video has no chapters", description: "", muted: true }] : chapters.map(({ title, start }) => ({ name: title, description: clock(start) }));
}
