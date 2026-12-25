// Added to every page of the public demo by gate.mjs: a bar that says this is a demo, and a note when something is off.
(() => {
  if (window.__demo) return;
  window.__demo = true;

  const css = `
    #demo-bar { position: fixed; inset: auto 0 0; z-index: 900; display: flex; align-items: center; justify-content: center; gap: 8px 20px;
      padding: 10px 16px calc(10px + env(safe-area-inset-bottom)); background: #27272b; border-top: 1px solid #3a3a42; color: #fafafa; font-size: 14px; line-height: 20px; }
    #demo-bar p { margin: 0; }
    #demo-bar a { flex: none; display: inline-flex; align-items: center; min-height: 36px; padding: 0 14px; border-radius: 8px; background: #1f6fc4; color: #fff; font-weight: 600; text-decoration: none; }
    #demo-bar a:hover { background: #2674cc; }
    #demo-bar a:focus-visible { outline: 2px solid #5aaaf8; outline-offset: 2px; }
    #demo-bar .wide { color: #c6c6cf; }
    #demo-note { position: fixed; left: 50%; bottom: 76px; transform: translateX(-50%); z-index: 901; width: max-content; max-width: min(440px, calc(100vw - 32px));
      padding: 12px 16px; border-radius: 10px; border: 1px solid #3a3a42; background: #18181b; color: #fafafa; box-shadow: 0 8px 24px rgba(0,0,0,.5); font-size: 14px; line-height: 20px; }
    #demo-note:empty { display: none; }
    html { scroll-padding-bottom: 80px; }
    body { padding-bottom: 60px; }
    .sidebar { height: calc(100vh - 57px) !important; }
    @media (max-width: 999px) { .sidebar { height: auto !important; } }
    @media (max-width: 700px) { #demo-bar { justify-content: space-between; } #demo-bar .wide { display: none; } }`;

  const real = window.fetch;
  let timer;
  window.fetch = async (...args) => {
    const res = await real.apply(window, args);
    const note = res.headers.get("x-demo-note");
    if (note) {
      // The page may load again right after this: then the note is shown there.
      try { sessionStorage.setItem("demo-note", JSON.stringify([Date.now(), decodeURIComponent(note)])); } catch {}
      say(decodeURIComponent(note));
    }
    return res;
  };
  function say(text) {
    const el = document.getElementById("demo-note");
    if (!el) return;
    el.textContent = text;
    clearTimeout(timer);
    timer = setTimeout(() => (el.textContent = ""), 7000);
  }

  // After the page has loaded: React must find its own markup untouched while it starts.
  addEventListener("load", () => {
    const style = document.createElement("style");
    style.textContent = css;
    const bar = document.createElement("aside");
    bar.id = "demo-bar";
    bar.setAttribute("aria-label", "About this demo");
    bar.innerHTML = `<p>Demo with made-up people and channels. <span class="wide">Click around: changes are undone within the hour.</span></p><a href="https://tvtender.app/">Get TV Tender</a>`;
    const note = document.createElement("div");
    note.id = "demo-note";
    note.setAttribute("role", "status");
    document.head.append(style);
    document.body.append(note, bar);
    try {
      const [at, text] = JSON.parse(sessionStorage.getItem("demo-note") ?? "[0]");
      sessionStorage.removeItem("demo-note");
      if (Date.now() - at < 5000) say(text);
    } catch {}
    const q = new URLSearchParams(location.search);
    if (q.has("demo-off")) {
      say("That page is switched off in the demo.");
      q.delete("demo-off");
      history.replaceState(history.state, "", location.pathname + (q.size ? `?${q}` : ""));
    }
  });
})();
