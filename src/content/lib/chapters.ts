import { RuntimeRefusal } from "../../shared/command.ts";
import type { ChapterItem } from "../../shared/messages/content.ts";

export const CHAPTER_ROW = "ytd-macro-markers-list-item-renderer";

type RowPart = { getAttribute(name: string): string | null; textContent: string | null };
export type ChapterRow = { querySelector(selector: string): RowPart | null };

// A row's text holds the title twice and then the time, one per line. The link of the first chapter has no `t`, so a missing time is second 0. YouTube builds the same chapters into two panels and a carousel, so a start second is kept once. A row of another video stays out: while the page changes video the old rows can outlive the address, and each row's link names its own video.
export function read_chapters(page_url: string, rows: ArrayLike<ChapterRow>): ChapterItem[] {
  const video = new URL(page_url).searchParams.get("v");
  const by_start = new Map<number, string>();
  for (const row of Array.from(rows)) {
    const link = new URL(row.querySelector("a")?.getAttribute("href") ?? "", page_url);
    const start = Number.parseInt(link.searchParams.get("t") ?? "0", 10);
    const title = row.querySelector("#details")?.textContent?.trim().split("\n")[0]?.trim();
    if (video !== null && link.searchParams.get("v") === video && start >= 0 && title && !by_start.has(start)) by_start.set(start, title);
  }
  return [...by_start].sort((a, b) => a[0] - b[0]).map(([start, title]) => ({ title, start }));
}

export type SeekTarget = { currentTime: number };

// `3 Intro` is what a completion pick puts in the line, as for headings: the place wins over the title, which keeps a pick of the later of two equal titles, or of a title like "1984", on its own chapter. A lone number is a place too, and a number past the end of the list is part of the title. The list is read again, so a pick that waited while the page changed video lands on the chapter now at that place, or refuses. Text that is no title takes the first title that holds it.
const NUMBER_PICK = /^(\d+)(?:\s+(.*))?$/s;

// While an ad plays the video element holds the ad stream, so a write to `currentTime` would skip the ad and leave the video where it is.
export function seek_to_chapter(typed: string, chapters: readonly ChapterItem[], video: SeekTarget | null, ad_playing: boolean): void {
  if (ad_playing) throw new RuntimeRefusal("An ad is playing, wait for it to end");
  const text = typed.trim().toLowerCase();
  const place = Number(NUMBER_PICK.exec(text)?.[1]);
  const chapter = place >= 1 && place <= chapters.length ? chapters[place - 1] : (chapters.find((one) => one.title.toLowerCase() === text) ?? chapters.find((one) => one.title.toLowerCase().includes(text)));
  if (!chapter) throw new RuntimeRefusal(chapters.length === 0 ? "This video has no chapters" : "Pick a chapter from the list");
  if (!video) throw new RuntimeRefusal("No video on the page");
  video.currentTime = chapter.start;
}
