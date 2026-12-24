// "Watch the film": plays in a window over the page. The video is only fetched when someone opens it; without this
// script the button simply opens the file. tvtender.app/#demo opens it straight away (linked from the README).
(function () {
  var link = document.querySelector("a.demo"), film = document.querySelector("dialog.film");
  if (!link || !film || !film.showModal) return;
  var video = film.querySelector("video");
  function open(e) {
    if (e) e.preventDefault();
    if (film.open) return;
    if (!video.getAttribute("src")) video.src = link.getAttribute("href");
    film.showModal();
    var p = video.play();
    // Opened from a link (#demo), browsers refuse to start with sound: then it starts muted, with the sound button in view.
    if (p) p.catch(function () { video.muted = true; var q = video.play(); if (q) q.catch(function () {}); });
  }
  link.addEventListener("click", open);
  film.querySelector("button").addEventListener("click", function () { film.close(); });
  film.addEventListener("click", function (e) { if (e.target === film) film.close(); });
  film.addEventListener("close", function () { video.pause(); if (location.hash === "#demo") history.replaceState(null, "", location.pathname); });
  function fromHash() { if (location.hash === "#demo") open(); }
  window.addEventListener("hashchange", fromHash);
  fromHash();
})();

// Waitlist: posts to the Cloudflare Worker at /api/waitlist (source: site-waitlist/worker.js).
(function () {
  var form = document.querySelector(".waitlist");
  if (!form) return;
  // The "are you human" check is 2 MB: only for people who open the form.
  var box = form.closest("details");
  function check() {
    if (!box.open || document.getElementById("ts")) return;
    var s = document.createElement("script");
    s.id = "ts"; s.async = true; s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js";
    document.head.appendChild(s);
  }
  if (location.hash === "#hosted") box.open = true;
  box.addEventListener("toggle", check);
  check();
  var msg = form.querySelector(".done"), btn = form.querySelector("button");
  function say(text, bad) { msg.textContent = text; msg.className = bad ? "done err" : "done"; msg.hidden = false; }
  form.addEventListener("submit", function (e) {
    e.preventDefault();
    var token = (form.querySelector('[name="cf-turnstile-response"]') || {}).value || "";
    if (!token) { say("Please tick “Verify you are human” above, then try again.", true); return; }
    btn.disabled = true;
    fetch("/api/waitlist", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: form.email.value, tvs: form.tvs.value, token: token }),
    })
      .then(function (r) { return r.json().catch(function () { return { ok: false }; }); })
      .then(function (d) {
        if (d.ok) {
          form.querySelectorAll("label, .cf-turnstile, button").forEach(function (el) { el.style.display = "none"; });
          say("Thanks, you're on the list. We'll email you if hosted TV Tender launches.");
        } else {
          say(d.error === "email" ? "That email address doesn't look right." : "Something went wrong. Please try again.", true);
          if (window.turnstile) turnstile.reset();
          btn.disabled = false;
        }
      })
      .catch(function () { say("Couldn't reach the server. Please try again.", true); btn.disabled = false; });
  });
})();
