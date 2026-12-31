# The browser module

With the browser module, your keys keep working where Firefox normally shuts extensions out: on its settings pages, in PDFs, in Reader View, on addons.mozilla.org, and in its menus and sidebar. It is an optional script for Linux that you install into Firefox itself with `sudo`.

To install or remove it, see [the README](../README.md#browser-module-optionallinux-only). The README also lists the main things you get.

## What else you get

- **Read and edit in PDFs and Reader View:** hints with `f`, select text with `v`, and edit text fields with `<A-n>`. In a PDF, DesertFox's keys replace the viewer's own. Press `<S-Escape>` to give them back.
- **Zoom a PDF:** `zi` and `zo` zoom in and out, and `z=` fits the page again.
- **Use other add-ons by keyboard:** hints and scrolling work on their pages, sidebars and toolbar popups, a password manager's included. Sidebars and popups take fewer keys.
- **Open sidebar panels:** `Eb` opens bookmarks, `Eh` history, and `EE` picks another add-on's panel by name.
- **Ask your chatbot:** select text in visual mode and press `ga`. It uses the chatbot you chose in Firefox.

The [keymap](keymap.md) lists every key.

## Before you install

The module runs with **full browser rights**, the same as Firefox itself.

- **It goes into the Firefox folder, which every user of the computer shares.** It stays off in a profile until you turn it on there.
- **If Firefox has no script loader, the install adds one.** The loader runs every `.js` file in the `chrome.d` folder inside the Firefox folder.
- **It sees the keys you press in Firefox.** They stay on your computer. The exception to watch is `ga`, which sends the text you selected and the tab's title, in some languages also the site and path, to your chatbot's provider.
- **It hides Firefox's notice about hidden tabs for DesertFox,** so the workspace keys open no popup. Firefox keeps that choice after you turn the module off.
- **It can read other add-ons' pages,** your password manager's too. To stop that, run `:set browser_module_addons false`.

You need a Firefox folder that only root can change, such as `/usr/lib/firefox`. Snap installs do not work. [The privacy policy](privacy.md#the-optional-browser-module) says what the module reads and stores.

<details>
<summary><b>⚙️ Another Firefox folder, or the install script stops</b></summary>

The script changes nothing when a check fails, and says why. You add an option to the command from `:browser_module.install` before you run it.

- **Firefox is in another folder:** put `DESERTFOX_FIREFOX_DIR=/path/to/firefox` before `bash install.sh`. Do this every time: install, update and uninstall.
- **`chrome.d` holds scripts that nothing runs yet:** read them. If you trust them all, add `--run-existing` after `bash install.sh`. If not, move them out.
- **You have your own loader:** add `--no-loader` after `bash install.sh` to copy only the module files. Your loader must run the files in `chrome.d`.

</details>

## Update it

Run `:browser_module.update`, run the command it shows, then restart Firefox at once. DesertFox tells you when the module is too old.

## Change how it looks and works

Change these on the settings page or with `:set`.

- **You want no status bar:** `:set browser_bar false`.
- **You want a colored, sectioned status bar:** `:set browser_bar_look strip`.
- **You want tab numbers that count the steps for `J` and `K`:** `:set browser_relative_tab_numbers true`.
- **You want no colored edge on the focused sidebar or DevTools:** `:set browser_focus_edge false`.

## What it cannot do

- **No keys** in the Browser Toolbox or on another add-on's options inside `about:addons`.
- **No hints on a few `about:` pages or on the pages of Firefox's privileged add-ons.** On those `about:` pages DesertFox says "Hints do not run on this page"; on the add-on pages nothing happens.
- **Some buttons need your own `Enter`.** A hint on many buttons that grant access or delete something only marks it. Others act at once, such as the one that deletes a download Firefox blocked.

## When it does not work

**Your keys do nothing on the settings page:** check that `desertfox.browser_module.enabled` is `true` in `about:config`, run `:set browser_module true`, and restart Firefox. In a private window, DesertFox also needs permission to run in private windows.

**You are not sure the module is running:** run `:browser_module.update`. The page says whether a module is connected.

**It stopped after a Firefox update:** the update can replace the Firefox folder. Run `:browser_module.install` and its command again.

**Firefox misbehaves or does not start:** go down this list and stop when it is fixed. Troubleshoot Mode does not turn the module or its loader off.

<details>
<summary><b>🛟 Turn it off or remove it by hand</b></summary>

1. In DesertFox, run `:set browser_module false`.
2. In `about:config`, set `desertfox.browser_module.enabled` to `false` and restart. If Firefox does not start, add this line to `user.js` in your profile folder. To turn the module back on, remove that line, set `desertfox.browser_module.enabled` to `true` in `about:config`, run `:set browser_module true` and restart.

   ```js
   user_pref("desertfox.browser_module.enabled", false);
   ```

3. [Uninstall the module](../README.md#browser-module-optionallinux-only). If you cannot open DesertFox, remove its files by hand. Change the path if your Firefox folder differs.

   ```sh
   sudo sh -c 'rm -f /usr/lib/firefox/chrome.d/desertfox-*.js'
   ```

4. Only if the loader is the problem, and only if DesertFox's install added it, remove it in this order. In the other order, Firefox may not start. Change the path here too if your Firefox folder differs. Any other scripts in `chrome.d` stop running too.

   ```sh
   sudo rm /usr/lib/firefox/defaults/pref/autoconfig.js
   sudo rm /usr/lib/firefox/mozilla.cfg
   ```

</details>

## PDF keys without the module

You can open PDFs in another app instead, such as a viewer with its own Vim keys. In Firefox's settings, search for `PDF`. For Portable Document Format (PDF), choose `Use system default application`, or `Use other…` to pick an app. PDFs you open from a link then open there, without DesertFox's keys. PDF files you open from disk stay in Firefox.
