// Which key-test pieces a change can affect. A product file maps to feature areas, a piece lists the areas it exercises, and a change runs the pieces that share an area. A path that no table below covers runs every piece.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const key_test_dir = dirname(fileURLToPath(import.meta.url));
const repo_dir = resolve(key_test_dir, "../..");

export const area_names = ["hints", "caret", "find", "whichkey", "cmdline", "help", "newtab", "tabs", "scroll", "config", "engines", "bundles", "keys", "ui", "toolbar", "media", "omnibox", "module", "vim"];

// Key path and command contract: any change here can break any piece.
const shared_files = [
  "src/manifest.json",
  "src/background/{availability,browser_deps,content_messages,keymap_source,main,message_table,page_keymap,page_messages,refusal,router,services,slots}.ts",
  "src/background/{config_main,config_start}.ts",
  "src/commands/{command,copy,mode,vim}.ts",
  "src/content/{ask_keymap,cancelled_keys,editable,editor_roots,handler_map,invocation_args,key_flow,main,mode_state,page_mode,replay_key,run_content,run_leaf,shadow,shown,site_mode,site_rule}.ts",
  "src/content/handlers/{focus,mode,stop,types,vim}.ts",
  "src/content/page/copy.ts",
  "src/shared/{browser_bar_lists,command,index,key_test_build,load_commands,swallow}.ts",
  "src/shared/messages/*.ts",
  "src/shared/copy/{link_escape,page_link}.ts",
  "src/shared/site/{site_columns,page_keymap_resolve,item_select_rewrite}.ts",
  "src/shared/registry/{builtin,define,index,check_args,check_shape,command_line,params,usage}.ts",
  // Every key press reads the compiled key table.
  "src/shared/{keys/**,keymap,key_sets,prefix_tree,layers,invocation}.ts",
  "src/background/{compile,keymap_merge}.ts",
  // Every page reads the settings, and the pieces set theirs with `:set` and `:unset all`.
  "src/shared/{settings_table,settings_schema,table_constants,default_settings,config,ui_style_names,ui_style_fonts,ui_style_placement,ui_style_borders}.ts",
  "src/commands/settings.ts",
  // Every panel draws the style text that publish stores in the theme record.
  "src/background/ui_style_source.ts",
  // The bundles hold hints, caret, the command line and which-key.
  "src/background/{bundle_loader,command_modules}.ts",
  "src/content/{bundle_calls,bundle_host,bundles}.ts",
  "src/shared/bundles.ts",
  // Scrolling is in content.js, in every frame.
  "src/content/{scroll_box,scroll_target}.ts",
  "src/content/handlers/scroll.ts",
  "src/commands/scroll.ts",
  "src/shared/browser_module_protocol.ts",
  // Files that many areas import, or that only such files import.
  "src/shared/{config_build,theme}/**.ts",
  "src/background/{autoconfig_mirror,bookmark_title,browser_module_call,browser_module_rpc,browser_module_run,chat_page,strip_drop,surfaces,cmdline_panel,complete_items,completion_rank,config_file_writes,config_import,config_reload,config_setting_writes,config_store,config_swap,count,css_limits,ctrl_find,default_site_rows,edit_layers,engine_file,engine_keys_file,extension_page,history_cache,host_start,host_update,host_update_browser,import_reach,item_hover,item_landings,item_select,jump_store,keymap_message,last_used_tab,list_keys,load_log,macro_replay,native_client,open_help,page_ready,previous_tab,rank_service,register_store,text_origin,repeat_memory,saved_fold,selection_ask,session_store,snippets,store_turns,strip_patterns,tab_actions,tab_discard,tab_modes,tab_steps,tab_visual,theme_message,toolbar,window_focus}.ts",
  "src/commands/{bookmark,copy_tabs,firefox_page,help_tab,native,open_tabs_list,open_target,register_param,tab,window}.ts",
  "src/content/{align_target,backdrop_reset,hidden_frame,panel_fonts,player_box,relay,surface,top_layer}.ts",
  "src/content/handlers/page.ts",
  "src/content/lib/{actions,dom_reader,drop_targets,entry,follow,groups,heading_match,headings,host_editable,hover,leave_watch,page_box,page_reader,selector_of,visible}.ts",
  "src/help/{dom,site_rule_effect,transfer_model,transfer_page,user_css_gate}.ts",
  "src/shared/{anything_ref,browser_module_addon_panels,browser_module_headings,browser_module_page_box,config_kinds,container_store,find_line,firefox_pages,folder_pick,host_version,key_caps,macro_stop_key,mark_names,mark_text,match_pattern,native_host,page_history,permission_grant,quickmark_names,rank_port,register_names,score,send_key_limit,site_key,storage_watch,tab_model_port,tab_drop_plan,tab_visible,theme_names,themes,url_build,visual_macro_keys,zip}.ts",
  "src/shared/completion/tab_rows.ts",
  "src/shared/config/{config_load,storage_keys}.ts",
  "src/shared/copy/{copy_text,link_list,parse_link_list,strip_tracking}.ts",
  "src/shared/engines/{fill,index,resolve,reverse,slots}.ts",
  "src/shared/hints/{hint_keys,labels,pick,rank}.ts",
  "src/shared/page/help_route.ts",
  "src/shared/registry/{commands_file,parse_binding,print_command,single_quote}.ts",
];

