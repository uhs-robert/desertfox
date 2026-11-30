// Which key-test pieces a src change can affect. A src file maps to feature areas, a piece lists the areas it exercises, and a change runs the pieces that share an area.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const key_test_dir = dirname(fileURLToPath(import.meta.url));

export const area_names = ["hints", "caret", "find", "whichkey", "cmdline", "help", "newtab", "tabs", "scroll", "config", "engines", "bundles", "keys", "ui", "toolbar", "media", "omnibox"];

// Key path and command contract: any change here can break any piece.
const shared_files = [
  "src/manifest.json",
  "src/background/{availability,browser_deps,content_messages,keymap_source,main,message_table,page_keymap,page_messages,refusal,router,services,slots}.ts",
  "src/background/{config_main,config_start}.ts",
  "src/commands/{command,copy,mode}.ts",
  "src/content/{ask_keymap,cancelled_keys,editable,handler_map,invocation_args,key_flow,main,mode_state,page_mode,replay_key,run_content,run_leaf,shadow,shown,site_mode,site_rule}.ts",
  "src/content/handlers/{focus,mode,stop,types}.ts",
  "src/content/page/copy.ts",
  "src/shared/{browser_bar_lists,command,index,key_test_build,load_commands,swallow}.ts",
  "src/shared/messages/*.ts",
  "src/shared/copy/{link_escape,page_link}.ts",
  "src/shared/site/{site_columns,page_keymap_resolve,item_select_rewrite}.ts",
  "src/shared/registry/{builtin,define,index}.ts",
];

