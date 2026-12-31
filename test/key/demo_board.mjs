// The made-up project site of the launch video's opening task: a project page, and a board whose cards can be moved and edited.
// It has a light look with green as its one strong color, so nothing on it reads as a part of DesertFox.

// One grab key moves a card this far. It is one of the steps that the setting takes.
export const GRAB_STEP_PX = 96;
export const STEPS_TO_NEXT_COLUMN = 4;
// The panel of `;` covers the window from about x = 535 on, and the first column ends before it. So the columns are narrower than the four steps, and the card hangs a little to the right of its new place until it drops.
const COLUMN_PX = 318;
const COLUMN_GAP_PX = 20;
const SIDEBAR_PX = 172;
const BOARD_LEFT_PX = 20;

export const PROJECT_PATH = "/web-shop";
export const BOARD_PATH = "/web-shop/board";
export const OPEN_BOARD_LINK = "#open-board";
export const TASK_CARD = "#fix-login";
export const TASK_TITLE = "Fix the slow login page";
export const TASK_TITLE_AFTER = TASK_TITLE.replace("slow", "broken");
export const TASK_TARGET = "#doing";

// Runs in the page, so it uses nothing from this module. `;G` presses a card with no `draggable` through synthetic pointer events: one pointermove a key, sent to whatever lies under the pointer, so the document listens. No setPointerCapture: Firefox can refuse it for a pointer that is not real.
export function run_board(document) {
  let held;
  let grabbed_at;
  const columns = [...document.querySelectorAll(".column")];
  const column_at = (x) => columns.find((column) => {
    const box = column.getBoundingClientRect();
    return x >= box.left && x < box.left + box.width;
  });
  const mark_target = (target) => {
    for (const column of columns) column.classList.toggle("target", column === target);
  };
  const count_cards = () => {
    for (const column of columns) column.querySelector(".count").textContent = column.querySelectorAll(".card").length;
  };
  document.addEventListener("pointerdown", (event) => {
    if (event.target.closest("button, textarea")) return;
    held = event.target.closest(".card") ?? undefined;
    grabbed_at = { x: event.clientX, y: event.clientY };
    held?.classList.toggle("held", true);
  });
  document.addEventListener("pointermove", (event) => {
    if (!held) return;
    held.style.transform = `translate(${event.clientX - grabbed_at.x}px, ${event.clientY - grabbed_at.y}px)`;
    mark_target(column_at(event.clientX));
  });
  document.addEventListener("pointerup", (event) => {
    if (!held) return;
    const column = column_at(event.clientX);
    const card_below = [...(column?.querySelectorAll(".card") ?? [])].find((card) => {
      const box = card.getBoundingClientRect();
      return card !== held && event.clientY <= box.top + box.height / 2;
    });
    column?.querySelector(".cards").insertBefore(held, card_below ?? null);
    held.classList.toggle("held", false);
    held.style.transform = "";
    held = undefined;
    mark_target(undefined);
    count_cards();
  });
}

// Runs in the page too. The cursor starts on the word that the film changes, as after a click on it.
export function run_card_editor(document) {
  const close = (card) => {
    card.querySelector("form").remove();
    card.classList.remove("editing");
    for (const button of document.querySelectorAll(".edit")) button.disabled = false;
  };
  document.addEventListener("click", (event) => {
    const card = event.target.closest(".card");
    if (event.target.closest(".cancel")) close(card);
    if (!event.target.closest(".edit")) return;
    const title = card.querySelector("h3");
    const form = document.createElement("form");
    form.innerHTML = `<textarea rows="1" aria-label="Card title" spellcheck="false" autocomplete="off"></textarea><div class="actions"><button class="save">Save</button><button type="button" class="cancel">Cancel</button></div>`;
    const field = form.querySelector("textarea");
    field.value = title.textContent;
    card.append(form);
    card.classList.remove("saved");
    card.classList.add("editing");
    for (const button of document.querySelectorAll(".edit")) button.disabled = true;
    field.focus();
    const at = Math.max(0, field.value.indexOf("slow") + 2);
    field.setSelectionRange(at, at);
    form.addEventListener("submit", (submit) => {
      submit.preventDefault();
      title.textContent = field.value;
      close(card);
      card.classList.add("saved");
    });
  });
}

const PEOPLE = { MK: "#6b4fa0", JL: "#1c7c8c", AS: "#a83c68" };
const face = (initials) => `<span class="face" style="background:${PEOPLE[initials]}">${initials}</span>`;

