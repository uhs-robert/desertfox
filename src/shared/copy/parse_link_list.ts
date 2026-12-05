// The inverse of `format_link_list` for the three formats that carry an address. Pure and DOM-free.
// The text is untrusted (a page can write the clipboard), so this reads any scheme and the caller decides which to open.

import type { ListedLink } from "./link_list.ts";

const MARKDOWN_LINE = /^(?:[-*+]\s+)?\[([^\]]*)\]\((\S+)\)$/;
const ORG_LINE = /^(?:[-+]\s+)?\[\[(\S+?)\]\[(.*)\]\]$/;
const PLAIN_LINE = /^\S+$/;

function parse_line(line: string): ListedLink | undefined {
  const markdown = MARKDOWN_LINE.exec(line);
  if (markdown) return { url: markdown[2]!, text: markdown[1]! };
  const org = ORG_LINE.exec(line);
  if (org) return { url: org[1]!, text: org[2]! };
  return PLAIN_LINE.test(line) ? { url: line, text: "" } : undefined;
}

// `format_link_list` turns every bracket of the text into a parenthesis, so the text holds no `]` and the first `](` ends it, even when the address holds one.
// One link per line, each line in its own format. A blank line (the break between windows) gives nothing. A line with no address, such as a title, is in `rejected_lines`.
// A plain line's text is empty. The escapes of `format_link_list` stay in the address (`%29` and `%5D` are the same address).
export const parse_link_list = (text: string): ListedLink[] => text.split(/\r?\n/).flatMap((line) => parse_line(line.trim()) ?? []);

// The nonblank lines that `parse_link_list` drops.
export const rejected_lines = (text: string): number => text.split(/\r?\n/).filter((line) => line.trim() !== "" && parse_line(line.trim()) === undefined).length;

const OPENABLE_SCHEMES: readonly string[] = ["http:", "https:"];

// The addresses a pasted list opens: http and https only, in the browser's normal form, each once. Any other scheme, an address that does not parse and a line with no address drop out.
export function web_addresses_of(links: readonly ListedLink[]): string[] {
  const seen = new Set<string>();
  for (const { url } of links) {
    const parsed = URL.parse(url);
    if (parsed !== null && OPENABLE_SCHEMES.includes(parsed.protocol)) seen.add(parsed.href);
  }
  return [...seen];
}