// First match wins, so order matters: the no-area rule sits before folder globs such as help/**, and find_* before caret/**.
export const area_rules = [
  // Docs and icons carry no behavior a key test reads.
  { globs: ["src/**/README.md", "src/icons/**", "src/**/*.d.ts"], areas: [] },
  // The schema validates the settings the help page edits and the config reads.
  { globs: shared_files, areas: area_names },
  // page.ts holds the reload-clear command, which p22 tests, so it also selects the keys and cmdline pieces.
  { globs: ["src/commands/{page,reload_clear}.ts", "src/shared/permission_grant.ts"], areas: ["keys", "cmdline", "hints"] },
  // The hand-off of a hidden input frame, which p15_frame_mode tests, and the `gi` search that returns into it.
  { globs: ["src/content/hidden_frame.ts"], areas: ["ui", "keys", "hints"] },
  // The top frame draws the line, which-key and toasts for a focused subframe, which p6_frames tests.
  { globs: ["src/{content,shared}/relay.ts", "src/background/frame_cue.ts"], areas: ["hints", "cmdline", "whichkey", "ui"] },
  { globs: ["src/content/strip_setting.ts", "src/shared/copy/{link_list,strip_tracking}.ts", "src/background/strip_patterns.ts"], areas: ["hints", "bundles"] },
  // The user-left watch serves the next_page load wait and the end follow of page.item.
  { globs: ["src/content/user_left.ts", "src/content/pointer_events.ts"], areas: ["hints", "engines", "bundles", "keys"] },
  { globs: ["src/content/hints/**", "src/content/lib/{actions,candidates,drop_targets,follow,heading_match,headings,hover,selector_of,visible}.ts", "src/shared/hints/{labels,pick,rank,hint_keys}.ts", "src/content/next_page/**", "src/content/grab/**", "src/shared/grab_steps.ts", "src/commands/{grab,hint,hint_text,hint_browser,heading,page,screenshot}.ts", "src/background/chrome_hints.ts", "src/background/{image_actions,capture_actions,capture_browser}.ts", "src/content/handlers/page.ts", "src/content/page/focus_input.ts", "src/content/lib/page_reader.ts", "src/background/inspect_relay.ts", "src/background/hint_frames.ts", "src/devtools/**", "src/shared/inspect.ts"], areas: ["hints"] },
  // The page bundle answers the selection ask that the engine keys read.
  // Ahead of page/**: first match wins, and scroll.align belongs to the scroll area.
  { globs: ["src/content/page/align.ts"], areas: ["scroll"] },
  { globs: ["src/background/selection_ask.ts", "src/content/page/**", "src/content/lib/{clipboard,leave_watch,send_key}.ts", "src/content/site_actions/**", "src/content/item/**", "src/content/lib/{groups,dom_reader,item_types}.ts", "src/content/item_act/**", "src/content/tree/**", "src/shared/send_key_limit.ts"], areas: ["engines", "bundles", "keys"] },
  { globs: ["src/content/run_content.ts", "src/commands/{caret,cmdline,copy,find,heading,help,hint,hint_text,page,visual}.ts", "src/background/{bundle_loader,command_modules,extension_page}.ts", "src/content/{bundle_calls,bundle_host,bundles}.ts", "src/content/text/**", "src/content/lib/{entry,field_writer,host_editable,secret_field}.ts", "src/content/lib/field_text.ts", "src/content/editor/**", "src/background/external_editor.ts", "src/commands/text.ts", "src/shared/bundles.ts"], areas: ["bundles"] },
  { globs: ["src/shared/page_bundle_tag.ts"], areas: ["bundles", "help", "newtab"] },
  { globs: ["src/shared/{icons,key_caps,page_base}.*"], areas: ["help", "newtab"] },
  { globs: ["src/content/caret/find_*.ts", "src/commands/find.ts", "src/background/{find_scan,find_worker,regex_scan}.ts"], areas: ["find"] },
  // The web caret bundle and the browser module's visual feature both run the shared motions.
  { globs: ["src/shared/{text_motion,text_object}.ts"], areas: ["caret", "keys"] },
  { globs: ["src/content/caret/**", "src/shared/copy/copy_text.ts", "src/commands/{caret,visual}.ts"], areas: ["caret"] },
  { globs: ["src/content/leaf_for_page.ts"], areas: ["keys", "whichkey"] },
  { globs: ["src/content/whichkey/**", "src/content/gate.ts", "src/background/list_keys.ts", "src/content/which_key_timer.ts"], areas: ["whichkey"] },
  // The router times each background command and `debug.perf` reads the timings, so every key runs through the timing hook.
  { globs: ["src/background/timing_{browser,log,summary}.ts", "src/commands/perf.ts"], areas: ["keys"] },
  { globs: ["src/background/{bridge,bridge_browser,bridge_run,bridge_events}.ts"], areas: ["keys"] },
  { globs: ["src/background/browser_module.ts", "src/commands/sidebar.ts", "src/background/browser_module_call.ts", "src/background/browser_module_run.ts", "src/background/browser_module_macro_step.ts", "src/background/browser_module_macro_modes.ts", "src/background/browser_module_macro_replay.ts", "src/shared/browser_module_protocol.ts", "src/shared/browser_module_page_links.ts", "src/shared/browser_module_headings.ts", "src/background/browser_module_page_keys.ts", "src/background/browser_module_line_hints.ts", "src/background/browser_module_media_keys.ts", "src/background/browser_module_grab_keys.ts", "src/background/browser_module_item_keys.ts", "src/background/browser_module_keymap_modes.ts", "src/commands/popup.ts", "src/background/browser_module_positions.ts", "src/shared/browser_module_scope.ts", "src/shared/firefox_pages.ts", "src/shared/find_line.ts"], areas: ["keys", "tabs"] },
  // DesertFox page code on a locked page (the PDF viewer, Reader View): the keys, hints and caret mode run there.
  { globs: ["src/background/browser_module_rpc.ts", "src/content/locked_shim.ts"], areas: ["keys", "tabs", "hints", "caret"] },
  // The last search sits in register `/`, and `:registers` completes through the command line.
  { globs: ["src/commands/register.ts", "src/commands/register_param.ts", "src/background/register_store.ts", "src/shared/register_names.ts"], areas: ["find", "cmdline"] },
  { globs: ["src/content/tab_visual/**", "src/commands/{tab_visual,tab_act}.ts", "src/background/tab_visual.ts", "src/shared/tab_visible.ts"], areas: ["tabs", "keys", "bundles", "ui"] },
  { globs: ["src/commands/session.ts", "src/background/session_store.ts", "src/background/sessions_transfer.ts"], areas: ["cmdline", "tabs"] },
  { globs: ["src/commands/workspace.ts", "src/background/{workspaces,workspace_browser}.ts"], areas: ["cmdline", "tabs"] },
  {
    globs: ["src/cmdline/**", "src/commands/{cmdline,history,bookmark,open_target}.ts", "src/background/{cmdline_service,cmdline_panel,complete_items,history_cache,bookmark_title,completion_rank,rank_index,rank_service,rank_worker}.ts", "src/shared/{anything_ref,setting_completion,score,folder_pick,rank_port}.ts", "src/shared/completion/**"],
    areas: ["cmdline"],
  },
  // Before the general help rule: `areas_of_file` takes the first match.
  { globs: ["src/background/{alias_message,quickmark_message}.ts", "src/help/pairs_*.ts"], areas: ["help", "config", "keys", "newtab"] },
  { globs: ["src/background/font_names.ts", "src/shared/font_candidates.ts"], areas: ["help", "cmdline"] },
  { globs: ["src/background/theme_message.ts", "src/help/themes_*.ts"], areas: ["help", "config"] },
  { globs: ["src/background/site_keys.ts", "src/shared/site/site_keys.ts", "src/help/site_keys_*.ts"], areas: ["help", "config", "keys", "toolbar"] },
  {
    globs: [
      "src/help/**",
      "src/shared/page/help_route.ts",
      "src/commands/{help,help_tab,issue,settings,native,firefox_page}.ts",
      "src/shared/site/site_rules_view.ts",
      "src/background/{open_help,issue_report,native_client,host_update,host_update_browser}.ts",
      "src/shared/{settings_docs,settings_plan,settings_schema,settings_table,setting_list,config_file_path,config_kinds,table_constants,native_host,host_version,permission_grant}.ts",
    ],
    areas: ["help"],
  },
  { globs: ["src/newtab/**"], areas: ["newtab"] },
  { globs: ["src/background/favicon_saver.ts", "src/shared/page/icon_cache.ts"], areas: ["newtab"] },
  // The storage watcher feeds the new tab and help redraws and the theme sheet of every content surface.
  { globs: ["src/shared/storage_watch.ts"], areas: ["help", "newtab", "ui"] },
  // The key lookup names keys on the help pages and the new tab hint.
  { globs: ["src/shared/{bound_keys,key_docs}.ts"], areas: ["help", "newtab"] },
  { globs: ["src/background/tab_media.ts"], areas: ["media", "tabs"] },
  { globs: ["src/background/tab_item.ts"], areas: ["keys", "tabs", "bundles"] },
  {
    globs: ["src/background/{tab_*,previous_tab,last_used_tab,window_focus,count}.ts", "src/commands/{tab,tab_group,tab_split,window,url,browser,open,copy_tabs}.ts", "src/shared/{tab_model_port,container_store,group_name,url_build}.ts"],
    areas: ["tabs"],
  },
  { globs: ["src/background/{mark_store,store_turns,global_mark_jump,page_ready,address_arrival,jump_store,jump_step,jump_leave}.ts", "src/commands/{mark,jump}.ts", "src/shared/{mark_names,jump_names}.ts", "src/background/quickmark_store.ts", "src/commands/quickmark.ts", "src/commands/mark_list.ts", "src/shared/mark_text.ts", "src/shared/quickmark_names.ts"], areas: ["scroll", "keys", "whichkey", "tabs"] },
  // "Clear all history" empties the marks (p9_marks) and the typed command lines (p1_cmdline).
  { globs: ["src/background/history_clear.ts"], areas: ["scroll", "keys", "whichkey", "tabs", "cmdline"] },
  { globs: ["src/background/macro_recorder.ts", "src/background/macro_last_played.ts", "src/commands/macro.ts", "src/shared/macro_stop_key.ts"], areas: ["keys", "whichkey"] },
  { globs: ["src/background/macro_replay.ts", "src/background/hold_on_arrival.ts"], areas: ["keys", "hints", "tabs"] },
  // The grab bundle's snap swipe uses smooth_behavior too.
  { globs: ["src/content/smooth_behavior.ts"], areas: ["scroll", "hints"] },
  { globs: ["src/content/{scroll_*,align_target}.ts", "src/content/handlers/scroll.ts", "src/commands/{scroll,zoom}.ts", "src/background/site_zoom.ts"], areas: ["scroll"] },
  {
    globs: [
      "src/background/{config_*,import_reach,css_limits,autoconfig_mirror,host_start,snippets,first_install,load_log,settings_message,settings_file,saved_fold,toml_key_edit,toml_table_edit,edit_layers,keymap_message,reload}.ts",
      "src/commands/config.ts",
      "src/shared/config/*.ts",
      "src/shared/{config_build/**,theme/**,themes,theme_names,default_settings,config,match_pattern,site_key,zip}.ts",
      "src/shared/registry/{check_args,check_shape,params,parse_binding,commands_file,print_command,summary,usage,command_line,single_quote}.ts",
    ],
    areas: ["config"],
  },
  { globs: ["src/shared/engines/**", "src/commands/engine.ts"], areas: ["engines"] },
  { globs: ["src/background/{engine_file,engine_layer,engine_layer_move,engine_message}.ts", "src/shared/engine_fields.ts"], areas: ["config", "engines"] },
  { globs: ["src/background/engine_keys_file.ts"], areas: ["config", "engines", "keys"] },
  { globs: ["src/background/{default_site_rows,item_hover,item_landings,item_select,keymap_merge,compile,edit_layers,keymap_message,repeat_memory,record_step}.ts", "src/shared/{keys/**,keymap,prefix_tree,layers,invocation}.ts"], areas: ["keys"] },
  { globs: ["src/background/omnibox.ts"], areas: ["omnibox"] },
  { globs: ["src/popup/**", "src/background/toolbar.ts", "src/shared/site/site_state.ts"], areas: ["toolbar"] },
  { globs: ["src/content/{media,quality}/**", "src/content/player_box.ts", "src/commands/media.ts", "src/background/{media_actions,media_quality,quality_levels}.ts", "src/shared/{media,media_values,quality}.ts"], areas: ["media"] },
  { globs: ["src/shared/ui/mode_label.ts", "src/content/{ui/**,toast,ui_proxy,surface,mode_indicator,badge_state,mode_report,badge_hosts}.ts"], areas: ["ui"] },
];

