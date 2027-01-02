/**
 * Builds one self-contained, offline HTML lesson file.
 *
 * Safety: every piece of lesson text reaches the page only as JSON inside a
 * <script type="application/json"> block (with <, >, &, U+2028, U+2029 escaped)
 * and is put on screen with textContent, never innerHTML. A Content-Security-Policy
 * blocks all network access (no fetch, no images, no fonts, no forms leaving the
 * page), and scripts and styles only run with this file's nonce.
 */
import { randomBytes } from "node:crypto";
import type { Lesson } from "./schema.js";

export interface RenderOptions {
  /** Show a one-line note at the end pointing to a full custom course. Off by default. */
  courseNote?: boolean;
}

export const COURSE_NOTE_TEXT = "Want a full course like this on the whole subject? BehaviorCeleration builds them to order.";

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** JSON that is safe inside a <script> element. */
export function scriptSafeJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

export function renderLessonHtml(lesson: Lesson, opts: RenderOptions = {}): string {
  const nonce = randomBytes(16).toString("base64");
  const config = { courseNote: opts.courseNote ? COURSE_NOTE_TEXT : "" };
  const csp = [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    `style-src 'nonce-${nonce}'`,
    "img-src data:",
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join("; ");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="referrer" content="no-referrer">
<meta name="generator" content="behaviorceleration-mcp create_lesson">
<title>${escapeHtml(lesson.title)}</title>
<style nonce="${nonce}">${CSS}</style>
</head>
<body>
<header class="top">
  <h1 id="title"></h1>
  <nav class="tabs" role="tablist" aria-label="Lesson sections">
    <button role="tab" data-tab="learn" aria-selected="true">Learn</button>
    <button role="tab" data-tab="sprint">Sprint</button>
    <button role="tab" data-tab="quiz">Quiz</button>
    <button role="tab" data-tab="progress">Progress</button>
    <button role="tab" data-tab="results">Results</button>
  </nav>
</header>
<main id="app">
  <section id="learn" class="pane" role="tabpanel"></section>
  <section id="sprint" class="pane" role="tabpanel" hidden></section>
  <section id="quiz" class="pane" role="tabpanel" hidden></section>
  <section id="progress" class="pane" role="tabpanel" hidden></section>
  <section id="results" class="pane" role="tabpanel" hidden></section>
</main>
<footer class="foot"><span id="course-note"></span><span class="muted">Works offline. Your progress stays in this browser.</span></footer>
<noscript><p class="noscript">This lesson needs JavaScript turned on.</p></noscript>
<script id="lesson-data" type="application/json">${scriptSafeJson(lesson)}</script>
<script id="lesson-config" type="application/json">${scriptSafeJson(config)}</script>
<script nonce="${nonce}">${CORE_JS}
${UI_JS}</script>
</body>
</html>
`;
}

// ---------------------------------------------------------------------------
// Pure logic, shared by the page and by the tests (run in a sandbox there).
// Keep in step with results.ts.
export const CORE_JS = `
var BC = (function () {
  function fnv1a(s) {
    var h = 0x811c9dc5;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return h >>> 0;
  }
  function fnvBytes(b) {
    var h = 0x811c9dc5;
    for (var i = 0; i < b.length; i++) { h ^= b[i]; h = Math.imul(h, 0x01000193) >>> 0; }
    return h >>> 0;
  }
  function b64url(bytes) {
    var s = "";
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, "");
  }
  function encode(fp, st) {
    var n = st.cardsSeen.length, m = st.examAnswered.length;
    var sp = st.sprints.slice(-6);
    var bytes = [1, (fp >>> 24) & 255, (fp >>> 16) & 255, (fp >>> 8) & 255, fp & 255, sp.length];
    sp.forEach(function (t) { bytes.push(Math.min(255, t.correct), Math.min(255, t.wrong)); });
    function bits(arr, len) {
      var out = []; for (var i = 0; i < Math.ceil(len / 8); i++) out.push(0);
      for (var j = 0; j < len; j++) if (arr[j]) out[j >> 3] |= 1 << (j & 7);
      for (var k = 0; k < out.length; k++) bytes.push(out[k]);
    }
    bits(st.cardsSeen, n); bits(st.cardsMissed, n); bits(st.cardsSlow, n);
    bits(st.examAnswered, m); bits(st.examCorrect, m);
    var sum = fnvBytes(bytes) & 0xffff;
    bytes.push(sum >> 8, sum & 255);
    return "BC1." + b64url(bytes);
  }
  /** Cards answered slower than both 3 s and twice the sprint's median are "slow". */
  function slowFlags(times, n) {
    var avgs = [], all = [];
    for (var i = 0; i < n; i++) {
      var t = times[i];
      if (t && t.length) { var a = t.reduce(function (x, y) { return x + y; }, 0) / t.length; avgs[i] = a; all.push(a); }
    }
    all.sort(function (x, y) { return x - y; });
    var mid = all.length >> 1;
    var med = !all.length ? 0 : all.length % 2 ? all[mid] : (all[mid - 1] + all[mid]) / 2;
    var limit = Math.max(3000, med * 2);
    var out = [];
    for (var j = 0; j < n; j++) out.push(avgs[j] === undefined ? null : avgs[j] > limit);
    return out;
  }
  /** Hint strength after an answer: 1 -> 0.5 -> 0 on correct answers, back to 1 on a miss. */
  function nextHint(level, correct) {
    if (!correct) return 1;
    return level > 0.75 ? 0.5 : 0;
  }
  /** Next card still to learn: later in this unit, earlier in it, then other units. -1 when all are learned. */
  function nextCard(units, mastered, cur) {
    var n = units.length, step, j;
    for (step = 1; step <= n; step++) { j = (cur + step) % n; if (units[j] === units[cur] && !mastered[j]) return j; }
    for (step = 1; step <= n; step++) { j = (cur + step) % n; if (!mastered[j]) return j; }
    return -1;
  }
  function shuffle(a, rnd) {
    a = a.slice(); rnd = rnd || Math.random;
    for (var i = a.length - 1; i > 0; i--) { var j = Math.floor(rnd() * (i + 1)); var t = a[i]; a[i] = a[j]; a[j] = t; }
    return a;
  }
  return { fnv1a: fnv1a, encode: encode, slowFlags: slowFlags, nextHint: nextHint, nextCard: nextCard, shuffle: shuffle };
})();
`;

// ---------------------------------------------------------------------------
// The interface. Lesson text is only ever set with textContent.
const UI_JS = `
(function () {
  var rawText = document.getElementById("lesson-data").textContent;
  var L = JSON.parse(rawText);
  var CFG = JSON.parse(document.getElementById("lesson-config").textContent);
  var FP = BC.fnv1a(JSON.stringify(L));
  var KEY = "bc-lesson-" + FP.toString(16);
  var cards = [];
  L.units.forEach(function (u, ui) { u.cards.forEach(function (c) { cards.push({ c: c, unit: u.title, ui: ui }); }); });
  var N = cards.length, M = L.exam.length;

  function blank() {
    var f = function (len, v) { var a = []; for (var i = 0; i < len; i++) a.push(v); return a; };
    return { hint: f(N, 1), seen: f(N, false), mastered: f(N, false), missed: f(N, false), slow: f(N, false),
             examAnswered: f(M, false), examCorrect: f(M, false), sprints: [], unit: 0, pos: 0, examPos: 0 };
  }
  var S = blank();
  try { var saved = JSON.parse(localStorage.getItem(KEY) || "null"); if (saved && saved.hint && saved.hint.length === N) S = saved; } catch (e) {}
  function save() { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) {} }

  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }
  document.getElementById("title").textContent = L.title;
  if (CFG.courseNote) document.getElementById("course-note").textContent = CFG.courseNote + " ";

  // Tabs
  var tabs = Array.prototype.slice.call(document.querySelectorAll("[data-tab]"));
  function show(name) {
    tabs.forEach(function (t) { t.setAttribute("aria-selected", String(t.dataset.tab === name)); });
    ["learn", "sprint", "quiz", "progress", "results"].forEach(function (id) { document.getElementById(id).hidden = id !== name; });
    if (name === "learn") renderLearn();
    if (name === "sprint") renderSprintIdle();
    if (name === "quiz") renderQuiz();
    if (name === "progress") renderProgress();
    if (name === "results") renderResults();
  }
  tabs.forEach(function (t) { t.addEventListener("click", function () { stopSprint(false); show(t.dataset.tab); }); });

  var keyHandler = null;
  document.addEventListener("keydown", function (e) { if (keyHandler && !e.metaKey && !e.ctrlKey && !e.altKey) keyHandler(e); });

  function choiceButtons(container, choices, answer, onPick, hintLevel) {
    var order = BC.shuffle(choices);
    var btns = order.map(function (txt, i) {
      var b = el("button", "choice");
      b.appendChild(el("span", "key", String(i + 1)));
      b.appendChild(el("span", "", txt));
      if (hintLevel > 0 && txt === answer) { b.classList.add("hinted"); b.style.setProperty("--hint", String(hintLevel)); }
      b.addEventListener("click", function () { onPick(txt, b, btns); });
      container.appendChild(b);
      return b;
    });
    keyHandler = function (e) { var k = parseInt(e.key, 10); if (k >= 1 && k <= btns.length) btns[k - 1].click(); };
    return btns;
  }

  // ---- Learn -------------------------------------------------------------
  function unitIndexes(ui) { var out = []; cards.forEach(function (x, i) { if (x.ui === ui) out.push(i); }); return out; }
  function renderLearn() {
    var root = document.getElementById("learn"); clear(root);
    var units = el("div", "units");
    L.units.forEach(function (u, ui) {
      var idx = unitIndexes(ui);
      var done = idx.filter(function (i) { return S.mastered[i]; }).length;
      var b = el("button", "unit" + (ui === S.unit ? " on" : ""));
      b.appendChild(el("span", "", u.title));
      b.appendChild(el("span", "count", done + "/" + idx.length));
      b.addEventListener("click", function () { S.unit = ui; S.pos = 0; save(); renderLearn(); });
      units.appendChild(b);
    });
    root.appendChild(units);
    var idx = unitIndexes(S.unit);
    if (S.pos >= idx.length) S.pos = 0;
    var i = idx[S.pos], item = cards[i];
    var card = el("div", "card");
    card.appendChild(el("p", "meta", "Card " + (S.pos + 1) + " of " + idx.length + " \\u00b7 " + item.unit));
    card.appendChild(el("p", "ask", item.c.ask));
    var hintLine = el("p", "hintline", S.hint[i] > 0 ? "The highlighted answer is a hint. It fades as you get it right." : "No hint now. You've got this one.");
    card.appendChild(hintLine);
    var list = el("div", "choices"); card.appendChild(list);
    var fb = el("p", "feedback"); fb.setAttribute("aria-live", "polite"); card.appendChild(fb);
    var next = el("button", "primary", "Next card"); next.hidden = true; card.appendChild(next);
    var answered = false;
    choiceButtons(list, item.c.choices, item.c.answer, function (txt, b, btns) {
      if (answered) return; answered = true;
      var ok = txt === item.c.answer;
      var hadHint = S.hint[i] > 0;
      S.seen[i] = true;
      if (ok) { S.mastered[i] = !hadHint; if (!hadHint) S.missed[i] = false; }
      else { S.mastered[i] = false; S.missed[i] = true; }
      S.hint[i] = BC.nextHint(S.hint[i], ok);
      btns.forEach(function (x) { x.disabled = true; if (x.lastChild.textContent === item.c.answer) x.classList.add("right"); });
      if (!ok) b.classList.add("wrong");
      fb.textContent = ok ? (hadHint ? "Right. The hint gets fainter next time." : "Right, on your own.") : "Not quite. The answer is: " + item.c.answer;
      save();
      next.hidden = false; next.focus();
      keyHandler = function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); next.click(); } };
    }, S.hint[i]);
    next.addEventListener("click", function () {
      var to = BC.nextCard(cards.map(function (x) { return x.ui; }), S.mastered, i);
      if (to < 0) { renderLearnDone(); return; }
      S.unit = cards[to].ui; S.pos = unitIndexes(S.unit).indexOf(to);
      save(); renderLearn();
    });
    root.appendChild(card);
  }
  function renderLearnDone() {
    var root = document.getElementById("learn"); clear(root);
    var box = el("div", "card");
    box.appendChild(el("p", "ask", "You got every card right without a hint."));
    box.appendChild(el("p", "", "Now see how fast you can do it."));
    var go = el("button", "primary", "Go to the sprint"); go.addEventListener("click", function () { show("sprint"); });
    var again = el("button", "", "Review the cards"); again.addEventListener("click", function () { S.unit = 0; S.pos = 0; save(); renderLearn(); });
    box.appendChild(go); box.appendChild(again); root.appendChild(box);
    keyHandler = null; go.focus();
  }

  // ---- Sprint ------------------------------------------------------------
  var sprint = null;
  function renderSprintIdle() {
    var root = document.getElementById("sprint"); clear(root);
    var box = el("div", "card");
    box.appendChild(el("p", "ask", "60-second sprint"));
    box.appendChild(el("p", "", "Answer as many cards as you can in one minute, with no hints. Speed and accuracy both count. Each sprint is added to your chart."));
    if (S.sprints.length) { var last = S.sprints[S.sprints.length - 1]; box.appendChild(el("p", "meta", "Last sprint: " + last.correct + " right, " + last.wrong + " wrong.")); }
    var go = el("button", "primary", "Start sprint");
    go.addEventListener("click", startSprint);
    box.appendChild(go); root.appendChild(box);
    keyHandler = null;
  }
  function startSprint() {
    sprint = { end: Date.now() + 60000, correct: 0, wrong: 0, times: {}, deck: [], timer: null };
    sprint.timer = setInterval(tick, 250);
    nextSprintCard();
  }
  function tick() {
    if (!sprint) return;
    var left = Math.max(0, Math.ceil((sprint.end - Date.now()) / 1000));
    var t = document.getElementById("sprint-time"); if (t) t.textContent = left + "s";
    if (left <= 0) stopSprint(true);
  }
  function nextSprintCard() {
    if (!sprint.deck.length) sprint.deck = BC.shuffle(cards.map(function (_, i) { return i; }));
    var i = sprint.deck.pop(), item = cards[i];
    var root = document.getElementById("sprint"); clear(root);
    var bar = el("div", "sprintbar");
    var tEl = el("span", "time", Math.max(0, Math.ceil((sprint.end - Date.now()) / 1000)) + "s"); tEl.id = "sprint-time";
    bar.appendChild(tEl);
    bar.appendChild(el("span", "", sprint.correct + " right \\u00b7 " + sprint.wrong + " wrong"));
    root.appendChild(bar);
    var card = el("div", "card");
    card.appendChild(el("p", "ask", item.c.ask));
    var list = el("div", "choices"); card.appendChild(list); root.appendChild(card);
    var shown = Date.now();
    choiceButtons(list, item.c.choices, item.c.answer, function (txt) {
      if (!sprint) return;
      var ok = txt === item.c.answer;
      (sprint.times[i] = sprint.times[i] || []).push(Date.now() - shown);
      S.seen[i] = true;
      if (ok) { sprint.correct++; S.mastered[i] = true; S.missed[i] = false; }
      else { sprint.wrong++; S.mastered[i] = false; S.missed[i] = true; S.hint[i] = 1; }
      if (Date.now() >= sprint.end) stopSprint(true); else nextSprintCard();
    }, 0);
  }
  function stopSprint(record) {
    if (!sprint) return;
    clearInterval(sprint.timer);
    var done = sprint; sprint = null;
    if (!record) return;
    S.sprints.push({ correct: done.correct, wrong: done.wrong, at: Date.now() });
    if (S.sprints.length > 30) S.sprints = S.sprints.slice(-30);
    var flags = BC.slowFlags(done.times, N);
    flags.forEach(function (f, i) { if (f !== null) S.slow[i] = f; });
    save();
    var root = document.getElementById("sprint"); clear(root);
    var box = el("div", "card");
    box.appendChild(el("p", "ask", "Time! " + done.correct + " right, " + done.wrong + " wrong."));
    var prev = S.sprints[S.sprints.length - 2];
    if (prev) box.appendChild(el("p", "", done.correct > prev.correct ? "That's up from " + prev.correct + " last time." : done.correct === prev.correct ? "Same as last time. Steady." : "Last time was " + prev.correct + ". Try again after a Learn round."));
    var again = el("button", "primary", "Sprint again"); again.addEventListener("click", startSprint);
    var chart = el("button", "", "See my chart"); chart.addEventListener("click", function () { show("progress"); });
    box.appendChild(again); box.appendChild(chart); root.appendChild(box);
    keyHandler = null;
  }

  // ---- Quiz --------------------------------------------------------------
  function renderQuiz() {
    var root = document.getElementById("quiz"); clear(root);
    if (S.examPos >= M) {
      var right = S.examCorrect.filter(Boolean).length;
      var box = el("div", "card");
      box.appendChild(el("p", "ask", "Quiz done: " + right + " of " + M + " right."));
      box.appendChild(el("p", "", "Open Results to get a code for your AI assistant. It will make a short follow-up lesson on what you missed."));
      var res = el("button", "primary", "Get my results code"); res.addEventListener("click", function () { show("results"); });
      var again = el("button", "", "Retake quiz");
      again.addEventListener("click", function () { S.examPos = 0; for (var i = 0; i < M; i++) { S.examAnswered[i] = false; S.examCorrect[i] = false; } save(); renderQuiz(); });
      box.appendChild(res); box.appendChild(again); root.appendChild(box); keyHandler = null; return;
    }
    var q = L.exam[S.examPos], qi = S.examPos;
    var card = el("div", "card");
    card.appendChild(el("p", "meta", "Question " + (qi + 1) + " of " + M));
    card.appendChild(el("p", "ask", q.text));
    var list = el("div", "choices"); card.appendChild(list);
    var fb = el("p", "feedback"); fb.setAttribute("aria-live", "polite"); card.appendChild(fb);
    var next = el("button", "primary", qi + 1 < M ? "Next question" : "Finish"); next.hidden = true; card.appendChild(next);
    var answered = false;
    choiceButtons(list, q.choices, q.answer, function (txt, b, btns) {
      if (answered) return; answered = true;
      var ok = txt === q.answer;
      S.examAnswered[qi] = true; S.examCorrect[qi] = ok;
      btns.forEach(function (x) { x.disabled = true; if (x.lastChild.textContent === q.answer) x.classList.add("right"); });
      if (!ok) b.classList.add("wrong");
      fb.textContent = ok ? "Right." : "The answer is: " + q.answer;
      save(); next.hidden = false; next.focus();
      keyHandler = function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); next.click(); } };
    }, 0);
    next.addEventListener("click", function () { S.examPos++; save(); renderQuiz(); });
    root.appendChild(card);
  }

  // ---- Progress chart (log scale, count per minute) ----------------------
  function renderProgress() {
    var root = document.getElementById("progress"); clear(root); keyHandler = null;
    var card = el("div", "card");
    var mastered = S.mastered.filter(Boolean).length;
    card.appendChild(el("p", "ask", "Your progress"));
    card.appendChild(el("p", "", mastered + " of " + N + " cards answered right on your own. Quiz: " + S.examCorrect.filter(Boolean).length + " of " + M + "."));
    var NS = "http://www.w3.org/2000/svg";
    var W = 560, H = 260, pl = 44, pr = 12, pt = 12, pb = 34;
    var svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 " + W + " " + H); svg.setAttribute("class", "chart");
    svg.setAttribute("role", "img"); svg.setAttribute("aria-label", "Sprint results per minute on a log scale");
    var lo = Math.log10(0.5), hi = Math.log10(200);
    function y(v) { var lv = Math.log10(Math.max(0.5, v)); return pt + (H - pt - pb) * (1 - (lv - lo) / (hi - lo)); }
    var tries = S.sprints.slice(-20), n = Math.max(tries.length, 5);
    function x(i) { return pl + (W - pl - pr) * (n === 1 ? 0.5 : i / (n - 1)); }
    function line(x1, y1, x2, y2, cls) { var l = document.createElementNS(NS, "line"); l.setAttribute("x1", x1); l.setAttribute("y1", y1); l.setAttribute("x2", x2); l.setAttribute("y2", y2); l.setAttribute("class", cls); svg.appendChild(l); }
    function label(tx, ty, s, anchor) { var t = document.createElementNS(NS, "text"); t.setAttribute("x", tx); t.setAttribute("y", ty); t.setAttribute("text-anchor", anchor || "end"); t.setAttribute("class", "lbl"); t.textContent = s; svg.appendChild(t); }
    [1, 2, 5, 10, 20, 50, 100, 200].forEach(function (v) { line(pl, y(v), W - pr, y(v), v === 1 || v === 10 || v === 100 ? "grid major" : "grid"); if (v === 1 || v === 10 || v === 100) label(pl - 6, y(v) + 4, String(v)); });
    label(pl, H - 8, "Sprint 1", "start"); label(W - pr, H - 8, "Sprint " + n, "end");
    if (!tries.length) label(W / 2, H / 2, "Run a sprint to start your chart", "middle");
    var path = "";
    tries.forEach(function (t, i) {
      var cx = x(i), cy = y(t.correct || 0.5);
      path += (i ? " L" : "M") + cx + " " + cy;
      var d = document.createElementNS(NS, "circle"); d.setAttribute("cx", cx); d.setAttribute("cy", cy); d.setAttribute("r", 5); d.setAttribute("class", "dot"); svg.appendChild(d);
      var wy = y(t.wrong || 0.5), s = 5;
      line(cx - s, wy - s, cx + s, wy + s, "miss"); line(cx - s, wy + s, cx + s, wy - s, "miss");
    });
    if (path) { var p = document.createElementNS(NS, "path"); p.setAttribute("d", path); p.setAttribute("class", "trend"); svg.insertBefore(p, svg.firstChild); }
    card.appendChild(svg);
    var key = el("p", "meta", "Dots: right per minute. Crosses: wrong per minute. Equal distances up the chart mean equal multiplying: 5 to 10 looks the same as 20 to 40.");
    card.appendChild(key);
    root.appendChild(card);
  }

  // ---- Results code -------------------------------------------------------
  function renderResults() {
    var root = document.getElementById("results"); clear(root); keyHandler = null;
    var card = el("div", "card");
    card.appendChild(el("p", "ask", "Your results code"));
    card.appendChild(el("p", "", "Copy this code and paste it to your AI assistant. It tells the assistant what you missed so it can make a short follow-up lesson. It holds no personal details."));
    var code = BC.encode(FP, { sprints: S.sprints, cardsSeen: S.seen, cardsMissed: S.missed.map(function (m, i) { return m || (S.seen[i] && !S.mastered[i]); }), cardsSlow: S.slow, examAnswered: S.examAnswered, examCorrect: S.examCorrect });
    var box = el("textarea", "code"); box.readOnly = true; box.value = code; box.setAttribute("aria-label", "Results code"); box.rows = 3;
    card.appendChild(box);
    var copy = el("button", "primary", "Copy code");
    var note = el("p", "meta"); note.setAttribute("aria-live", "polite");
    copy.addEventListener("click", function () {
      box.focus(); box.select();
      var done = function () { note.textContent = "Copied."; };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(code).then(done, function () { try { document.execCommand("copy"); done(); } catch (e) { note.textContent = "Select the code and copy it."; } });
      else { try { document.execCommand("copy"); done(); } catch (e) { note.textContent = "Select the code and copy it."; } }
    });
    card.appendChild(copy); card.appendChild(note);
    var reset = el("button", "quiet", "Start this lesson over");
    reset.addEventListener("click", function () { if (confirm("Clear all progress for this lesson in this browser?")) { S = blank(); save(); show("learn"); } });
    card.appendChild(reset);
    root.appendChild(card);
  }

  show("learn");
})();
`;

const CSS = `
:root{--bg:#f6f8f7;--fg:#17221f;--muted:#5b6b66;--card:#fff;--line:#d9e2df;--accent:#0f7c6b;--accent-fg:#fff;--good:#1d8a4b;--bad:#b3362d;--hintc:15,124,107}
@media (prefers-color-scheme:dark){:root{--bg:#0f1513;--fg:#e6eeeb;--muted:#9aaba5;--card:#18211e;--line:#2b3833;--accent:#3fbfa6;--accent-fg:#06201a;--good:#56c98a;--bad:#f07a70;--hintc:63,191,166}}
*{box-sizing:border-box}
body{margin:0;font:17px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:var(--bg);color:var(--fg)}
.top{padding:18px 18px 0;max-width:760px;margin:0 auto}
h1{font-size:1.35rem;margin:0 0 12px}
.tabs{display:flex;gap:6px;flex-wrap:wrap;border-bottom:1px solid var(--line)}
.tabs button{border:0;background:none;color:var(--muted);padding:8px 12px;font:inherit;cursor:pointer;border-bottom:3px solid transparent}
.tabs button[aria-selected=true]{color:var(--fg);border-bottom-color:var(--accent);font-weight:600}
main{max-width:760px;margin:0 auto;padding:16px 18px 40px}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:18px;margin-top:12px}
.ask{font-size:1.2rem;font-weight:600;margin:.2em 0 .6em}
.meta,.muted{color:var(--muted);font-size:.9rem}
.hintline{color:var(--muted);font-size:.85rem;margin:0 0 10px}
.units{display:flex;gap:8px;flex-wrap:wrap}
.unit{display:flex;gap:10px;align-items:center;border:1px solid var(--line);background:var(--card);color:var(--fg);border-radius:999px;padding:6px 12px;font:inherit;font-size:.9rem;cursor:pointer}
.unit.on{border-color:var(--accent);box-shadow:0 0 0 1px var(--accent)}
.unit .count{color:var(--muted)}
.choices{display:grid;gap:8px}
.choice{display:flex;gap:10px;align-items:flex-start;text-align:left;width:100%;padding:12px 14px;border:1px solid var(--line);border-radius:10px;background:var(--card);color:var(--fg);font:inherit;cursor:pointer}
.choice:hover:not(:disabled){border-color:var(--accent)}
.choice .key{flex:none;width:1.6em;height:1.6em;border-radius:6px;display:inline-grid;place-items:center;font-size:.8rem;border:1px solid var(--line);color:var(--muted)}
.choice.hinted{background:rgba(var(--hintc),calc(var(--hint) * .16));border-color:rgba(var(--hintc),calc(.25 + var(--hint) * .75))}
.choice.right{border-color:var(--good);box-shadow:0 0 0 1px var(--good)}
.choice.wrong{border-color:var(--bad);box-shadow:0 0 0 1px var(--bad)}
.choice:disabled{cursor:default}
.feedback{min-height:1.5em;margin:12px 0 4px}
button.primary,button.quiet,.card>button{font:inherit;padding:10px 16px;border-radius:10px;border:1px solid var(--line);background:var(--card);color:var(--fg);cursor:pointer;margin:8px 8px 0 0}
button.primary{background:var(--accent);color:var(--accent-fg);border-color:var(--accent);font-weight:600}
button.quiet{border:0;color:var(--muted);text-decoration:underline;padding-left:0}
.sprintbar{display:flex;justify-content:space-between;align-items:center;color:var(--muted)}
.sprintbar .time{font-size:1.6rem;font-weight:700;color:var(--accent);font-variant-numeric:tabular-nums}
.chart{width:100%;height:auto;margin-top:8px}
.chart .grid{stroke:var(--line);stroke-width:1}
.chart .grid.major{stroke:var(--muted);stroke-opacity:.45}
.chart .lbl{fill:var(--muted);font-size:12px}
.chart .dot{fill:var(--accent)}
.chart .trend{fill:none;stroke:var(--accent);stroke-width:2;stroke-opacity:.6}
.chart .miss{stroke:var(--bad);stroke-width:2}
textarea.code{width:100%;font:15px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;padding:10px;border-radius:10px;border:1px solid var(--line);background:var(--bg);color:var(--fg);word-break:break-all;resize:none}
.foot{max-width:760px;margin:0 auto;padding:0 18px 24px;font-size:.85rem;color:var(--muted)}
.noscript{padding:18px}
:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
`;
