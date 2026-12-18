/* Ochena — simplest text chat, powered by the Socket.IO backend.
   Same UI/UX as the original site (home → 18+ gate → chat), but the engine is
   Socket.IO: matchmaking, text messages, typing indicator, read receipts,
   sounds, and file attachments (images, video, PDF, any file up to 80 MB).
   Friends ("Not strangers anymore?"): after 10 messages from each side both
   get the offer; both must say yes. The name you give a friend stays on this
   phone. Friends see each other's online status and can invite each other.
   Removing a friend, or Report / Block, ends the friendship instantly. */
(function () {
  "use strict";

  var $ = function (id) { return document.getElementById(id); };
  var screens = { home: $("screen-home"), gate: $("screen-gate"), chat: $("screen-chat"), banned: $("screen-banned") };

  var messagesEl = $("messages");
  var statusEl = $("status");
  var typingEl = $("typing");
  var input = $("msg-input");
  var sendBtn = $("send-btn");
  var btnNext = $("btn-next");
  var btnEnd = $("btn-end");
  var btnReport = $("btn-report");
  var btnBlock = $("btn-block");
  var btnAttach = $("btn-attach");
  var fileInput = $("file-input");
  var btnSave = $("btn-save");
  // "Save chat as picture" is switched off for now (owner, 2026-12-14). Set to true to bring it back.
  var SAVE_ENABLED = false;
  if (!SAVE_ENABLED && btnSave) btnSave.hidden = true;
  var IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  var MAX_FILE_MB = 80;            // server hard cap is 100 MB; warn above 80 MB

  var state = "idle";              // idle | searching | connected | left | ended
  var socket = null;               // created on the first search
  var typingStopTimer = null;       // hides the typing pill if the partner's tab dies
  var lastTypingSent = 0;
  var gen = 0;                     // guards stale async results

  /* ================= socket ================= */
  function ensureSocket() {
    if (socket) return socket;
    socket = io({ transports: ["websocket", "polling"] });
    wireSocket(socket);
    return socket;
  }

  function wireSocket(s) {
    s.on("connect", function () {
      // Register this phone's random device id (friends, online status,
      // blocks). Sent on every (re)connect; nothing else identifies you.
      s.emit("device", { id: deviceId() });
      if (frAll().length) frSendList();
      if (state === "searching") {
        banner("back");
        s.emit("newMatch", matchPayload());
      }
    });
    s.on("disconnect", function () {
      if (state === "searching") {
        // socket.io retries by itself; the "connect" handler re-queues us.
        statusEl.textContent = "Connection problem, retrying...";
        banner("lost");
      } else if (state === "connected") {
        // This backend has no session resumption: the partner is gone for good.
        banner("lost");
        setState("ended", { note: "Connection lost. The chat ended." });
      }
    });
    s.on("connect_error", function () {
      if (state === "searching" || state === "connected") banner("lost");
    });

    s.on("onlineCount", function (n) { showOnline(n); });

    s.on("searching", function () { if (state === "searching") showSearching(); });

    s.on("clearChat", function () {
      // A new match starts: wipe the old conversation (a "partner" event follows).
      messagesEl.textContent = "";
      msgEls = {};
    });

    s.on("partner", function (d) {
      // A friend the server knows but my list lost (they blocked me, then
      // unblocked and reached out again): re-add them so the chat shows a
      // name I can rename, instead of a nameless stranger chat.
      if (d && d.friend && /^[0-9a-f]{12}$/.test(d.friend)) frAdd(d.friend);
      // A chat with a friend can start from the home screen (an invite was
      // answered): switch to the chat screen and wait for the partner event.
      if (screens.chat.hidden) {
        if (!(d && d.friend && frGet(d.friend))) return;
        gen++;
        if (document.getElementById("dlg-friends").open) document.getElementById("dlg-friends").close();
        show("chat");
        setState("searching");
      }
      chatFriendId = d && d.friend && frGet(d.friend) ? d.friend : "";
      // A friend chat starts with the earlier conversation on screen.
      if (chatFriendId && s.connected) s.emit("fr:history", { id: chatFriendId });
      STATUS.connected = chatFriendId ? "Chatting with " + frNameOf(chatFriendId) : "Chatting with a stranger";
      banner("connected");
      setState("connected");
      showPeer(d && d.countryCode, d && d.you && d.you.countryCode, !chatFriendId);
      // Match by interests: "Matched! You both like: ..." under the first
      // line, with one tappable first question. Only what BOTH picked is
      // shown, never the stranger's other picks (same as the reference).
      if (!chatFriendId) showShared(d && d.interests, d && d.uni);
      sound("match");
    });

    s.on("typing", function (isTyping) {
      if (state !== "connected") return;
      typingEl.hidden = !isTyping;
      clearTimeout(typingStopTimer);
      if (isTyping) {
        statusEl.textContent = "Stranger is typing...";
        sound("typing");
        typingStopTimer = setTimeout(function () { typingEl.hidden = true; }, 5000);
      } else {
        statusEl.textContent = STATUS.connected;
      }
    });

    s.on("chatMessage", function (data) {
      if (state !== "connected" || !data) return;
      if (data.file) {
        receiveFile(data.file, data.id);
      } else if (data.text) {
        var el = addMessage("them", data.text, false, data.reply ? flipReply(data.reply) : null);
        if (data.id) setId(el, data.id);
        markBanglaInput();
      }
      sound("receive");
      notifySeen();
    });

    // The stranger reacted to a message (emoji: name string, "" = removed).
    s.on("messageReaction", function (d) {
      if (state !== "connected" || !d || !d.id) return;
      var el = msgEls[d.id];
      if (el) setReacts(el, { me: (el._react || {}).me, them: d.emoji && EMOJI[d.emoji] ? d.emoji : null });
    });

    // The stranger edited a message they already sent: swap the text and mark it.
    s.on("messageEdit", function (d) {
      if (state !== "connected" || !d || !d.id || typeof d.text !== "string") return;
      var el = msgEls[d.id];
      if (!el) return;
      if (setMsgText(el, d.text)) markEdited(el);
    });

    // Friends' conversation history: everything the two of us said before,
    // shown above the fresh chat. Stranger chats are never kept.
    s.on("fr:history", function (m) {
      if (state !== "connected" || !m || !m.msgs || !m.msgs.length) return;
      if (!chatFriendId || String(m.id || "") !== chatFriendId) return;  // stale reply
      if (messagesEl.querySelector(".hist-wrap")) return;               // once per chat
      var wrap = document.createElement("div");
      wrap.className = "hist-wrap";
      var div = document.createElement("div");
      div.className = "msg msg-system msg-hist-div";
      div.textContent = "Earlier messages with " + frNameOf(chatFriendId);
      wrap.appendChild(div);
      m.msgs.forEach(function (e) {
        if (!e || typeof e.x !== "string") return;
        var el = document.createElement("div");
        el.className = "msg " + (e.me ? "msg-me" : "msg-them") + " is-hist";
        if (BN.test(e.x)) { el.classList.add("is-bn"); el.lang = "bn"; }
        var t = document.createElement("span");
        t.className = "txt";
        t.textContent = e.x;
        el.appendChild(t);
        if (e.e) {
          var em = document.createElement("span");
          em.className = "edited-mark";
          em.textContent = "Edited";
          el.appendChild(em);
        }
        wrap.appendChild(el);
      });
      messagesEl.insertBefore(wrap, messagesEl.firstChild);
      messagesEl.scrollTop = messagesEl.scrollHeight;
    });

    s.on("message-seen", function () {
      // The partner looked at our messages: the receipt line flips to "Seen".
      messagesEl.querySelectorAll(".msg-me").forEach(function (m) { m.classList.add("is-seen"); });
      paintReceipt();
    });

    s.on("partner-left", function () {
      if (state !== "connected") return;
      setState("left");
    });

    /* ---- friends: events from the server ---- */
    // The offer: both sides see it at the same time, once per chat.
    s.on("fr:offer", function () {
      if (state !== "connected") return;
      frShow(frCard("👋 Not strangers anymore?", [
        frBtn("Stay in touch", false, function () { s.emit("fr:add"); }),
        frBtn("No thanks", true, function () { s.emit("fr:no"); frDrop(); })
      ]));
    });
    // I said yes first: wait for their answer.
    s.on("fr:sent", function () {
      frShow(frCard("⏳ Request sent", [frSub("Waiting for an answer")]));
    });
    // They said yes first.
    s.on("fr:req", function () {
      if (state !== "connected") return;
      frShow(frCard("👋 Stranger wants to stay in touch", [
        frBtn("Yes", false, function () { s.emit("fr:yes"); }),
        frBtn("Not now", true, function () { s.emit("fr:no"); frDrop(); })
      ]));
    });
    // Both said yes: save the friend and let this phone name them.
    s.on("fr:done", function (m) {
      var id = String(m && m.id || "");
      if (!/^[0-9a-f]{12}$/.test(id)) return;
      frAdd(id);
      frDoneCard(id);
      sound("match");
      frDraw();
    });
    // The other side said no (or the chat ended): the card just goes away.
    s.on("fr:off", function () { frDrop(); });
    // Friends online status + friendships that no longer exist.
    s.on("fr:status", function (m) {
      if (!m) return;
      (m.gone || []).forEach(function (g) {
        if (frGet(g)) { frRemoveLocal(g); toast("This friend is no longer on your list."); }
      });
      (m.l || []).forEach(function (x) { if (x && x.id) frStatus[x.id] = x.st; });
      frDraw();
    });
    // A friend invites me to chat.
    s.on("fr:incoming", function (m) {
      var id = String(m && m.id || "");
      if (!/^[0-9a-f]{12}$/.test(id) || state === "connected") return;
      // The server only allows invites between friends, so an id that is not
      // in my list (they blocked me and later unblocked) is a friend I lost
      // locally: re-add them so the invite card shows and they can be renamed.
      if (!frGet(id)) frAdd(id);
      frInvited(id);
    });
    // My invite was answered (or could not be delivered).
    s.on("fr:decline", function (m) {
      var id = String(m && m.id || "");
      frStopInvite();
      var n = frNameOf(id);
      if (m && m.why === "gone") {
        if (frGet(id)) { frRemoveLocal(id); toast("This friend is no longer on your list."); }
      } else {
        toast(m && m.why === "slow" ? "Too many invites. Try again in a few minutes."
          : m && m.why === "later" ? n + " cannot chat right now."
          : m && m.why === "busy" ? n + " is in a chat right now."
          : m && m.why === "timeout" ? "No answer from " + n + "."
          : n + " is not online now.");
      }
      frDraw();
    });
    // The invite I received (or sent) was cancelled or expired.
    s.on("fr:invite-cancelled", function (m) {
      var id = String(m && m.id || "");
      if (frIncoming && frIncoming.id === id) {
        var wasWaiting = frIncoming.accepted;
        frEndIncoming();
        // I said yes but the friend was gone by then.
        if (wasWaiting && state === "searching") setState("ended", { note: frNameOf(id) + " is not available any more." });
      }
      if (frInviting && frInviting.id === id) frStopInvite();
      frDraw();
    });
    // The other side removed me (or reported / blocked me).
    s.on("fr:gone", function (m) {
      var id = String(m && m.id || "");
      if (frGet(id)) { frRemoveLocal(id); toast("This friend is no longer on your list."); }
    });
    // I blocked this friend (server confirms): keep the name in the Blocked
    // list. The tab that tapped Block already moved them; this is for my other
    // tabs and for the rare case the local move did not happen.
    s.on("fr:blocked", function (m) {
      var id = String(m && m.id || "");
      if (!/^[0-9a-f]{12}$/.test(id)) return;
      if (frGet(id)) frMoveToBlocked(id);
    });
    // My unblock was answered: ok = friends again, the entry moves back to the
    // friends list. !ok = the friendship expired while blocked (drop it).
    s.on("fr:unblocked", function (m) {
      var id = String(m && m.id || "");
      if (!/^[0-9a-f]{12}$/.test(id)) return;
      if (!frBlockedGet(id)) return;   // already processed (another tab)
      if (m && m.ok) {
        frMoveToFriends(id);
        toast(frNameOf(id) + " is unblocked — you are friends again.");
      } else {
        frBlockedPut(frBlockedAll().filter(function (f) { return f.id !== id; }));
        frDraw();
        toast("Unblocked. The old friendship had expired; meet by chance to reconnect.");
      }
    });
  }

  function findStranger() {
    gen++;
    ensureSocket();
    setState("searching");
    if (socket.connected) socket.emit("newMatch", matchPayload());
    else socket.connect();  // a manually disconnected socket never auto-reconnects
    // once it opens, the "connect" handler emits newMatch (state is already "searching").
  }

  /* ================= screens ================= */
  function show(name) {
    Object.keys(screens).forEach(function (key) { screens[key].hidden = key !== name; });
    document.documentElement.classList.toggle("in-chat", name === "chat" && !IOS);
    if (name !== "chat") iosKb(false);
    window.scrollTo(0, 0);
    fitView();
  }

  document.querySelectorAll("[data-go]").forEach(function (el) {
    el.addEventListener("click", function () { show(el.getAttribute("data-go")); });
  });

  /* Phone keyboard: the chat fills exactly the visible part of the screen. */
  var vv = window.visualViewport;
  function fitView() {
    var cl = document.documentElement.classList;
    if (!vv || !(cl.contains("in-chat") || cl.contains("ios-kb"))) return;
    var box = messagesEl;
    var pinned = box && box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    var st = document.documentElement.style;
    if (!IOS && window.scrollY) window.scrollTo(0, 0);
    st.setProperty("--vvh", Math.round(vv.height) + "px");
    st.setProperty("--vvt", Math.round(vv.offsetTop) + "px");
    if (pinned) box.scrollTop = box.scrollHeight;
  }
  var fitUntil = 0;
  function fitSoon() {
    var go = !fitUntil;
    fitUntil = Date.now() + 1200;
    if (!go) return;
    (function loop() {
      fitView();
      if (Date.now() < fitUntil) requestAnimationFrame(loop);
      else fitUntil = 0;
    })();
  }
  var iosKbTimer = 0;
  function iosKb(on) {
    clearTimeout(iosKbTimer);
    var cl = document.documentElement.classList;
    if (on) {
      if (!IOS || !vv || screens.chat.hidden) return;
      cl.add("ios-kb");
      fitSoon();
      return;
    }
    if (!cl.contains("ios-kb")) return;
    cl.remove("ios-kb");
    document.documentElement.style.removeProperty("--vvh");
    document.documentElement.style.removeProperty("--vvt");
    if (window.scrollY) window.scrollTo(0, 0);
  }
  if (IOS) {
    input.addEventListener("focus", function () { iosKb(true); });
    input.addEventListener("blur", function () {
      clearTimeout(iosKbTimer);
      iosKbTimer = setTimeout(function () { if (document.activeElement !== input) iosKb(false); }, 350);
    });
  }
  if (vv) {
    vv.addEventListener("resize", fitSoon);
    vv.addEventListener("scroll", fitSoon);
    window.addEventListener("resize", fitSoon);
    window.addEventListener("orientationchange", fitSoon);
    document.addEventListener("focusin", fitSoon);
    document.addEventListener("focusout", fitSoon);
  }

  /* ================= 18+ gate ================= */
  var chkAgree = $("chk-agree");
  var gateSubmit = $("gate-submit");
  var gateError = $("gate-error");
  function updateGate() { gateSubmit.disabled = !chkAgree.checked; }
  chkAgree.addEventListener("change", updateGate);

  var startGroup = $("start-group");
  function startClicked() {
    if (startGroup.classList.contains("is-loading")) return;
    startGroup.classList.add("is-loading");
    startGroup.querySelector(".start-label").textContent = "Connecting...";
    setTimeout(function () {
      chkAgree.checked = false;
      gateError.hidden = true;
      updateGate();
      show("gate");
      startGroup.classList.remove("is-loading");
      startGroup.querySelector(".start-label").textContent = "Start chatting";
    }, 750);
  }
  $("start-btn").addEventListener("click", startClicked);
  $("start-arrow").addEventListener("click", startClicked);

  $("gate-form").addEventListener("submit", function (e) {
    e.preventDefault();
    if (gateSubmit.disabled) return;
    gateError.hidden = true;
    show("chat");
    findStranger();
  });

  /* ================= messages ================= */
  var BN = /[\u0980-\u09FF]/;
  function addMessage(kind, text, alert, reply) {
    var el = document.createElement("div");
    el.className = "msg msg-" + kind + (alert ? " is-alert" : "");
    if (kind !== "system" && BN.test(text)) { el.classList.add("is-bn"); el.lang = "bn"; }
    if (kind === "system") {
      el.textContent = text;
    } else {
      if (reply) { el.appendChild(quoteEl(reply)); el._reply = reply.id; }
      var t = document.createElement("span");
      t.className = "txt";
      t.textContent = text;
      el.appendChild(t);
    }
    appendBubble(el);
    return el;
  }

  function appendBubble(el) {
    var nearBottom = messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 80;
    messagesEl.appendChild(el);
    if (!el.classList.contains("msg-them") || nearBottom) messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  function showSearching() {
    messagesEl.textContent = "";
    var box = document.createElement("div");
    box.className = "searching";
    box.innerHTML = '<div class="logo" aria-hidden="true"><span class="dot dot-a"></span><span class="dot dot-b"></span></div>';
    var p = document.createElement("p");
    var pick = window.OInterests ? OInterests.pick() : null;
    if (pick) {
      var nm = OInterests.labels();
      if (nm.length) {
        p.textContent = "Looking for someone who likes " + nm.slice(0, 2).join(", ") + (nm.length > 2 ? " and more" : "") + (pick.un ? " or goes to your campus" : "") + "...";
      } else {
        p.textContent = "Looking for someone from your campus...";
      }
    } else {
      p.textContent = scope === "bd" ? "Looking for someone in Bangladesh to chat with..." : "Looking for someone to chat with...";
    }
    box.appendChild(p);
    // After a few seconds with nobody sharing the interests, the server relaxes
    // the search to anyone: say so, exactly like the reference site.
    if (pick) {
      var myGen = gen;
      setTimeout(function () {
        if (myGen === gen && state === "searching" && p.isConnected) {
          p.textContent = "No exact match yet, matching randomly...";
        }
      }, 8000);
    }
    var cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "btn btn-ghost";
    cancel.textContent = "Cancel";
    cancel.addEventListener("click", goHome);
    box.appendChild(cancel);
    messagesEl.appendChild(box);
  }

  /* Match by interests: "Matched! ..." under the first line, and one first
     question to tap. Only what both picked is shown, never the stranger's
     other picks. A same-campus match also gets a safety note. Campus-only
     matches (no shared interests) show "Matched! Same campus (NSU)". */
  function showShared(sh, su) {
    if (!window.OInterests) return;
    var hasSh = Array.isArray(sh) && sh.length;
    if (!hasSh && !su) return;
    var text = OInterests.matchText(sh || [], su);
    if (!text) return;
    var line = document.createElement("div");
    line.className = "msg msg-system msg-it";
    var b = document.createElement("b");
    b.textContent = text;
    line.appendChild(b);
    var q = OInterests.starter(sh);
    if (q) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "it-starter";
      btn.textContent = "Try: " + q;
      btn.addEventListener("click", function () {
        if (state !== "connected") return;
        input.value = q;
        autoGrow();
        sendBtn.disabled = state !== "connected" || !input.value.trim();
        input.focus();
        btn.remove();
      });
      line.appendChild(btn);
    }
    if (su) {
      var safe = document.createElement("span");
      safe.className = "it-safe";
      safe.textContent = "Same campus: keep your department, hall and name to yourself until you trust them.";
      line.appendChild(safe);
    }
    appendBubble(line);
  }

  /* ================= states ================= */
  var STATUS = {
    searching: "Looking for a stranger...",
    connected: "Chatting with a stranger",
    left: "Stranger left",
    ended: "Chat ended"
  };
  function refreshStatus() { if (STATUS[state]) statusEl.textContent = STATUS[state]; }

  /* Stranger's country: a flag and the name in the header when the two people are
     in different countries (same as twostrangers.bd). The country comes from the
     server's check of the connection, so a VPN shows the VPN's country. "UN"
     (not found) is treated as no country. */
  var peer = { pc: "", mc: "" };
  function flagOf(cc) {
    return /^[A-Z]{2}$/.test(cc) ? String.fromCodePoint(127397 + cc.charCodeAt(0), 127397 + cc.charCodeAt(1)) : "";
  }
  function countryName(cc) {
    try { return new Intl.DisplayNames(["en"], { type: "region" }).of(cc) || cc; } catch (e) { return cc; }
  }
  function cleanCc(cc) { cc = String(cc || "").toUpperCase(); return /^[A-Z]{2}$/.test(cc) && cc !== "UN" ? cc : ""; }
  function showPeer(pc, mc, announce) {
    pc = cleanCc(pc);
    mc = cleanCc(mc);
    peer = { pc: pc, mc: mc };
    var el = $("peer-cc");
    if (!el) return;
    var on = !!pc && pc !== mc;
    el.hidden = !on;
    if (!on) return;
    el.textContent = "";
    var f = document.createElement("span");
    f.className = "flag"; f.setAttribute("aria-hidden", "true"); f.textContent = flagOf(pc);
    el.appendChild(f);
    el.appendChild(document.createTextNode("From " + countryName(pc)));
    if (!announce) return;
    // One short line with the flag; the country name is in the header pill.
    var line = document.createElement("div");
    line.className = "msg msg-system msg-country";
    line.appendChild(document.createTextNode("Connected to a stranger "));
    var f2 = document.createElement("span");
    f2.className = "flag"; f2.setAttribute("role", "img"); f2.setAttribute("aria-label", "from " + countryName(pc));
    f2.title = countryName(pc); f2.textContent = flagOf(pc);
    line.appendChild(f2);
    var first = messagesEl.querySelector(".msg-system");
    if (first) messagesEl.replaceChild(line, first); else messagesEl.appendChild(line);
  }

  /* Who do you want to meet (same as twostrangers.bd): anyone worldwide, or only people in
     Bangladesh (the server knows the country from the connection). Remembered in this
     browser. "Only Bangladesh" meets only people whose connection is in Bangladesh. */
  var scope = "all";
  try { if (localStorage.getItem("ts_scope") === "bd") scope = "bd"; } catch (e) { /* ignore */ }
  function paintScope() {
    document.querySelectorAll('input[name="scope"]').forEach(function (r) { r.checked = r.value === scope; });
    STATUS.searching = scope === "bd" ? "Looking for a stranger in Bangladesh..." : "Looking for a stranger...";
  }
  document.querySelectorAll('input[name="scope"]').forEach(function (r) {
    r.addEventListener("change", function () {
      if (!r.checked) return;
      scope = r.value === "bd" ? "bd" : "all";
      try { localStorage.setItem("ts_scope", scope); } catch (e) { /* ignore */ }
      paintScope();
    });
  });
  // The matchmaking filters sent with every search: matchCountry "BD" = only
  // Bangladesh, "" = anyone worldwide. When match-by-interests is turned on, the
  // pick (any number of interest ids and an optional university) rides along;
  // the server then prefers someone who fits them. Without picks you meet
  // anyone, as usual.
  function matchPayload() {
    var p = { matchCountry: scope === "bd" ? "BD" : "" };
    var pick = window.OInterests ? OInterests.pick() : null;
    if (pick) { p.it = pick.it; if (pick.un) p.un = pick.un; }
    return p;
  }
  paintScope();

  function setState(next, opts) {
    opts = opts || {};
    state = next;
    var hadPartner = next === "connected" || next === "left" || next === "ended";

    typingEl.hidden = true;
    disarmNext();
    hideBanner();
    closeReactBar();
    cancelReply();
    cancelEdit();
    if (next === "searching" || next === "connected") msgEls = {};
    if (next === "searching") { chatFriendId = ""; STATUS.connected = "Chatting with a stranger"; frDrop(); }
    statusEl.classList.toggle("is-searching", next === "searching");
    refreshStatus();

    if (next === "searching") {
      showPeer("", "");
      showSearching();
    } else if (next === "connected") {
      messagesEl.textContent = "";
      addMessage("system", chatFriendId
        ? "You are chatting with your friend " + frNameOf(chatFriendId) + "."
        : "You are now chatting with a stranger. Say hi!");
    } else if (next === "left") {
      addMessage("system", chatFriendId ? frNameOf(chatFriendId) + " left the chat." : "Stranger left the chat.", true);
      addEndCard();
    } else if (next === "ended") {
      addMessage("system", opts.note || "You ended the chat.");
      addEndCard();
    }
    if (next === "left" || next === "ended") { chatFriendId = ""; frDrop(); }

    var live = next === "connected";
    input.disabled = !live;
    sendBtn.disabled = !live || !input.value.trim();
    btnAttach.disabled = !live;
    btnNext.disabled = next === "searching";
    btnReport.disabled = !hadPartner;
    btnBlock.disabled = !hadPartner;
    btnEnd.querySelector(".mi-label").textContent = next === "searching" ? "Cancel search" : live ? "End chat" : "Back to home";
    if (!live) input.value = "";
    autoGrow();
    paintReceipt();
  }

  function addEndCard() {
    var card = document.createElement("div");
    card.className = "end-card card";
    var p = document.createElement("p");
    p.textContent = "Chat over. Talk to someone new?";
    var row = document.createElement("div");
    row.className = "row";
    var home = document.createElement("button");
    home.type = "button"; home.className = "btn btn-ghost"; home.textContent = "Home";
    home.addEventListener("click", goHome);
    var again = document.createElement("button");
    again.type = "button"; again.className = "btn btn-primary"; again.textContent = "New chat";
    again.addEventListener("click", findStranger);
    row.appendChild(home); row.appendChild(again);
    card.appendChild(p); card.appendChild(row);
    messagesEl.appendChild(card);
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  function endChat(note) {
    gen++;
    if (socket) {
      if (socket.connected) {
        // Tell the server to leave the chat and the queue. People who have
        // friends keep the connection open (so friends see them online);
        // everyone else closes it, as before.
        socket.emit("endChat");
      }
      if (!frKeepSocket()) socket.disconnect();
    }
    setState("ended", { note: note });
  }

  function goHome() {
    gen++;
    if (socket) {
      if (socket.connected) socket.emit("endChat");
      if (!frKeepSocket()) socket.disconnect();
    }
    state = "idle";
    show("home");
    pollOnline();
    frHome();
  }

  /* ================= Next: tap twice (or Esc twice) ================= */
  var armedUntil = 0;
  var armTimer = null;
  function armNext() {
    armedUntil = Date.now() + 3000;
    btnNext.classList.add("is-armed");
    btnNext.textContent = "Sure?";
    btnNext.setAttribute("aria-label", "Tap again to skip to the next stranger");
    clearTimeout(armTimer);
    armTimer = setTimeout(disarmNext, 3000);
  }
  function disarmNext() {
    armedUntil = 0;
    clearTimeout(armTimer);
    btnNext.classList.remove("is-armed");
    btnNext.textContent = "Next";
    btnNext.setAttribute("aria-label", "Next stranger");
  }
  function nextPressed(byKey) {
    if (btnNext.disabled) return;
    if (state === "connected" && Date.now() > armedUntil) {
      armNext();
      if (byKey) toast("Really disconnect? Press Esc again for the next stranger.");
      return;
    }
    disarmNext();
    findStranger();
  }
  btnNext.addEventListener("click", function () { nextPressed(false); });
  window.addEventListener("keydown", function (e) {
    if (e.key !== "Escape" || screens.chat.hidden || state === "searching" || state === "idle") return;
    if (!menu.hidden || document.querySelector("dialog[open]")) return;
    if (editBar && !editBar.hidden) { cancelEdit(); return; }   // Esc first cancels an edit
    if (replyBar && !replyBar.hidden) { cancelReply(); return; }  // then closes the reply bar
    e.preventDefault();
    nextPressed(true);
  }, true);

  /* ================= chat options menu ================= */
  var menuBtn = $("menu-btn");
  var menu = $("chat-menu");
  function setMenu(open) {
    menu.hidden = !open;
    menuBtn.setAttribute("aria-expanded", open ? "true" : "false");
    if (open) { var first = menu.querySelector("button:not(:disabled)"); if (first) first.focus(); }
  }
  menuBtn.addEventListener("click", function (e) { e.stopPropagation(); setMenu(menu.hidden); });
  menu.addEventListener("click", function (e) {
    var b = e.target.closest("button");
    if (b && !b.classList.contains("theme-switch")) setMenu(false);
  });
  document.addEventListener("click", function (e) {
    if (!menu.hidden && !e.target.closest(".menu-wrap")) setMenu(false);
  });
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && !menu.hidden) { setMenu(false); menuBtn.focus(); }
  });

  btnEnd.addEventListener("click", function () {
    if (state === "connected") endChat();
    else goHome();
  });

  /* ================= composer ================= */
  function autoGrow() {
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 120) + "px";
  }

  var composing = false;
  input.addEventListener("compositionstart", function () { composing = true; });
  input.addEventListener("compositionend", function () { composing = false; });
  var touchKeys = window.matchMedia && matchMedia("(pointer: coarse)").matches;
  function clearInput() {
    if (composing || touchKeys) {
      input.blur(); input.value = ""; input.focus();
      composing = false;
    } else {
      input.value = "";
    }
  }

  function markBanglaInput() { /* kept for parity with the original look */ }

  input.addEventListener("input", function () {
    input.classList.toggle("is-bn", BN.test(input.value));
    sendBtn.disabled = state !== "connected" || !input.value.trim();
    autoGrow();
    var now = Date.now();
    if (state === "connected" && input.value.trim() && now - lastTypingSent > 2000 && socket) {
      lastTypingSent = now;
      socket.emit("typing", true);
    }
  });
  setInterval(function () {
    if (state === "connected" && lastTypingSent && Date.now() - lastTypingSent > 1400 && socket) {
      socket.emit("typing", false);
      lastTypingSent = 0;
    }
  }, 700);

  input.addEventListener("keydown", function (e) {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      $("composer").requestSubmit();
    }
  });

  $("composer").addEventListener("submit", function (e) {
    e.preventDefault();
    var text = input.value.trim();
    if (state !== "connected" || !text || !socket) return;
    // Saving an edit: swap the text on both screens instead of sending a new message.
    if (editing) {
      var et = editing;
      if (textOf(et.el) !== text) {
        socket.emit("messageEdit", { id: et.id, text: text });
        setMsgText(et.el, text);
        markEdited(et.el);
      }
      cancelEdit();
      input.focus();
      return;
    }
    var payload = { text: text, id: newId() };
    if (replyTo) payload.reply = { id: replyTo.id, who: replyTo.who, text: shortText(replyTo.text, 120) };
    socket.emit("chatMessage", payload);
    var mine = addMessage("me", text, false, replyTo);
    setId(mine, payload.id);
    cancelReply();
    sound("send");
    clearInput();
    sendBtn.disabled = true;
    lastTypingSent = 0;
    if (socket) socket.emit("typing", false);
    autoGrow();
    input.focus();
    paintReceipt();
  });

  /* ================= read receipts (visibility-aware) ================= */
  var lastSeenEmit = 0;
  var seenPending = false;
  var seenTimeout = null;
  function notifySeen() {
    if (document.visibilityState === "visible") {
      seenPending = false;
      var now = Date.now();
      var wait = Math.max(0, 400 - (now - lastSeenEmit));
      clearTimeout(seenTimeout);
      seenTimeout = setTimeout(function () {
        lastSeenEmit = Date.now();
        if (socket) socket.emit("message-seen");
      }, wait);
    } else {
      seenPending = true;
    }
  }
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "visible" && seenPending) {
      seenPending = false;
      clearTimeout(seenTimeout);
      seenTimeout = setTimeout(function () {
        lastSeenEmit = Date.now();
        if (socket) socket.emit("message-seen");
      }, 150);
    }
  });

  /* A small "Sent" or "Seen" line under my latest message. */
  var receiptEl = document.createElement("div");
  receiptEl.className = "receipt";
  function paintReceipt() {
    var mine = messagesEl.querySelectorAll(".msg-me");
    var last = mine[mine.length - 1];
    if (!last || (state !== "connected" && state !== "left" && state !== "ended")) { receiptEl.remove(); return; }
    var seen = last.classList.contains("is-seen");
    receiptEl.textContent = seen ? "Seen" : "Sent";
    receiptEl.classList.toggle("is-seen", seen);
    if (receiptEl.previousElementSibling !== last) last.after(receiptEl);
  }

  /* ================= reactions and replies (Messenger-style) ================= */
  var EMOJI = { laugh: "\uD83D\uDE02", heart: "\uD83E\uDD0D", wow: "\uD83D\uDE2E", sad: "\uD83D\uDE22", angry: "\uD83D\uDE20", fire: "\uD83D\uDD25", like: "\uD83D\uDC4D", rofl: "\uD83E\uDD23" };
  var EMOJI_ORDER = ["laugh", "heart", "wow", "sad", "angry", "like"];

  var msgSeq = 0;
  var msgEls = {};                  // id -> message element currently on screen
  function newId() { return "m" + (++msgSeq) + "-" + Math.random().toString(36).slice(2, 7); }

  function setId(el, id) {
    el.setAttribute("data-id", String(id));
    if (!el.querySelector(".reply-btn")) {
      var rb = document.createElement("button");
      rb.type = "button";
      rb.className = "reply-btn";
      rb.tabIndex = -1;
      rb.title = "Reply";
      rb.setAttribute("aria-label", "Reply");
      rb.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M10 9V5l-7 7 7 7v-4.1c5 0 8.5 1.6 11 5.1-1-5-4-10-11-11z" fill="currentColor"/></svg>';
      el.appendChild(rb);
    }
    el.tabIndex = 0;  // keyboard users can reach the message and press Enter to react
    msgEls[id] = el;
  }

  function shortText(t, max) {
    t = String(t || "").replace(/\s+/g, " ").trim();
    return t.length > max ? t.slice(0, max - 1) + "\u2026" : t;
  }
  function whoOf(el) { return el.classList.contains("msg-me") ? "You" : "Stranger"; }
  function flipWho(w) { return w === "You" ? "Stranger" : "You"; }
  function flipReply(r) { return { id: r.id, who: flipWho(r.who), text: r.text }; }

  /* Text of a message for quotes and the reply bar (a file quotes its name). */
  function textOf(el) {
    var t = el.querySelector(".txt");
    if (t) return t.textContent;
    var fc = el.querySelector(".file-chip span");
    if (fc) return fc.textContent;
    var img = el.querySelector("img.media, video.media");
    if (img) return (img.alt && img.alt !== "") ? img.alt : "Photo";
    return "Message";
  }

  /* Change the text of an existing message, keeping its quote, reactions
     and reply button intact (message editing). */
  function setMsgText(el, text) {
    var t = el.querySelector(".txt");
    if (!t) return false;
    t.textContent = text;
    if (BN.test(text)) { el.classList.add("is-bn"); el.lang = "bn"; }
    return true;
  }
  /* The small "Edited" marker under the text, same as Messenger. */
  function markEdited(el) {
    if (el.querySelector(".edited-mark")) return;
    var t = el.querySelector(".txt");
    if (!t) return;
    var m = document.createElement("span");
    m.className = "edited-mark";
    m.textContent = "Edited";
    t.parentNode.insertBefore(m, t.nextSibling);
  }

  /* The small quote shown inside a reply. */
  function quoteEl(reply) {
    var q = document.createElement("span");
    q.className = "quote";
    q.setAttribute("data-to", String(reply.id));
    var src = msgEls[reply.id];
    var who = document.createElement("b");
    who.textContent = src ? whoOf(src) : (reply.who || "Message");
    q.appendChild(who);
    var t = document.createElement("span");
    t.textContent = shortText(src ? textOf(src) : (reply.text || ""), 120);
    if (t.textContent && BN.test(t.textContent)) t.lang = "bn";
    q.appendChild(t);
    return q;
  }

  /* ---- reply: the bar above the composer ---- */
  var replyBar = $("reply-bar");
  var replyTo = null;   // { id, who, text } while a reply is being composed

  function startReply(el) {
    if (!el || state !== "connected") return;
    var id = el.getAttribute("data-id");
    if (!id) return;
    replyTo = { id: id, who: whoOf(el), text: textOf(el) };
    $("reply-who").textContent = "Replying to " + (whoOf(el) === "You" ? "yourself" : "Stranger");
    $("reply-text").textContent = shortText(replyTo.text, 120);
    replyBar.hidden = false;
    closeReactBar();
    input.focus();
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }
  function cancelReply() {
    replyTo = null;
    if (replyBar) replyBar.hidden = true;
  }
  $("reply-x").addEventListener("click", function () { cancelReply(); input.focus(); });

  /* ---- edit your own message: the amber bar above the composer ---- */
  var editBar = $("edit-bar");
  var editing = null;   // { id, el } while a message is being edited

  function startEdit(el) {
    if (!el || state !== "connected") return;
    var id = el.getAttribute("data-id");
    if (!id || !el.classList.contains("msg-me") || !el.querySelector(".txt")) return;
    editing = { id: id, el: el };
    closeReactBar();
    cancelReply();
    $("edit-text").textContent = shortText(textOf(el), 120);
    editBar.hidden = false;
    input.value = textOf(el);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.focus();
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }
  function cancelEdit() {
    if (!editing) return;
    editing = null;
    if (editBar) editBar.hidden = true;
    clearInput();
    sendBtn.disabled = state !== "connected" || !input.value.trim();
    autoGrow();
  }
  $("edit-x").addEventListener("click", function () { cancelEdit(); input.focus(); });

  /* Swipe a message to the right on a phone. A short swipe does nothing; scrolling still works. */
  var swipe = null;
  messagesEl.addEventListener("pointerdown", function (e) {
    if (e.pointerType === "mouse" || state !== "connected") return;
    var el = e.target.closest(".msg[data-id]");
    if (el) swipe = { el: el, x: e.clientX, y: e.clientY, dx: 0, on: false, id: e.pointerId };
  });
  messagesEl.addEventListener("pointermove", function (e) {
    if (!swipe || e.pointerId !== swipe.id) return;
    var dx = e.clientX - swipe.x, dy = e.clientY - swipe.y;
    if (!swipe.on) {
      if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) { swipe = null; return; }
      if (dx > 12 && dx > Math.abs(dy) * 1.5) { swipe.on = true; swipe.el.classList.add("is-swiping"); closeReactBar(); }
      else return;
    }
    swipe.dx = Math.max(0, Math.min(dx - 12, 80));
    swipe.el.style.transform = "translateX(" + swipe.dx + "px)";
    swipe.el.classList.toggle("swipe-ready", swipe.dx >= 56);
  });
  function endSwipe() {
    if (!swipe) return;
    var s = swipe;
    swipe = null;
    if (!s.on) return;
    s.el.classList.remove("is-swiping", "swipe-ready");
    s.el.style.transform = "";
    s.el._swiped = Date.now();  // the tap that ends a swipe does not open the emoji bar
    if (s.dx >= 56) {
      startReply(s.el);
      try { if (navigator.vibrate) navigator.vibrate(10); } catch (x) { /* not supported */ }
    }
  }
  messagesEl.addEventListener("pointerup", endSwipe);
  messagesEl.addEventListener("pointercancel", endSwipe);

  /* ---- reactions: the emoji badge under a message ---- */
  function setReacts(el, react) {
    react = react || {};
    el._react = { me: EMOJI[react.me] ? react.me : null, them: EMOJI[react.them] ? react.them : null };
    var box = el.querySelector(".reacts");
    var list = [];
    if (el._react.them) list.push(el._react.them);
    if (el._react.me) list.push(el._react.me);
    if (!list.length) {
      if (box) box.remove();
      el.classList.remove("has-react");
      return;
    }
    if (!box) {
      box = document.createElement("span");
      box.className = "reacts";
      el.appendChild(box);
    }
    var txt = list.length === 2 && list[0] === list[1] ? EMOJI[list[0]] + "2" : list.map(function (k) { return EMOJI[k]; }).join("");
    if (box.textContent !== txt) {
      box.textContent = txt;
      // Pop the new reaction in (CSS animation, replayed by removing and adding the class).
      box.classList.remove("is-pop"); void box.offsetWidth; box.classList.add("is-pop");
    }
    box.title = (el._react.me ? "You: " + EMOJI[el._react.me] : "") + (el._react.me && el._react.them ? ", " : "") + (el._react.them ? "Stranger: " + EMOJI[el._react.them] : "");
    el.classList.add("has-react");
  }

  /* Tap a message to react. Tap the same emoji again to remove it. */
  var reactBar = document.createElement("div");
  reactBar.className = "react-bar";
  reactBar.setAttribute("role", "menu");
  reactBar.hidden = true;
  var reactTarget = null;
  EMOJI_ORDER.forEach(function (k) {
    var b = document.createElement("button");
    b.type = "button";
    b.setAttribute("role", "menuitem");
    b.setAttribute("data-react", k);
    b.setAttribute("aria-label", "React " + k);
    b.textContent = EMOJI[k];
    reactBar.appendChild(b);
  });
  // Edit your own text message (Messenger-style), next to Reply.
  var barEdit = document.createElement("button");
  barEdit.type = "button";
  barEdit.className = "bar-edit";
  barEdit.setAttribute("role", "menuitem");
  barEdit.setAttribute("aria-label", "Edit message");
  barEdit.title = "Edit";
  barEdit.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M4 20h4l10.5-10.5a2.12 2.12 0 0 0-3-3L5 17v3z" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  reactBar.appendChild(barEdit);
  // Reply sits at the end of the same bar, so a click or tap on a message offers both.
  var barReply = document.createElement("button");
  barReply.type = "button";
  barReply.className = "bar-reply";
  barReply.setAttribute("role", "menuitem");
  barReply.setAttribute("aria-label", "Reply");
  barReply.title = "Reply";
  barReply.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M10 9V5l-7 7 7 7v-4.1c5 0 8.5 1.6 11 5.1-1-5-4-10-11-11z" fill="currentColor"/></svg>';
  reactBar.appendChild(barReply);
  document.body.appendChild(reactBar);

  function closeReactBar() { reactBar.hidden = true; reactTarget = null; }

  /* Opens (or closes, if already open) the emoji bar above a message. */
  function openReactBar(el, byKeyboard) {
    if (reactTarget === el) { closeReactBar(); if (byKeyboard) el.focus(); return; }
    reactTarget = el;
    // Edit is offered only for your own TEXT messages in this chat.
    barEdit.hidden = !(el.classList.contains("msg-me") && el.querySelector(".txt") && el.getAttribute("data-id"));
    var mine = el._react && el._react.me;
    reactBar.querySelectorAll("button").forEach(function (b) {
      b.classList.toggle("on", b.getAttribute("data-react") === mine);
    });
    reactBar.hidden = false;
    var r = el.getBoundingClientRect();
    var w = reactBar.offsetWidth, h = reactBar.offsetHeight;
    var left = el.classList.contains("msg-me") ? r.right - w : r.left;
    left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
    var top = r.top - h - 8;
    if (top < 8) top = r.bottom + 8;
    reactBar.style.left = left + "px";
    reactBar.style.top = top + "px";
    if (byKeyboard) (reactBar.querySelector("button.on") || reactBar.querySelector("button")).focus();
  }

  /* Keyboard inside the bar: arrows move, Escape goes back to the message, Tab away closes it. */
  reactBar.addEventListener("keydown", function (e) {
    var btns = Array.prototype.slice.call(reactBar.querySelectorAll("button"));
    var i = btns.indexOf(document.activeElement);
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      btns[(i + (e.key === "ArrowRight" ? 1 : btns.length - 1)) % btns.length].focus();
    } else if (e.key === "Escape") {
      e.stopPropagation();
      var el = reactTarget;
      closeReactBar();
      if (el) el.focus();
    }
  });
  reactBar.addEventListener("focusout", function (e) {
    if (!reactBar.hidden && (!e.relatedTarget || !reactBar.contains(e.relatedTarget))) closeReactBar();
  });

  reactBar.addEventListener("click", function (e) {
    if (e.target.closest(".bar-reply")) {
      e.stopPropagation();
      var target = reactTarget;
      closeReactBar();
      startReply(target);
      return;
    }
    if (e.target.closest(".bar-edit")) {
      e.stopPropagation();
      var target2 = reactTarget;
      closeReactBar();
      startEdit(target2);
      return;
    }
    var b = e.target.closest("button[data-react]");
    if (!b || !reactTarget) return;
    e.stopPropagation();
    var el = reactTarget;
    closeReactBar();
    if (e.detail === 0) el.focus();  // chosen with the keyboard: go back to the message
    var old = el._react || {};
    var pick = b.getAttribute("data-react");
    var next = old.me === pick ? "" : pick;
    setReacts(el, { me: next || null, them: old.them });
    if (socket && socket.connected) socket.emit("messageReaction", { id: el.getAttribute("data-id"), emoji: next });
  });

  document.addEventListener("click", function (e) {
    if (!reactBar.hidden && !e.target.closest(".react-bar")) closeReactBar();
  });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape") closeReactBar(); });
  messagesEl.addEventListener("scroll", closeReactBar, { passive: true });
  window.addEventListener("resize", closeReactBar);

  /* Click a message to react; click a quote to jump to it; the reply button replies. */
  messagesEl.addEventListener("click", function (e) {
    var q = e.target.closest(".quote");
    if (q) {
      e.stopPropagation();
      var to = msgEls[q.getAttribute("data-to")];
      if (to) {
        to.scrollIntoView({ block: "center", behavior: "smooth" });
        to.classList.remove("is-flash"); void to.offsetWidth; to.classList.add("is-flash");
      }
      return;
    }
    var rb = e.target.closest(".reply-btn");
    if (rb) { e.stopPropagation(); startReply(rb.closest(".msg[data-id]")); return; }
    var el = e.target.closest(".msg[data-id]");
    if (!el || state !== "connected") return;
    if (el._swiped && Date.now() - el._swiped < 500) return;
    var sel = window.getSelection && String(window.getSelection());
    if (sel) return;
    if (e.target.closest("video, audio, a, img, .file-chip")) return;  // keep media and links natural
    e.stopPropagation();
    openReactBar(el, false);
  });

  /* Keyboard: R replies to the focused message, Enter or Space opens the emoji bar. */
  messagesEl.addEventListener("keydown", function (e) {
    var el = e.target;
    if ((e.key === "r" || e.key === "R") && el.matches && el.matches(".msg[data-id]") && state === "connected" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      startReply(el);
      return;
    }
    if ((e.key !== "Enter" && e.key !== " ") || !el.matches || !el.matches(".msg[data-id]") || state !== "connected") return;
    e.preventDefault();
    openReactBar(el, true);
  });

  /* ================= file attachments ================= */
  btnAttach.addEventListener("click", function () { fileInput && fileInput.click(); });

  fileInput.addEventListener("change", function () {
    var file = fileInput.files && fileInput.files[0];
    if (!file) return;
    if (state !== "connected" || !socket) { fileInput.value = ""; return; }
    if (file.size > MAX_FILE_MB * 1024 * 1024) {
      if (!confirm("File is large (over " + MAX_FILE_MB + " MB) and may take time to send. Continue?")) {
        fileInput.value = "";
        return;
      }
    }
    var reader = new FileReader();
    reader.onload = function () {
      var arrayBuffer = reader.result;
      var fid = newId();
      socket.emit("chatMessage", {
        file: { name: file.name, type: file.type, size: file.size, data: arrayBuffer },
        id: fid
      });
      var url = URL.createObjectURL(new Blob([arrayBuffer], { type: file.type }));
      var fel = addFileMessage("me", { name: file.name, type: file.type, size: file.size, url: url });
      setId(fel, fid);
      sound("send");
      paintReceipt();
    };
    reader.onerror = function () { toast("Could not read the file."); };
    reader.readAsArrayBuffer(file);
    fileInput.value = "";
  });

  function receiveFile(f, id) {
    try {
      var blob = new Blob([f.data], { type: f.type });
      var url = URL.createObjectURL(blob);
      var el = addFileMessage("them", { name: f.name, type: f.type, size: f.size, url: url });
      if (id) setId(el, id);
    } catch (e) {
      addMessage("system", "Stranger sent a file, but it could not be shown.", true);
    }
  }

  function addFileMessage(kind, f) {
    var el = document.createElement("div");
    el.className = "msg msg-" + kind;
    if (BN.test(f.name)) { el.classList.add("is-bn"); el.lang = "bn"; }
    var body = document.createElement("div");
    body.className = "file-attachment";

    if (f.type && f.type.indexOf("image/") === 0) {
      var img = document.createElement("img");
      img.className = "media";
      img.src = f.url; img.alt = f.name;
      img.addEventListener("click", function () { viewFullscreen(f.url, f.name, "image"); });
      body.appendChild(img);
    } else if (f.type && f.type.indexOf("video/") === 0) {
      var v = document.createElement("video");
      v.className = "media"; v.src = f.url; v.controls = true; v.playsInline = true;
      v.addEventListener("click", function (e) { if (e.target === v) viewFullscreen(f.url, f.name, "video"); });
      body.appendChild(v);
    } else if (f.type === "application/pdf") {
      var pa = document.createElement("a");
      pa.className = "file-chip";
      pa.href = "#";
      pa.innerHTML = "&#128196; <span></span>";
      pa.querySelector("span").textContent = f.name;
      pa.addEventListener("click", function (e) { e.preventDefault(); viewFullscreen(f.url, f.name, "pdf"); });
      body.appendChild(pa);
    } else {
      var a = document.createElement("a");
      a.className = "file-chip";
      a.href = f.url; a.download = f.name;
      a.innerHTML = "&#128206; <span></span>";
      a.querySelector("span").textContent = f.name + " (" + (f.size / 1024 / 1024).toFixed(2) + " MB)";
      body.appendChild(a);
    }
    el.appendChild(body);
    appendBubble(el);
    return el;
  }

  /* Fullscreen viewer for images, videos and PDFs. */
  function viewFullscreen(url, name, kind) {
    var old = document.querySelector(".fs-viewer");
    if (old) old.remove();
    var box = document.createElement("div");
    box.className = "fs-viewer";
    var close = document.createElement("button");
    close.type = "button";
    close.className = "fs-close";
    close.setAttribute("aria-label", "Close");
    close.innerHTML = "&times;";
    close.addEventListener("click", function () { box.remove(); });
    box.appendChild(close);
    var label = document.createElement("p");
    label.className = "fs-name";
    label.textContent = name || "";
    box.appendChild(label);
    if (kind === "image") {
      var img = document.createElement("img");
      img.src = url; img.alt = name;
      box.appendChild(img);
    } else if (kind === "video") {
      var v = document.createElement("video");
      v.src = url; v.controls = true; v.autoplay = true; v.playsInline = true;
      box.appendChild(v);
      v.addEventListener("click", function (e) { e.stopPropagation(); });
    } else {
      var frame = document.createElement("iframe");
      frame.src = url;
      frame.title = name;
      box.appendChild(frame);
    }
    box.addEventListener("click", function (e) { if (e.target === box || e.target.classList.contains("fs-name")) box.remove(); });
    document.body.appendChild(box);
    var onEsc = function (e) { if (e.key === "Escape") { box.remove(); document.removeEventListener("keydown", onEsc, true); } };
    document.addEventListener("keydown", onEsc, true);
  }

  /* ================= report and block ================= */
  var dlgReport = $("dlg-report");
  var dlgBlock = $("dlg-block");
  document.querySelectorAll("[data-close]").forEach(function (el) {
    el.addEventListener("click", function () { el.closest("dialog").close(); });
  });
  btnReport.addEventListener("click", function () { if (!btnReport.disabled) dlgReport.showModal(); });
  dlgReport.addEventListener("close", function () {
    var reason = dlgReport.returnValue;
    dlgReport.returnValue = "";
    if (["spam", "harassment", "underage"].indexOf(reason) < 0) return;
    gen++;
    // A report also removes any friendship with this person (both sides).
    if (chatFriendId) frRemoveLocal(chatFriendId);
    if (socket && socket.connected) socket.emit("report", { reason: reason });
    btnReport.disabled = true;
    toast("Report noted. Finding someone new...");
    findStranger();
  });
  btnBlock.addEventListener("click", function () { if (!btnBlock.disabled) dlgBlock.showModal(); });
  dlgBlock.addEventListener("close", function () {
    if (dlgBlock.returnValue !== "block") return;
    dlgBlock.returnValue = "";
    gen++;
    // A block suspends the friendship (unblock from the friends sheet brings
    // them back) and stops any future matching while it stands.
    if (chatFriendId) frMoveToBlocked(chatFriendId);
    if (socket && socket.connected) socket.emit("block");
    btnBlock.disabled = true;
    toast("Chat ended. Finding someone new...");
    findStranger();
  });

  /* ================= online count ================= */
  function showOnline(n) {
    countTo($("online-count"), Math.max(n, 1));
    $("online").hidden = false;
    countTo($("home-online-count"), n);
    $("home-online").hidden = n < 1;
    $("home-online-word").textContent = n === 1 ? "stranger online now" : "strangers online now";
  }
  function countTo(el, n) {
    if (!el) return;
    var from = Number(el.getAttribute("data-n")) || 0;
    el.setAttribute("data-n", String(n));
    var fmt = function (v) { return v.toLocaleString("en-US"); };
    if (from === n || window.matchMedia("(prefers-reduced-motion: reduce)").matches) { el.textContent = fmt(n); return; }
    var start = performance.now();
    (function step(t) {
      var k = Math.min(1, (t - start) / 700);
      el.textContent = fmt(Math.round(from + (n - from) * (1 - Math.pow(1 - k, 3))));
      if (k < 1) requestAnimationFrame(step);
    })(start);
  }

  /* While the home screen is open, poll the REST endpoint (no socket needed). */
  function pollOnline() {
    fetch("/api/online-count", { cache: "no-store" }).then(function (r) { return r.json(); }).then(function (j) {
      if (typeof j.online === "number") showOnline(j.online);
    }).catch(function () { /* the chat header count comes from the socket */ });
  }
  pollOnline();
  setInterval(function () {
    if (document.hidden || !screens.home.hidden || !screens.gate.hidden) pollOnline();
  }, 10000);

  /* ================= connection banner ================= */
  var bannerEl = $("net-banner");
  var bannerTimer = null;
  function banner(kind) {
    var text = { connected: "Connected", lost: "Connection lost. Reconnecting...", back: "Back online" }[kind];
    if (!text || (kind === "back" && !bannerEl.classList.contains("is-lost"))) return;
    clearTimeout(bannerTimer);
    bannerEl.textContent = text;
    bannerEl.className = "net-banner is-" + kind;
    bannerEl.hidden = false;
    if (kind !== "lost") bannerTimer = setTimeout(hideBanner, 2200);
  }
  function hideBanner() { bannerEl.hidden = true; bannerEl.className = "net-banner"; }
  window.addEventListener("offline", function () { if (state === "searching" || state === "connected") banner("lost"); });

  /* ================= sounds ================= */
  var soundOn = false;
  try { soundOn = localStorage.getItem("ts_sound") === "on"; } catch (e) {}
  var audioCtx = null;
  var soundBtn = $("sound-btn");
  function paintSoundBtn() {
    soundBtn.setAttribute("aria-pressed", soundOn ? "true" : "false");
    soundBtn.querySelector(".mi-label").textContent = soundOn ? "Sound: on" : "Sound: off";
  }
  paintSoundBtn();
  soundBtn.addEventListener("click", function () {
    soundOn = !soundOn;
    try { localStorage.setItem("ts_sound", soundOn ? "on" : "off"); } catch (e) {}
    paintSoundBtn();
    if (soundOn) sound("send");
  });
  function unlockAudio() {
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!audioCtx) { try { audioCtx = new AC(); } catch (e) { return; } }
    if (audioCtx.state === "suspended") audioCtx.resume();
  }
  document.addEventListener("pointerdown", unlockAudio, { passive: true });
  document.addEventListener("keydown", unlockAudio);
  function tone(freq, start, dur, vol, type) {
    var t = audioCtx.currentTime + start;
    var osc = audioCtx.createOscillator();
    var gain = audioCtx.createGain();
    osc.type = type || "sine";
    osc.frequency.setValueAtTime(freq, t);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(vol, t + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }
  function sound(kind) {
    if (!soundOn || !audioCtx || audioCtx.state !== "running") return;
    if (kind === "send") { tone(660, 0, 0.09, 0.08); tone(990, 0.05, 0.1, 0.06); }
    else if (kind === "receive") { tone(880, 0, 0.14, 0.09); tone(1320, 0.09, 0.18, 0.07); }
    else if (kind === "typing") { tone(1200, 0, 0.04, 0.03, "triangle"); tone(1500, 0.07, 0.04, 0.025, "triangle"); }
    else if (kind === "match") { tone(523, 0, 0.12, 0.08); tone(659, 0.1, 0.12, 0.08); tone(784, 0.2, 0.2, 0.08); }
  }

  /* ================= light and dark mode ================= */
  function paintTheme() {
    var dark = document.documentElement.getAttribute("data-theme") === "dark";
    document.querySelectorAll(".theme-btn").forEach(function (b) {
      if (b.classList.contains("theme-switch")) b.setAttribute("aria-checked", dark ? "true" : "false");
      else b.setAttribute("aria-label", dark ? "Switch to light mode" : "Switch to dark mode");
    });
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", dark ? "#0c1512" : "#eef5f1");
  }
  document.querySelectorAll(".theme-btn").forEach(function (b) {
    b.addEventListener("click", function () {
      var dark = document.documentElement.getAttribute("data-theme") !== "dark";
      document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
      try { localStorage.setItem("ts_theme", dark ? "dark" : "light"); } catch (e) {}
      paintTheme();
    });
  });
  paintTheme();

  /* ================= toast ================= */
  var toastEl = $("toast");
  var toastTimer;
  function toast(text) {
    toastEl.textContent = text;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.hidden = true; }, 2600);
  }

  /* ================= title alerts while away ================= */
  var baseTitle = document.title;
  var awayCount = 0;
  function isAway() { return document.hidden || (document.hasFocus && !document.hasFocus()); }
  function alertAway(kind, n) {
    if (!isAway()) return;
    if (kind === "message") {
      awayCount += n || 1;
      document.title = "(" + awayCount + ") New message \u00b7 Ochena";
    } else if (kind === "invite") {
      document.title = "\u2793 Chat invite \u00b7 Ochena";
    }
  }
  function backHere() {
    if (isAway()) return;
    awayCount = 0;
    if (document.title !== baseTitle) document.title = baseTitle;
  }
  window.addEventListener("focus", backHere);
  document.addEventListener("visibilitychange", backHere);

  /* ================= friends ("Not strangers anymore?") =================
     After a good chat both people can choose to keep in touch. Nothing is
     shared except a random device id: no phone number, no profile, no name
     ever leaves this phone. Your own id and the names you give friends live
     in localStorage only ("oc_device", "oc_friends"). */
  var FR_KEY = "oc_friends";
  var DEV_KEY = "oc_device";
  var chatFriendId = "";   // friend id when the open chat is with a friend
  var frCardEl = null;     // the friend card in the open chat (one at a time)
  var frTimer = 0;         // home list refresh
  var frStatus = {};       // id -> on | busy | off
  var frInviting = null;   // { id, timer } while my invite waits for an answer
  var frIncoming = null;   // { id, timer, el, accepted } an invite to me
  var frEditing = "";      // id of the row being renamed in the sheet

  function randomId() {
    var s = "";
    try {
      var a = new Uint8Array(6);
      window.crypto.getRandomValues(a);
      for (var i = 0; i < a.length; i++) s += ("0" + a[i].toString(16)).slice(-2);
    } catch (e) { /* very old browser */ }
    while (s.length < 12) s += "0123456789abcdef".charAt(Math.floor(Math.random() * 16));
    return s.slice(0, 12);
  }

  /* This phone's random id: the only thing the server ever knows about you. */
  function deviceId() {
    var id = "";
    try { id = (localStorage.getItem(DEV_KEY) || "").toLowerCase(); } catch (e) { /* ignore */ }
    if (!/^[0-9a-f]{12}$/.test(id)) {
      id = randomId();
      try { localStorage.setItem(DEV_KEY, id); } catch (e) { /* private mode */ }
    }
    return id;
  }

  function frAll() {
    var l = [];
    try { l = JSON.parse(localStorage.getItem(FR_KEY) || "[]"); } catch (e) { l = []; }
    return Array.isArray(l) ? l.filter(function (f) { return f && /^[0-9a-f]{12}$/.test(String(f.id)); }) : [];
  }
  function frPut(l) { try { localStorage.setItem(FR_KEY, JSON.stringify(l.slice(0, 20))); } catch (e) { /* private mode */ } bkSync(); }
  function frGet(id) { return frAll().filter(function (f) { return f.id === id; })[0] || null; }
  function frNameOf(id) { var f = frGet(id); return f ? f.n : "Your friend"; }
  function frClean(n) { return String(n || "").replace(/[\u0000-\u001f<>]/g, "").replace(/\s+/g, " ").trim().slice(0, 20); }
  function frRename(id, n) {
    n = frClean(n);
    if (!n) return;
    frPut(frAll().map(function (f) { if (f.id === id) f.n = n; return f; }));
    if (id === chatFriendId) { STATUS.connected = "Chatting with " + n; if (state === "connected") statusEl.textContent = STATUS.connected; }
    frDraw();
  }
  function frRemoveLocal(id) {
    frPut(frAll().filter(function (f) { return f.id !== id; }));
    delete frStatus[id];
    frDraw();
  }
  function frAdd(id) {
    if (frGet(id)) return frGet(id);
    var l = frAll();
    var f = { id: id, n: "Friend " + (l.length + 1), at: Date.now() };
    l.push(f);
    frPut(l);
    if (!bkCode()) bkEnsure();   // first friend: make a backup code right away
    return f;
  }

  /* Friends I blocked: the friendship is suspended server-side, but the name
     I gave them stays on this phone so an unblock brings them straight back. */
  var FR_BLOCKED_KEY = "oc_blocked";
  function frBlockedAll() {
    var l = [];
    try { l = JSON.parse(localStorage.getItem(FR_BLOCKED_KEY) || "[]"); } catch (e) { l = []; }
    return Array.isArray(l) ? l.filter(function (f) { return f && /^[0-9a-f]{12}$/.test(String(f.id)); }) : [];
  }
  function frBlockedPut(l) { try { localStorage.setItem(FR_BLOCKED_KEY, JSON.stringify(l.slice(0, 20))); } catch (e) { /* private mode */ } bkSync(); }
  function frBlockedGet(id) { return frBlockedAll().filter(function (f) { return f.id === id; })[0] || null; }
  function frMoveToBlocked(id) {
    var f = frGet(id);
    if (!f) return;
    var bl = frBlockedAll().filter(function (x) { return x.id !== id; });
    bl.push({ id: f.id, n: f.n, at: f.at || Date.now() });
    frBlockedPut(bl);
    frRemoveLocal(id);   // also redraws
  }
  function frMoveToFriends(id) {
    var f = frBlockedGet(id);
    if (!f) return;
    var l = frAll().filter(function (x) { return x.id !== id; });
    l.push({ id: f.id, n: f.n, at: f.at || Date.now() });
    frPut(l);
    frBlockedPut(frBlockedAll().filter(function (x) { return x.id !== id; }));
    frDraw();
    if (socket && socket.connected) frSendList();   // show their status right away
  }
  /* People with friends — or blocked friends they may want back — keep
     their connection open on the home screen, so friends see them online,
     invites can reach them and an unblock works instantly. */
  function frKeepSocket() { return frAll().length > 0 || frBlockedAll().length > 0; }
  function frSendList() {
    if (socket && socket.connected) socket.emit("fr:list", { ids: frAll().map(function (f) { return f.id; }) });
  }

  /* ================= friends backup code =================
     Friends live in this browser (oc_device + oc_friends + oc_blocked).
     The backup code carries them to a new phone or browser: it is a random
     28-character key; the server keeps a small vault (our device id, our
     friends and blocked friends with their nicknames) synced from here.
     Whoever holds the code can restore that identity — never share it. */
  var BK_KEY = "oc_backup";
  var bkTimer = 0;
  var bkBusy = false;       // a restore POST is in flight

  function bkNorm(c) { return String(c || "").toUpperCase().replace(/[^A-Z0-9]/g, ""); }
  function bkDashed(c) {
    c = bkNorm(c);
    var out = "";
    for (var i = 0; i < c.length; i++) { if (i && i % 4 === 0) out += "-"; out += c.charAt(i); }
    return out;
  }
  function bkCode() {
    var c = "";
    try { c = bkNorm(localStorage.getItem(BK_KEY)); } catch (e) { /* ignore */ }
    return /^[A-Z0-9]{28}$/.test(c) ? c : "";
  }
  function bkSave(c) { try { localStorage.setItem(BK_KEY, bkNorm(c)); } catch (e) { /* private mode */ } }
  function bkGen() {
    // 28 chars from a 33-letter alphabet (no I L O 0 1): codes stay readable
    var A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789", s = "";
    try {
      var a = new Uint8Array(28);
      window.crypto.getRandomValues(a);
      for (var i = 0; i < 28; i++) s += A.charAt(a[i] % A.length);
    } catch (e) { /* very old browser */ }
    while (s.length < 28) s += A.charAt(Math.floor(Math.random() * A.length));
    return s.slice(0, 28);
  }

  function bkDraw() {
    var el = $("bk-code");
    if (!el) return;
    var c = bkCode();
    el.textContent = c ? bkDashed(c) : "\u00b7\u00b7\u00b7\u00b7 \u00b7\u00b7\u00b7\u00b7 \u00b7\u00b7\u00b7\u00b7 \u00b7\u00b7\u00b7\u00b7 \u00b7\u00b7\u00b7\u00b7 \u00b7\u00b7\u00b7\u00b7 \u00b7\u00b7\u00b7\u00b7";
    var cb = $("bk-copy");
    if (cb) cb.disabled = !c;
  }

  function bkUpload(code) {
    var payload = { uid: deviceId(), fr: frAll(), bl: frBlockedAll() };
    if (code) payload.code = code;
    fetch("/api/friends/backup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    }).then(function (r) { return r.json(); }).then(function (j) {
      if (j && j.ok && j.code) bkSave(j.code);   // the server echoes ours, or made one
      bkDraw();
    }).catch(function () { /* offline: the next open or change syncs again */ });
  }

  /* After every friends change (add, rename, remove, block, unblock) keep
     the vault fresh, debounced: friends move between lists often. */
  function bkSync() {
    if (!bkCode()) return;   // nothing to protect yet: the code is made when the sheet opens or the first friend arrives
    clearTimeout(bkTimer);
    bkTimer = setTimeout(function () { bkUpload(bkCode()); }, 3000);
  }

  function bkEnsure() {       // the friends sheet was opened: show a code and sync the vault
    var c = bkCode();
    if (!c) { c = bkGen(); bkSave(c); }
    bkDraw();
    bkUpload(c);
  }

  function bkCopyOld(t) {
    try {
      var ta = document.createElement("textarea");
      ta.value = t;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand("copy");
      ta.remove();
      return ok;
    } catch (e) { return false; }
  }

  function bkRestore() {
    if (bkBusy) return;
    var inp = $("bk-in");
    var errEl = $("bk-err");
    var c = bkNorm(inp && inp.value);
    errEl.hidden = true;
    if (!/^[A-Z0-9]{28}$/.test(c)) {
      errEl.textContent = "That code looks wrong: a backup code has 7 groups of letters and numbers, like XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX.";
      errEl.hidden = false;
      return;
    }
    bkBusy = true;
    $("bk-use").disabled = true;
    fetch("/api/friends/restore", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: c })
    }).then(function (r) { return r.json().catch(function () { return {}; }); }).then(function (j) {
      bkBusy = false;
      $("bk-use").disabled = false;
      if (!j || !j.ok) {
        errEl.textContent = "That code did not work. Check it and try again.";
        errEl.hidden = false;
        return;
      }
      // The code wins: this browser becomes that person again.
      var newUid = String(j.uid || "").toLowerCase();
      if (/^[0-9a-f]{12}$/.test(newUid)) { try { localStorage.setItem(DEV_KEY, newUid); } catch (e) { /* private mode */ } }
      // Merge: keep this browser's friends, add the code's friends and blocked.
      function mergeList(current, incoming) {
        var seen = {};
        current.forEach(function (f) { seen[f.id] = f; });
        (Array.isArray(incoming) ? incoming : []).forEach(function (f) {
          if (f && /^[0-9a-f]{12}$/.test(String(f.id)) && !seen[f.id]) {
            seen[f.id] = { id: String(f.id), n: String(f.n || "").slice(0, 20) || "Friend", at: Number(f.at) || Date.now() };
          }
        });
        var merged = [];
        Object.keys(seen).forEach(function (k) { merged.push(seen[k]); });
        merged.sort(function (a, b) { return (a.at || 0) - (b.at || 0); });
        return merged.slice(0, 20);
      }
      frPut(mergeList(frAll(), j.fr));
      frBlockedPut(mergeList(frBlockedAll(), j.bl));
      // From now on this browser keeps that code's vault fresh.
      bkSave(c);
      if (inp) inp.value = "";
      frDraw();
      frHome();   // open the friends socket so their online status shows at once
      toast("Your friends are back.");
      // A live socket (if any) must learn the new device id right away.
      if (socket) {
        if (socket.connected) { socket.emit("device", { id: deviceId() }); frSendList(); }
        else socket.connect();
      }
      bkUpload(c);
    }).catch(function () {
      bkBusy = false;
      $("bk-use").disabled = false;
      errEl.textContent = "Could not reach the server. Try again.";
      errEl.hidden = false;
    });
  }

  $("bk-head").addEventListener("click", function () {
    var open = this.getAttribute("aria-expanded") === "true";
    this.setAttribute("aria-expanded", open ? "false" : "true");
    $("bk-body").hidden = open;
  });
  $("bk-copy").addEventListener("click", function () {
    var c = bkCode();
    if (!c) return;
    var t = bkDashed(c);
    var done = function () { toast("Backup code copied."); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(t).then(done, function () { if (bkCopyOld(t)) done(); });
    } else if (bkCopyOld(t)) done();
  });
  $("bk-use").addEventListener("click", bkRestore);
  $("bk-in").addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); $("bk-use").click(); } });

  /* One small card, always the same size: a title line and one row. */
  function frCard(title, row) {
    var el = document.createElement("div");
    el.className = "fr-card";
    var b = document.createElement("b");
    b.textContent = title;
    el.appendChild(b);
    var r = document.createElement("div");
    r.className = "r2";
    row.forEach(function (x) { r.appendChild(x); });
    el.appendChild(r);
    return el;
  }
  function frBtn(text, ghost, fn) {
    var b = document.createElement("button");
    b.type = "button";
    b.textContent = text;
    if (ghost) b.className = "g";
    b.addEventListener("click", fn);
    return b;
  }
  function frSub(text) { var s = document.createElement("span"); s.className = "sub"; s.textContent = text; return s; }
  function frNameRow(id, after) {
    var inp = document.createElement("input");
    inp.type = "text"; inp.maxLength = 20; inp.value = frNameOf(id); inp.setAttribute("aria-label", "Friend's name");
    inp.autocomplete = "off";
    var save = frBtn("Save", false, function () { frRename(id, inp.value); after(); });
    inp.addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); save.click(); } });
    return [inp, save];
  }
  // Put the card into the open chat: replaces the earlier card where it was.
  function frShow(el) {
    if (frCardEl && frCardEl.parentNode === messagesEl) messagesEl.replaceChild(el, frCardEl);
    else {
      var near = messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 80;
      messagesEl.appendChild(el);
      if (near) messagesEl.scrollTop = messagesEl.scrollHeight;
    }
    frCardEl = el;
  }
  function frDrop() { if (frCardEl && frCardEl.parentNode) frCardEl.remove(); frCardEl = null; }

  function frDoneCard(id) {
    frShow(frCard("🎉 Not strangers anymore!", frNameRow(id, function () {
      frShow(frCard("🎉 Not strangers anymore!", [frSub("Saved as " + frNameOf(id))]));
    })));
  }

  /* An invite to me: a card on home (or in the chat screen when a chat is
     open there), for 30 seconds. */
  function frInvited(id) {
    frEndIncoming();
    var el = frCard("💬 " + frNameOf(id) + " wants to chat", [
      frBtn("Chat now", false, function () {
        if (!socket || !socket.connected) { toast("Could not reach the chat service. Try again."); frEndIncoming(); return; }
        frIncoming.accepted = true;
        socket.emit("fr:accept", { id: id });
        el.remove();
        if (screens.chat.hidden) { gen++; show("chat"); }
        setState("searching");
        statusEl.textContent = "Connecting to " + frNameOf(id) + "...";
      }),
      frBtn("Later", true, function () {
        if (socket && socket.connected) socket.emit("fr:decline-invite", { id: id });
        frEndIncoming();
      })
    ]);
    frIncoming = { id: id, el: el, accepted: false, timer: setTimeout(frEndIncoming, 30000) };
    if (!screens.chat.hidden) { messagesEl.appendChild(el); messagesEl.scrollTop = messagesEl.scrollHeight; }
    else $("fr-home-slot").appendChild(el);
    frDraw();
    sound("match");
    alertAway("invite");
  }
  function frEndIncoming() {
    if (!frIncoming) return;
    clearTimeout(frIncoming.timer);
    if (frIncoming.el && frIncoming.el.parentNode && !frIncoming.accepted) frIncoming.el.remove();
    frIncoming = null;
    frDraw();
  }
  function frStopInvite() {
    if (!frInviting) return;
    clearTimeout(frInviting.timer);
    frInviting = null;
  }
  function frInvite(id) {
    if (!frGet(id)) return;
    ensureSocket();
    if (!socket || !socket.connected) { toast("Could not reach the chat service. Try again."); return; }
    frStopInvite();
    frInviting = { id: id, timer: setTimeout(function () {
      if (socket && socket.connected) socket.emit("fr:cancel-invite", { id: id });
      frStopInvite();
      toast("No answer from " + frNameOf(id) + ".");
      frDraw();
    }, 30000) };
    socket.emit("fr:invite", { id: id });
    frDraw();
  }

  /* Home list: refresh the online status of friends every 20 s while the
     home screen is visible (needs the chat connection, so it is opened). */
  function frHome() {
    clearTimeout(frTimer);
    frDraw();
    if (screens.home.hidden || (!frAll().length && !frBlockedAll().length)) return;
    if (!document.hidden) {
      ensureSocket();
      if (socket && socket.connected) frSendList();
      else if (socket) socket.connect();
    }
    frTimer = setTimeout(frHome, 20000);
  }

  /* Draw the friends button (badge) and the sheet rows. */
  function frDraw() {
    var l = frAll();
    var bl = frBlockedAll();
    var btn = $("fr-open");
    if (!btn) return;
    var on = l.filter(function (f) { return frStatus[f.id] === "on"; }).length;
    var invite = !!(frIncoming && !frIncoming.accepted);
    btn.hidden = false;   // always reachable: a new browser needs it to enter a backup code
    btn.classList.toggle("has-invite", invite);
    var badge = $("fr-badge");
    badge.hidden = !on && !invite;
    badge.textContent = invite ? "1" : String(on);
    btn.setAttribute("aria-label", "Your friends" + (on ? ", " + on + " online" : ""));
    $("friends-n").textContent = on ? on + " online" : l.length + (l.length === 1 ? " friend" : " friends");
    var emptyEl = $("fr-empty");
    if (emptyEl) emptyEl.hidden = !!(l.length || bl.length);
    bkDraw();
    var ul = $("fr-list");
    ul.textContent = "";
    ul.hidden = !l.length;
    l.forEach(function (f) {
      var li = document.createElement("li");
      if (frEditing === f.id) {
        var parts = frNameRow(f.id, function () { frEditing = ""; frDraw(); });
        li.appendChild(parts[0]);
        li.appendChild(parts[1]);
        li.appendChild(frBtn2("Remove", "red", function () {
          if (!confirm("Remove " + f.n + " from your friends?")) return;
          if (socket && socket.connected) socket.emit("fr:remove", { id: f.id });
          frEditing = "";
          frRemoveLocal(f.id);
        }));
        li.appendChild(frBtn2("✕", "g", function () { frEditing = ""; frDraw(); }, "Close"));
        ul.appendChild(li);
        setTimeout(function () { parts[0].focus(); }, 0);
        return;
      }
      var st = frStatus[f.id] || "";
      var dot = document.createElement("span");
      dot.className = "st " + st;
      var nm = document.createElement("span");
      nm.className = "nm";
      nm.textContent = f.n;
      var small = document.createElement("small");
      var inviting = frInviting && frInviting.id === f.id;
      small.textContent = inviting ? "Inviting..." : st === "on" ? "Online" : st === "busy" ? "In a chat" : st === "off" ? "Offline" : "";
      nm.appendChild(small);
      li.appendChild(dot);
      li.appendChild(nm);
      li.appendChild(frBtn2("⋯", "g", function () { frEditing = f.id; frDraw(); }, "Rename or remove " + f.n));
      if (inviting) {
        li.appendChild(frBtn2("Cancel", "g", function () { if (socket) socket.emit("fr:cancel-invite", { id: f.id }); frStopInvite(); frDraw(); }));
      } else {
        var go = frBtn2("Chat", "", function () { frInvite(f.id); });
        go.disabled = st !== "on" || !!frInviting;
        li.appendChild(go);
      }
      ul.appendChild(li);
    });
    // Blocked friends: the name stays, one button brings the friendship back.
    var bT = $("fr-blocked-title"), bUl = $("fr-blocked");
    if (bT && bUl) {
      bT.hidden = bUl.hidden = !bl.length;
      bUl.textContent = "";
      bl.forEach(function (f) {
        var li = document.createElement("li");
        var nm = document.createElement("span");
        nm.className = "nm";
        nm.textContent = f.n;
        li.appendChild(nm);
        li.appendChild(frBtn2("Unblock", "g", function () {
          ensureSocket();
          if (!socket) { toast("Could not reach the chat service. Try again."); return; }
          // A manually disconnected socket is resumed; socket.io buffers the
          // emit below and sends it as soon as the connection is back.
          if (!socket.connected) socket.connect();
          socket.emit("fr:unblock", { id: f.id });
          // The row moves back (or drops, if the friendship expired) when the
          // server answers with fr:unblocked.
        }, "Unblock " + f.n));
        bUl.appendChild(li);
      });
    }
  }
  function frBtn2(text, cls, fn, label) {
    var b = document.createElement("button");
    b.type = "button";
    b.textContent = text;
    if (cls) b.className = cls;
    if (label) b.setAttribute("aria-label", label);
    b.addEventListener("click", fn);
    return b;
  }

  $("fr-open").addEventListener("click", function () {
    frEditing = "";
    frDraw();
    bkEnsure();
    $("dlg-friends").showModal();
    frHome();
  });
  // Tap outside the sheet closes it.
  $("dlg-friends").addEventListener("click", function (e) {
    var r = e.currentTarget.getBoundingClientRect();
    if (e.target === e.currentTarget && (e.clientY < r.top || e.clientY > r.bottom || e.clientX < r.left || e.clientX > r.right)) e.currentTarget.close();
  });
  document.addEventListener("visibilitychange", function () { if (!document.hidden && !screens.home.hidden) frHome(); });

  /* Initial paint */
  frHome();
  setState("idle");
})();
