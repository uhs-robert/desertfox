import { effective_settings, resolve_new_tab_page } from "../shared/config.ts";
import { load_effective_config } from "../shared/config/config_load.ts";
import { render_new_tab } from "./render.ts";
import { follow_theme, follow_ui_style_pages, follow_user_css } from "../shared/theme/apply.ts";
import { follow_settings } from "../shared/storage_watch.ts";
import { listen_for_bundle_requests } from "../shared/page_bundle_tag.ts";
import { mark_lock_on_once, remark_after_redraw, remark_lock_on } from "../shared/page/lock_on.ts";

// What the look sheets animate in the intro: the Reticle brackets sit on the cards and boxes, and the other looks also move the clock, date, headings and hint. Document order is the order they play in.
const LOCK_ON_BOXES = ".desertfox-card, .digital-clock, .weather-detail, .desertfox-newtab .clock, .desertfox-newtab .date, .desertfox-newtab .lists h4, .desertfox-newtab .command-hint";

// Draws the page from the settings in force. Only the first draw may redirect: a tab that already shows the built-in page stays on it when `new_tab_page` changes.
async function draw(first: boolean): Promise<void> {
  const started_at = Date.now();
  const { config } = await load_effective_config();
  const target = resolve_new_tab_page(config.settings.new_tab_page, location.search);
  if (first && target.kind === "redirect") {
    try {
      location.replace(target.url);
      return;
    } catch {
      // A URL that passed the checks and still fails to load leaves the built-in page, not a blank tab.
    }
  }
  await render_new_tab(document.body, effective_settings(config.settings));
  if (first) mark_lock_on_once(document.body, LOCK_ON_BOXES);
  else remark_after_redraw(document.body, LOCK_ON_BOXES, started_at);
}

listen_for_bundle_requests();
follow_ui_style_pages(follow_theme(":root"), () => remark_lock_on(document.body, LOCK_ON_BOXES));
follow_user_css();
follow_settings(draw);
