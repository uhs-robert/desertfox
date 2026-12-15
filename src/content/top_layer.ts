import { LAYER_ATTRIBUTE, RESTACKED_EVENT } from "../shared/layers.ts";
import { ensure_backdrop_reset } from "./backdrop_reset.ts";

// Shows a surface host in the top layer, above any modal dialog or popover. Top-layer order follows show order and ignores
// z-index, so the host and every open host of a higher layer are shown again, lowest first: the order of LAYERS
// holds whichever surface shows last. Hosts of other bundles are found by their layer attribute. A host already on the page
// is not appended again: moving an iframe host reloads its frame. Hiding takes the focus out of a host, so each host shown
// again, except the given one, hears `RESTACKED_EVENT` and can take its focus back.
export function show_on_top(host: HTMLElement): void {
  ensure_backdrop_reset();
  if (host.parentElement !== document.documentElement) document.documentElement.append(host);
  const layer_of = (element: Element) => Number(element.getAttribute(LAYER_ATTRIBUTE));
  const restack = Array.from(document.documentElement.querySelectorAll<HTMLElement>(`:scope > [${LAYER_ATTRIBUTE}]`))
    .filter((other) => other === host || (layer_of(other) > layer_of(host) && other.matches(":popover-open")))
    .sort((low, high) => layer_of(low) - layer_of(high));
  for (const surface_host of restack) {
    if (surface_host.matches(":popover-open")) surface_host.hidePopover();
    surface_host.showPopover();
  }
  for (const surface_host of restack) if (surface_host !== host) surface_host.dispatchEvent(new Event(RESTACKED_EVENT));
}