const COLUMNS = [
  { id: "to-do", name: "To do", cards: [
    { id: "fix-login", title: TASK_TITLE, tag: "Bug", who: "MK" },
    { id: "gift-cards", title: "Sell gift cards", tag: "Feature", who: "JL" },
    { id: "return-policy", title: "Write the return policy", tag: "Content", who: "AS" },
  ] },
  { id: "doing", name: "Doing", cards: [
    { id: "product-photos", title: "Take new product photos", tag: "Content", who: "AS" },
    { id: "faster-search", title: "Make the search faster", tag: "Feature", who: "JL" },
  ] },
  { id: "done", name: "Done", cards: [{ id: "tax-rates", title: "Update the tax rates", tag: "Feature", who: "MK" }] },
];

const icon = (path) => `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${path}</svg>`;
const NAV = [
  { name: "Overview", path: PROJECT_PATH, icon: icon(`<path d="M3 9l7-6 7 6v8h-5v-5H8v5H3z"/>`) },
  { name: "Board", path: BOARD_PATH, icon: icon(`<path d="M3 3h4v14H3zM9 3h4v9H9zM15 3h2v6h-2z"/>`) },
  { name: "Team", path: "/web-shop/team", icon: icon(`<circle cx="10" cy="6.5" r="3.2"/><path d="M3.5 17c.6-3.8 3-5.4 6.5-5.4s5.9 1.6 6.5 5.4"/>`) },
];
const FAVICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#1f7a57"/><path d="M9 23V9l14 14V9" fill="none" stroke="#fff" stroke-width="4" stroke-linejoin="round" stroke-linecap="round"/></svg>`;

const SITE_STYLE = `
:root{color-scheme:light}*{box-sizing:border-box;margin:0}
body{display:grid;grid-template-columns:${SIDEBAR_PX}px 1fr;height:100vh;overflow:hidden;background:#f5f7f6;color:#1c2421;font:17px/1.45 system-ui,sans-serif}
a{color:inherit;text-decoration:none}button{font:inherit}
.side{padding:18px 12px;border-right:1px solid #dfe5e2;background:#fff}
.brand{display:flex;align-items:center;gap:9px;padding:0 8px 18px;font-size:19px;font-weight:700}.brand svg{width:28px;height:28px}
.side a{display:flex;align-items:center;gap:10px;margin-bottom:4px;padding:9px 10px;border-radius:8px;color:#4c5a54}.side a svg{width:20px;height:20px}
.side a.here{background:#e2f1ea;color:#12573c;font-weight:600}
.top{display:flex;align-items:center;justify-content:space-between;height:62px;padding:0 24px 0 ${BOARD_LEFT_PX}px}
.top h1{font-size:23px;line-height:1.2}.faces{display:flex}
.face{display:inline-grid;place-items:center;width:28px;height:28px;border-radius:50%;color:#fff;font-size:11.5px;font-weight:700}.faces .face{width:32px;height:32px;margin-left:-6px;border:2px solid #f5f7f6}
.tag{padding:1px 9px;border-radius:20px;background:#e9edeb;color:#4c5a54;font-size:13.5px;font-weight:600}.tag.bug{background:#fbe3ea;color:#a02650}`;