// Supports ** (any depth), * (within one path part) and {a,b}. Nothing else is special.
function glob_to_regex(glob) {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (glob.startsWith("**/", i)) {
      out += "(?:.*/)?";
      i += 2;
    } else if (glob.startsWith("**", i)) {
      out += ".*";
      i += 1;
    } else if (ch === "*") out += "[^/]*";
    else if (ch === "{") out += "(?:";
    else if (ch === "}") out += ")";
    else if (ch === ",") out += glob.slice(0, i).lastIndexOf("{") > glob.slice(0, i).lastIndexOf("}") ? "|" : ",";
    else out += ch.replace(/[.+?^$()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${out}$`);
}

const compiled_rules = area_rules.map((rule) => ({ ...rule, patterns: rule.globs.map(glob_to_regex) }));

// The areas of one src path, or null when no rule matches (the unit test fails on that).
export function areas_of_file(path) {
  const rule = compiled_rules.find((candidate) => candidate.patterns.some((pattern) => pattern.test(path)));
  return rule ? rule.areas : null;
}

// Reads the one-line `export const areas = [...]` as text, so listing the areas loads no piece and no harness.
export function read_piece_areas() {
  const pieces = new Map();
  for (const file of readdirSync(key_test_dir).filter((name) => /^p\d+_.*\.mjs$/.test(name)).sort()) {
    const match = /^export const areas = (\[.*\]);$/m.exec(readFileSync(join(key_test_dir, file), "utf8"));
    pieces.set(file.replace(/\.mjs$/, ""), match ? JSON.parse(match[1]) : []);
  }
  return pieces;
}

// A change to these runs every piece: they are the test machinery and the build the pieces load. The harness installs the config host, and every piece loads its config through it. Every run's Firefox loads the browser module, so a module file counts too.
const harness_globs = ["host/{desertfox-host,install.sh}", "test/key/{harness,run,server,rdp,timings,areas,session,firefox_copy,browser_module_steps}.mjs", "test/key/{launch_firefox.sh,user.js,keyboard.py,us.xkb,chrome_loader.cfg,chrome_throws.js}", "browser_module/*.js", "test/key/config/**", "tools/{build,write_commands_json}.mjs", "tools/render_docs.ts"];
const harness_patterns = harness_globs.map(glob_to_regex);

// Pieces to run for a list of changed paths. A changed piece file selects that piece, a harness file selects every piece, and so does an unplaced src file (the safe side). Other paths are ignored.
export function select_pieces(changed_paths, piece_areas) {
  const src_paths = changed_paths.filter((path) => path.startsWith("src/"));
  const piece_files = changed_paths.map((path) => /^test\/key\/(p\d+_.*)\.mjs$/.exec(path)?.[1]).filter((name) => piece_areas.has(name));
  const harness_changed = changed_paths.some((path) => harness_patterns.some((pattern) => pattern.test(path)));
  const hit = new Set();
  for (const path of src_paths) for (const area of areas_of_file(path) ?? area_names) hit.add(area);
  const chosen = ([name, areas]) => harness_changed || piece_files.includes(name) || areas.some((area) => hit.has(area));
  const pieces = [...piece_areas].filter(chosen).map(([name]) => name);
  return { src_paths, harness_changed, piece_files, areas: area_names.filter((area) => hit.has(area)), pieces };
}

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8" }).split("\n").filter(Boolean);
}

// With head, the commits base..head. Without it, everything since the merge base: commits, working tree and new files.
function changed_paths_since(base, head) {
  if (head) return git("diff", "--name-only", "--no-renames", `${base}...${head}`);
  const merge_base = git("merge-base", base, "HEAD")[0];
  return [...git("diff", "--name-only", "--no-renames", merge_base), ...git("ls-files", "--others", "--exclude-standard", "--", "src", "test/key", "tools", "host", "browser_module")];
}

// node test/key/areas.mjs <base> [head]: prints the choice on stderr and the comma-separated pieces on stdout (empty for none).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [base = "origin/main", head] = process.argv.slice(2);
  const piece_areas = read_piece_areas();
  const { src_paths, harness_changed, piece_files, areas, pieces } = select_pieces(changed_paths_since(base, head), piece_areas);
  if (pieces.length === 0 && src_paths.length === 0) console.error(`key-test-changed: no src, piece or harness change against ${base}, so no piece runs.`);
  else {
    console.error(`key-test-changed: against ${base}: ${src_paths.length} src file(s), ${piece_files.length} piece file(s), harness ${harness_changed ? "changed" : "unchanged"}; areas: ${areas.join(", ") || "none"}`);
    console.error(`key-test-changed: ${pieces.length} of ${piece_areas.size} pieces: ${pieces.join(", ")}`);
    console.log(pieces.join(","));
  }
}
