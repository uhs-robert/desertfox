// The two ways a content script takes a page's objects in and out. A plain object made here is refused when passed into a page call, so each position or range goes through `into_page`. Primitives pass as they are. The measured behavior is in `docs/firefox-behavior.md`, "Page editor objects from a content script".

declare function cloneInto<Value>(value: Value, target: object): Value;

// The page's own view of an element: its expando properties, such as the editor instance a library hangs on its root.
export const page_of = <Page>(element: Element): Page | undefined => (element as unknown as { wrappedJSObject?: Page }).wrappedJSObject;

// The page's own window: its globals, such as the `monaco` namespace a page exposes.
export const page_window = <Page>(): Page => (window as unknown as { wrappedJSObject: Page }).wrappedJSObject;

export const into_page = <Value extends object>(value: Value): Value => cloneInto(value, page_window());
