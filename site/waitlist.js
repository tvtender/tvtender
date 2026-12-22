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
