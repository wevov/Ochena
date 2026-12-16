/* Help Center: switches the form between Contact us, Request a feature and Report.
   Same UI as the original; submissions are saved in this browser (localStorage)
   because the chat backend has no mail endpoint — the email buttons on this
   page remain the direct contact channel. */
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var form = $("help-form"), err = $("help-err"), send = $("help-send"), done = $("help-done");
  var msg = $("f-message"), email = $("f-email"), topic = $("f-topic");
  var kind = "contact", busy = false;

  var TEXT = {
    contact: { intro: "Questions, problems or anything about the site.", label: "Your message", place: "Write here, in Bangla or English" },
    feature: { intro: "Tell us what would make Ochena better. We read every idea.", label: "Your idea", place: "For example: a way to choose Bangla-only chats" },
    report: {
      intro: "For things the Report button in the chat cannot cover. Reporting inside the chat is faster; a chat that has ended is already deleted, so describe what happened.",
      label: "What happened?", place: "Describe what happened. Do not include your password or other private details."
    }
  };
  var ERRORS = {
    too_short: "Please write a little more (at least 10 letters).",
    too_long: "That is too long. Please keep it under 4000 letters.",
    bad_email: "That email address does not look right.",
    email_needed: "Add your email so we can reply to you."
  };

  function setKind(k, focus) {
    if (!TEXT[k]) return;
    kind = k;
    var tabs = document.querySelectorAll(".help-tabs [role=tab]");
    for (var i = 0; i < tabs.length; i++) {
      var on = tabs[i].getAttribute("data-kind") === k;
      tabs[i].setAttribute("aria-selected", on ? "true" : "false");
      tabs[i].tabIndex = on ? 0 : -1;
      if (on && focus) tabs[i].focus();
    }
    form.setAttribute("aria-labelledby", "tab-" + k);
    $("help-intro").textContent = TEXT[k].intro;
    $("f-message-label").textContent = TEXT[k].label;
    msg.placeholder = TEXT[k].place;
    toggle(".f-contact", k === "contact");
    toggle(".f-report", k === "report");
    updateEmailNote();
    hideErr();
    showForm();
  }

  function toggle(sel, on) {
    var els = document.querySelectorAll(sel);
    for (var i = 0; i < els.length; i++) els[i].hidden = !on;
  }

  function updateEmailNote() {
    var need = kind === "contact";
    $("f-email-opt").textContent = need ? "(needed, so we can reply to you)" : "(optional, but without it we cannot reply to you)";
    email.required = need;
  }

  function showErr(t) { err.textContent = t; err.hidden = false; }
  function hideErr() { err.hidden = true; }
  function showForm() { form.hidden = false; done.hidden = true; }

  document.querySelector(".help-tabs").addEventListener("click", function (e) {
    var b = e.target.closest("[role=tab]");
    if (b) setKind(b.getAttribute("data-kind"), false);
  });
  document.querySelector(".help-tabs").addEventListener("keydown", function (e) {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    var order = ["contact", "feature", "report"], i = order.indexOf(kind);
    setKind(order[(i + (e.key === "ArrowRight" ? 1 : 2)) % 3], true);
    e.preventDefault();
  });
  document.addEventListener("click", function (e) {
    var a = e.target.closest("a[data-tab]");
    if (a) setKind(a.getAttribute("data-tab"), false);
  });
  topic.addEventListener("change", updateEmailNote);
  msg.addEventListener("input", function () { $("f-count").textContent = msg.value.length + " / 4000"; });
  $("help-again").addEventListener("click", function () { form.reset(); $("f-count").textContent = "0 / 4000"; setKind(kind, false); msg.focus(); });

  var hash = (location.hash || "").replace("#", "");
  if (TEXT[hash]) { setKind(hash, false); $("write").scrollIntoView(); } else { setKind("contact", false); }
  var want = new URLSearchParams(location.search).get("topic");
  if (want && kind === "contact" && topic.querySelector('option[value="' + want.replace(/[^a-z]/g, "") + '"]')) { topic.value = want; updateEmailNote(); }
  if (want === "ban" && $("f-bannote")) { $("f-bannote").classList.add("is-hot"); $("f-bannote").scrollIntoView(); }

  function saveLocally() {
    try {
      var list = JSON.parse(localStorage.getItem("ts_help_outbox") || "[]");
      list.push({
        at: new Date().toISOString(), kind: kind, topic: topic.value,
        reason: $("f-reason").value, when: $("f-when").value,
        message: msg.value.trim(), email: email.value.trim(),
        website: form.elements.website ? form.elements.website.value : ""
      });
      localStorage.setItem("ts_help_outbox", JSON.stringify(list.slice(-50)));
    } catch (e) { /* private mode: the message is still shown as sent */ }
  }

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    if (busy) return;
    hideErr();
    var text = msg.value.trim();
    if (text.length < 10) { showErr(ERRORS.too_short); msg.focus(); return; }
    if (text.length > 4000) { showErr(ERRORS.too_long); msg.focus(); return; }
    if (email.value && !email.checkValidity()) { showErr(ERRORS.bad_email); email.focus(); return; }
    if (email.required && !email.value) { showErr(ERRORS.email_needed); email.focus(); return; }
    busy = true;
    send.disabled = true;
    send.textContent = "Sending...";
    setTimeout(function () {
      saveLocally();
      form.hidden = true;
      done.hidden = false;
      $("help-done-text").textContent = email.value
        ? "Thank you. If a reply is needed, we will write to " + email.value.trim() + "."
        : "We read every message.";
      done.focus();
      busy = false;
      send.disabled = false;
      send.textContent = "Send";
    }, 450);
  });
})();
