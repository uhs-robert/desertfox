const root = document.documentElement;
document.getElementById("copy").addEventListener("click", () => (root.dataset.copied = "yes"));
// A copy of DesertFox's command line page that no line opened. A case names its address.
new MutationObserver(() => {
  const frame = Object.assign(document.createElement("iframe"), { id: "copied-line", src: root.dataset.frame });
  document.body.append(frame);
}).observe(root, { attributeFilter: ["data-frame"] });
