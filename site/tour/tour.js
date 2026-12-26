// Runs the tour's saved pages: menus and folds, buttons that lead to another saved page, and a note for the rest.
(() => {
  const root = document.documentElement;
  const file = location.pathname.split("/").pop().replace(/\.html$/, "") || "index";
  const $ = (s, el = document) => [...el.querySelectorAll(s)];
  const OFF = "That's switched off in this tour. It works on your own TV Tender.";
  const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const words = (el) => (el.getAttribute("aria-label") || el.textContent).trim();

  // ---------- Dates move along: "expires in 5 days" stays true next to its date ----------
  const days = Math.max(0, Math.floor((Date.now() - Date.parse(root.dataset.saved)) / 864e5));
  if (days) {
    const later = (y, m, d) => new Date(Date.UTC(y, m, d + days));
    const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const [year, month] = root.dataset.saved.split("-").map(Number);
    const move = (s) => s
      .replace(/\b(20\d\d)-(\d\d)-(\d\d)\b/g, (_, y, m, d) => later(+y, m - 1, +d).toISOString().slice(0, 10))
      .replace(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{1,2})\b(?!:)/g, (_, m, d) => {
        const i = MONTHS.indexOf(m), t = later(year + (i < month - 7 ? 1 : 0), i, +d);
        return `${MONTHS[t.getUTCMonth()]} ${t.getUTCDate()}`;
      });
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, (n) => (n.parentElement.closest("script") ? 2 : 1));
    while (walk.nextNode()) { const t = move(walk.currentNode.data); if (t !== walk.currentNode.data) walk.currentNode.data = t; }
    $("[title]").forEach((e) => (e.title = move(e.title)));
  }

  // ---------- The bar and the note ----------
  const note = document.createElement("div");
  note.id = "tour-note";
  note.setAttribute("role", "status");
  const bar = document.createElement("aside");
  bar.id = "tour-bar";
  bar.setAttribute("aria-label", "About this tour");
  bar.innerHTML = `<p>A tour with made-up people and channels. <span class="wide">Click around: nothing here is real, and nothing is kept.</span></p><a href="/#install">Get TV Tender</a>`;
  document.body.append(note, bar);
  let timer;
  const say = (text) => { note.textContent = text; clearTimeout(timer); timer = setTimeout(() => (note.textContent = ""), 7000); };

  /** The app's own message at the top of the page. */
  const message = (text) => {
    $("main > .msgbar").forEach((e) => e.remove());
    const m = document.createElement("div");
    m.className = "msgbar success";
    m.setAttribute("role", "status");
    m.innerHTML = '<div class="msgbar-body"><span></span></div><button type="button" class="icon-btn" aria-label="Dismiss"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg></button>';
    m.querySelector("span").textContent = text;
    document.querySelector("main").prepend(m);
    m.scrollIntoView({ block: "center", behavior: "smooth" });
  };

  // ---------- Folds ----------
  const fold = (btn, open) => {
    const id = btn.getAttribute("aria-controls");
    const panel = id ? document.getElementById(id) : btn.closest(".list-row-wrap")?.querySelector(".row-detail");
    if (!panel) return false;
    panel.hidden = !open;
    btn.setAttribute("aria-expanded", open);
    if (btn.classList.contains("text-toggle") || btn.classList.contains("toggle")) btn.classList.toggle("open", open);
    if (/^(Show|Hide) login$/.test(btn.textContent)) {
      btn.textContent = open ? "Hide login" : "Show login";
      btn.setAttribute("aria-label", btn.getAttribute("aria-label").replace(/^\w+/, open ? "Hide" : "Show"));
    }
    return true;
  };
  const sideMenu = (open) => {
    const b = document.querySelector(".menu-toggle");
    if (!b) return;
    b.closest(".sidebar").classList.toggle("open", open);
    b.setAttribute("aria-expanded", open);
  };
  const closeMenus = (except) => $("details.menu[open]").forEach((d) => d !== except && (d.open = false));

  // ---------- Categories ----------
  const HIDDEN = "<span class=\"as-pill\"><span class=\"status neutral\"><svg xmlns=\"http://www.w3.org/2000/svg\" width=\"16\" height=\"16\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\" class=\"lucide lucide-circle-dashed\" aria-hidden=\"true\"><path d=\"M10.1 2.182a10 10 0 0 1 3.8 0\"></path><path d=\"M13.9 21.818a10 10 0 0 1-3.8 0\"></path><path d=\"M17.609 3.721a10 10 0 0 1 2.69 2.7\"></path><path d=\"M2.182 13.9a10 10 0 0 1 0-3.8\"></path><path d=\"M20.279 17.609a10 10 0 0 1-2.7 2.69\"></path><path d=\"M21.818 10.1a10 10 0 0 1 0 3.8\"></path><path d=\"M3.721 6.391a10 10 0 0 1 2.7-2.69\"></path><path d=\"M6.391 20.279a10 10 0 0 1-2.69-2.7\"></path></svg>Hidden</span></span>", VISIBLE = "<span class=\"as-pill\"><span class=\"status success\"><svg xmlns=\"http://www.w3.org/2000/svg\" width=\"16\" height=\"16\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\" class=\"lucide lucide-circle-check lucide-check-circle-2\" aria-hidden=\"true\"><circle cx=\"12\" cy=\"12\" r=\"10\"></circle><path d=\"m16 9-5.5 5.5L8 12\"></path></svg>Visible</span></span>";
  const setRow = (tr, show) => {
    const pill = tr.querySelector(".as-pill"), b = tr.querySelector(".row-actions button");
    if (!pill || !b) return;
    pill.outerHTML = show ? VISIBLE : HIDDEN;
    b.textContent = show ? "Hide" : "Show";
    tr.classList.toggle("off", !show);
  };
  /** The totals above the list, after something was shown or hidden. */
  const recount = () => {
    const rows = $(".cat-rows tbody tr"), on = rows.filter((r) => r.querySelector(".row-actions button")?.textContent === "Hide");
    const channels = on.reduce((n, r) => n + parseInt((r.querySelector(".sub")?.textContent ?? "0").replace(/\D/g, ""), 10), 0).toLocaleString("en-US");
    const walk = document.createTreeWalker(document.querySelector("main"), NodeFilter.SHOW_ELEMENT);
    while (walk.nextNode()) {
      const el = walk.currentNode, t = el.textContent;
      if (el.childElementCount === 0 && new RegExp(`^\\d+/${rows.length}$`).test(t)) el.textContent = `${on.length}/${rows.length}`;
      else if (new RegExp(`^\\d+ of ${rows.length} shown$`).test(t)) el.textContent = `${on.length} of ${rows.length} shown`;
      else if (el.childElementCount <= 1 && new RegExp(`^[\\d,]+ channels? in \\d+ of ${rows.length} categories reach`).test(t)) el.innerHTML = `<strong>${channels} channels</strong> in ${on.length} of ${rows.length} categories reach the players`;
    }
  };
  const only = (group) => {
    const rows = $(".cat-rows tbody tr");
    rows.forEach((tr) => (tr.hidden = !!group && !tr.textContent.startsWith(`${group}|`)));
    document.querySelector(".cat-rows")?.scrollIntoView({ block: "center", behavior: "smooth" });
  };
  document.addEventListener("tour:group", (e) => only(e.detail));
  document.addEventListener("tour:countries", (e) => {
    const { changed, show, count } = e.detail;
    for (const tr of $(".cat-rows tbody tr")) {
      const g = tr.textContent.split("|")[0];
      if (changed.includes(g)) setRow(tr, show.includes(g));
    }
    recount();
    message(`Updated ${count} categories. TVs get the change the next time their app reloads the channel list.`);
  });

  // ---------- Buttons that lead to another saved page ----------
  const playlist = file.match(/^playlist-(mom|dad|new|grandpa|my)/)?.[0];
  const leadsTo = (btn) => {
    const t = words(btn);
    if (/^Check now/.test(t) && /^(index|alerts)/.test(file)) return `${file.replace("-checked", "")}-checked.html`;
    if (playlist && t === "Test connection") return `${playlist}-tested.html`;
    if (playlist && t === "Sync channels now") return `${playlist}-synced.html`;
    if (t === "Create setup link") return `people-link-${slug(btn.closest(".player-row").querySelector(".row-name").textContent)}.html`;
    if (t === "Cancel link") return "people.html";
  };

  document.addEventListener("click", (e) => {
    const el = e.target.closest("a, button, summary");
    closeMenus(e.target.closest("details.menu"));
    // By the path the click took: the editor may have replaced the clicked button by now.
    const island = e.composedPath().find((n) => n.dataset?.island)?.dataset.island;
    if (!el || el.closest("#tour-bar") || island === "channels") {
      if (el?.matches("a[download]")) { e.preventDefault(); say(OFF); }
      return;
    }
    if (el.matches("a")) {
      if (el.dataset.off !== undefined) { e.preventDefault(); return say(el.textContent.trim() === "Exit admin" ? "This opens the page your viewers see. It isn't part of the tour." : "This page isn't part of the tour."); }
      if (el.closest(".sidebar")) sideMenu(false);
      return;
    }
    if (el.matches("summary")) return;
    if (island) return;
    if (el.classList.contains("menu-toggle")) return sideMenu(el.getAttribute("aria-expanded") !== "true");
    if (words(el) === "Dismiss") return el.closest(".msgbar")?.remove();
    const to = leadsTo(el);
    if (to) { e.preventDefault(); location.href = to; return; }
    if (el.hasAttribute("aria-expanded")) {
      const open = el.getAttribute("aria-expanded") !== "true";
      if (open) $('[aria-expanded="true"]', el.closest(".person-buttons") ?? document.createElement("i")).forEach((b) => fold(b, false));
      if (fold(el, open)) return;
    }
    if (/^Copy/.test(words(el))) {
      const input = el.parentElement.querySelector("input");
      if (input) { navigator.clipboard?.writeText(input.value).catch(() => {}); el.textContent = "Copied"; setTimeout(() => (el.textContent = "Copy"), 2000); return; }
    }
    const tr = el.closest(".cat-rows tr");
    if (tr && /^(Hide|Show)$/.test(el.textContent)) { e.preventDefault(); setRow(tr, el.textContent === "Show"); return recount(); }
    const all = $(".cat-rows").length && el.textContent.match(/^(Show|Hide) all$/);
    if (all) { e.preventDefault(); $(".cat-rows tbody tr:not([hidden])").forEach((r) => setRow(r, all[1] === "Show")); return recount(); }
    if (el.type === "submit" && el.form && !el.form.checkValidity()) return; // the browser says what's missing
    e.preventDefault();
    say(OFF);
  });
  document.addEventListener("submit", (e) => {
    if (e.target.closest("[data-island]")) return;
    e.preventDefault();
    const q = e.target.querySelector('input[name="q"]');
    if (q && $(".cat-rows").length) {
      const terms = q.value.toLowerCase().split(",").map((t) => t.trim()).filter(Boolean);
      return $(".cat-rows tbody tr").forEach((tr) => (tr.hidden = terms.length > 0 && !terms.some((t) => tr.textContent.toLowerCase().includes(t))));
    }
    say(OFF);
  });
  document.addEventListener("change", (e) => {
    const s = e.target;
    if (s.closest("[data-island]") || s.closest("form")?.querySelector('button[type="submit"]') || !s.matches("select, input[type=checkbox], input[type=radio]")) return;
    const tv = s.closest(".player-row")?.querySelector(".row-name")?.textContent;
    if (tv === "Den" && s.selectedOptions?.[0].text.startsWith("New provider") && file === "people") { location.href = "people-moved.html"; return; }
    if (s.matches("select")) $("option", s).forEach((o) => (o.selected = o.defaultSelected)); else s.checked = s.defaultChecked;
    say(OFF);
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") { closeMenus(); sideMenu(false); } });

  // ---------- Settings: one section at a time ----------
  const sections = $(".settings-body > section");
  const showSection = () => {
    const id = location.hash.slice(1), on = sections.find((s) => s.id === id) ?? sections[0];
    sections.forEach((s) => (s.hidden = s !== on));
    $(".side-tabs a").forEach((a) => {
      const me = a.getAttribute("href") === `#${on.id}`;
      a.classList.toggle("active", me);
      me ? a.setAttribute("aria-current", "true") : a.removeAttribute("aria-current");
    });
  };
  if (sections.length) { showSection(); addEventListener("hashchange", showSection); }

  // ---------- How to: search the answers ----------
  document.querySelector('[aria-label="Search the tasks"]')?.addEventListener("input", (e) => {
    const terms = e.target.value.toLowerCase().split(/\s+/).filter(Boolean);
    $("details.task").forEach((t) => (t.hidden = !terms.every((w) => t.textContent.toLowerCase().includes(w))));
  });

  // ---------- A saved channel list shows on People too ----------
  for (const a of $(".player-row .player-channels")) {
    const key = a.getAttribute("href");
    try {
      const kept = JSON.parse(sessionStorage.getItem(`tour:${key}`) ?? "null");
      if (kept) a.lastChild.data = kept.custom ? `Own list · ${kept.n}` : "Channels";
    } catch {}
  }
  document.querySelector(".setup-link")?.scrollIntoView({ block: "center" });
})();
