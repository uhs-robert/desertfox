# Binding map

The default keymap, generated from `src/shared/keys/default_keymap.ts`. Do not edit between the markers. Run `just docs-gen` after a change to it. `npm test` fails when the tables are stale.

Search engine keys (`s`, `S`, `,`) and container keys (`c`, `C`) come from the user's config, so no row lists them. The config generates them from `search_keys` and `container_keys`. One default is left unbound on purpose. `ZZ` closes every window with no undo, so users bind it in their config.

Which-key shows a group as `+Name`, for example `g` as `+Go`. A `group_names` section in `keymap.toml` maps a key sequence to its name. A group without one shows its prefix key.

A key shows the command label plus a phrase for each arg its binding sets, for example `gO` as "Open URL in new tab". Keys that set numbers carry a `label` in the default keymap, such as `h` as "Scroll left". The Label column shows that `label` or the command label. The rule is in [design/interfaces_pages.md](design/interfaces_pages.md#which-key).

The hint keys `;r ;B ;n ;d ;o ;h ;f ;x ;2 ;c ;g ;G ;:` are modifiers, so no row lists their variants. A `[modifiers]` section in `keymap.toml` holds them. Each adds its args to a variant of every key in the `;` group: `;Bl` opens a link in a background tab, `;oa` selects any visible element in the DevTools Inspector, `;ha` hovers any element, `;2a` double-clicks any element but a link, `;cl` opens the context menu of a link (Firefox's own menu needs the browser module, and without it only menus a page draws itself open), `;xa` deletes any element, `;rl` opens links in background tabs and keeps picking. A variant exists only when the `hint` param schema accepts the combination. Keys that set their own `action` (`;s`, `;v`, `;V` and the `;y` yank keys) get none, and modifiers do not stack.

A register prefix `"<reg>` and a count go before any command in normal, caret, visual and visual line mode, so `"ayy` copies the page address into register `a`, `"ay` in visual mode copies the selection into it and `"app` opens it. The prefix is no row below, because it is no key of the tree. In insert mode `<C-r><reg>` pastes a register.

The `caret`, `visual` and `cmdline` rows bind placeholder commands that refuse until their piece builds them.

The Locked pages column of the normal table marks the keys that also work on pages DesertFox cannot reach, such as about:addons, when the browser module is installed. A key that prompts there opens the address bar with `df ` and the command typed in. The column comes from the same derivation as the module's key tree (`src/shared/browser_module_scope.ts`). It covers pages with no page code. With `browser_module_pages` on, the PDF viewer and Reader View run DesertFox's own page code, so the keys of the tables work there, not only the marked ones, except the routes `LOCKED_PAGE_ROUTES` refuses (see [Page code on locked pages](design/browser_module.md#page-code-on-locked-pages)). While it is off, a hint key there shows a notice once per page that names the setting. On about:preferences, about:addons, about:downloads and about:config the module labels the page itself for a plain click (`f`), a new or background tab (`F`) and a link copy (`;yl`) (see [Hints on Firefox's own pages](design/browser_module.md#hints-on-firefoxs-own-pages)). With a module that has the hover, double click and download actions, `;h`, `;2` and `;d` variants such as `;hb`, `;2b` and `;dl` work on those pages too: a hover runs at once, and a double click or a download marks the element and waits for your Enter. With a module that has the text copy actions, `;yt`, `;yh` and `;yc` copy a box's text, its markup or its CSS selector there, up to 64 KB, and `;yi` copies a loaded picture, up to 8 MB (on a start page or a restricted site, not one from another site unless the site allows it by CORS). The module copies it to the clipboard itself, so these yanks skip registers on those pages (on the PDF viewer and Reader View the page code runs them and fills the registers). With a module that has the frame hints, `;ff`, `;hf` and `;yf` focus, hover and copy the address of a frame there, and `gF` and `;fF` take the focus back to the page. With a module that has `hint_inspect`, `;of` opens the inspector on a frame there. `;u` (hint a CSS selector) does not work on locked pages. On other about: pages a hint key shows a notice that hints do not run there. Find (`/`, `?`, `*`, `#`, `n`, `N`) works there through Firefox's own Finder, which differs from the page's find: the text is typed in the command line panel and searched on Enter, it is plain text with no regular expression and no smart case, a toast shows the place (`3/12`), `*` and `#` read the selected text of a parent-process about: page only, and a private tab is refused (see [Find on locked pages](design/browser_module.md#find-on-locked-pages)).

With the browser module installed, `;C` labels the controls of Firefox itself (toolbars, tabs, menus, permission prompts, the downloads panel, dialogs, the Library and Page Info), and `j`, `k`, `h` and `l` walk open menus and panels as the arrow keys do. Only `;C` has a row below, because the walk letters are fixed. A hint pick that grants something, such as Allow on a permission prompt or opening a download, marks the control and waits for you to press Enter. A script cannot press it for you. See [the browser module design](design/browser_module.md#popup-walk).

`<A-o>` in the `browser` table is the one-shot normal prefix (`mode.normal_once`). It works in every mode a web page has, a field and ignore mode included: the next whole key sequence, count and multi-key keys included, runs as a normal-mode command, and the which-key panel lists the normal keys at once. The frame then goes back to its mode, and a command that opens a mode (`v`, `f`, `:`) goes back when that mode ends, focusing the field again. In hint mode it ends the session first, and in the command line it closes the line and drops its text. Escape or `<A-o>` again drops it. A localized Firefox can give one of its menus the access key O. That menu can then take Alt+O where DesertFox does not catch the key first, such as about: pages and the address bar. Rebind the prefix in the `browser` table then.

A note "(prompts)" means the binding sets a `prompt` for a param, so the command line asks for it.

<!-- BEGIN generated -->

bound: 796 (normal 329, media 27, item 26, item_visual 18, tab_visual 31, grab 11, sidebar 19, popup 9, devtools 18, hint 9, cmdline 13, list 22, list_tab 25, list_mark 1, list_quickmark 1, list_session 2, list_workspace 3, list_bookmark 4, list_history 1, list_group 2, list_window 1, caret 38, visual 48, visual_line 49, insert 6, vim 74, ignore 1, browser 4, window 4)

### normal

| Key | Command | Label | Locked pages |
| --- | --- | --- | --- |
| `0` | `scroll.to --x 0` | Scroll to left edge | yes |
| `h` | `scroll.pixels --dx=-50` | Scroll left | yes |
| `l` | `scroll.pixels --dx=50` | Scroll right | yes |
| `j` | `scroll 10` (while a list item holds the focus: `page.send_key --key=ArrowDown --key_code=40`) | Scroll down | yes |
| `k` | `scroll -10` (while a list item holds the focus: `page.send_key --key=ArrowUp --key_code=38`) | Scroll up | yes |
| `gg` | `scroll.to 0` (while a list item holds the focus: `page.send_key --key=Home --key_code=36`) | First item, or scroll to top | yes |
| `G` | `scroll.to 100` (while a list item holds the focus: `page.send_key --key=End --key_code=35`) | Last item, or scroll to bottom | yes |
| `$` | `scroll.to --x 100` | Scroll to right edge | yes |
| `^` | `scroll.to --x 0` | Scroll to left edge | yes |
| `<C-d>` | `scroll.pages --fraction=0.5` | Scroll half page down | yes |
| `<C-u>` | `scroll.pages --fraction=-0.5` | Scroll half page up | yes |
| `<C-f>` | `find` | Find forward | yes |
| `<C-g>` | `find.next` | Next match | yes |
| `<CS-g>` | `find.prev` | Previous match | yes |
| `H` | `page.back` | Back | yes |
| `L` | `page.forward` | Forward | yes |
| `<C-o>` | `page.jump --older` | Jump back | yes |
| `<C-i>` | `page.jump --newer` | Jump forward | yes |
| `rr` | `page.reload` | Reload | yes |
| `rh` | `page.reload --hard` | Hard reload | yes |
| `R` | `page.reload --hard` | Hard reload | yes |
| `rc` | `page.reload --site` | Clear site data, reload | yes |
| `rC` | `page.reload --all` (prompts) | Clear all data, reload | yes |
| `xp` | `page.stop` | Stop loading | yes |
| `gr` | `page.reader` | Reader View | yes |
| `gh` | `page.home` | Home page | yes |
| `gH` | `page.home --tab` | Home page | yes |
| `]]` | `page.follow --next` | Next page | yes |
| `[[` | `page.follow --prev` | Previous page | yes |
| `]i` | `page.focus_field --next` | Next form control | yes |
| `[i` | `page.focus_field --prev` | Previous form control | yes |
| `]h` | `page.heading --next` | Next heading | yes |
| `[h` | `page.heading --prev` | Previous heading | yes |
| `}` | `page.heading --next-block` | Next paragraph | yes |
| `{` | `page.heading --prev-block` | Previous paragraph | yes |
| `]H` | `page.heading --last` | Last heading | yes |
| `[H` | `page.heading --first` | First heading | yes |
| `]'` | `mark.step --next` | Next mark | yes |
| `['` | `mark.step --prev` | Previous mark | yes |
| `]l` | `page.focus_link --next` | Next link | yes |
| `[l` | `page.focus_link --prev` | Previous link | yes |
| `]g` | `tabgroup.next` | Next tab group | yes |
| `[g` | `tabgroup.prev` | Previous tab group | yes |
| `]t` | `tab.next` | Next tab | yes |
| `[t` | `tab.prev` | Previous tab | yes |
| `]T` | `tab.goto -1` | Last tab | yes |
| `[T` | `tab.goto 1` | First tab | yes |
| `]j` | `page.jump --newer` | Jump forward | yes |
| `[j` | `page.jump --older` | Jump back | yes |
| `]v` | `media skip next` | Next video | yes |
| `[v` | `media skip previous` | Previous video | yes |
| `sh` | `cmdline.open --text='heading '` | Search headings | yes |
| `.` | `repeat` | Repeat | yes |
| `J` | `tab.next` | Next tab | yes |
| `K` | `tab.prev` | Previous tab | yes |
| `gt` | `tab.goto` | Next tab | yes |
| `gT` | `tab.prev` | Previous tab | yes |
| `ga` | `tab.goto_audible` | Go to audible tab | yes |
| `gl` | `tab.alternate` | Last used tab | yes |
| `gL` | `tab.alternate_any_window` | Last used tab, any window | yes |
| `gp` | `tab.split_other` | Other pane | yes |
| `gP` | `tab.split_swap` | Swap panes | yes |
| `ep` | `tab.split_other` | Other pane | yes |
| `es` | `tab.split_swap` | Swap panes | yes |
| `en` | `pane.split` | Split view | yes |
| `eN` | `pane.split --next` | Split view | yes |
| `eu` | `pane.unsplit` | Unsplit | yes |
| `ex` | `pane.close_both` | Close both panes | yes |
| `eo` | `pane.close_other` | Close other pane | yes |
| `e<` | `pane.resize --narrow` | Shrink pane | yes |
| `e>` | `pane.resize` | Grow pane | yes |
| `e-` | `pane.resize --shorter` | Shrink pane height | yes |
| `e+` | `pane.resize --taller` | Grow pane height | yes |
| `e=` | `pane.equalize` | Equal panes | yes |
| `eh` | `pane.focus_side left` | Focus left | yes |
| `el` | `pane.focus_side right` | Focus right | yes |
| `ej` | `pane.focus_side down` | Focus down | yes |
| `ek` | `pane.focus_side up` | Focus up | yes |
| `ee` | `pane.focus sidebar` | Focus sidebar | yes |
| `eD` | `pane.focus devtools` | Focus DevTools | yes |
| `eH` | `pane.move left` | Move left | yes |
| `eL` | `pane.move right` | Move right | yes |
| `eJ` | `pane.move down` | Dock DevTools at the bottom | yes |
| `Eb` | `sidebar_panel.toggle bookmarks` | Bookmarks | yes |
| `Eh` | `sidebar_panel.toggle history` | History | yes |
| `Es` | `sidebar_panel.toggle synced_tabs` | Synced tabs | yes |
| `Eo` | `sidebar_panel.toggle open_tabs` | Open tabs | yes |
| `Ea` | `sidebar_panel.toggle ai_chat` | AI chat | yes |
| `Ee` | `pane.focus sidebar` | Focus sidebar | yes |
| `EE` | `sidebar_panel.toggle` (prompts) | Add-on panel, pick from a list | yes |
| `Ex` | `sidebar_panel.close` | Close the panel | yes |
| `gF` | `frame.exit` | Focus top page | yes |
| `g0` | `tab.goto 1` | First tab | yes |
| `g$` | `tab.goto -1` | Last tab | yes |
| `T` | `tab` (prompts) | Switch tab | yes |
| `<<` | `tab.move --offset=-1` | Move tab left | yes |
| `>>` | `tab.move --offset=1` | Move tab right | yes |
| `xx` | `tab.close` | Close tab | yes |
| `dd` | `tab.close` | Close tab | yes |
| `D` | `tab.close --focus-previous` | Close tab | yes |
| `dL` | `tab.close --all-after` | Close tabs after this one | yes |
| `dH` | `tab.close --all-before` | Close tabs before this one | yes |
| `do` | `tab.close --others` | Close all other tabs | yes |
| `gx0` | `tab.close --all-before` | Close tabs before this one | yes |
| `gx$` | `tab.close --all-after` | Close tabs after this one | yes |
| `u` | `tab.undo_close` | Reopen the last close | yes |
| `<C-r>` | `redo` | Close again what u reopened | yes |
| `<A-m>` | `tab.mute` | Toggle mute | yes |
| `a0` | `media seek reset` | Seek to the start | yes |
| `aF` | `media fullscreen` | Toggle fullscreen | yes |
| `ah` | `media seek down` | Seek back | yes |
| `al` | `media seek up` | Seek forward | yes |
| `a$` | `media seek end` | Seek to the end | yes |
| `a%` | `media seek percent` | Seek to a percent, as 50% | yes |
| `aH` | `media skip previous` | Previous video | yes |
| `aL` | `media skip next` | Next video | yes |
| `aj` | `media volume down` | Volume down | yes |
| `ak` | `media volume up` | Volume up | yes |
| `a<` | `media speed down` | Slow down | yes |
| `a>` | `media speed up` | Speed up | yes |
| `a=` | `media speed reset` | Reset speed | yes |
| `ac` | `media captions` | Toggle captions | yes |
| `a,` | `media frame down` | Previous frame | yes |
| `a.` | `media frame up` | Next frame | yes |
| `am` | `media mute` | Mute or unmute the video | yes |
| `ap` | `media play_pause` | Play or pause | yes |
| `aP` | `media pip` | Toggle picture-in-picture | yes |
| `aq` | `cmdline.open --text='media quality '` | Pick the quality | yes |
| `ar` | `media loop` | Toggle loop | yes |
| `ai` | `media info` | Show the time, speed, quality and volume | yes |
| `aa` | `media enter` | Start media mode | yes |
| `A` | `cmdline.open --text='media '` | Media command | yes |
| `tt` | `open --tab` (prompts) | Open URL | yes |
| `tT` | `tab` (prompts) | Switch tab | yes |
| `ts` | `session.save` (prompts) | Save tab session | yes |
| `tS` | `session.open` (prompts) | Open tab session | yes |
| `td` | `tab.duplicate` | Duplicate tab | yes |
| `tm` | `tab.move` (prompts) | Move tab | yes |
| `tM` | `cmdline.open --text='tab.move --offset='` | Move tab by an offset | yes |
| `tp` | `tab.pin` | Toggle pin | yes |
| `ta` | `tab.goto_audible` | Go to audible tab | yes |
| `t0` | `tab.goto 1` | First tab | yes |
| `t$` | `tab.goto -1` | Last tab | yes |
| `tl` | `tab.alternate` | Last used tab | yes |
| `tL` | `tab.alternate_any_window` | Last used tab, any window | yes |
| `tuu` | `tab.unload` | Unload tab | yes |
| `tuh` | `tab.unload --all-before` | Unload tabs before this one | yes |
| `tul` | `tab.unload --all-after` | Unload tabs after this one | yes |
| `tUh` | `tab.load --all-before` | Load tabs before this one | yes |
| `tUl` | `tab.load --all-after` | Load tabs after this one | yes |
| `tga` | `tabgroup.add` (prompts) | Add tab to a group | yes |
| `tgA` | `tabgroup.add` | Add tab to a new group | yes |
| `tgd` | `tabgroup.remove` | Remove tab from group | yes |
| `tgD` | `tabgroup.close` | Close tab group | yes |
| `tgo` | `tabgroup.close_others` | Close other tab groups | yes |
| `tgn` | `tabgroup.name` (prompts) | Name tab group | yes |
| `tgc` | `tabgroup.collapse` | Collapse tab group | yes |
| `tge` | `tabgroup.expand` | Expand tab group | yes |
| `tgt` | `tabgroup.toggle` | Toggle tab group | yes |
| `tgl` | `tabgroup.color` (prompts) | Color tab group | yes |
| `tgw` | `tabgroup.workspace` (prompts) | Send the tab group to a workspace | yes |
| `tgj` | `tabgroup.next` | Next tab group | yes |
| `tgk` | `tabgroup.prev` | Previous tab group | yes |
| `Ww` | `window.new` (prompts) | New window, edit current URL | yes |
| `WW` | `window.new` (prompts) | New window, enter URL | yes |
| `Wo` | `window.close_others` | Close other windows | yes |
| `Wn` | `window.new` | New window | yes |
| `Wp` | `window.new --private` | New private window | yes |
| `Wc` | `window.close` | Close window | yes |
| `Wa` | `tab.attach` (prompts) | Attach tab to window | yes |
| `WD` | `tab.detach` | Detach tab | yes |
| `Wh` | `hint --window` | Click element in new window |  |
| `Wu` | `window.undo_close` | Reopen closed window | yes |
| `ww` | `workspace.open` (prompts) | Open workspace | yes |
| `w1` | `workspace.slot 1` | Workspace 1 | yes |
| `w2` | `workspace.slot 2` | Workspace 2 | yes |
| `w3` | `workspace.slot 3` | Workspace 3 | yes |
| `w4` | `workspace.slot 4` | Workspace 4 | yes |
| `w5` | `workspace.slot 5` | Workspace 5 | yes |
| `w6` | `workspace.slot 6` | Workspace 6 | yes |
| `w7` | `workspace.slot 7` | Workspace 7 | yes |
| `w8` | `workspace.slot 8` | Workspace 8 | yes |
| `w9` | `workspace.slot 9` | Workspace 9 | yes |
| `wn` | `workspace.new` (prompts) | New workspace | yes |
| `wr` | `workspace.rename` (prompts) | Rename workspace | yes |
| `wx` | `workspace.close` | Close workspace | yes |
| `wo` | `workspace.close_others` | Close other workspaces | yes |
| `wm` | `tab.act --workspace` (prompts) | Move the tabs to a workspace | yes |
| `w<` | `workspace.shift --earlier` | Move workspace earlier | yes |
| `w>` | `workspace.shift --later` | Move workspace later | yes |
| `ws` | `workspace.number` (prompts) | Give the workspace a number | yes |
| `wl` | `workspace.last` | Switch to the previous workspace | yes |
| `U` | `window.undo_close` | Reopen closed window | yes |
| `yy` | `copy` | Copy URL | yes |
| `yc` | `copy --canonical` | Copy URL | yes |
| `ym` | `copy --markdown` | Copy URL | yes |
| `yo` | `copy --org` | Copy URL | yes |
| `ys` | `copy --short` | Copy URL | yes |
| `yt` | `copy --title` | Copy URL | yes |
| `yL` | `copylinks` | Copy page links | yes |
| `yl` | `copylinks --viewport` | Copy links in view | yes |
| `yT` | `copytabs` | Copy tab links | yes |
| `gu` | `url.parent` | Parent URL | yes |
| `gU` | `url.root` | Root URL | yes |
| `<C-a>` | `url.increment --up` | Change URL number | yes |
| `<C-x>` | `url.increment --down` | Change URL number | yes |
| `]c` | `url.increment --up` | Change URL number | yes |
| `[c` | `url.increment --down` | Change URL number | yes |
| `gi` | `page.focus_input` | Focus input | yes |
| `I` | `hint --lists ; page.item --current` | Pick a list for item mode |  |
| `i` | `mode.insert` | Insert mode | yes |
| `pp` | `paste` | Open clipboard | yes |
| `pt` | `paste --tab` | Open clipboard | yes |
| `pw` | `paste --window` | Open clipboard | yes |
| `pT` | `pastetabs` | Open tabs from a list | yes |
| `P` | `paste --tab` | Open clipboard | yes |
| `pr` | `page.print` | Print | yes |
| `ps` | `page.save_pdf` | Save as PDF | yes |
| `pc` | `screenshot` | Screenshot | yes |
| `pC` | `screenshot --page` | Screenshot full page | yes |
| `ba` | `bookmark.add` (prompts) | Add bookmark, edit URL | yes |
| `bA` | `bookmark.add` (prompts) | Add bookmark, pick folder | yes |
| `be` | `bookmark.edit_url` (prompts) | Edit bookmark address | yes |
| `br` | `bookmark.rename` (prompts) | Rename bookmark | yes |
| `bm` | `bookmark.move` (prompts) | Move bookmark to folder | yes |
| `bf` | `bookmark.open_folder --tab` (prompts) | Open folder in tabs | yes |
| `bF` | `bookmark.open_folder --window` (prompts) | Open folder in a new window | yes |
| `bd` | `bookmark.remove` | Remove bookmark | yes |
| `bD` | `bookmark.remove` (prompts) | Remove bookmark, pick from list | yes |
| `bb` | `bookmark` (prompts) | Open bookmark | yes |
| `B` | `bookmark --tab` (prompts) | Open bookmark | yes |
| `zi` | `zoom.by 0.1` | Zoom in | yes |
| `z+` | `zoom.by 0.1` | Zoom in | yes |
| `zo` | `zoom.by -0.1` | Zoom out | yes |
| `z-` | `zoom.by -0.1` | Zoom out | yes |
| `zm` | `zoom.by 0.5` | Zoom in a lot | yes |
| `zM` | `zoom.by 0.5` | Zoom in a lot | yes |
| `zr` | `zoom.by -0.5` | Zoom out a lot | yes |
| `zR` | `zoom.by -0.5` | Zoom out a lot | yes |
| `z=` | `zoom 1` | Reset zoom | yes |
| `zI` | `zoom 3` | Zoom to 300% | yes |
| `zO` | `zoom 0.3` | Zoom to 30% | yes |
| `zt` | `scroll.align --top` | Align focus | yes |
| `zz` | `scroll.align` | Align focus | yes |
| `zb` | `scroll.align --bottom` | Align focus | yes |
| `<S-Escape>` | `mode ignore` | Set mode | yes |
| `<Escape>` | `mode.escape` | Escape |  |
| `<C-[>` | `mode.escape` | Escape |  |
| `<C-v>` | `mode.pass_next` | Pass next key | yes |
| `<F1>` | `help` | Help | yes |
| `,r` | `config.reload` | Reload config | yes |
| `,h` | `help` | Help | yes |
| `,s` | `help settings` | Settings page | yes |
| `,t` | `toggle` (prompts) | Toggle a setting | yes |
| `,,` | `anything` (prompts) | Find anything | yes |
| `,b` | `page.blur` | Blur | yes |
| `,e` | `pane.focus sidebar` | Focus the sidebar | yes |
| `,?` | `help.whichkey` | Which key | yes |
| `<A-?>` | `help.whichkey` | Show the keys | yes |
| `,"` | `registers` (prompts) | List registers | yes |
| `,fs` | `firefox settings` | Firefox settings | yes |
| `,fa` | `firefox addons` | Firefox add-ons | yes |
| `,fd` | `firefox downloads` | Firefox downloads | yes |
| `,fc` | `firefox config` | Firefox about:config | yes |
| `,fp` | `firefox profiles` | Firefox profiles | yes |
| `,fS` | `firefox support` | Firefox support info | yes |
| `,fD` | `firefox debugging` | Firefox debugging | yes |
| `,fl` | `firefox logins` | Firefox passwords | yes |
| `,fP` | `firefox processes` | Firefox processes | yes |
| `,ff` | `firefox` (prompts) | Firefox page | yes |
| `m` | `mark.add` | Set mark | yes |
| `q` | `macro.record` | Record macro | yes |
| `@` | `macro.play` | Play macro | yes |
| `'` | `mark.jump` | Jump to mark | yes |
| `` ` `` | `mark.jump` | Jump to mark | yes |
| `o` | `open` (prompts) | Open URL | yes |
| `O` | `open --tab` (prompts) | Open URL | yes |
| `ge` | `open` (prompts) | Open URL | yes |
| `gE` | `open --tab` (prompts) | Open URL | yes |
| `M` | `quickmark.add` | Add quickmark | yes |
| `go` | `quickmark.open` | Open quickmark | yes |
| `gn` | `quickmark.open --tab` | Open quickmark | yes |
| `f` | `hint` | Click element |  |
| `F` | `hint --background` | Click element in background tab |  |
| `v` | `mode --selection caret` | Start caret mode | yes |
| `V` | `mode visual` | Start visual mode | yes |
| `;v` | `hint --caret --prose` | Start caret mode at text |  |
| `;V` | `hint --visual --prose` | Start visual mode at text |  |
| `;u` | `cmdline.open --text='hint --custom '` | Hint a CSS selector |  |
| `;;` | `cmdline.open --text='hint '` | Open the command line with hint |  |
| `;b` | `hint --buttons` | Click button |  |
| `;a` | `hint --every` | Click every element |  |
| `;t` | `hint --prose` | Click text |  |
| `;s` | `hint --grab-swipe --swipeable` | Swipe a carousel or slider with the keys |  |
| `;S` | `hint --screenshot --blocks` | Screenshot an element |  |
| `;i` | `hint --inputs` | Click input |  |
| `;l` | `hint --links` | Click link |  |
| `;I` | `hint --images` | Open image in new tab |  |
| `;yl` | `hint --copy --links` | Copy link URL |  |
| `;yi` | `hint --copy-image --images` | Copy picture |  |
| `;yI` | `hint --copy --images` | Copy image URL |  |
| `;ym` | `hint --copy --media` | Copy media URL |  |
| `;yf` | `hint --copy --frames` | Copy frame URL |  |
| `;yt` | `hint --copy-text --all` | Copy text |  |
| `;yc` | `hint --copy-selector --every` | Copy CSS selector |  |
| `;Y` | `hint --copy --links --rapid` | Copy several link URLs |  |
| `;yh` | `hint --copy-html --every` | Copy outer HTML |  |
| `;ff` | `hint --frames` | Focus frame |  |
| `;of` | `hint --inspect --frames` | Inspect frame |  |
| `;hf` | `hint --hover --frames` | Hover frame |  |
| `;xf` | `hint --delete --frames` | Delete frame |  |
| `;fF` | `frame.exit` | Focus top page | yes |
| `;fs` | `hint --focus --scrollable` | Focus scroll box |  |
| `;fe` | `page.focus_input` | Main input | yes |
| `;fh` | `hint --focus --headings` | Focus heading |  |
| `;C` | `hint.browser` | Hint browser buttons | yes |
| `;m` | `hint --media` | Play or pause media |  |
| `;M` | `hint --enter-media --media` | Start media mode at a video |  |
| `;gg` | `hint --grab --draggable` | Grab an element and drop it on a target |  |
| `;Gg` | `hint --grab-move --draggable` | Grab an element and move it with the keys |  |
| `:` | `cmdline.open` | Command line | yes |
| `/` | `find` | Find forward | yes |
| `?` | `find --backward` | Find backward | yes |
| `*` | `find --word` | Find word forward | yes |
| `#` | `find --backward --word` | Find word backward | yes |
| `n` | `find.next` | Next match | yes |
| `N` | `find.prev` | Previous match | yes |
| `g?` | `help` | Help | yes |
| `gV` | `mode --selection caret` | Start caret mode | yes |

Which-key group names:

- `g`: Go
- `go`: Open quickmark
- `gn`: Open quickmark in new tab
- `gx`: Close tabs
- `d`: Close
- `x`: Stop or close
- `r`: Reload
- `p`: Page
- `<`: Move Left
- `>`: Move Right
- `[`: Previous
- `]`: Next
- `t`: Tabs
- `tg`: Tab groups
- `tu`: Unload tabs
- `tU`: Load tabs
- `W`: Windows
- `w`: Workspaces
- `e`: Pane
- `E`: Sidebar
- `y`: Copy
- `b`: Bookmark
- `z`: Zoom and scroll
- `,`: DesertFox
- `,f`: Firefox pages
- `q`: Record macro
- `@`: Play macro
- `;`: Hints
- `;y`: Yank
- `s`: Search here
- `S`: Search in new tab
- `s/`: Site search
- `S/`: Site search in new tab
- `c`: Reopen in container
- `C`: Open in container
- `a`: Media

### media

| Key | Command | Label |
| --- | --- | --- |
| `0` | `media seek reset` | Seek to the start |
| `<Escape>` | `mode.escape` | Escape |
| `<C-[>` | `mode.escape` | Escape |
| `?` | `help.whichkey` | Show the keys |
| `<A-?>` | `help.whichkey` | Show the keys |
| `F` | `media fullscreen` | Toggle fullscreen |
| `h` | `media seek down` | Seek back |
| `l` | `media seek up` | Seek forward |
| `$` | `media seek end` | Seek to the end |
| `%` | `media seek percent` | Seek to a percent, as 50% |
| `H` | `media skip previous` | Previous video |
| `L` | `media skip next` | Next video |
| `j` | `media volume down` | Volume down |
| `k` | `media volume up` | Volume up |
| `<` | `media speed down` | Slow down |
| `>` | `media speed up` | Speed up |
| `=` | `media speed reset` | Reset speed |
| `c` | `media captions` | Toggle captions |
| `,` | `media frame down` | Previous frame |
| `.` | `media frame up` | Next frame |
| `m` | `media mute` | Mute or unmute the video |
| `p` | `media play_pause` | Play or pause |
| `P` | `media pip` | Toggle picture-in-picture |
| `q` | `cmdline.open --text='media quality '` | Pick the quality |
| `r` | `media loop` | Toggle loop |
| `i` | `media info` | Show the time, speed, quality and volume |
| `<Space>` | `media play_pause` | Play or pause |

Of normal mode, only `f`, `:`, `A`, `;M`, `;m` and `;ym` also work here: each runs as in normal mode. A key of normal mode comes here only when each command of the key runs in media mode.

### item

| Key | Command | Label |
| --- | --- | --- |
| `<Escape>` | `mode.escape` | Escape |
| `<C-[>` | `mode.escape` | Escape |
| `?` | `help.whichkey` | Show the keys |
| `<A-?>` | `help.whichkey` | Show the keys |
| `I` | `hint --lists ; page.item --current` | Pick a list for item mode |
| `zt` | `page.item --current ; scroll.align --top` | Back to the current item, at the top |
| `zz` | `page.item --current ; scroll.align` | Back to the current item, in the middle |
| `zb` | `page.item --current ; scroll.align --bottom` | Back to the current item, at the bottom |
| `za` | `tree --toggle --aria` | Fold or unfold the tree item |
| `zc` | `tree --fold --aria` | Fold the tree item, or the parent of a leaf |
| `zo` | `tree --unfold --aria` | Unfold the tree item |
| `<Space>` | `item_action --toggle` | Toggle the item's checkbox, fold or media |
| `<Enter>` | `item_action --open` | Open the item's link, or click the focused element in it |
| `<C-Enter>` | `item_action --open-background` | Open the item's link in a background tab |
| `<Tab>` | `item_focus next` | Focus the next element in the item |
| `<S-Tab>` | `item_focus prev` | Focus the previous element in the item |
| `v` | `mode item_visual ; page.item --current --extend` | Select a range of items |
| `V` | `mode item_visual ; page.item --current --extend` | Select a range of items |
| `j` | `page.item --down --hover` | Next item, or scroll down |
| `k` | `page.item --up --hover` | Previous item, or scroll up |
| `h` | `page.item --left --hover` (while the focus is inside a tree: `tree --left --aria`) | Fold, else parent in a tree, else the item to the left |
| `l` | `page.item --right --hover` (while the focus is inside a tree: `tree --child --aria`) | First child in a tree or open it, else the item to the right |
| `}` | `page.item --next-section --hover` (while the focus is inside a tree: `tree --next --aria`) | Next sibling in a tree, else the next section |
| `{` | `page.item --prev-section --hover` (while the focus is inside a tree: `tree --prev --aria`) | Previous sibling in a tree, else the previous section |
| `gg` | `page.item --first --hover` | First item, or scroll to top |
| `G` | `page.item --last --hover` | Last item, or scroll to bottom |

Every key of normal mode that this table does not bind also works here: it runs as in normal mode. A key of normal mode comes here only when each command of the key runs in item mode. This mode unbinds `;fF`, `;fe` and `gF`.

### item_visual

| Key | Command | Label |
| --- | --- | --- |
| `j` | `page.item --down --extend` | Extend to the next item |
| `k` | `page.item --up --extend` | Extend to the previous item |
| `h` | `page.item --left --extend` | Extend to the item on the left |
| `l` | `page.item --right --extend` | Extend to the item on the right |
| `}` | `page.item --next-section --extend` | Extend to the next section |
| `{` | `page.item --prev-section --extend` | Extend to the previous section |
| `gg` | `page.item --first --extend` | Extend to the first item |
| `G` | `page.item --last --extend` | Extend to the last item |
| `<Space>` | `item_action --toggle-range` | Toggle the checkboxes of the range |
| `<Enter>` | `item_action --open-range` | Open the first item here and the rest in background tabs, then end the selection |
| `<C-Enter>` | `item_action --open-background` | Open every selected item in background tabs, then end the selection |
| `o` | `page.item --other-end --extend` | Swap the ends of the selection |
| `v` | `mode item` | End the selection |
| `V` | `mode item` | End the selection |
| `<Escape>` | `mode.escape` | Escape |
| `<C-[>` | `mode.escape` | Escape |
| `?` | `help.whichkey` | Show the keys |
| `<A-?>` | `help.whichkey` | Show the keys |

Every key of item mode that this table does not bind also works here: it switches to item mode first and then runs as there.

### tab_visual

| Key | Command | Label |
| --- | --- | --- |
| `j` | `tab.visual --down` | Extend to the next tab |
| `k` | `tab.visual --up` | Extend to the previous tab |
| `gg` | `tab.visual --first` | Extend to the first tab |
| `G` | `tab.visual --last` | Extend to the last tab |
| `d` | `tab.act --duplicate ; mode normal` | Duplicate the tabs |
| `x` | `tab.act --close` | Close the selected tabs |
| `ga` | `tab.visual --keep ; mode normal ; tab.act --group` (prompts) | Add the tabs to a group |
| `gA` | `tab.act --group ; mode normal` | Put the tabs in a new group |
| `gd` | `tab.act --ungroup ; mode normal` | Take the tabs out of their groups |
| `gw` | `tab.visual --keep ; mode normal ; tab.act --group-workspace` (prompts) | Move the groups of the tabs to a workspace |
| `yy` | `tab.act --copy --plain ; mode normal` | Copy the tabs as plain addresses |
| `ym` | `tab.act --copy ; mode normal` | Copy the tabs as Markdown |
| `yo` | `tab.act --copy --org ; mode normal` | Copy the tabs as an Org list |
| `yt` | `tab.act --copy --title ; mode normal` | Copy the tabs as titles |
| `p` | `tab.act --pin ; mode normal` | Toggle the pin of the tabs |
| `m` | `tab.act --mute ; mode normal` | Toggle the mute of the tabs |
| `r` | `tab.act --reload ; mode normal` | Reload the tabs |
| `R` | `tab.act --reload --hard ; mode normal` | Reload the tabs, skipping the cache |
| `u` | `tab.act --unload ; mode normal` | Unload the tabs |
| `U` | `tab.act --load ; mode normal` | Load the tabs |
| `wn` | `tab.visual --keep ; mode normal ; tab.act --workspace-new` (prompts) | New workspace with the tabs |
| `wm` | `tab.visual --keep ; mode normal ; tab.act --workspace` (prompts) | Move the tabs to a workspace |
| `Wa` | `tab.visual --keep ; mode normal ; tab.act --attach` (prompts) | Move the tabs to another window |
| `WD` | `tab.act --detach ; mode normal` | Move the tabs to a new window |
| `ba` | `tab.act --bookmark ; mode normal` | Bookmark the tabs |
| `bA` | `tab.visual --keep ; mode normal ; tab.act --bookmark` (prompts) | Bookmark the tabs, pick the folder |
| `bd` | `tab.act --unbookmark ; mode normal` | Remove the bookmarks of the tabs |
| `<Escape>` | `mode.escape` | Escape |
| `<C-[>` | `mode.escape` | Escape |
| `?` | `help.whichkey` | Show the keys |
| `<A-?>` | `help.whichkey` | Show the keys |

These keys are the tab range of the focused vertical tab strip, which `v` starts there with the browser module on. A key this table does not bind ends the range and goes on as a sidebar key. A tab range also takes `c` and a container key (from `container_keys`, `c` by default), which reopens every tab of the range in that container and ends the range. A tab already in the container stays. There is no `C` row: it ends the range and acts on the focused tab. These rows depend on the user's config, so they are not in the table.

### grab

| Key | Command | Label |
| --- | --- | --- |
| `h` | `grab.move left` | Move left |
| `j` | `grab.move down` | Move down |
| `k` | `grab.move up` | Move up |
| `l` | `grab.move right` | Move right |
| `[` | `grab.step finer` | Halve the step |
| `]` | `grab.step coarser` | Double the step |
| `<Enter>` | `grab.drop` | Drop |
| `<Escape>` | `grab.cancel` | Cancel the grab |
| `<C-[>` | `grab.cancel` | Cancel the grab |
| `?` | `help.whichkey` | Show the keys |
| `<A-?>` | `help.whichkey` | Show the keys |

### sidebar

| Key | Command | Label |
| --- | --- | --- |
| `j` | `sidebar_down` | Next row |
| `k` | `sidebar_up` | Previous row |
| `gg` | `sidebar_first` | First row |
| `G` | `sidebar_last` | Last row |
| `<Enter>` | `sidebar_open` | Open the row |
| `l` | `sidebar_expand` | Expand the row |
| `h` | `sidebar_collapse` | Collapse the row |
| `d` | `sidebar_duplicate` | Duplicate the tab |
| `x` | `sidebar_close_item` | Close the tab |
| `D` | `sidebar_inert` | Do nothing |
| `/` | `sidebar_filter` | Filter the list |
| `<Escape>` | `sidebar_leave` | Leave the sidebar |
| `v` | `sidebar_visual` | Select a range of tabs |
| `n` | `sidebar_find_next` | Next tab match |
| `N` | `sidebar_find_prev` | Previous tab match |
| `<Space>` | `sidebar_select` | Select the tab |
| `J` | `sidebar_move_down` | Move the tabs down |
| `K` | `sidebar_move_up` | Move the tabs up |
| `M` | `sidebar_drop` | Drop the selected tabs here |

In the vertical tab strip, the container key groups of normal mode (`c` and `C` by default, from `container_keys` and `container_prefixes`) also work. The prefix makes the focused tab the active one and opens the group's which-key panel. The key then acts on that tab. Escape or a key the group lacks puts the old active tab back. These rows depend on the user's config, so they are not in the table.

### popup

| Key | Command | Label |
| --- | --- | --- |
| `j` | `popup_move down` | Next item |
| `k` | `popup_move up` | Previous item |
| `h` | `popup_move left` | Back |
| `l` | `popup_move right` | Open the submenu |
| `gg` | `popup_move first` | First item |
| `G` | `popup_move last` | Last item |
| `<Enter>` | `popup_activate` | Activate the item |
| `<Escape>` | `popup_close` | Close the menu |
| `?` | `help.whichkey` | Show the keys |

### devtools

| Key | Command | Label |
| --- | --- | --- |
| `j` | `devtools_move down` | Next row |
| `k` | `devtools_move up` | Previous row |
| `h` | `devtools_move collapse` | Collapse the row |
| `l` | `devtools_move expand` | Expand the row |
| `gg` | `devtools_move first` | First row |
| `G` | `devtools_move last` | Last row |
| `f` | `devtools_hints` | Hints |
| `;` | `devtools_hints` | Hints |
| `v` | `devtools_visual` | Start visual mode |
| `/` | `devtools_search focus` | Search the Inspector |
| `n` | `devtools_search next` | Next match |
| `N` | `devtools_search prev` | Previous match |
| `gt` | `devtools_tool next` | Next tool |
| `gT` | `devtools_tool prev` | Previous tool |
| `J` | `tab.next` | Next tab |
| `K` | `tab.prev` | Previous tab |
| `:` | `cmdline.open` | Command line |
| `?` | `help.whichkey` | Show the keys |

### hint

| Key | Command | Label |
| --- | --- | --- |
| `<A-?>` | `help.whichkey` | Show the keys |
| `<Escape>` | `mode.escape` | Escape |
| `<C-[>` | `mode.escape` | Escape |
| `/` | `hint.key slash` | Type link text |
| `<Tab>` | `hint.key tab` | Next match, or turn overlapping labels (every element in a grab drop) |
| `<S-Tab>` | `hint.key shift_tab` | Previous match, or turn overlapping labels back |
| `<Enter>` | `hint.key enter` | Pick the active match |
| `<Space>` | `hint.key space` | Rapid on or off (in label mode) |
| `r` | `hint.key reload` | Read the page again (in label mode) |

### cmdline

| Key | Command | Label |
| --- | --- | --- |
| `<Escape>` | `mode.escape` | Escape |
| `<C-c>` | `cmdline.close` | Close the line (copies when text is selected) |
| `<Tab>` | `cmdline.next_completion --into-list` | Next row, and on tab rows start list mode |
| `<A-ArrowDown>` | `cmdline.next_completion` | Next completion |
| `<S-Tab>` | `cmdline.prev_completion --into-list` | Previous row, and on tab rows start list mode |
| `<A-ArrowUp>` | `cmdline.prev_completion` | Previous completion |
| `<Enter>` | `cmdline.submit` | Submit |
| `<S-Enter>` | `cmdline.submit --tab` | Run and open in a new tab |
| `<ArrowUp>` | `cmdline.history prev` | History |
| `<ArrowDown>` | `cmdline.history next` | History |
| `<C-u>` | `cmdline.clear` | Clear line |
| `<C-h>` | `cmdline.help` | Command help |
| `<A-n>` | `vim.enter` | Start Vim editing |

### list

| Key | Command | Label |
| --- | --- | --- |
| `<Escape>` | `mode.escape` | Clear the selection, then go back to typing |
| `<C-c>` | `cmdline.close` | Close the line (copies when text is selected) |
| `<C-[>` | `mode.escape` | Clear the selection, then go back to typing |
| `j` | `list.move next` | Next row |
| `k` | `list.move prev` | Previous row |
| `<ArrowDown>` | `list.move next` | Next row |
| `<ArrowUp>` | `list.move prev` | Previous row |
| `<Tab>` | `cmdline.next_completion` | Next row, wrapping |
| `<S-Tab>` | `cmdline.prev_completion` | Previous row, wrapping |
| `gg` | `list.move first` | First row |
| `G` | `list.move last` | Last row |
| `<Space>` | `list.select toggle` | Select or deselect the row |
| `v` | `list.select range` | Select a range of rows |
| `V` | `list.select unmark_range` | Deselect a range of rows |
| `<C-a>` | `list.select all` | Select every row |
| `<C-r>` | `list.select invert` | Invert the selection |
| `<Enter>` | `cmdline.submit` | Submit |
| `<S-Enter>` | `cmdline.submit --tab` | Run and open in a new tab |
| `i` | `list.leave type` | Back to typing |
| `/` | `list.leave type` | Back to typing |
| `q` | `list.leave close` | Close the line |
| `?` | `list.keys` | Show the keys |

List mode is the command line with its keys on the list rows: Tab starts it on rows that have actions, such as tabs, marks, quickmarks, sessions, workspaces, bookmarks, history, tab groups and windows, and a letter acts on the row instead of typing. A letter that no key binds does nothing, and `i` goes back to typing.

### list_tab

| Key | Command | Label |
| --- | --- | --- |
| `d` | `tab.act --duplicate` | Duplicate the tabs |
| `x` | `tab.act --close` | Close the selected tabs |
| `ga` | `tab.act --group` (prompts) | Add the tabs to a group |
| `gA` | `tab.act --group` | Put the tabs in a new group |
| `gd` | `tab.act --ungroup` | Take the tabs out of their groups |
| `gw` | `tab.act --group-workspace` (prompts) | Move the groups of the tabs to a workspace |
| `yy` | `tab.act --copy --plain` | Copy the tabs as plain addresses |
| `ym` | `tab.act --copy` | Copy the tabs as Markdown |
| `yo` | `tab.act --copy --org` | Copy the tabs as an Org list |
| `yt` | `tab.act --copy --title` | Copy the tabs as titles |
| `p` | `tab.act --pin` | Toggle the pin of the tabs |
| `m` | `tab.act --mute` | Toggle the mute of the tabs |
| `r` | `tab.act --reload` | Reload the tabs |
| `R` | `tab.act --reload --hard` | Reload the tabs, skipping the cache |
| `u` | `tab.act --unload` | Unload the tabs |
| `U` | `tab.act --load` | Load the tabs |
| `wn` | `tab.act --workspace-new` (prompts) | New workspace with the tabs |
| `wm` | `tab.act --workspace` (prompts) | Move the tabs to a workspace |
| `Wa` | `tab.act --attach` (prompts) | Move the tabs to another window |
| `WD` | `tab.act --detach` | Move the tabs to a new window |
| `ba` | `tab.act --bookmark` | Bookmark the tabs |
| `bA` | `tab.act --bookmark` (prompts) | Bookmark the tabs, pick the folder |
| `bd` | `tab.act --unbookmark` | Remove the bookmarks of the tabs |
| `M` | `tab.act --move` (prompts) | Move the marked tabs beside this one |
| `c` | `tab.act --reopen` (prompts) | Reopen the tabs in a container |

Every key of list mode that this table does not bind also works here: it runs as in list mode. A key of list mode comes here only when each command of the key runs in list_tab mode.

Each key acts on the selected tabs, or on the highlighted tab when none is selected.

### list_mark

| Key | Command | Label |
| --- | --- | --- |
| `x` | `mark.delete` (prompts) | Delete the marks |

Every key of list mode that this table does not bind also works here: it runs as in list mode. A key of list mode comes here only when each command of the key runs in list_mark mode.

The key acts on the selected marks, or on the highlighted mark when none is selected.

### list_quickmark

| Key | Command | Label |
| --- | --- | --- |
| `x` | `quickmark.delete` (prompts) | Delete the quickmarks |

Every key of list mode that this table does not bind also works here: it runs as in list mode. A key of list mode comes here only when each command of the key runs in list_quickmark mode.

The key acts on the selected quickmarks, or on the highlighted quickmark when none is selected. A quickmark that quickmarks.toml gives stays: the note shows why.

### list_session

| Key | Command | Label |
| --- | --- | --- |
| `x` | `session.delete` (prompts) | Delete the sessions |
| `r` | `session.rename` (prompts) | Rename the highlighted session |

Every key of list mode that this table does not bind also works here: it runs as in list mode. A key of list mode comes here only when each command of the key runs in list_session mode.

`x` acts on the selected sessions, or on the highlighted session when none is selected. `r` asks for a new name and renames the highlighted session only: selected rows do not apply.

### list_workspace

| Key | Command | Label |
| --- | --- | --- |
| `x` | `workspace.close` (prompts) | Close the workspaces |
| `r` | `workspace.rename` (prompts) | Rename the highlighted workspace |
| `n` | `workspace.number` (prompts) | Number the highlighted workspace |

Every key of list mode that this table does not bind also works here: it runs as in list mode. A key of list mode comes here only when each command of the key runs in list_workspace mode.

`x` acts on the selected workspaces, or on the highlighted workspace when none is selected. `r` and `n` ask for a new name or number and act on the highlighted workspace only: selected rows do not apply. `n` also clears the selection, because a number can swap the numeric names of two workspaces. A workspace that another window shows stays out of the selection.

### list_bookmark

| Key | Command | Label |
| --- | --- | --- |
| `x` | `bookmark.remove` (prompts) | Remove the bookmarks |
| `r` | `bookmark.rename` (prompts) | Rename the highlighted bookmark |
| `e` | `bookmark.edit_url` (prompts) | Change the address of the highlighted bookmark |
| `M` | `bookmark.move` (prompts) | Move the bookmarks to a folder |

Every key of list mode that this table does not bind also works here: it runs as in list mode. A key of list mode comes here only when each command of the key runs in list_bookmark mode.

`x` and `M` act on the selected bookmarks, or on the highlighted bookmark when none is selected. `M` asks for a folder. `r` and `e` ask for a new title or address and act on the highlighted bookmark only: selected rows do not apply, and `e` starts with the current address. Each key acts on every copy of the row's address, as a picked bookmark does, except that `x` on a `bookmark` or `bookmark.remove` line with `--folder=` removes only the copies inside that folder. On `bookmark.move` the folder is the destination, so `x` there removes every copy. With nothing typed, the list shows the 20 newest bookmarks, so type a word before selecting all.

### list_history

| Key | Command | Label |
| --- | --- | --- |
| `x` | `history.delete` (prompts) | Delete the pages from history |

Every key of list mode that this table does not bind also works here: it runs as in list mode. A key of list mode comes here only when each command of the key runs in list_history mode.

`x` deletes every visit of the selected addresses, or of the highlighted one when none is selected. A bookmark, quickmark or mark at the address stays. The `open` list and the finder mix history rows with other rows: `x` acts on the selected history rows only, and the note counts the selected rows of another kind it skipped. A deleted page also leaves a list open in another window.

### list_group

| Key | Command | Label |
| --- | --- | --- |
| `x` | `tabgroup.close` (prompts) | Close the groups and their tabs |
| `r` | `tabgroup.name` (prompts) | Rename the highlighted group |

Every key of list mode that this table does not bind also works here: it runs as in list mode. A key of list mode comes here only when each command of the key runs in list_group mode.

`x` closes the selected groups and every shown tab in them, or the highlighted group when none is selected. `r` asks for a new title and renames the highlighted group only: selected rows do not apply. The list shows the groups of this window that hold a tab this workspace shows. It starts on `tabgroup.close`, and on `tabgroup.name` after `--group=`. The `ga` picker, `tga` and `tabgroup.close_others` stay plain lists.

### list_window

| Key | Command | Label |
| --- | --- | --- |
| `x` | `window.close` (prompts) | Close the windows |

Every key of list mode that this table does not bind also works here: it runs as in list mode. A key of list mode comes here only when each command of the key runs in list_window mode.

`x` closes the selected windows with their tabs, or the highlighted window when none is selected by the window's id, so a number that shifts after a close never changes which window a mark names. The list shows the windows of this privacy except the current one, and starts on `window.close`. `Wa` and `tab.attach` stay plain lists.

### caret

| Key | Command | Label |
| --- | --- | --- |
| `0` | `caret.move --line-start` | Move caret |
| `<A-?>` | `help.whichkey` | Show the keys |
| `v` | `mode visual` | Set mode |
| `V` | `mode visual_line` | Start line visual mode |
| `<Escape>` | `mode.escape` | Escape |
| `<C-[>` | `mode.escape` | Escape |
| `/` | `find` | Find forward |
| `?` | `find --backward` | Find backward |
| `*` | `find --word` | Find word forward |
| `#` | `find --backward --word` | Find word backward |
| `n` | `find.next` | Next match |
| `N` | `find.prev` | Previous match |
| `h` | `caret.move --char --back` | Move caret |
| `l` | `caret.move --char` | Move caret |
| `j` | `caret.move --line` | Move caret |
| `k` | `caret.move --line --back` | Move caret |
| `<ArrowLeft>` | `caret.move --char --back` | Move caret |
| `<ArrowRight>` | `caret.move --char` | Move caret |
| `<ArrowDown>` | `caret.move --line` | Move caret |
| `<ArrowUp>` | `caret.move --line --back` | Move caret |
| `w` | `caret.move --word` | Move caret |
| `b` | `caret.move --word --back` | Move caret |
| `e` | `caret.move --word-end` | Move caret |
| `W` | `caret.move --word --big` | Move caret by WORD |
| `B` | `caret.move --word --back --big` | Move caret by WORD backward |
| `E` | `caret.move --word-end --big` | Move caret to WORD end |
| `ge` | `caret.move --word-end --back` | Move caret to previous word end |
| `gE` | `caret.move --word-end --back --big` | Move caret to previous WORD end |
| `^` | `caret.move --line-first` | Move caret |
| `$` | `caret.move --line-end` | Move caret |
| `gg` | `caret.move --start` | Move caret |
| `G` | `caret.move --end` | Move caret |
| `f` | `caret.find` | Move to a character |
| `t` | `caret.find --till` | Move before a character |
| `F` | `caret.find --back` | Move back to a character |
| `T` | `caret.find --back --till` | Move back after a character |
| `;` | `caret.move --find-repeat` | Repeat the character find |
| `,` | `caret.move --find-repeat --back` | Repeat the character find backward |

### visual

| Key | Command | Label |
| --- | --- | --- |
| `0` | `caret.move --line-start` | Move caret |
| `h` | `caret.move --char --back` | Move caret |
| `l` | `caret.move --char` | Move caret |
| `j` | `caret.move --line` | Move caret |
| `k` | `caret.move --line --back` | Move caret |
| `<ArrowLeft>` | `caret.move --char --back` | Move caret |
| `<ArrowRight>` | `caret.move --char` | Move caret |
| `<ArrowDown>` | `caret.move --line` | Move caret |
| `<ArrowUp>` | `caret.move --line --back` | Move caret |
| `w` | `caret.move --word` | Move caret |
| `b` | `caret.move --word --back` | Move caret |
| `e` | `caret.move --word-end` | Move caret |
| `W` | `caret.move --word --big` | Move caret by WORD |
| `B` | `caret.move --word --back --big` | Move caret by WORD backward |
| `E` | `caret.move --word-end --big` | Move caret to WORD end |
| `ge` | `caret.move --word-end --back` | Move caret to previous word end |
| `gE` | `caret.move --word-end --back --big` | Move caret to previous WORD end |
| `^` | `caret.move --line-first` | Move caret |
| `$` | `caret.move --line-end` | Move caret |
| `gg` | `caret.move --start` | Move caret |
| `G` | `caret.move --end` | Move caret |
| `f` | `caret.find` | Move to a character |
| `t` | `caret.find --till` | Move before a character |
| `F` | `caret.find --back` | Move back to a character |
| `T` | `caret.find --back --till` | Move back after a character |
| `;` | `caret.move --find-repeat` | Repeat the character find |
| `,` | `caret.move --find-repeat --back` | Repeat the character find backward |
| `<A-?>` | `help.whichkey` | Show the keys |
| `/` | `find` | Find forward |
| `?` | `find --backward` | Find backward |
| `*` | `find --word` | Find word forward |
| `#` | `find --backward --word` | Find word backward |
| `n` | `find.next` | Next match |
| `N` | `find.prev` | Previous match |
| `y` | `visual.act yank` | Act on selection |
| `o` | `visual.act swap` | Act on selection |
| `s` | `visual.act search` | Act on selection |
| `m` | `visual.act menu` | Open the context menu |
| `ga` | `visual.act ask` | Ask the chatbot |
| `aw` | `visual.object --word` | Select a text object |
| `iw` | `visual.object --word --inner` | Select a text object |
| `as` | `visual.object --sentence` | Select a text object |
| `is` | `visual.object --sentence --inner` | Select a text object |
| `p` | `visual.open` | Open the selection |
| `P` | `visual.open --tab` | Open the selection |
| `<Escape>` | `mode.escape` | Escape |
| `<C-[>` | `mode.escape` | Escape |
| `V` | `mode visual_line` | Switch to line visual mode |

### visual_line

| Key | Command | Label |
| --- | --- | --- |
| `0` | `caret.move --line-start` | Move caret |
| `h` | `caret.move --char --back` | Move caret |
| `l` | `caret.move --char` | Move caret |
| `j` | `caret.move --line` | Move caret |
| `k` | `caret.move --line --back` | Move caret |
| `<ArrowLeft>` | `caret.move --char --back` | Move caret |
| `<ArrowRight>` | `caret.move --char` | Move caret |
| `<ArrowDown>` | `caret.move --line` | Move caret |
| `<ArrowUp>` | `caret.move --line --back` | Move caret |
| `w` | `caret.move --word` | Move caret |
| `b` | `caret.move --word --back` | Move caret |
| `e` | `caret.move --word-end` | Move caret |
| `W` | `caret.move --word --big` | Move caret by WORD |
| `B` | `caret.move --word --back --big` | Move caret by WORD backward |
| `E` | `caret.move --word-end --big` | Move caret to WORD end |
| `ge` | `caret.move --word-end --back` | Move caret to previous word end |
| `gE` | `caret.move --word-end --back --big` | Move caret to previous WORD end |
| `^` | `caret.move --line-first` | Move caret |
| `$` | `caret.move --line-end` | Move caret |
| `gg` | `caret.move --start` | Move caret |
| `G` | `caret.move --end` | Move caret |
| `f` | `caret.find` | Move to a character |
| `t` | `caret.find --till` | Move before a character |
| `F` | `caret.find --back` | Move back to a character |
| `T` | `caret.find --back --till` | Move back after a character |
| `;` | `caret.move --find-repeat` | Repeat the character find |
| `,` | `caret.move --find-repeat --back` | Repeat the character find backward |
| `<A-?>` | `help.whichkey` | Show the keys |
| `/` | `find` | Find forward |
| `?` | `find --backward` | Find backward |
| `*` | `find --word` | Find word forward |
| `#` | `find --backward --word` | Find word backward |
| `n` | `find.next` | Next match |
| `N` | `find.prev` | Previous match |
| `y` | `visual.act yank` | Act on selection |
| `o` | `visual.act swap` | Act on selection |
| `s` | `visual.act search` | Act on selection |
| `m` | `visual.act menu` | Open the context menu |
| `ga` | `visual.act ask` | Ask the chatbot |
| `aw` | `visual.object --word` | Select a text object |
| `iw` | `visual.object --word --inner` | Select a text object |
| `as` | `visual.object --sentence` | Select a text object |
| `is` | `visual.object --sentence --inner` | Select a text object |
| `p` | `visual.open` | Open the selection |
| `P` | `visual.open --tab` | Open the selection |
| `<Escape>` | `mode.escape` | Escape |
| `<C-[>` | `mode.escape` | Escape |
| `v` | `mode visual` | Switch to character visual mode |
| `V` | `mode caret` | Return to caret mode |

### insert

| Key | Command | Label |
| --- | --- | --- |
| `<A-?>` | `help.whichkey` | Show the keys |
| `<Escape>` | `mode.escape` | Escape |
| `<C-r>` | `register.paste` | Paste register |
| `<C-o>` | `text.edit_external` | Edit the field in the external editor |
| `<A-Escape>` | `page.send_key --key=Escape --key_code=27` | Send Escape to the page |
| `<A-n>` | `vim.enter` | Start Vim editing |

### vim

| Key | Command | Label |
| --- | --- | --- |
| `0` | `vim.move --line-start` | Move the cursor |
| `h` | `vim.move --char --back` | Move the cursor |
| `l` | `vim.move --char` | Move the cursor |
| `j` | `vim.move --line` | Move the cursor |
| `k` | `vim.move --line --back` | Move the cursor |
| `<ArrowLeft>` | `vim.move --char --back` | Move the cursor |
| `<ArrowRight>` | `vim.move --char` | Move the cursor |
| `<ArrowDown>` | `vim.move --line` | Move the cursor |
| `<ArrowUp>` | `vim.move --line --back` | Move the cursor |
| `w` | `vim.move --word` | Move the cursor |
| `b` | `vim.move --word --back` | Move the cursor |
| `e` | `vim.move --word-end` | Move the cursor |
| `W` | `vim.move --word --big` | Move by WORD |
| `B` | `vim.move --word --back --big` | Move by WORD backward |
| `E` | `vim.move --word-end --big` | Move to WORD end |
| `ge` | `vim.move --word-end --back` | Move to previous word end |
| `gE` | `vim.move --word-end --back --big` | Move to previous WORD end |
| `gj` | `vim.move --row` | Move down a wrapped row |
| `gk` | `vim.move --row --back` | Move up a wrapped row |
| `g0` | `vim.move --row-start` | Move to the row start |
| `g^` | `vim.move --row-first` | Move to the first non-blank of the row |
| `g$` | `vim.move --row-end` | Move to the row end |
| `^` | `vim.move --line-first` | Move the cursor |
| `$` | `vim.move --line-end` | Move the cursor |
| `gg` | `vim.move --start` | Move the cursor |
| `G` | `vim.move --end` | Move the cursor |
| `f` | `vim.find` | Move to a character |
| `t` | `vim.find --till` | Move before a character |
| `F` | `vim.find --back` | Move back to a character |
| `T` | `vim.find --back --till` | Move back after a character |
| `;` | `vim.move --find-repeat` | Repeat the character find |
| `,` | `vim.move --find-repeat --back` | Repeat the character find backward |
| `%` | `vim.move --pair` | Jump to the matching bracket |
| `}` | `vim.move --paragraph` | Move to the next empty line |
| `{` | `vim.move --paragraph --back` | Move to the previous empty line |
| `*` | `vim.search` | Search for the word |
| `#` | `vim.search --back` | Search back for the word |
| `n` | `vim.search --last` | Repeat the search |
| `N` | `vim.search --back --last` | Repeat the search backward |
| `i` | `vim.enter_insert` | Back to insert mode |
| `a` | `vim.enter_insert --after` | Back to insert mode |
| `I` | `vim.enter_insert --line-start` | Back to insert mode |
| `A` | `vim.enter_insert --line-end` | Back to insert mode |
| `o` | `vim.enter_insert --below` | Back to insert mode |
| `O` | `vim.enter_insert --above` | Back to insert mode |
| `d` | `vim.operator --delete` | Delete |
| `c` | `vim.operator --change` | Change |
| `y` | `vim.operator --yank` | Yank |
| `x` | `vim.edit --delete-char` | Edit the text |
| `X` | `vim.edit --delete-char-back` | Edit the text |
| `D` | `vim.edit --delete-to-end` | Edit the text |
| `C` | `vim.edit --change-to-end` | Edit the text |
| `s` | `vim.edit --change-char` | Edit the text |
| `S` | `vim.edit --change-line` | Edit the text |
| `Y` | `vim.edit --yank-line` | Edit the text |
| `J` | `vim.edit --join` | Edit the text |
| `~` | `vim.edit --toggle-case` | Edit the text |
| `r` | `vim.replace` | Replace characters |
| `R` | `vim.replace_mode` | Replace mode |
| `p` | `vim.put` | Put the register |
| `P` | `vim.put --before` | Put the register |
| `v` | `vim.visual` | Select text |
| `V` | `vim.visual --line` | Select text |
| `<C-v>` | `vim.visual --block` | Select text |
| `.` | `vim.repeat` | Repeat the last change |
| `u` | `vim.undo` | Undo |
| `<C-r>` | `vim.redo` | Redo |
| `q` | `macro.record` | Record macro |
| `@` | `macro.play` | Play macro |
| `<Escape>` | `mode.escape` | Escape |
| `<C-[>` | `mode.escape` | Escape |
| `<C-o>` | `text.edit_external` | Edit the field in the external editor |
| `<A-Escape>` | `page.send_key --key=Escape --key_code=27` | Send Escape to the page |
| `<A-?>` | `help.whichkey` | Show the keys |

With Vim editing you edit a text box with Vim keys while the box keeps the focus. Press `<A-n>` in insert mode to start it, or Escape when the setting `vim_on_escape` is on. It starts in normal mode, where no key types. `i`, `a`, `o` and the change keys start insert mode inside the box, and Escape from that insert returns to normal mode, with the setting on or off. The badge reads VIM [N] in normal mode and VIM [I] in that insert. A digit is a count and `"` starts a register name, so neither has a row of its own. Any other key that no row binds does nothing, apart from Tab, Shift+Tab, the function keys, Page Up, Page Down, Home, End and every chord with Ctrl, Alt or Meta. Escape after `d`, `c` or `y` cancels the operator and keeps the cursor in the box, and Escape with nothing pending leaves the box. In the command line, Vim editing starts with the same keys, and `j` and `k` there move through the list or the history as Down and Up do.

### ignore

| Key | Command | Label |
| --- | --- | --- |
| `<S-Escape>` | `mode normal` | Set mode |

### browser

| Key | Command | Label |
| --- | --- | --- |
| `<A-j>` | `tab.next` | Next tab |
| `<A-k>` | `tab.prev` | Previous tab |
| `<A-,>` | `browser.focus_page` | Focus page |
| `<A-o>` | `mode.normal_once` | One normal command |

### window

| Key | Command | Label |
| --- | --- | --- |
| `<A-h>` | `pane.focus_side left` | Focus left |
| `<A-j>` | `pane.focus_side down` | Focus down |
| `<A-k>` | `pane.focus_side up` | Focus up |
| `<A-l>` | `pane.focus_side right` | Focus right |

These keys need the browser module. It takes them in the whole Firefox window, text fields, the address bar, the sidebar and DevTools included, docked or in its own window, ahead of every other key on the same chord. Without a module that takes them, the same chord in the browser table runs. A page in ignore mode keeps them. Pass-next and a site's off and only rules do not stop them on web pages. A key you bind on one of these chords in another table, a site row that passes the chord and an unbind in `[browser]` take the default row away everywhere. On `<A-j>` and `<A-k>` the default chord of the browser table still beats a normal, insert or site row key and a pass on a page. A row of your own in `[window]` wins over every other table, and an empty text unbinds one.

<!-- END generated -->