// First match wins, so order matters: the no-area rule sits before folder globs such as help/**, and the helpers that other areas import before their folders. `areas.test.ts` fails when a file's first rule lacks an area of a later rule that names the file too, and when a file selects less than a file that imports it.
export const area_rules = [
  { globs: ["src/**/README.md"], areas: [] },
  { globs: shared_files, areas: area_names },
  // Files the build imports, reads by path or type-checks. It stops on a missing or broken one, so no piece could run.
  {
    globs: [
      "src/icons/**", "src/newtab/fonts/**", "src/ui_styles/**", "src/**/*.d.ts", "src/shared/page_base.css", "src/cmdline/style.ts", "src/{help/home,newtab/newtab,popup/popup,cmdline/cmdline,devtools/devtools}.html",
      "docs/search_engines.md", "docs/images/desertfox-keycap.svg", "examples/engines.toml", "themes/{NOTICE.md,LICENSE-Apache-2.0.txt}",
    ],
    areas: area_names,
  },
  // Helpers that code of other areas imports. They stay above the rules of their folders.
  { globs: ["src/content/lib/field_writer.ts"], areas: ["hints", "bundles"] },
  { globs: ["src/shared/media.ts"], areas: ["media", "hints", "bundles", "keys"] },
  { globs: ["src/content/fullscreen.ts"], areas: ["media", "hints", "bundles"] },
  { globs: ["src/shared/completion/keys.ts"], areas: ["cmdline", "hints", "whichkey", "ui", "omnibox"] },
  { globs: ["src/shared/completion/{anything,sources,tokenize,wire_row,word_lookup}.ts"], areas: ["cmdline", "omnibox"] },
  { globs: ["src/shared/setting_completion.ts"], areas: ["cmdline", "help", "omnibox"] },
  { globs: ["src/shared/bound_keys.ts"], areas: ["help", "newtab", "cmdline", "tabs", "config", "keys", "bundles", "ui"] },
  { globs: ["src/shared/key_docs.ts"], areas: ["help", "newtab", "config"] },
  { globs: ["src/shared/{config_file_path,setting_list,settings_docs,settings_plan}.ts"], areas: ["help", "config"] },
  { globs: ["src/shared/group_name.ts"], areas: ["tabs", "cmdline", "keys"] },
  { globs: ["src/shared/registry/summary.ts"], areas: ["config", "cmdline", "omnibox"] },
  { globs: ["src/shared/engine_fields.ts", "src/background/{settings_file,toml_key_edit,toml_table_edit}.ts"], areas: ["config", "engines", "help"] },
  { globs: ["src/background/config_transfer.ts"], areas: ["config", "engines"] },
  { globs: ["src/background/reload_warnings.ts"], areas: ["config", "engines", "toolbar"] },
  { globs: ["src/shared/site/site_state.ts"], areas: ["toolbar", "config"] },
  // The window keys move the pane focus: p56 and p57 run them. The module, its macro step and the help page import them.
  { globs: ["src/background/window_keys.ts", "src/shared/window_table.ts"], areas: ["module", "keys", "tabs", "hints", "caret", "whichkey", "help"] },
  { globs: ["src/background/record_step.ts"], areas: ["keys", "whichkey"] },
  // page.ts holds the reload-clear command, which p22 tests, so it also selects the keys and cmdline pieces.
  { globs: ["src/commands/{page,reload_clear}.ts"], areas: ["keys", "cmdline", "hints", "bundles"] },
  // Commands that run in an on-demand bundle and belong to a feature too. They stay above the hints, bundles, find, caret, cmdline and help rules.
  { globs: ["src/commands/find.ts"], areas: ["find", "caret", "cmdline", "bundles", "keys"] },
  { globs: ["src/commands/{caret,visual}.ts"], areas: ["caret", "find", "bundles", "keys"] },
  { globs: ["src/commands/help.ts"], areas: ["help", "whichkey", "bundles", "keys"] },
  { globs: ["src/commands/cmdline.ts"], areas: ["cmdline", "bundles", "keys", "ui"] },
  { globs: ["src/commands/{hint,hint_text,heading}.ts"], areas: ["hints", "bundles"] },
  // Hints over Firefox's own UI, DevTools included.
  { globs: ["src/commands/hint_browser.ts", "src/background/chrome_hints.ts"], areas: ["module", "hints", "keys"] },
  // The page, item and tree bundles import these too.
  { globs: ["src/content/page/focus_input.ts"], areas: ["hints", "engines", "bundles", "keys"] },
  { globs: ["src/content/next_page/**", "src/content/lib/candidates.ts"], areas: ["hints", "bundles", "keys"] },
  // The top frame draws the line, which-key and toasts for a focused subframe, which p6_frames tests.
  { globs: ["src/shared/relay.ts", "src/background/frame_cue.ts"], areas: ["hints", "cmdline", "whichkey", "ui"] },
  { globs: ["src/content/strip_setting.ts"], areas: ["hints", "bundles"] },
  // The user-left watch serves the next_page load wait and the end follow of page.item.
  // The hint pick and the visual `m` share one right-click path.
  { globs: ["src/content/lib/context_menu.ts"], areas: ["hints", "engines", "bundles", "keys", "caret", "find"] },
  { globs: ["src/content/user_left.ts", "src/content/pointer_events.ts"], areas: ["hints", "engines", "bundles", "keys", "caret", "find"] },
  { globs: ["src/content/hints/**", "src/content/grab/**", "src/shared/grab_steps.ts", "src/commands/grab.ts", "src/background/{image_actions,capture_actions,capture_browser,context_menu_pick}.ts", "src/commands/screenshot.ts", "src/background/inspect_relay.ts", "src/background/hint_frames.ts", "src/devtools/**", "src/shared/inspect.ts"], areas: ["hints"] },
  // Ahead of page/**: first match wins, and scroll.align belongs to the scroll area.
  { globs: ["src/content/page/align.ts"], areas: ["scroll", "engines", "bundles", "keys"] },
  // The page bundle answers the selection ask that the engine keys read.
  { globs: ["src/content/page/**", "src/content/lib/{clipboard,send_key}.ts", "src/content/site_actions/**", "src/content/item/**", "src/content/lib/item_types.ts", "src/content/item_act/**", "src/content/tree/**"], areas: ["engines", "bundles", "keys"] },
  { globs: ["src/content/text/**", "src/content/lib/field_text.ts", "src/content/editor/**", "src/background/external_editor.ts", "src/commands/text.ts"], areas: ["bundles"] },
  { globs: ["src/shared/page_bundle_tag.ts"], areas: ["bundles", "help", "newtab"] },
  { globs: ["src/shared/{icons,key_caps,page_base}.*", "src/shared/page/lock_on.ts"], areas: ["help", "newtab"] },
  { globs: ["src/background/{find_scan,find_worker,regex_scan}.ts"], areas: ["find"] },
  // The pure vim editing engine, for the `vim` bundle and the command line.
  { globs: ["src/shared/vim_edit/**"], areas: ["keys", "bundles", "vim", "cmdline"] },
  // The vim session of one text box, shared by the `vim` bundle and the command line.
  { globs: ["src/shared/vim_session/**"], areas: ["keys", "bundles", "vim", "cmdline"] },
  { globs: ["src/background/vim_field.ts"], areas: ["vim"] },
  // The `vim` bundle: vim mode in a textarea or an input.
  { globs: ["src/content/vim/**"], areas: ["keys", "bundles", "vim"] },
  // The `vim_virtual` bundle: the virtual caret of vim mode in an email or a number input.
  { globs: ["src/content/vim_virtual/**"], areas: ["keys", "bundles", "vim"] },
  // The `vim_block` bundle: block visual mode (Ctrl-V) of vim mode.
  { globs: ["src/content/vim_block/**"], areas: ["keys", "bundles", "vim"] },
  // Where `vim` and `vim_block` read the rows and the mirror of a box.
  { globs: ["src/content/lib/text_boxes.ts"], areas: ["keys", "bundles", "vim"] },
  // The `vim_rich` bundle: vim mode in a contenteditable box.
  { globs: ["src/content/vim_rich/**", "src/shared/vim_rich/**"], areas: ["keys", "bundles", "vim"] },
  // The `vim_editor` bundle: vim mode in a code editor.
  { globs: ["src/content/vim_editor/**"], areas: ["keys", "bundles", "vim"] },
  // The web caret bundle, the browser module's visual feature and the vim engine of the command line all run the shared motions.
  { globs: ["src/shared/{text_motion,text_object}.ts"], areas: ["caret", "find", "keys", "bundles", "cmdline", "vim"] },
  { globs: ["src/content/caret/**"], areas: ["caret", "find"] },
  { globs: ["src/content/leaf_for_page.ts"], areas: ["keys", "whichkey"] },
  { globs: ["src/content/whichkey/**", "src/content/which_key_timer.ts"], areas: ["whichkey"] },
  // The panel files, the row builder included, also draw the browser module's panel and the command line page's keys panel.
  { globs: ["src/shared/whichkey/**"], areas: ["whichkey", "module", "keys", "tabs", "hints", "caret", "cmdline"] },
  // The gate runs on each prefix key.
  { globs: ["src/content/gate.ts"], areas: ["whichkey", "keys"] },
  // The router times each background command and `debug.perf` reads the timings, so every key runs through the timing hook.
  { globs: ["src/background/timing_{browser,log,summary}.ts", "src/commands/perf.ts"], areas: ["keys"] },
  { globs: ["src/background/{bridge,bridge_browser,bridge_run,bridge_events}.ts"], areas: ["keys"] },
  // Module files whose code or exports web page, command line, help page or media code imports too.
  { globs: ["src/shared/browser_module_scope.ts", "src/shared/browser_module_mode_entries.ts"], areas: ["module", "keys", "tabs", "hints", "caret", "whichkey", "find", "bundles", "help", "media"] },
  { globs: ["src/background/browser_module.ts", "src/commands/sidebar.ts", "src/commands/sidebar_panel.ts", "src/commands/ai_chat.ts", "src/commands/chat_prompt_param.ts", "src/background/browser_module_macro_step.ts", "src/background/browser_module_macro_modes.ts", "src/background/browser_module_macro_replay.ts", "src/shared/browser_module_page_links.ts", "src/background/browser_module_page_keys.ts", "src/background/browser_module_addon_panels.ts", "src/background/browser_module_line_hints.ts", "src/background/browser_module_mode_line.ts", "src/background/browser_module_close.ts", "src/background/browser_module_media_keys.ts", "src/background/browser_module_grab_keys.ts", "src/background/browser_module_item_keys.ts", "src/background/browser_module_keymap_modes.ts", "src/commands/popup.ts", "src/commands/devtools.ts", "src/background/browser_module_positions.ts", "src/background/browser_module_workspaces.ts", "src/background/browser_module_notice.ts"], areas: ["module", "keys", "tabs", "hints", "caret", "whichkey"] },
  // The module panel of the help page reads the level too.
  { globs: ["src/shared/browser_module_levels.ts"], areas: ["module", "keys", "tabs", "hints", "caret", "whichkey", "help"] },
  // DesertFox page code on a locked page (the PDF viewer, Reader View): the keys, hints and caret mode run there.
  { globs: ["src/content/locked_shim.ts"], areas: ["module", "keys", "tabs", "hints", "caret", "whichkey"] },
  // The text bundles read it too.
  { globs: ["src/content/lib/secret_field.ts"], areas: ["module", "keys", "tabs", "hints", "caret", "whichkey", "bundles", "vim"] },
  // The last search sits in register `/`, and `:registers` completes through the command line.
  { globs: ["src/commands/register.ts"], areas: ["find", "cmdline", "keys"] },
  { globs: ["src/commands/{tab_visual,tab_act}.ts"], areas: ["tabs", "keys"] },
  { globs: ["src/commands/session.ts", "src/background/sessions_transfer.ts", "src/shared/session_name.ts"], areas: ["cmdline", "tabs"] },
  { globs: ["src/commands/workspace.ts"], areas: ["cmdline", "tabs", "keys", "bundles", "ui"] },
  { globs: ["src/background/{workspaces,workspace_browser,last_tab,close_batches}.ts"], areas: ["cmdline", "tabs", "keys", "bundles", "ui"] },
  {
    globs: ["src/cmdline/**", "src/commands/history.ts", "src/background/{cmdline_service,rank_index,rank_worker}.ts", "src/shared/completion/**"],
    areas: ["cmdline"],
  },
  // Before the general help rule: `areas_of_file` takes the first match.
  { globs: ["src/background/{alias_message,quickmark_message}.ts", "src/help/pairs_*.ts"], areas: ["help", "config", "keys", "newtab"] },
  { globs: ["src/background/font_names.ts", "src/shared/font_candidates.ts"], areas: ["help", "cmdline"] },
  { globs: ["src/help/themes_*.ts"], areas: ["help", "config"] },
  { globs: ["src/background/site_keys.ts", "src/shared/site/site_keys.ts", "src/help/site_keys_*.ts"], areas: ["help", "config", "keys", "toolbar"] },
  {
    globs: [
      "src/help/**",
      "src/commands/issue.ts",
      "src/shared/site/site_rules_view.ts",
      "src/background/issue_report.ts",
    ],
    areas: ["help"],
  },
  { globs: ["src/newtab/**"], areas: ["newtab"] },
  { globs: ["src/background/favicon_saver.ts", "src/shared/page/icon_cache.ts"], areas: ["newtab"] },
  { globs: ["src/background/tab_media.ts"], areas: ["media", "tabs", "cmdline", "engines", "omnibox", "keys"] },
  { globs: ["src/background/tab_item.ts"], areas: ["keys", "tabs", "bundles", "ui", "cmdline", "engines", "omnibox"] },
  // `open` and its search run from the command line, the engine keys and the address bar keyword.
  { globs: ["src/background/tab_*.ts", "src/commands/{open,url}.ts"], areas: ["tabs", "cmdline", "engines", "omnibox", "keys"] },
  {
    globs: ["src/commands/{tab_group,tab_split,browser}.ts"],
    areas: ["tabs"],
  },
  { globs: ["src/background/{mark_store,global_mark_jump,address_arrival,jump_step,jump_leave}.ts", "src/commands/{mark,jump}.ts", "src/shared/jump_names.ts", "src/background/quickmark_store.ts", "src/commands/quickmark.ts", "src/commands/mark_list.ts"], areas: ["scroll", "keys", "whichkey", "tabs"] },
  // "Clear all history" empties the marks (p9_marks) and the typed command lines (p1_cmdline).
  { globs: ["src/background/history_clear.ts"], areas: ["scroll", "keys", "whichkey", "tabs", "cmdline"] },
  { globs: ["src/background/macro_recorder.ts", "src/background/macro_last_played.ts", "src/commands/macro.ts"], areas: ["keys", "whichkey"] },
  { globs: ["src/background/hold_on_arrival.ts"], areas: ["keys", "hints", "tabs"] },
  // The grab bundle's snap swipe uses smooth_behavior too.
  { globs: ["src/content/smooth_behavior.ts"], areas: ["scroll", "hints"] },
  { globs: ["src/content/scroll_*.ts", "src/commands/zoom.ts", "src/background/site_zoom.ts"], areas: ["scroll"] },
  {
    globs: [
      "src/background/{config_*,first_install,settings_message,reload}.ts",
      "src/commands/config.ts",
      "src/shared/config/*.ts",
    ],
    areas: ["config"],
  },
  { globs: ["src/shared/engines/**", "src/commands/engine.ts"], areas: ["engines", "cmdline", "help"] },
  { globs: ["src/background/{engine_layer,engine_layer_move,engine_message}.ts"], areas: ["config", "engines"] },
  { globs: ["src/background/omnibox.ts"], areas: ["omnibox"] },
  { globs: ["src/popup/**"], areas: ["toolbar"] },
  { globs: ["src/commands/chapter.ts"], areas: ["media", "cmdline"] },
  { globs: ["src/background/chapter_list.ts"], areas: ["media", "hints", "bundles", "keys"] },
  { globs: ["src/content/lib/chapters.ts"], areas: ["media", "cmdline", "engines", "bundles", "keys"] },
  { globs: ["src/content/lib/media_in.ts"], areas: ["media", "engines", "keys", "bundles"] },
  { globs: ["src/content/{media,quality}/**", "src/commands/media.ts", "src/background/{media_actions,media_quality,quality_levels}.ts", "src/shared/{media_values,quality}.ts"], areas: ["media"] },
  { globs: ["src/shared/ui/plain_notice.ts"], areas: ["ui", "keys", "hints"] },
  // The command line draws the vim labels too.
  { globs: ["src/shared/ui/mode_label.ts"], areas: ["ui", "keys", "cmdline"] },
  { globs: ["src/content/{ui/**,toast,ui_proxy,mode_indicator,badge_state,mode_report,badge_hosts}.ts"], areas: ["ui", "keys"] },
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

export function rules_of_file(path) {
  return compiled_rules.filter((rule) => rule.patterns.some((pattern) => pattern.test(path)));
}

// The areas of one product path, or null when no rule matches.
export function areas_of_file(path) {
  return rules_of_file(path)[0]?.areas ?? null;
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

// Paths that cannot change what a key test sees. Each entry needs a reason that no run reads it. `areas.test.ts` fails when a piece, the harness or the build imports one.
const no_effect_globs = [
  // Prose, licenses and store listing. The docs that the build ships have an area rule.
  "{AGENTS,BUILD,CLAUDE}.md", "**/README.md", "LICENSE", "docs/**", "amo/**", "assets/promo/**",
  // Plans and evidence. Git ignores them, so only a forced add lists one.
  ".plans/**", ".logs/**",
  // Agent, review bot, CI and lint setup, and the attributes that only `git archive` reads.
  ".claude/**", ".github/**", ".coderabbit.yaml", "eslint.config.mjs", ".gitattributes",
  // Unit tests and their helpers run no Firefox, and no run imports them. `just build` type-checks them, as `just test` does. The helpers are listed one by one, because a piece can import one (`pane_page.mjs` and `tmp_dir.ts` are not here).
  "test/**/*.test.ts", "host/{test_*,host_under_test}.py",
  "test/{content_sources,import_boundaries,typed_define_types}.ts", "test/{background,browser_module,cmdline,registry}/**",
  "test/fixtures/{amazon,build-config,next_page,settings}/**", "test/support/{fake_events,vim_edit_run,held_close,ui_style_files,history_fixture,keymap_mode_rows,metafile,module_hello,rank_pipeline,ranked_items,snapshot_page,stub_send,surface_commands,text_origins,fake_cm5,fake_cm6,fake_ace,fake_monaco,plain_box,undo_page,default_keymap_tree}.ts",
  // Scripts that start the key-test code for another purpose: the README demo, the flake loop and the lifecycle probes.
  "test/key/{demo,demo_band,demo_beats,demo_board,demo_fixtures,demo_scenes,demo_take,demo_trim,flakes,lifecycle_probe}.mjs",
  // Generators and their inputs. `just test` fails when the committed output is stale, and the output has its own rule.
  "tools/{build_browser_module,build_default_settings,build_setting_completion,build_themes,copy_oasis_css,gen-keymap-docs}.ts", "tools/keymap_docs/**", "themes/*.toml", "themes/oasis/**",
  // Release, signing, install, measuring and hand-test tools.
  "tools/module_tar.mjs", "tools/beta_canary/**",
  "tools/{amo_key,install_policy,render_promo}.sh", "tools/{amo_notes,release_notes,release_stamp}.mjs", "tools/{amo_listing,amo_signed,attach_listed,beta_plan,stamp_beta_manifest,write_updates_json}.ts", "tools/{build-config,measure,next_page_fixtures,owner_test}/**",
];
const no_effect_patterns = no_effect_globs.map(glob_to_regex);

// A change to these runs every piece: the test machinery with everything it serves or imports, the build, and the recipes and packages that run both. The harness installs the config host, and every piece loads its config through it. Every run's Firefox loads the browser module, so a module file counts too.
// .gitignore decides which new files the selection sees.
const harness_globs = ["test/key/**", "test/fixtures/pane_page.mjs", "test/support/{tmp_dir,fake_slate}.ts", "host/{desertfox,desertfox-bridge,desertfox-host,install.sh}", "browser_module/**", "tools/{build,grey_svg,write_commands_json}.mjs", "tools/render_docs.ts", "{package,package-lock,tsconfig}.json", "justfile", ".gitignore"];
const harness_patterns = harness_globs.map(glob_to_regex);

const matches = (patterns, path) => patterns.some((pattern) => pattern.test(path));

// What a changed path selects: one piece, areas, nothing, or every piece ("harness", or "uncovered" when no table names the path). The order matters: area rules hold the exceptions to the no-effect docs, and those hold the exceptions to `test/key/**`.
export function decision_of_path(path, piece_areas) {
  const piece = /^test\/key\/(p\d+_.*)\.mjs$/.exec(path)?.[1];
  if (piece_areas.has(piece)) return { kind: "piece", piece };
  const areas = areas_of_file(path);
  if (areas !== null) return { kind: "areas", areas, style_sheet: /^src\/.*\.css$/.test(path) };
  if (matches(no_effect_patterns, path)) return { kind: "no_effect" };
  return { kind: matches(harness_patterns, path) ? "harness" : "uncovered" };
}

// A style sheet under `src/` keeps its areas, so a diff that also changes code still runs them. A diff of only style sheets and no-effect files runs nothing, as AGENTS.md says. CSS in a .ts module, and CSS under `test/`, is not a style sheet here.
const exempt_alone = (decision) => decision.kind === "no_effect" || decision.style_sheet === true || (decision.kind === "areas" && decision.areas.length === 0);

// Pieces to run for a list of changed paths. A piece whose `areas` line is missing or spans lines reads as no areas, so any product change runs it.
export function select_pieces(changed_paths, piece_areas) {
  const decisions = changed_paths.map((path) => ({ path, ...decision_of_path(path, piece_areas) }));
  const of_kind = (kind) => decisions.filter((decision) => decision.kind === kind);
  const uncovered = of_kind("uncovered").map(({ path }) => path);
  const harness_changed = of_kind("harness").length > 0;
  const piece_files = of_kind("piece").map(({ piece }) => piece);
  const hit = new Set(of_kind("areas").flatMap(({ areas }) => areas));
  const chosen = ([name, areas]) => harness_changed || uncovered.length > 0 || piece_files.includes(name) || (hit.size > 0 && areas.length === 0) || areas.some((area) => hit.has(area));
  const pieces = [...piece_areas].filter(chosen).map(([name]) => name);
  return { area_paths: of_kind("areas").map(({ path }) => path), harness_changed, uncovered, piece_files, areas: area_names.filter((area) => hit.has(area)), exempt_only: decisions.length > 0 && decisions.every(exempt_alone), style_sheets: decisions.filter((decision) => decision.style_sheet === true).length, pieces };
}

// The choice for a whole diff: `select_pieces` treats every path alone, so only here can a diff of nothing but style sheets and no-effect files run no piece.
export function select_pieces_for_diff(changed_paths, piece_areas) {
  const selection = select_pieces(changed_paths, piece_areas);
  return selection.exempt_only ? { ...selection, pieces: [] } : selection;
}

// -z keeps a path with special characters as it is. Without it, git quotes the path and no rule matches its name.
function git(...args) {
  return execFileSync("git", args, { encoding: "utf8", cwd: repo_dir, maxBuffer: 64 * 1024 * 1024 }).split(/[\0\n]/).filter(Boolean);
}

// Everything since the merge base: commits, working tree and new files, because the run builds and tests the checkout. --no-renames lists a moved file under both paths, and a deleted file under its old one.
function changed_paths_since(base, head) {
  if (head && git("rev-parse", "--verify", `${head}^{commit}`)[0] !== git("rev-parse", "HEAD")[0]) throw new Error(`key-test-changed: the checkout is not at ${head}, and the run would test the checkout. Check out ${head} first.`);
  const merge_base = git("merge-base", base, "HEAD")[0];
  return [...git("diff", "-z", "--name-only", "--no-renames", merge_base), ...git("ls-files", "-z", "--others", "--exclude-standard")];
}

// node test/key/areas.mjs <base> [head]: prints the choice on stderr and the comma-separated pieces on stdout (empty for none).
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const [base = "origin/main", head] = process.argv.slice(2);
  const piece_areas = read_piece_areas();
  const { area_paths, harness_changed, uncovered, piece_files, areas, exempt_only, style_sheets, pieces } = select_pieces_for_diff(changed_paths_since(base, head), piece_areas);
  if (pieces.length === 0 && exempt_only && style_sheets > 0) console.error(`key-test-changed: against ${base} the pieces were skipped automatically for a CSS-only diff. Check the selector names, animation names and values the key pieces assert.`);
  else if (pieces.length === 0 && (area_paths.length === 0 || exempt_only)) console.error(`key-test-changed: no change against ${base} that can affect a piece, so no piece runs.`);
  else {
    console.error(`key-test-changed: against ${base}: ${area_paths.length} product file(s), ${piece_files.length} piece file(s), harness ${harness_changed ? "changed" : "unchanged"}; areas: ${areas.join(", ") || "none"}`);
    if (uncovered.length > 0) console.error(`key-test-changed: no rule in test/key/areas.mjs covers ${uncovered.join(", ")}, so every piece runs.`);
    console.error(`key-test-changed: ${pieces.length} of ${piece_areas.size} pieces: ${pieces.join(", ")}`);
    console.log(pieces.join(","));
  }
}
