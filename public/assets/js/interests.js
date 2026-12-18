/* Ochena: match by interests (ported from the ChatSphere/twostrangers.bd
   design). window.OInterests. The pick list is identical to the reference
   site so shared interests mean the same thing on both.
   Picks are saved only in this browser (localStorage och_interests). */
(function () {
  "use strict";

  var KEY = "och_interests";

  var INTERESTS = [
    [1, "Cricket", "Who is your all-time favourite Bangladeshi cricketer?", "🏏"],
    [2, "Football", "Messi or Ronaldo? And which club do you support?", "⚽"],
    [3, "Anime", "Which anime would you tell a beginner to watch first?", "🍥"],
    [4, "K-Drama", "Which K-Drama made you cry the most?", "🫰"],
    [5, "Movies and series", "What is the last series you could not stop watching?", "🎬"],
    [6, "Bangla bands and music", "Which Bangla band or song is on repeat for you right now?", "🎸"],
    [7, "Memes", "What is the funniest meme you saw this week?", "😂"],
    [8, "Gaming", "What game are you playing these days?", "🎮"],
    [9, "Coding and tech", "What are you building or learning right now?", "💻"],
    [10, "Freelancing", "What kind of freelancing do you do, or want to start?", "💼"],
    [11, "Adda and late-night chat", "What keeps you up late at night?", "🌙"],
    [12, "Coffee and street food", "Best fuchka or chotpoti place you know?", "☕"],
    [13, "Cha lovers", "Dudh cha or rong cha?", "🍵"],
    [14, "Traveling", "Best place you have been to in Bangladesh?", "✈️"],
    [15, "Photography", "Phone or camera? What do you like to shoot?", "📷"],
    [16, "Gym and fitness", "Morning workout or evening workout?", "💪"],
    [17, "Books and literature", "Which book would you give a friend?", "📚"],
    [18, "Art and sketching", "What do you like to draw the most?", "🎨"],
    [19, "Debate", "Give me any topic and I will take the other side.", "🗣️"],
    [20, "Business", "If you had 1 lakh taka to start a business, what would it be?", "📈"],
    [21, "Mental health and ranting", "How has your week really been?", "💚"]
  ];
  var UNIS = [
    ["du", "DU", "University of Dhaka"], ["buet", "BUET", "Bangladesh University of Engineering and Technology"],
    ["ju", "JU", "Jahangirnagar University"], ["cu", "CU", "University of Chittagong"], ["ru", "RU", "University of Rajshahi"],
    ["sust", "SUST", "Shahjalal University of Science and Technology"], ["ku", "KU", "Khulna University"],
    ["jnu", "JnU", "Jagannath University"], ["bau", "BAU", "Bangladesh Agricultural University"],
    ["cuet", "CUET", "Chittagong University of Engineering and Technology"], ["ruet", "RUET", "Rajshahi University of Engineering and Technology"],
    ["kuet", "KUET", "Khulna University of Engineering and Technology"], ["bup", "BUP", "Bangladesh University of Professionals"],
    ["mist", "MIST", "Military Institute of Science and Technology"], ["iut", "IUT", "Islamic University of Technology"],
    ["duet", "DUET", "Dhaka University of Engineering and Technology"], ["butex", "BUTEX", "Bangladesh University of Textiles"],
    ["nu", "NU", "National University"], ["sau", "SAU", "Sher-e-Bangla Agricultural University"],
    ["hstu", "HSTU", "Hajee Mohammad Danesh Science and Technology University"], ["just", "JUST", "Jashore University of Science and Technology"],
    ["nstu", "NSTU", "Noakhali Science and Technology University"], ["mbstu", "MBSTU", "Mawlana Bhashani Science and Technology University"],
    ["cou", "CoU", "Comilla University"], ["iu", "IU", "Islamic University, Kushtia"], ["brur", "BRUR", "Begum Rokeya University, Rangpur"],
    ["bu", "BU", "University of Barishal"], ["jkkniu", "JKKNIU", "Jatiya Kabi Kazi Nazrul Islam University"],
    ["nsu", "NSU", "North South University"], ["bracu", "BRACU", "BRAC University"], ["iub", "IUB", "Independent University, Bangladesh"],
    ["ewu", "EWU", "East West University"], ["aust", "AUST", "Ahsanullah University of Science and Technology"],
    ["aiub", "AIUB", "American International University-Bangladesh"], ["diu", "DIU", "Daffodil International University"],
    ["uiu", "UIU", "United International University"], ["ulab", "ULAB", "University of Liberal Arts Bangladesh"],
    ["uap", "UAP", "University of Asia Pacific"], ["gub", "GUB", "Green University of Bangladesh"], ["seu", "SEU", "Southeast University"],
    ["stamford", "Stamford", "Stamford University Bangladesh"], ["bubt", "BUBT", "Bangladesh University of Business and Technology"],
    ["iiuc", "IIUC", "International Islamic University Chittagong"], ["iubat", "IUBAT", "International University of Business Agriculture and Technology"],
    ["uu", "UU", "Uttara University"], ["nub", "NUB", "Northern University Bangladesh"], ["eastern", "Eastern", "Eastern University"],
    ["lu", "LU", "Leading University, Sylhet"], ["mu", "MU", "Metropolitan University, Sylhet"], ["vu", "VU", "Varendra University, Rajshahi"],
    ["premier", "Premier", "Premier University, Chattogram"]
  ];

  var byId = {}, uniBy = {};
  INTERESTS.forEach(function (x) { byId[x[0]] = x; });
  UNIS.forEach(function (u) { uniBy[u[0]] = u; });

  // Saved picks: {on: bool, it: [ids], un: code or ""} — any number of
  // interests (zero to all) with or without a university; no minimums.
  function load() {
    var s = { on: false, it: [], un: "" };
    try {
      var v = JSON.parse(localStorage.getItem(KEY) || "null");
      if (v && Array.isArray(v.it)) {
        s.it = v.it.filter(function (x) { return byId[x]; });
        s.un = uniBy[v.un] ? v.un : "";
        s.on = !!v.on && (s.it.length > 0 || !!s.un);
      }
    } catch (e) { /* ignore */ }
    return s;
  }
  function save(s) { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) { /* ignore */ } }

  var cur = load();

  function names(ids) { return ids.filter(function (x) { return byId[x]; }).map(function (x) { return byId[x][1]; }); }
  function icon(id) { return byId[id] ? byId[id][3] || "" : ""; }
  // "🏏 Cricket" for the chat lines and the waiting text.
  function labels(ids) { return ids.filter(function (x) { return byId[x]; }).map(function (x) { return icon(x) + " " + byId[x][1]; }); }
  function uniShort(code) { return uniBy[code] ? uniBy[code][1] : ""; }

  /* ---------- the picker (bottom sheet) ---------- */
  var $ = function (id) { return document.getElementById(id); };
  var draft = null;

  function summary() {
    var b = $("it-sum"), go = $("it-go"), row = $("it-open");
    if (!b) return;
    b.textContent = "";
    if (!cur.on) {
      b.textContent = "Meet people who like what you like";
      if (go) go.textContent = "Add";
      row.classList.remove("on");
      return;
    }
    cur.it.forEach(function (x) {
      var e = document.createElement("span");
      e.className = "it-emo";
      e.textContent = icon(x);
      e.title = byId[x] ? byId[x][1] : "";
      b.appendChild(e);
    });
    if (cur.un) {
      var u = document.createElement("span");
      u.className = "it-uni-tag";
      u.textContent = "\ud83c\udf93 " + uniShort(cur.un);
      b.appendChild(u);
    }
    var parts = names(cur.it).concat(cur.un ? [uniShort(cur.un)] : []);
    row.setAttribute("aria-label", "Match by interests" + (parts.length ? ": " + parts.join(", ") : "") + ". Edit");
    if (go) go.textContent = "Edit";
    row.classList.add("on");
  }

  function renderPills() {
    var box = $("it-pills");
    box.textContent = "";
    INTERESTS.forEach(function (x) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = "it-pill";
      var e = document.createElement("span");
      e.className = "it-pill-e";
      e.setAttribute("aria-hidden", "true");
      e.textContent = x[3];
      b.appendChild(e);
      b.appendChild(document.createTextNode(x[1]));
      var on = draft.it.indexOf(x[0]) >= 0;
      b.setAttribute("aria-pressed", on ? "true" : "false");
      b.addEventListener("click", function () {
        var i = draft.it.indexOf(x[0]);
        if (i >= 0) draft.it.splice(i, 1); else draft.it.push(x[0]);
        renderPills();
      });
      box.appendChild(b);
    });
    var n = draft.it.length;
    var c = $("it-count");
    c.textContent = n + " picked";
    c.classList.toggle("ok", n > 0);
    $("it-save").disabled = false;
  }

  function renderUni() {
    var q = ($("it-uni-q").value || "").trim().toLowerCase();
    var list = $("it-uni-list");
    list.textContent = "";
    var chosen = $("it-uni-chosen");
    chosen.textContent = draft.un ? uniShort(draft.un) + " \u00b7 " + uniBy[draft.un][2] : "Not set (other, graduated or prefer not to say)";
    chosen.classList.toggle("on", !!draft.un);
    if (!q) { list.hidden = true; return; }
    var hits = UNIS.filter(function (u) { return u[1].toLowerCase().indexOf(q) >= 0 || u[2].toLowerCase().indexOf(q) >= 0; }).slice(0, 6);
    hits.push(["", "Other", "Graduated or prefer not to say"]);
    hits.forEach(function (u) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = "it-uni-opt";
      var s = document.createElement("b"); s.textContent = u[1];
      b.appendChild(s);
      b.appendChild(document.createTextNode(" " + u[2]));
      b.addEventListener("click", function () { draft.un = u[0]; $("it-uni-q").value = ""; renderUni(); });
      list.appendChild(b);
    });
    list.hidden = false;
  }

  function open() {
    var d = $("dlg-it");
    if (!d || !d.showModal) return;
    var saved = load();
    draft = { it: saved.it.slice(), un: saved.un };
    $("it-uni-q").value = "";
    renderPills();
    renderUni();
    $("it-off").hidden = !cur.on;
    try { d.showModal(); } catch (e) { /* ignore */ }
  }

  function init() {
    if (!$("dlg-it")) return;
    $("it-open").addEventListener("click", open);
    $("it-uni-q").addEventListener("input", renderUni);
    $("it-uni-clear").addEventListener("click", function () { draft.un = ""; renderUni(); });
    $("it-save").addEventListener("click", function () {
      // No restrictions: one, many or zero picks. Saving with nothing chosen
      // simply turns pick-matching off (same as Turn off).
      var on = draft.it.length > 0 || !!draft.un;
      cur = { on: on, it: draft.it.slice(), un: draft.un };
      save(cur);
      summary();
      $("dlg-it").close();
    });
    $("it-off").addEventListener("click", function () {
      cur = { on: false, it: cur.it, un: cur.un }; // the picks stay for next time
      save(cur);
      summary();
      $("dlg-it").close();
    });
    $("dlg-it").addEventListener("click", function (e) {
      if (e.target === e.currentTarget || (e.target.closest && e.target.closest("[data-close]"))) $("dlg-it").close();
    });
    summary();
  }

  /* ---------- in the chat ---------- */
  // "Matched! Same campus (NSU) and you both like: ..." for a rich match,
  // "Matched! You both like: ..." when only interests line up, and
  // "Matched! Same campus (NSU)" for a campus-only match.
  function matchText(sh, su) {
    var n = labels(sh || []);
    var u = uniBy[su] ? uniShort(su) : "";
    if (n.length && u) return "Matched! Same campus (" + u + ") and you both like: " + n.join(", ");
    if (n.length) return "Matched! You both like: " + n.join(", ");
    if (u) return "Matched! Same campus (" + u + ")";
    return "";
  }
  // A first question for one of the shared interests (random), or "".
  function starter(sh) {
    var ids = (sh || []).filter(function (x) { return byId[x]; });
    if (!ids.length) return "";
    return byId[ids[Math.floor(Math.random() * ids.length)]][2];
  }

  window.OInterests = {
    // What to send with a search: null when matching by picks is off. Any
    // combination rides along — one or many interests, with or without a
    // campus (campus-only: it stays an empty array + un set).
    pick: function () { return cur.on && (cur.it.length > 0 || cur.un) ? { it: cur.it.slice(), un: cur.un || undefined } : null; },
    names: function () { return cur.on ? names(cur.it) : []; },
    labels: function () { return cur.on ? labels(cur.it) : []; },
    matchText: matchText,
    starter: starter,
    uniShort: uniShort,
    init: init
  };

  init();
})();
