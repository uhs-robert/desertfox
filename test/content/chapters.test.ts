import assert from "node:assert/strict";
import { test } from "node:test";
import { read_chapters, seek_to_chapter, type ChapterRow } from "../../src/content/lib/chapters.ts";

const PAGE = "https://www.youtube.com/watch?v=aircAruvnKk&list=x";

const row = (href: string, title: string | undefined): ChapterRow => ({
  querySelector: (selector) => {
    if (selector === "a") return { getAttribute: () => href, textContent: null };
    if (selector === "#details" && title !== undefined) return { getAttribute: () => null, textContent: `\n    ${title}\n    ${title}\n    0:05\n  ` };
    return null;
  },
});

// The first chapter links to the video with no time.
const link = (start: number, video = "aircAruvnKk") => (start === 0 ? `/watch?v=${video}` : `/watch?v=${video}&t=${start}s`);

test("the rows of one video give its chapters once, in play order", () => {
  // The panels repeat the list, so each chapter has several rows, and a carousel can list them out of order.
  const rows = [row(link(162), "What are neurons?"), row(link(0), "Intro"), row(link(0), "Intro"), row(link(162), "What are neurons?"), row(link(331), "Why layers?")];
  assert.deepEqual(read_chapters(PAGE, rows), [
    { title: "Intro", start: 0 },
    { title: "What are neurons?", start: 162 },
    { title: "Why layers?", start: 331 },
  ]);
});

test("a row of another video is left out while the page changes video", () => {
  assert.deepEqual(read_chapters(PAGE, [row(link(0, "IHZwWFHWa-w"), "Old"), row(link(10), "New")]), [{ title: "New", start: 10 }]);
});

test("a page with no video id, no rows, or rows with no title lists nothing", () => {
  assert.deepEqual(read_chapters("https://www.youtube.com/", [row(link(0), "Intro")]), []);
  assert.deepEqual(read_chapters(PAGE, []), []);
  assert.deepEqual(read_chapters(PAGE, [row(link(5), undefined), row("/watch?v=other&t=9s", "Elsewhere")]), []);
});

test("a pick seeks the video to the chapter by title or place, and refuses what is no chapter", () => {
  const chapters = [{ title: "Intro", start: 0 }, { title: "Next part", start: 90 }, { title: "Next", start: 120 }];
  const video = { currentTime: 40 };
  seek_to_chapter("Next part", chapters, video, false);
  assert.equal(video.currentTime, 90);
  seek_to_chapter("3 ", chapters, video, false);
  assert.equal(video.currentTime, 120);
  seek_to_chapter("next", chapters, video, false);
  assert.equal(video.currentTime, 120, "an exact title beats a longer one that holds it");
  seek_to_chapter("part", chapters, video, false);
  assert.equal(video.currentTime, 90, "text that is no title takes the first title that holds it");
  assert.throws(() => seek_to_chapter("4", chapters, video, false), /Pick a chapter/);
  assert.throws(() => seek_to_chapter("Gone", chapters, video, false), /Pick a chapter/);
  assert.throws(() => seek_to_chapter("1", [], video, false), /no chapters/);
  assert.throws(() => seek_to_chapter("1", chapters, null, false), /No video/);
  const at_ad = { currentTime: 3 };
  assert.throws(() => seek_to_chapter("2", chapters, at_ad, true), /ad is playing/);
  assert.equal(at_ad.currentTime, 3, "no seek happens during an ad");
  assert.equal(video.currentTime, 90);
});

test("a pick keeps its place when two chapters share a title or a title is only digits", () => {
  const chapters = [{ title: "Part", start: 10 }, { title: "1", start: 20 }, { title: "Part", start: 30 }, { title: "1984", start: 40 }];
  const video = { currentTime: 0 };
  seek_to_chapter("3 Part", chapters, video, false);
  assert.equal(video.currentTime, 30, "the later of two equal titles");
  seek_to_chapter("2 1", chapters, video, false);
  assert.equal(video.currentTime, 20, "a title of one digit");
  seek_to_chapter("4 1984", chapters, video, false);
  assert.equal(video.currentTime, 40, "a title of digits");
  seek_to_chapter("1984", chapters, video, false);
  assert.equal(video.currentTime, 40, "a lone number past the end is a title");
  seek_to_chapter("1", chapters, video, false);
  assert.equal(video.currentTime, 10, "a lone number in range is a place");
});
