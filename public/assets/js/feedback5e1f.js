/* Feedback page: pick a kind (problem, idea, general), tap one or more choices,
   add words if you want. Saved in this browser (localStorage) — the chat backend
   has no feedback endpoint. Links like /feedback#idea open with that kind picked. */
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var form = $("fb-form"), err = $("fb-err"), send = $("fb-send"), done = $("fb-done"), msg = $("fb-msg");
  var KINDS = ["problem", "idea", "general"];
  var TITLES = { problem: "2. What went wrong?", idea: "2. What would you like us to add?", general: "2. How do you feel about it?" };
  var ERRORS = { empty: "Tap at least one choice, or write a few words." };
  var kind = "problem", busy = false;

  function all(sel) { return Array.prototype.slice.call(document.querySelectorAll(sel)); }

  function setKind(k) {
    if (KINDS.indexOf(k) < 0) return;
    kind = k;
    all(".fb-tile").forEach(function (b) { b.setAttribute("aria-pressed", b.getAttribute("data-kind") === k ? "true" : "false"); });
    all(".fb-chips").forEach(function (g) { g.hidden = g.getAttribute("data-kind") !== k; });
    $("fb-s2").textContent = TITLES[k];
    err.hidden = true;
  }

  function picks() {
    return all('.fb-chips[data-kind="' + kind + '"] .fb-chip[aria-pressed="true"]').map(function (b) { return b.getAttribute("data-pick"); });
  }

  document.querySelector(".fb-tiles").addEventListener("click", function (e) {
    var b = e.target.closest(".fb-tile");
    if (b) setKind(b.getAttribute("data-kind"));
  });
  form.addEventListener("click", function (e) {
    var c = e.target.closest(".fb-chip");
    if (!c) return;
    c.setAttribute("aria-pressed", c.getAttribute("aria-pressed") === "true" ? "false" : "true");
    err.hidden = true;
  });
  msg.addEventListener("input", function () { $("fb-count").textContent = msg.value.length + " / 500"; });

  function saveLocally() {
    try {
      var list = JSON.parse(localStorage.getItem("ts_feedback_outbox") || "[]");
      list.push({ at: new Date().toISOString(), kind: kind, picks: picks(), message: msg.value.trim() });
      localStorage.setItem("ts_feedback_outbox", JSON.stringify(list.slice(-50)));
    } catch (e) { /* private mode */ }
  }

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    if (busy) return;
    var chosen = picks(), text = msg.value.trim();
    if (!chosen.length && text.length < 3) { showErr(ERRORS.empty); return; }
    busy = true;
    send.disabled = true;
    send.textContent = "Sending...";
    setTimeout(function () {
      saveLocally();
      busy = false;
      send.disabled = false;
      send.textContent = "Send feedback";
      form.hidden = true;
      done.hidden = false;
      done.focus();
    }, 450);
  });

  $("fb-again").addEventListener("click", function () {
    form.reset();
    all(".fb-chip").forEach(function (c) { c.setAttribute("aria-pressed", "false"); });
    $("fb-count").textContent = "0 / 500";
    done.hidden = true;
    form.hidden = false;
    setKind(kind);
  });

  function showErr(t) { err.textContent = t; err.hidden = false; }

  var hash = (location.hash || "").replace("#", "");
  setKind(KINDS.indexOf(hash) >= 0 ? hash : "problem");
})();
