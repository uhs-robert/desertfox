# Site compatibility

DesertFox worked by keyboard alone on every site scored in this test except Excalidraw, a drawing app where all four tools failed. The test compared it with Vimium, Vimium C and Tridactyl, each with its default settings, in November 2026.

On ten of the rows below, such as YouTube, GitHub and Wikipedia, all four tools did equally well. The differences are in web apps that handle keys themselves: Google Docs and Sheets, Google Maps, Gmail and AI chats. No other tool got a better mark than DesertFox on any row, but each of them matched it on several.

The results are a snapshot. They come mostly from DesertFox 0.1.24 and have not been rerun on the current release. [How it was tested](#how-it-was-tested) has the details.

## Results

✅ the main tasks work by keyboard alone · ⚠️ they work, but a step needs a click first or only some keys move · ❌ a main task has no lasting way to do it by keyboard · n/a not scored

| Site | DesertFox | Vimium | Vimium C | Tridactyl | What you would notice |
| --- | --- | --- | --- | --- | --- |
| YouTube (watch page) | ✅ | ✅ | ✅ | ✅ | DesertFox also has keys for play and volume. The others have none by default. |
| Google Sheets (public sheet, view) | ✅ | ⚠️ | ⚠️ | ⚠️ | In DesertFox, `h` `j` `k` `l` move between cells. In the others, `j` and `k` do not, and the arrow keys work while the sheet has focus. |
| Google Sheets (sheet open for editing) | ✅ | ❌ | ❌ | ⚠️ | In Vimium and Vimium C, no key gets you back to the sheet after `Escape`. In Tridactyl, `gi` does, but you need it again after every `Enter` or `Escape`, and you cannot select several cells. |
| Google Docs (public doc, view) | ✅ | ⚠️ | ❌ | ⚠️ | In DesertFox, press `Escape` once, then scrolling and hints work. In Vimium and Tridactyl, `j` does not scroll, but the arrow keys move through the document. In Vimium C, the document keeps every key, even the ones that switch tabs ([a way out](#vimium-c-in-google-docs)). |
| Google Docs (doc open for editing) | ✅ | ❌ | ❌ | ❌ | In Vimium, no key returns to the document after `Escape`. In Vimium C, no key leaves the text ([a way out](#vimium-c-in-google-docs)). In Tridactyl, you can leave the text and return to it, but no key scrolls. DesertFox's Vim text editing does not support Google Docs. |
| Wikipedia | ✅ | ✅ | ✅ | ✅ | |
| GitHub | ✅ | ✅ | ✅ | ✅ | |
| Hacker News | ✅ | ✅ | ✅ | ✅ | |
| Reddit (logged out) | ✅ | ✅ | ⚠️ | ⚠️ | The difference is Google's sign-in popup. DesertFox can close it and put hints on its buttons. In Vimium C, no key reaches it, so closing it takes the mouse. In Tridactyl, its keys stop while the popup has focus. `Escape` closes the popup, but signing in takes the mouse. |
| X (logged out) | ✅ | ✅ | ✅ | ✅ | DesertFox's hints reach the sign-in popup, and one hint closes it. |
| Google Maps | ✅ | ❌ | ⚠️ | ⚠️ | In DesertFox, `h` `j` `k` `l` move the map. Vimium's keys do nothing here. In Vimium C, hints work and the arrow keys move the map, but only until you press `Escape`. In Tridactyl, `j` does not move the map, and a hint clicked the wrong thing. |
| Excalidraw | ❌ | ❌ | ❌ | ❌ | The canvas moves only with the mouse. Hints in DesertFox and Vimium C can still pick tools and items. Vimium's keys do nothing here. |
| StackBlitz | ✅ | ❌ | ⚠️ | ⚠️ | In DesertFox, you can focus the code editor and move in it. Vimium's keys do nothing here. Vimium C scrolls the editor but cannot focus it. Tridactyl focuses it only with extra hint options, and a hint clicked the wrong thing. |
| Local page with a frame from another site | ✅ | ⚠️ | ✅ | ❌ | See [Frames from other sites](#frames-from-other-sites). |
| Google Search | ✅ | ✅ | ✅ | ✅ | |
| Amazon | ✅ | ✅ | ✅ | ✅ | Tridactyl passed by hand. In the automated runs, its hint opened a different link than the one it labeled. |
| Stack Overflow | ✅ | ✅ | ✅ | ✅ | |
| MDN | ✅ | ✅ | ✅ | ✅ | |
| Firefox PDF viewer | n/a | n/a | n/a | n/a | Firefox keeps extensions out of its PDF viewer, so no tool has hints there on its own. The viewer's own `j` scrolls. On Linux, DesertFox's optional [browser module](browser-module.md), which came after this test, adds hints and the rest of its keys. |
| YouTube video embedded in another site | ✅ | ✅ | ✅ | ✅ | The test found no Tridactyl hints on this page, so its mark does not cover hints. |
| Google Drive (login) | ✅ | ❌ | ✅ | ✅ | Vimium cannot select files to act on. |
| Gmail (login) | ✅ | ❌ | ❌ | ✅ | No Vimium or Vimium C key works. Vimium turns itself off in Gmail by default, and you can [change that in its settings](https://github.com/philc/vimium/wiki/Disabling-Vimium). |
| Discord (login) | ✅ | ⚠️ | ✅ | ✅ | Vimium's hints miss the channel list, so you click to change channel. |
| ChatGPT (login) | ✅ | ❌ | ❌ | ✅ | In DesertFox, `;fs` labels only the two areas that scroll. Vimium cannot scroll the chat or reach the side panel. Vimium C scrolls the chat but cannot reach the side panel. Tridactyl reaches both, but you pick from about 900 labels and a pick can miss. |
| Claude web (login) | ✅ | ❌ | ❌ | ✅ | The same as ChatGPT, with hundreds of labels in Tridactyl. |

### Vimium C in Google Docs

Vimium C's [release notes](https://github.com/gdh1995/vimium-c/blob/master/RELEASE-NOTES.md) (1.75.8) say to press `Escape` "for a while" to move focus out of the document. The marks do not count this, because you would not find it without reading the docs.

## Ready-made keys for some sites

DesertFox ships keys for sites that need them. Of the sites above, these have them today: Google Sheets, Google Maps, Google Search, Google Drive, YouTube, Reddit, Hacker News, and the search results or question lists of Wikipedia, Amazon and Stack Overflow. The Sheets and Maps keys were part of this test, and so were the play and volume keys on YouTube. The rest came later. [Site rows](site_rows.md) lists every site and key.

Vimium, Vimium C and Tridactyl ship no keys for specific sites. Vimium does have hint rules for Google Drive and the Google Docs file list.

You can add keys for any site with a rule in your settings file. This one makes `j` press the down arrow on a site that only listens to arrow keys:

```toml
[[site_rules]]
site = "*://*.example.com/*"
bind = { j = "page.send_key --key=ArrowDown --key_code=40" }
```

[Write your own rule](site_rows.md#write-your-own-rule) shows what else a rule can do. If yours would help other people, a pull request can add it for everyone.

## Frames from other sites

Some pages hold a piece of another site, such as a sign-in popup or an embed. When that frame takes the focus by itself, DesertFox hands the focus back to the page, so `j` scrolls at once. `f` then labels both the page and the frame. If you click or hint into the frame, your keys act there and the badge reads FRAME. Press `gF` to return to the page. A frame that puts the cursor in a text field keeps your keys.

On a local test page with such a frame, the other tools did this:

- **Vimium:** `j` does nothing until you press `gF`. Everything else works.
- **Vimium C:** everything works. The [README](../README.md#-how-it-compares) still marks it partial, because on Reddit no key reaches Google's sign-in popup.
- **Tridactyl:** `j` does nothing, hints do not reach the frame, and no default key leaves it. Tridactyl runs only in the top page.

## How it was tested

- **When:** 14 November 2026 in Firefox 160.0. ChatGPT and Claude were checked on 15 November.
- **Versions:** DesertFox 0.1.24, Vimium 2.4.2, Vimium C 2.12.3 and Tridactyl 1.25.1, all with default keys and settings. Some DesertFox results, such as those for Reddit, X, Amazon and the frame page, come from development builds made after 0.1.24. The hand check of the public sheet used 0.1.20 and 0.1.21.
- **Automated runs:** a script ran each tool three times on most public sites, in a fresh Firefox profile. The mark is the result that most runs gave.
- **Hand checks:** the script cannot log in, so the sites marked "login" and the two documents open for editing were checked by hand. So were Google Maps, StackBlitz, Reddit, Amazon and the public Sheets and Docs pages. Excalidraw was checked by hand in every tool but Tridactyl. On Sheets and Amazon, where the two disagreed, the mark is from the hand check.
- **What counts:** you can move around the site, open links and controls with hints, and leave a text field. The tool's keys and the site's own keys both count, if you could find them without reading the tool's docs. Extras such as play and volume do not count.

Sites change, so a result can be out of date.
