// Converts the GitHub release text of tools/release_notes.mjs (`text`) into the plain text of the AMO "release notes" field: the intro paragraph plus a link to the GitHub release of that version. The full notes live on the GitHub release and have no length cap.
// Usage: node tools/amo_notes.mjs [file]    reads the file, or stdin without one, and prints the plain text. Fails when the title line "# DesertFox <version>" is missing, when the intro is empty or when the result is longer than MAX_LENGTH.
// Rules: the intro is the text between the title and the first heading (any level, outside a code fence). AMO shows the field as plain text, so bold, code ticks and fences go, and a link [text](url) becomes "text (url)". Bullets stay as "- ". No HTML.
// Node only, like release_notes.mjs. `just release` and `just release_submit_listed` run it.

import { readFileSync } from "node:fs";

// AMO counts code points, not UTF-16 units. AMO's API docs state no limit for version release_notes. 3000 is the limit the API itself answered with (400 "Ensure this field has no more than 3000 characters."), so the check runs before the GitHub release goes public.
const MAX_LENGTH = 3000;
const RELEASES_URL = "https://github.com/uhs-robert/desertfox/releases/tag";

const fail = (message) => {
  console.error(`amo_notes: ${message}`);
  process.exit(1);
};

const strip_inline = (line) =>
  line
    .replace(/!?\[([^\]]*)\]\(([^)\s]+)\)/g, (_, text, url) => (text === "" || text === url ? url : `${text} (${url})`))
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/`([^`]*)`/g, "$1");

// The version from the title line, and the lines before the first later heading. A fence closes only on the same character, at least as long as the opening, with nothing after it (CommonMark, as in release_notes.mjs). A "#" line inside a fence is body text.
export const split_intro = (markdown) => {
  const lines = markdown.split("\n");
  const title = /^# DesertFox (\S+) *$/.exec(lines[0] ?? "");
  if (!title) return null;
  const intro = [];
  let fence = null;
  for (const line of lines.slice(1)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    let is_fence_line = false;
    if (fence === null && marker) {
      fence = marker[1];
      is_fence_line = true;
    } else if (fence !== null && marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && marker[2].trim() === "") {
      fence = null;
      is_fence_line = true;
    } else if (fence === null && /^ {0,3}#{1,6}([ \t]|$)/.test(line)) break;
    intro.push({ line, in_fence: fence !== null || is_fence_line, is_fence_line });
  }
  return { version: title[1], intro };
};

// Only the lines that open or close a fence go. Everything between stays as typed, even a shorter fence line inside a longer fence.
const to_plain = (intro) =>
  intro
    .filter(({ is_fence_line }) => !is_fence_line)
    .map(({ line, in_fence }) => (in_fence ? line : strip_inline(line.replace(/^(\s*)[*+] /, "$1- "))))
    .join("\n")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

export const convert = (markdown) => {
  const parts = split_intro(markdown);
  if (parts === null) return { error: 'the release text must start with the title line "# DesertFox <version>", as `node tools/release_notes.mjs text` writes it.' };
  const intro = to_plain(parts.intro);
  if (intro === "") return { error: 'the release notes have no intro. Write a paragraph before the first heading under "# Next release" in RELEASE.md: AMO shows only that paragraph and a link to the GitHub release.' };
  return { text: `${intro}\n\nFull release notes: ${RELEASES_URL}/v${parts.version}` };
};

if (process.argv[1] === import.meta.filename) {
  const file = process.argv[2];
  let input;
  try {
    input = readFileSync(file ?? 0, "utf8");
  } catch {
    fail(`cannot read ${file ?? "stdin"}.`);
  }
  const { text, error } = convert(input);
  if (error) fail(error);
  const length = [...text].length;
  if (length > MAX_LENGTH) fail(`the AMO text is ${length} characters long, but AMO accepts at most ${MAX_LENGTH}. Shorten the intro before the first heading under "# Next release" in RELEASE.md.`);
  process.stdout.write(text);
}
