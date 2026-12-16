import { shadow_root_of } from "../shadow.ts";

// Firefox gives content scripts closed shadow roots, so a custom player's video is found too.
export function media_in(root: ParentNode, found: Element[] = []): Element[] {
  for (const element of Array.from(root.querySelectorAll("*"))) {
    if (element.localName === "video" || element.localName === "audio") found.push(element);
    const shadow = shadow_root_of(element);
    if (shadow) media_in(shadow, found);
  }
  return found;
}
