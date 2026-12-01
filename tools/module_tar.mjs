// Builds desertfox-module.tar, the browser module as a GitHub release carries it: install.sh, the loader files and every module file, with no folder around them.
// The signed build carries the hash of the tar, and a reviewer rebuilds it, so the bytes depend on the file contents and names only: sorted names, fixed modes (a checkout's modes follow the umask), time 0, owner 0.
// Node only, and not the system tar, whose options and header bytes differ between systems.

import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// The names install.sh copies (module_name there).
const MODULE_NAME = /^desertfox-[a-z0-9-]+\.js$/;
// No part starts with a dot, so "..", and an editor's swap file beside a loader file, fail the stamp.
const ENTRY_PATH = /^[A-Za-z0-9_-][A-Za-z0-9._-]*(\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/;
const BLOCK_BYTES = 512;
const NAME_BYTES = 100;
const CHECKSUM_OFFSET = 148;
const CHECKSUM_BYTES = 8;

function octal(value, width) {
  const digits = value.toString(8).padStart(width - 1, "0");
  if (digits.length >= width) throw new Error(`module_tar: ${value} does not fit a ${width} byte ustar field.`);
  return `${digits}\0`;
}

// Field order and offsets: POSIX pax, "ustar Interchange Format". Everything left out stays zero.
function ustar_header({ path, mode, data }) {
  if (path.length > NAME_BYTES) throw new Error(`module_tar: ${path} is longer than the ${NAME_BYTES} byte ustar name.`);
  if (!ENTRY_PATH.test(path)) throw new Error(`module_tar: ${path} is not a plain relative path.`);
  const header = Buffer.alloc(BLOCK_BYTES);
  header.write(path, 0);
  header.write(octal(mode, 8), 100);
  header.write(octal(0, 8), 108); // uid
  header.write(octal(0, 8), 116); // gid
  header.write(octal(data.length, 12), 124);
  header.write(octal(0, 12), 136); // mtime
  header.write("0", 156); // a regular file
  header.write("ustar\x0000", 257);
  header.write(octal(0, 8), 329); // device major
  header.write(octal(0, 8), 337); // device minor
  // The checksum counts its own field as spaces.
  header.fill(" ", CHECKSUM_OFFSET, CHECKSUM_OFFSET + CHECKSUM_BYTES);
  const sum = header.reduce((total, byte) => total + byte, 0);
  header.write(`${octal(sum, CHECKSUM_BYTES - 1)} `, CHECKSUM_OFFSET);
  return header;
}

// Takes { path, mode, data } files in any order. A missing folder entry is fine: every tar makes the parent folders of a file.
export function ustar(files) {
  const paths = new Set(files.map((file) => file.path));
  if (paths.size !== files.length) throw new Error("module_tar: two entries have the same path.");
  // Code unit order, not localeCompare, which follows the machine's language.
  const sorted = files.toSorted((a, b) => (a.path < b.path ? -1 : 1));
  const padding_of = (data) => Buffer.alloc((BLOCK_BYTES - (data.length % BLOCK_BYTES)) % BLOCK_BYTES);
  const end_of_archive = Buffer.alloc(2 * BLOCK_BYTES);
  return Buffer.concat([...sorted.flatMap((file) => [ustar_header(file), file.data, padding_of(file.data)]), end_of_archive]);
}

export function module_tar(module_dir) {
  const loader_paths = readdirSync(join(module_dir, "loader")).map((name) => `loader/${name}`);
  const module_names = readdirSync(module_dir).filter((name) => MODULE_NAME.test(name));
  if (module_names.length === 0) throw new Error(`module_tar: no module files in ${module_dir}.`);
  const files = ["install.sh", ...loader_paths, ...module_names].map((path) => {
    const source = join(module_dir, path);
    if (!lstatSync(source).isFile()) throw new Error(`module_tar: ${source} is not a plain file.`);
    return { path, mode: path === "install.sh" ? 0o755 : 0o644, data: readFileSync(source) };
  });
  return ustar(files);
}
