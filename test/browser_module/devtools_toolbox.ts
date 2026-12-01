// A stand-in for a docked toolbox, for the DevTools tests that read the typed keys.
import { Node } from "./chrome_dom.ts";

export type Dispatched = { type: string; key: string; code: string; keyCode: number; ctrlKey: boolean };

// An element that records the keys dispatched on it and tells its document.
export class Element extends Node {
  dispatched: Dispatched[] = [];
  doc: { focus_on(element: Element | null): void } | null = null;
  dispatchEvent(event: Dispatched) {
    this.dispatched.push(event);
    return true;
  }
  focus() {
    this.doc!.focus_on(this);
  }
}

export function toolbox_in(win: { document: unknown }) {
  const holder = { classList: { contains: (name: string) => name === "devtools-toolbox-iframe" }, ownerDocument: win.document };
  const view = Object.assign(new Node("#view"), {
    frameElement: null,
    browsingContext: { isContent: false, embedderElement: holder },
    KeyboardEvent: class {
      type: string;
      key: string;
      code: string;
      keyCode: number;
      ctrlKey: boolean;
      constructor(type: string, init: { key: string; code: string; keyCode: number; ctrlKey: boolean }) {
        this.type = type;
        this.key = init.key;
        this.code = init.code;
        this.keyCode = init.keyCode;
        this.ctrlKey = init.ctrlKey;
      }
    },
  });
  const doc = {
    documentURI: "about:devtools-toolbox",
    defaultView: view,
    activeElement: null as Element | null,
    focus_on(element: Element | null) {
      const before = doc.activeElement;
      doc.activeElement = element;
      if (before && before !== element) before.fire("blur", { target: before });
    },
  };
  const element = (local_name: string) => Object.assign(new Element(local_name), { ownerDocument: doc, doc });
  return { doc, view, element };
}
