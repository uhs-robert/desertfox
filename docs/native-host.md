# The native host

The native host is a small Linux program that connects DesertFox to the rest of your computer. With it you can edit text in your own editor, keep your config in files, open Firefox's own pages with a key and control DesertFox from a terminal. It is optional.

To install or remove it, see [the README](../README.md#native-host-optionallinux-only). It needs Python 3.9 or newer.

## Use your own editor

1. Create `~/.config/desertfox/editor.toml` with the command that starts your editor. `{file}` stands for the text.

   ```toml
   # Neovim in kitty
   argv = ["kitty", "nvim", "{file}"]

   # Neovim in foot
   # argv = ["foot", "nvim", "{file}"]
   ```

2. In Firefox, press `<C-o>` while you type in a text box.
3. Edit the text, save it and quit the editor. The text then goes back into the box.

**The text does not come back:** the terminal must stay open until you quit the editor. Do not use kitty's `--single-instance`.

## Keep your config in files

DesertFox reads these files from `~/.config/desertfox/`. All of them are optional.

| File | What it holds |
| --- | --- |
| `settings.toml` | settings |
| `keymap.toml` | keys |
| `search_engines.toml` | search engines |
| `command_aliases.toml` | your own names for commands |
| `quickmarks.toml` | quickmarks |
| `style.css` | your own CSS |
| `themes/<name>.toml` | your own themes |
| `editor.toml` | your editor |

**You edited a file:** press `,r` or run `:config.reload`.

**You already have settings in Firefox:** open Settings, press `Export settings` and unpack the zip into the folder.

**The folder and Firefox differ:** the settings page asks which one to use. Nothing changes until you choose.

**You change a setting in Firefox:** DesertFox writes it to `settings.toml` for you.

## Open Firefox's own pages

Press `,f` and wait to see the keys. `,fs` opens the settings, `,fa` the add-ons and `,fd` the downloads.

## Control DesertFox from a terminal

See [the desertfox shell command](../README.md#-the-desertfox-shell-command).

## Update it

Run `:native.update`. To update it automatically, run `:set host_auto_update true`.

## Is it safe?

- **It has a fixed list of actions.** It reads and writes your DesertFox config, opens your editor, opens Firefox pages from a fixed list, lists your fonts for the font setting, and updates itself. The shell command is off until you turn it on.
- **A web page cannot make it run a command.** Only `editor.toml` decides which editor starts.
- **Updates are checked.** It installs a file only when it matches the hash in the signed add-on.
- **Private windows:** it refuses to edit their text if it would have to store that text on disk. Your editor can still write its own swap or backup files, so turn those off if that matters to you.

[The privacy policy](privacy.md#the-optional-native-host-linux) lists every file it writes.