const site_page = ({ title, path, style, body }) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><link rel="icon" href="data:image/svg+xml,${encodeURIComponent(FAVICON)}"><style>${SITE_STYLE}${style}</style></head><body>
<nav class="side"><div class="brand">${FAVICON}Northlane</div>${NAV.map((each) => `<a href="${each.path}"${each.path === path ? ` class="here"` : ""}>${each.icon}${each.name}</a>`).join("")}</nav>${body}</body></html>`;

const PROJECT_STYLE = `
main{padding:34px 48px;max-width:980px}header{display:flex;align-items:center;justify-content:space-between}.share{padding:7px 20px;border:1px solid #c3cec8;border-radius:8px;background:#fff}h1{font-size:36px;line-height:1.2}.lead{margin:8px 0 26px;color:#4c5a54;font-size:19px}
.board-card{display:flex;align-items:center;gap:20px;padding:22px 24px;border:1px solid #dfe5e2;border-radius:14px;background:#fff;box-shadow:0 1px 3px #0f2a1e14}
.board-card svg{width:42px;height:42px;color:#1f7a57}.board-card h2{font-size:22px;line-height:1.3}.board-card p{color:#4c5a54}
.board-card a{margin-left:auto;padding:12px 24px;border-radius:9px;background:#1f7a57;color:#fff;font-size:18px;font-weight:600}
h4{margin:28px 0 8px;font-size:18px}li{display:flex;align-items:center;gap:12px;padding:9px 0;border-top:1px solid #dfe5e2;list-style:none}ul{padding:0}time{margin-left:auto;color:#6d7a74}`;
const NEWS = [["AS", "Take new product photos", "is now in Doing", "Today"], ["MK", "Update the tax rates", "is done", "Yesterday"], ["JL", "Sell gift cards", "is new on the board", "Monday"]];
const project_page = site_page({
  title: "Web shop",
  path: PROJECT_PATH,
  style: PROJECT_STYLE,
  body: `<main><header><h1>Web shop</h1><a class="share" href="/web-shop/share">Share</a></header><p class="lead">The new online store. Opens on the first of March.</p>
<section class="board-card">${NAV[1].icon}<div><h2>Project board</h2><p>3 to do, 2 in progress, 1 done</p></div><a id="open-board" href="${BOARD_PATH}">Open board</a></section>
<h4>Latest changes</h4><ul>${NEWS.map(([who, card, what, when]) => `<li>${face(who)}<span><b>${card}</b> ${what}</span><time>${when}</time></li>`).join("")}</ul></main>`,
});

const BOARD_STYLE = `
.board{display:flex;gap:${COLUMN_GAP_PX}px;padding-left:${BOARD_LEFT_PX}px}
.column{flex:none;width:${COLUMN_PX}px;height:calc(100vh - 78px);padding:12px;border:2px solid transparent;border-radius:12px;background:#e6ebe8}
.column.target{border-color:#1f7a57;background:#dcece4}
.column h2{display:flex;justify-content:space-between;margin:0 4px 10px;font-size:17px;line-height:24px}.count{color:#6d7a74;font-weight:500}
.card{position:relative;margin-bottom:10px;padding:12px 14px;border:1px solid #d5ddd9;border-radius:10px;background:#fff;box-shadow:0 1px 2px #0f2a1e1a;cursor:grab}
.card h3{margin-bottom:12px;font-size:19px;font-weight:600;line-height:26px}.foot{display:flex;align-items:center;gap:10px}
.edit{margin-left:auto;padding:3px 14px;border:1px solid #c3cec8;border-radius:7px;background:#fff;color:#33403a;font-size:15px}
.card.held{z-index:1;border-color:#1f7a57;box-shadow:0 14px 30px #0f2a1e4d;cursor:grabbing;transition:transform 140ms ease-out}
.card.editing{border-color:#1f7a57;box-shadow:0 4px 16px #0f2a1e2e}.card.editing h3,.card.editing .foot{display:none}
.card.saved{animation:saved 1.4s ease-out}@keyframes saved{0%,45%{border-color:#1f7a57;box-shadow:0 0 0 3px #1f7a5766}}
textarea{display:block;width:100%;height:46px;padding:8px 10px;border:2px solid #1f7a57;border-radius:8px;background:#fff;color:inherit;font:600 19px/26px system-ui,sans-serif;resize:none;outline:none;overflow:hidden;white-space:nowrap}
.actions{display:flex;gap:10px;margin-top:10px}.save,.cancel{padding:6px 20px;border:1px solid #c3cec8;border-radius:8px;background:#fff;font-size:16px}.save{border-color:#1f7a57;background:#1f7a57;color:#fff;font-weight:600}`;
const card_html = ({ id, title, tag, who }) => `<article class="card" id="${id}"><h3>${title}</h3><div class="foot"><span class="tag ${tag.toLowerCase()}">${tag}</span>${face(who)}<button class="edit">Edit</button></div></article>`;
const board_page = site_page({
  title: "Board, Web shop",
  path: BOARD_PATH,
  style: BOARD_STYLE,
  body: `<main><header class="top"><h1>Web shop</h1><div class="faces">${Object.keys(PEOPLE).map(face).join("")}</div></header>
<div class="board">${COLUMNS.map(({ id, name, cards }) => `<section class="column" id="${id}"><h2>${name}<span class="count">${cards.length}</span></h2><div class="cards">${cards.map(card_html).join("")}</div></section>`).join("")}</div></main>
<script>(${run_board})(document);(${run_card_editor})(document);</script>`,
});

export const BOARD_PAGES = new Map([[PROJECT_PATH, project_page], [BOARD_PATH, board_page]]);
