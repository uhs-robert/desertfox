// Every key the page sees, in order, as the text of one attribute that a probe reads and clears.
addEventListener("keydown", (event) => {
  document.documentElement.dataset.keys = (document.documentElement.dataset.keys ?? "") + event.key;
});
