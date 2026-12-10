import { plain_notice_text } from "../shared/ui/plain_notice.ts";
import { is_surface_frame } from "./surfaces.ts";
import type { Refusal, BackgroundToContent, ToastKind } from "../shared/messages/index.ts";

export type RefusalChannels = {
  send_to_tab: (tab_id: number, message: BackgroundToContent, frame_id?: number) => Promise<unknown>;
  // Puts the message in the status bar's slot for the tab. Gives false when no bar shows it.
  show_in_bar?: (tab_id: number, text: string, kind: ToastKind) => Promise<boolean>;
  // Whether the page at the tab or frame is another add-on's, which can read a notice there.
  shows_addon_page?: (tab_id: number, frame_id?: number) => Promise<boolean>;
  notify: (refusal: Refusal) => Promise<unknown>;
};

export type RefusalPath = "toast" | "bar" | "notification" | "dropped";

// A toast needs a content script in the tab. Without one the send rejects,
// which covers about: pages, the PDF viewer and AMO, so the status bar takes over, and a notification when no bar shows.
export async function deliver_toast(
  channels: RefusalChannels,
  tab_id: number | undefined,
  refusal: Refusal,
  kind: ToastKind,
  frame_id?: number,
  copied_chars?: number,
): Promise<RefusalPath> {
  // The page's own gate comes after its first keymap read, so a notice for another add-on's page loses its text here.
  if (tab_id !== undefined && (await channels.shows_addon_page?.(tab_id, frame_id))) refusal = { ...refusal, message: plain_notice_text(refusal.message, kind, copied_chars) };
  // An error leaves `kind` out, so the message is the one a refusal always sent.
  const message: BackgroundToContent = { type: "refusal", refusal, ...(kind !== "error" && { kind }), ...(copied_chars !== undefined && { copied_chars }) };
  // The text can quote the panel or popup of another add-on, and a notification stays in the desktop's own list.
  if (is_surface_frame(frame_id)) {
    try {
      await channels.send_to_tab(tab_id ?? -1, message, frame_id);
      return "toast";
    } catch {
      return "dropped";
    }
  }
  if (tab_id !== undefined) {
    try {
      await channels.send_to_tab(tab_id, message, frame_id);
      return "toast";
    } catch {
      // Falls through to the bar.
    }
    if (await channels.show_in_bar?.(tab_id, refusal.message, kind)) return "bar";
  }
  await channels.notify(refusal);
  return "notification";
}

export const deliver_refusal = (channels: RefusalChannels, tab_id: number | undefined, refusal: Refusal, frame_id?: number): Promise<RefusalPath> =>
  deliver_toast(channels, tab_id, refusal, "error", frame_id);
