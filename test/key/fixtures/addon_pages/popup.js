const root = document.documentElement;
document.getElementById("copy").addEventListener("click", () => (root.dataset.copied = "yes"));
// An add-on that takes Escape for itself before any later listener hears it, once a case asks.
addEventListener("keydown", (event) => event.key === "Escape" && root.dataset.stopEscape === "yes" && event.stopImmediatePropagation(), true);
