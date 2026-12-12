import { makeApi, normaliseUrl, rpcBase } from "./api.js";

/* ================================================================ basics == */

const CUR = "HK$";
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const num = s => { const n = parseFloat(String(s ?? "").replace(/[^0-9.\-]/g, "")); return isNaN(n) ? 0 : n; };
const money = n => CUR + Math.abs(n).toLocaleString("en-HK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const signed = n => (n < 0 ? "−" : "") + money(n);
const norm = s => String(s || "").trim().replace(/\s+/g, " ").toLowerCase();
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() :
  "10000000-1000-4000-8000-100000000000".replace(/[018]/g, c => (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16)));
const monthKey = d => d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
const localInput = d => new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 16);
const ago = ms => { const s = (Date.now() - ms) / 1000;
  return s < 60 ? "just now" : s < 3600 ? Math.floor(s / 60) + " min ago" : s < 86400 ? Math.floor(s / 3600) + " h ago" : Math.floor(s / 86400) + " days ago"; };

export const CATS = {
  Food: { c: "var(--food)", i: "🍜" }, Transport: { c: "var(--transport)", i: "🚇" },
  Shopping: { c: "var(--shopping)", i: "🛍️" }, Leisure: { c: "var(--leisure)", i: "🎉" },
  Travel: { c: "var(--travel)", i: "✈️" }, Bills: { c: "var(--bills)", i: "🧾" },
  Transfer: { c: "var(--transfer)", i: "💸" }, Other: { c: "var(--other)", i: "✨" },
};
const METHODS = { fps: "FPS", apple_pay: "Apple Pay", card: "Card", cash: "Cash", other: "Other" };
const RULES = [
  ["Travel", /(airline|airways|cathay|hk express|greater bay airlines|emirates|booking\.com|agoda|airbnb|expedia|trip\.com|klook|hotel|hostel|marriott|hilton|airport)/i],
  ["Leisure", /(cinema|movie|ua cine|broadway circuit|mcl|netflix|spotify|disney|steam|playstation|nintendo|xbox|ktv|karaoke|club|bowling|gym|fitness|concert|ticket|cityline|hkticketing|museum|park)/i],
  ["Bills", /(clp|hk electric|towngas|water supplies|csl|smartone|3hk|china mobile|cmhk|hkbn|pccw|netvigator|insurance|rent|tuition)/i],
  ["Transport", /\b(mtr|kmb|citybus|ctb|nwfb|lwb|bus|minibus|taxi|hktaxi|uber|didi|ferry|star ferry|tram|lrt|octopus|airport express|petrol|shell|esso|caltex|sinopec|parking)\b/i],
  ["Food", /(mcdonald|kfc|burger|pizza|cafe|café|coffee|starbucks|pacific coffee|% arabica|restaurant|kitchen|bistro|bar\b|pub\b|noodle|ramen|sushi|dim sum|bakery|tea|bubble|mixue|pret|subway|fairwood|maxim|café de coral|tamjai|yoshinoya|deliveroo|foodpanda|keeta|canteen|food|eat|7-eleven|7-11|circle k|wellcome|parknshop|park n shop|market|jasons|city'super|aeon|musubi)/i],
  ["Shopping", /(uniqlo|zara|h&m|muji|ikea|apple|amazon|taobao|tmall|hktvmall|watsons|mannings|sasa|fortress|broadway|decathlon|nike|adidas|shop|store|mall|boutique|sephora|don don donki|daiso|ztore)/i],
];
export function guessCat(party) { for (const [c, re] of RULES) if (re.test(party || "")) return c; return null; }

/* ================================================================= state == */

const LS = { cfg: "ss.cfg", cache: "ss.cache", outbox: "ss.outbox", ui: "ss.ui" };
const load = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { } };

const S = {
  cfg: load(LS.cfg, null),
  tx: [], subs: [], rules: {}, lastSync: 0,
  outbox: load(LS.outbox, []),
  status: "idle", statusMsg: "",
  tab: load(LS.ui, {}).tab || "spend",
  month: monthKey(new Date()),
  catFilter: null,
};
Object.assign(S, load(LS.cache, {}));
let api = S.cfg ? makeApi(S.cfg) : null;

const saveCache = () => save(LS.cache, { tx: S.tx, subs: S.subs, rules: S.rules, lastSync: S.lastSync });
const saveOutbox = () => save(LS.outbox, S.outbox);

const balance = () => Math.round(S.tx.reduce((s, t) => s + t.amount, 0) * 100) / 100;
const txDate = t => new Date(t.occurred_at);
const catOf = t => t.category || S.rules[norm(t.party)] || guessCat(t.party) || "Other";
const needsCat = t => t.kind === "out" && !t.category;
const sortTx = () => S.tx.sort((a, b) => txDate(b) - txDate(a));

/* ============================================== offline-first operations == */
// Every change is applied on the phone straight away, queued, and sent to the
// database as soon as there's a connection. Each carries its own id, so
// sending one twice never creates a duplicate.

const FN = { log: "ss_log", update: "ss_update", delete: "ss_delete", reconcile: "ss_reconcile",
             sub_save: "ss_sub_save", sub_delete: "ss_sub_delete" };

function applyLocal(op) {
  const a = op.args;
  switch (op.op) {
    case "log": {
      if (S.tx.some(t => t.id === a.id)) return;
      const amt = Math.abs(num(a.amount));
      S.tx.push({ id: a.id, occurred_at: a.occurred_at, kind: a.kind, amount: a.kind === "out" ? -amt : amt,
        party: a.merchant || "", category: a.kind === "out" ? (a.category || S.rules[norm(a.merchant)] || null) : null,
        method: a.method || "other", note: a.note || "", source: "app" });
      break;
    }
    case "update": {
      const t = S.tx.find(x => x.id === a.id); if (!t) return;
      const p = a.patch;
      if ("kind" in p) t.kind = p.kind;
      if ("amount" in p) t.amount = num(p.amount);
      t.amount = t.kind === "out" ? -Math.abs(t.amount) : t.kind === "in" ? Math.abs(t.amount) : t.amount;
      for (const f of ["party", "method", "note", "occurred_at"]) if (f in p) t[f] = p[f];
      if ("category" in p) t.category = t.kind === "out" ? (p.category || null) : null;
      if (t.kind !== "out") t.category = null;
      if ("category" in p && t.category && a.learn !== false && norm(t.party)) {
        S.rules[norm(t.party)] = t.category;
        S.tx.forEach(x => { if (x.kind === "out" && !x.category && norm(x.party) === norm(t.party)) x.category = t.category; });
      }
      break;
    }
    case "delete": S.tx = S.tx.filter(t => t.id !== a.id); break;
    case "reconcile": {
      if (S.tx.some(t => t.id === a.id)) return;
      const diff = Math.round((num(a.actual) * (/^\s*[-−]/.test(a.actual) ? -1 : 1) - balance()) * 100) / 100;
      if (diff) S.tx.push({ id: a.id, occurred_at: new Date().toISOString(), kind: "adjust", amount: diff,
        party: "Balance correction", category: null, method: "other", note: a.note || "", source: "app" });
      break;
    }
    case "sub_save": {
      const i = S.subs.findIndex(s => s.id === a.sub.id);
      if (i >= 0) S.subs[i] = { ...a.sub }; else S.subs.push({ ...a.sub });
      break;
    }
    case "sub_delete": S.subs = S.subs.filter(s => s.id !== a.id); break;
  }
  sortTx();
}

function queue(op, args) {
  const o = { op, args };
  applyLocal(o);
  S.outbox.push(o);
  saveOutbox(); saveCache();
  render();
  sync();
}

let syncing = null, again = false;
function sync() {
  if (!api) return Promise.resolve();
  if (syncing) { again = true; return syncing; }
  syncing = (async () => {
    do {
      again = false;
      try {
        setStatus(S.outbox.length ? "saving" : "syncing");
        while (S.outbox.length) {
          const op = S.outbox[0];
          try {
            await api(FN[op.op], op.args);
          } catch (e) {
            if (e.offline || e.retry || e.auth) throw e;
            toast("Couldn't save a change: " + e.message);   // bad data: drop it so the queue isn't stuck
          }
          S.outbox.shift(); saveOutbox();
        }
        const d = await api("ss_sync");
        S.tx = d.tx.map(t => ({ ...t, amount: num(t.amount) }));
        S.subs = d.subs.map(s => ({ ...s, amount: num(s.amount) }));
        S.rules = d.rules || {};
        S.lastSync = Date.now();
        for (const op of S.outbox) applyLocal(op);   // anything queued while we were fetching
        sortTx(); saveCache();
        setStatus("ok");
      } catch (e) {
        if (e.auth) setStatus("auth", e.message);
        else if (e.offline) setStatus("offline");
        else setStatus("error", e.message);
        again = false;
      }
    } while (again);
    syncing = null;
    render();
  })();
  return syncing;
}

function setStatus(s, msg = "") { S.status = s; S.statusMsg = msg; renderStatus(); }

/* ================================================================= views == */

const main = () => $("#main");

function render() {
  document.body.classList.toggle("setup", !S.cfg);
  if (!S.cfg) return renderSetup();
  $("#tabs").hidden = false; $("#fab").hidden = false;
  $$("#tabs button").forEach(b => b.classList.toggle("on", b.dataset.tab === S.tab));
  if (S.tab === "subs") renderSubs(); else renderSpend();
  renderStatus();
}

function renderStatus() {
  const el = $("#status"); if (!el || !S.cfg) return;
  const n = S.outbox.length;
  const [cls, text] =
    S.status === "auth" ? ["bad", "Secret key rejected: open settings"] :
    S.status === "offline" ? ["warn", n ? `Offline · ${n} change${n > 1 ? "s" : ""} waiting` : "Offline · showing saved copy"] :
    S.status === "error" ? ["bad", "Sync problem · tap to retry"] :
    S.status === "saving" || n ? ["busy", `Saving ${n || ""}…`] :
    S.status === "syncing" ? ["busy", "Syncing…"] :
    ["ok", S.lastSync ? "Synced " + ago(S.lastSync) : "Synced"];
  el.className = "status " + cls;
  el.textContent = text;
  el.title = S.statusMsg;
}

/* ---------------------------------------------------------- spending tab */

function renderSpend() {
  const bal = balance();
  const lastCheck = S.tx.filter(t => t.kind === "adjust").map(txDate).sort((a, b) => b - a)[0];
  const stale = !lastCheck || Date.now() - lastCheck > 14 * 864e5;
  const review = S.tx.filter(needsCat);

  const months = [...new Set(S.tx.map(t => monthKey(txDate(t))))];
  const now = monthKey(new Date());
  if (!months.includes(now)) months.unshift(now);
  months.sort().reverse(); months.push("all");
  if (!months.includes(S.month)) S.month = now;

  const rows = S.tx.filter(t => S.month === "all" || monthKey(txDate(t)) === S.month);
  const outs = rows.filter(t => t.kind === "out"), ins = rows.filter(t => t.kind === "in");
  const totalOut = -outs.reduce((s, t) => s + t.amount, 0), totalIn = ins.reduce((s, t) => s + t.amount, 0);
  const by = {}; outs.forEach(t => { const c = catOf(t); by[c] = (by[c] || 0) - t.amount; });
  const cats = Object.keys(CATS).filter(c => by[c] > 0).sort((a, b) => by[b] - by[a]);
  const shown = S.catFilter ? rows.filter(t => t.kind === "out" && catOf(t) === S.catFilter) : rows;

  main().innerHTML = `
    <section class="hero">
      <button class="status" id="status"></button>
      <div class="label">Balance</div>
      <button class="bal ${bal < 0 ? "neg" : ""}" id="balBtn">${signed(bal)}</button>
      <button class="check ${stale ? "stale" : ""}" id="checkBtn">${
        !S.tx.length ? "Set your starting balance ›" :
        lastCheck ? `Checked against your bank ${ago(lastCheck)} · ${stale ? "check now" : "check"} ›` :
        "Never checked against your bank · check now ›"}</button>
    </section>
    ${review.length ? `<button class="banner" id="reviewBtn">🏷️ <b>${review.length}</b> payment${review.length > 1 ? "s" : ""} need${review.length > 1 ? "" : "s"} a category <span>›</span></button>` : ""}
    <div class="months">${months.map(k => `<button class="chip ${k === S.month ? "on" : ""}" data-m="${k}">${
      k === "all" ? "All time" : new Date(k + "-01T00:00").toLocaleDateString("en-GB", { month: "short", year: "numeric" })}</button>`).join("")}</div>
    <section class="card">
      <div class="two-up">
        <div><div class="label">Money out</div><div class="big">${money(totalOut)}</div></div>
        <div class="r"><div class="label">Money in</div><div class="big in">${totalIn ? "+" + money(totalIn) : money(0)}</div></div>
      </div>
      ${totalOut ? `<div class="bar" role="img" aria-label="Spending by category">${cats.map(c =>
        `<span style="width:${by[c] / totalOut * 100}%;background:${CATS[c].c}"></span>`).join("")}</div>
      <div class="cats">${cats.map(c => `<button class="cat ${S.catFilter === c ? "on" : ""}" data-c="${c}">
        <span class="dot" style="background:${CATS[c].c}"></span>${CATS[c].i} ${c}
        <span class="pct">${Math.round(by[c] / totalOut * 100)}%</span><b>${money(by[c])}</b></button>`).join("")}</div>` : ""}
    </section>
    ${S.catFilter ? `<button class="filter" id="clearFilter">Showing ${CATS[S.catFilter].i} ${S.catFilter} only · show all ✕</button>` : ""}
    <div id="list">${listHtml(shown)}</div>`;

  $("#status").onclick = () => sync();
  $("#balBtn").onclick = $("#checkBtn").onclick = () => openReconcile();
  if (review.length) $("#reviewBtn").onclick = () => openReview();
  $$(".months .chip").forEach(b => b.onclick = () => { S.month = b.dataset.m; S.catFilter = null; render(); });
  $$(".cat").forEach(b => b.onclick = () => { S.catFilter = S.catFilter === b.dataset.c ? null : b.dataset.c; render(); });
  if (S.catFilter) $("#clearFilter").onclick = () => { S.catFilter = null; render(); };
  $$(".tx").forEach(el => el.onclick = () => { const t = S.tx.find(x => x.id === el.dataset.id); if (t) openTxForm(t); });
  const sel = $(".months .on"); if (sel) sel.scrollIntoView({ inline: "center", block: "nearest" });
}

function listHtml(rows) {
  if (!rows.length) return `<div class="empty">${S.tx.length ? "Nothing here yet." :
    "No transactions yet.<br>Pay with Apple Pay (once your Shortcut is set up) or tap <b>+</b> to add one."}</div>`;
  const groups = new Map();
  rows.forEach(t => { const k = txDate(t).toDateString(); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(t); });
  const today = new Date().toDateString(), yest = new Date(Date.now() - 864e5).toDateString();
  return [...groups].map(([k, ts]) => {
    const net = ts.filter(t => t.kind !== "adjust").reduce((s, t) => s + t.amount, 0);
    const lbl = k === today ? "Today" : k === yest ? "Yesterday" : new Date(k).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
    return `<div class="day"><span>${lbl}</span><span>${net > 0 ? "+" + money(net) : net < 0 ? money(net) : ""}</span></div>
      <div class="card list">${ts.map(txRow).join("")}</div>`;
  }).join("");
}

function txRow(t) {
  const time = txDate(t).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  let ico, color, sub, amt, cls = "";
  if (t.kind === "adjust") {
    ico = "⚖️"; color = "var(--other)"; sub = (t.note || "Balance correction"); amt = (t.amount > 0 ? "+" : "−") + money(t.amount); cls = "mute";
  } else if (t.kind === "in") {
    ico = "↙"; color = "var(--in)"; sub = "Money in"; amt = "+" + money(t.amount); cls = "in";
  } else {
    const c = catOf(t); ico = CATS[c].i; color = CATS[c].c;
    sub = t.category ? c : `<span class="q">${c}?</span>`; amt = "−" + money(t.amount);
  }
  const how = METHODS[t.method] && t.method !== "other" ? " · " + METHODS[t.method] : "";
  return `<div class="tx" data-id="${esc(t.id)}"><div class="ico" style="background:color-mix(in srgb, ${color} 18%, transparent)">${ico}</div>
    <div class="m"><div>${esc(t.kind === "adjust" ? "Balance correction" : t.party || (t.kind === "in" ? "Money in" : "Payment"))}</div>
    <div>${sub}${how} · ${time}${t.note && t.kind !== "adjust" ? " · " + esc(t.note) : ""}</div></div>
    <div class="a ${cls}">${amt}</div></div>`;
}

/* ------------------------------------------------------------- sheets */

function openSheet(html, wire, cls = "") {
  const sh = $("#sheet"), p = $("#panel");
  p.className = "panel " + cls;
  p.innerHTML = `<div class="grab"></div>` + html;
  sh.hidden = false;
  document.body.classList.add("noscroll");
  wire && wire(p);
}
function closeSheet() { $("#sheet").hidden = true; document.body.classList.remove("noscroll"); }

function catGrid(selected, guess) {
  return Object.keys(CATS).map(c => `<button type="button" class="pk ${c === selected ? "on" : ""} ${!selected && c === guess ? "guess" : ""}" data-c="${c}">
    <span>${CATS[c].i}</span>${c}</button>`).join("");
}

function recentParties(kind, method) {
  const seen = new Set(), out = [];
  // people you FPS show up first when "FPS" is picked, shops first for Apple Pay / card
  const ranked = [...S.tx.filter(t => t.method === method), ...S.tx.filter(t => t.method !== method)];
  for (const t of ranked) {
    if (t.kind !== kind || !t.party) continue;
    const k = norm(t.party); if (seen.has(k)) continue;
    seen.add(k); out.push(t.party); if (out.length >= 8) break;
  }
  return out;
}

/* Add / edit a transaction */
function openTxForm(t = null, preset = {}) {
  const edit = !!t;
  if (t && t.kind === "adjust") return openAdjustForm(t);
  const st = {
    kind: t ? t.kind : preset.kind || "out",
    method: t ? t.method : null,
    cat: t ? t.category : null,
    catTouched: !!(t && t.category),
  };
  const lastMethod = load(LS.ui, {}).method || {};
  const defMethod = k => lastMethod[k] || "fps";

  openSheet(`
    <div class="sheet-head"><b>${edit ? "Edit" : "Add"}</b><button class="x" data-close>Cancel</button></div>
    <div class="seg" id="fKind"><button type="button" data-k="out">Money out</button><button type="button" data-k="in">Money in</button></div>
    <label class="amt"><span>${CUR}</span><input id="fAmt" inputmode="decimal" autocomplete="off" placeholder="0.00"
      value="${t ? Math.abs(t.amount).toFixed(2) : preset.amount ? Math.abs(preset.amount).toFixed(2) : ""}"></label>
    <input id="fParty" class="field" autocomplete="off" placeholder="Who? (shop, or the person)" value="${esc(t ? t.party : preset.party || "")}">
    <div class="chips" id="fRecent"></div>
    <div class="label sp">How</div>
    <div class="chips" id="fMethod">${Object.entries(METHODS).map(([k, v]) => `<button type="button" class="chip" data-v="${k}">${v}</button>`).join("")}</div>
    <div id="fCatWrap"><div class="label sp">Category</div><div class="grid" id="fCat"></div></div>
    <div class="label sp">When</div>
    <input id="fAt" class="field" type="datetime-local" value="${localInput(t ? txDate(t) : new Date())}">
    <input id="fNote" class="field" placeholder="Note (optional)" value="${esc(t ? t.note : preset.note || "")}">
    <div class="acts">${edit ? `<button type="button" class="del" id="fDel">Delete</button>` : ""}<button type="button" class="save" id="fSave">${edit ? "Save" : "Add"}</button></div>
  `, p => {
    const amt = $("#fAmt", p), party = $("#fParty", p);
    const paint = () => {
      $$("#fKind button", p).forEach(b => b.classList.toggle("on", b.dataset.k === st.kind));
      const m = st.method || defMethod(st.kind);
      $$("#fMethod .chip", p).forEach(b => b.classList.toggle("on", b.dataset.v === m));
      $("#fCatWrap", p).hidden = st.kind !== "out";
      const guess = S.rules[norm(party.value)] || guessCat(party.value);
      $("#fCat", p).innerHTML = catGrid(st.cat, guess);
      $$("#fCat .pk", p).forEach(b => b.onclick = () => { st.cat = st.cat === b.dataset.c ? null : b.dataset.c; st.catTouched = true; paint(); });
      const rec = recentParties(st.kind, m).filter(r => norm(r) !== norm(party.value));
      $("#fRecent", p).innerHTML = rec.map(r => `<button type="button" class="chip">${esc(r)}</button>`).join("");
      $$("#fRecent .chip", p).forEach(b => b.onclick = () => { party.value = b.textContent; autoCat(); paint(); });
    };
    const autoCat = () => { if (!st.catTouched) st.cat = S.rules[norm(party.value)] || null; };
    $$("#fKind button", p).forEach(b => b.onclick = () => { st.kind = b.dataset.k; if (!edit) st.method = null; paint(); });
    $$("#fMethod .chip", p).forEach(b => b.onclick = () => { st.method = b.dataset.v; paint(); });
    party.oninput = () => { autoCat(); paint(); };
    $("[data-close]", p).onclick = closeSheet;
    paint();
    if (!edit) amt.focus();

    $("#fSave", p).onclick = () => {
      const a = Math.abs(num(amt.value));
      if (!a) { amt.focus(); amt.classList.add("shake"); setTimeout(() => amt.classList.remove("shake"), 400); return; }
      const when = new Date($("#fAt", p).value);
      const at = isNaN(when) ? new Date() : when;
      const method = st.method || defMethod(st.kind);
      const ui = load(LS.ui, {}); ui.method = { ...(ui.method || {}), [st.kind]: method }; save(LS.ui, ui);
      // Picking a guessed category counts as a choice; leaving it blank keeps it in the review list.
      const category = st.kind === "out" ? st.cat : null;
      if (edit) {
        queue("update", { id: t.id, learn: true, patch: {
          kind: st.kind, amount: String(a), party: party.value.trim(), method, note: $("#fNote", p).value.trim(),
          occurred_at: at.toISOString(), category } });
      } else {
        queue("log", { id: uuid(), kind: st.kind, amount: String(a), merchant: party.value.trim(), method,
          category, note: $("#fNote", p).value.trim(), occurred_at: at.toISOString(), source: "app" });
        toast(`${st.kind === "in" ? "+" : "−"}${money(a)}${party.value.trim() ? (st.kind === "in" ? " from " : " · ") + party.value.trim() : ""} added`);
      }
      closeSheet();
    };
    if (edit) $("#fDel", p).onclick = () => deleteTx(t);
  }, "tall");
}

function openAdjustForm(t) {
  openSheet(`
    <div class="sheet-head"><b>Balance correction</b><button class="x" data-close>Close</button></div>
    <p class="note">Added when you checked your balance against your bank on ${txDate(t).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}.
    It made the app's balance ${t.amount > 0 ? "go up" : "go down"} by ${money(t.amount)}.</p>
    <div class="acts"><button class="del" id="aDel">Delete correction</button></div>
  `, p => { $("[data-close]", p).onclick = closeSheet; $("#aDel", p).onclick = () => deleteTx(t); });
}

function deleteTx(t) {
  const copy = { ...t };
  queue("delete", { id: t.id });
  closeSheet();
  toast("Deleted", "Undo", () => queue("log", {
    id: copy.id, kind: copy.kind, amount: (copy.amount < 0 && copy.kind === "adjust" ? "-" : "") + Math.abs(copy.amount),
    merchant: copy.party, method: copy.method, category: copy.category, note: copy.note,
    occurred_at: copy.occurred_at, source: "app" }));
}

/* Balance check: the cure for drift */
function openReconcile() {
  const bal = balance();
  const first = !S.tx.length;
  openSheet(`
    <div class="sheet-head"><b>${first ? "Starting balance" : "Check against your bank"}</b><button class="x" data-close>Cancel</button></div>
    <p class="note">${first ? "How much is in your account right now? Everything you log is added to or taken from this."
      : `Open your bank app and type the balance it shows. The app thinks you have <b>${signed(bal)}</b>.`}</p>
    <label class="amt"><span>${CUR}</span><input id="rAmt" inputmode="decimal" autocomplete="off" placeholder="0.00"></label>
    <div id="rDiff" class="diff"></div>
    <div class="acts col" id="rActs"></div>
  `, p => {
    const inp = $("#rAmt", p);
    $("[data-close]", p).onclick = closeSheet;
    const upd = () => {
      const v = inp.value.trim();
      const actual = num(v);
      const diff = Math.round((actual - bal) * 100) / 100;
      const acts = $("#rActs", p), d = $("#rDiff", p);
      if (!v) { d.innerHTML = ""; acts.innerHTML = ""; return; }
      if (first) {
        d.innerHTML = "";
        acts.innerHTML = `<button class="save" id="rFix">Set starting balance</button>`;
      } else if (!diff) {
        d.innerHTML = `<span class="good">✓ Spot on. Nothing missing.</span>`;
        acts.innerHTML = `<button class="save" id="rFix">Done</button>`;
      } else {
        d.innerHTML = diff < 0
          ? `Your bank has <b>${money(diff)} less</b> than the app. Probably a payment that didn't get logged.`
          : `Your bank has <b>${money(diff)} more</b> than the app. Maybe money someone sent you that didn't get logged.`;
        acts.innerHTML = `<button class="save" id="rMissed">Add the missing ${diff < 0 ? "payment" : "money in"} (${money(diff)})</button>
          <button class="cancel" id="rFix">Just correct the balance</button>`;
        $("#rMissed", p).onclick = () => openTxForm(null, { kind: diff < 0 ? "out" : "in", amount: diff, note: "Found in balance check" });
      }
      $("#rFix", p).onclick = () => {
        queue("reconcile", { id: uuid(), actual: v, note: first ? "Starting balance" : "Balance check" });
        closeSheet();
        if (!first && diff) toast("Balance corrected by " + signed(diff));
      };
    };
    inp.oninput = upd;
    inp.focus();
  });
}

/* Review queue: categorise uncategorised payments one by one */
const skipped = new Set();
function openReview() {
  const items = S.tx.filter(t => needsCat(t) && !skipped.has(t.id));
  if (!items.length) return closeSheet();
  const t = items[0];
  const guess = S.rules[norm(t.party)] || guessCat(t.party);
  const same = items.filter(x => norm(x.party) === norm(t.party)).length;
  openSheet(`
    <div class="sheet-head"><span class="label">${items.length} to go</span><button class="x" data-close>Done</button></div>
    <div class="who">${esc(t.party || "Payment")}</div>
    <div class="note">−${money(t.amount)} · ${txDate(t).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })}
      ${METHODS[t.method] ? " · " + METHODS[t.method] : ""}</div>
    <div class="grid" id="rvCat">${catGrid(null, guess)}</div>
    <p class="note c">${same > 1 ? `Applies to all ${same} from ${esc(t.party)}, and future ones too.` : `Future payments to ${esc(t.party || "them")} will be filed here automatically.`}</p>
    <div class="acts"><button class="cancel" id="rvSkip">Skip</button>${guess ? `<button class="save" id="rvOk">${CATS[guess].i} ${guess} is right</button>` : ""}</div>
  `, p => {
    $("[data-close]", p).onclick = closeSheet;
    const pick = c => {
      queue("update", { id: t.id, learn: true, patch: { category: c } });
      openReview();
    };
    $$("#rvCat .pk", p).forEach(b => b.onclick = () => pick(b.dataset.c));
    if (guess) $("#rvOk", p).onclick = () => pick(guess);
    $("#rvSkip", p).onclick = () => { skipped.add(t.id); openReview(); };
  });
}

/* ------------------------------------------------------- subscriptions */

const FX = { HKD: 1, USD: 7.8, EUR: 8.4, GBP: 9.9, CNY: 1.08, JPY: 0.05, SGD: 5.8 };
const KNOWN = [["apple.com/bill", "Apple (App Store/iCloud)", "🍎"], ["netflix", "Netflix", "🎬"], ["spotify", "Spotify", "🎧"], ["youtube", "YouTube Premium", "▶️"],
  ["openai", "ChatGPT", "🤖"], ["chatgpt", "ChatGPT", "🤖"], ["anthropic", "Claude", "🤖"], ["claude", "Claude", "🤖"], ["adobe", "Adobe", "🎨"],
  ["opus clip", "OpusClip", "🎬"], ["jungleai", "Jungle", "🧠"], ["nord", "NordVPN", "🛡️"], ["disney", "Disney+", "🏰"], ["notion", "Notion", "📝"], ["canva", "Canva", "🎨"],
  ["linkedin", "LinkedIn Premium", "💼"], ["github", "GitHub", "💻"], ["cursor", "Cursor", "💻"], ["leetcode", "LeetCode", "💻"], ["microsoft", "Microsoft 365", "🪟"], ["amazon prime", "Amazon Prime", "📦"]];

function stepDate(d, cycle) { const n = new Date(d); if (cycle === "yearly") n.setFullYear(n.getFullYear() + 1); else if (cycle === "weekly") n.setDate(n.getDate() + 7); else n.setMonth(n.getMonth() + 1); return n; }
function nextDue(s) { let d = new Date((s.next_date || "") + "T00:00"); if (isNaN(d)) return null; const t = new Date(); t.setHours(0, 0, 0, 0); let g = 0; while (d < t && g++ < 600) d = stepDate(d, s.cycle); return d; }
const perMonth = s => { const hk = s.amount * (FX[s.currency] || 1); return s.cycle === "yearly" ? hk / 12 : s.cycle === "weekly" ? hk * 52 / 12 : hk; };
const subPrice = s => s.currency === "HKD" ? money(s.amount) : `${s.currency} ${Number(s.amount).toFixed(2)} ≈ ${money(s.amount * (FX[s.currency] || 1))}`;

function renderSubs() {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const items = S.subs.map(s => ({ s, d: nextDue(s) })).sort((a, b) => (a.d || 9e15) - (b.d || 9e15));
  const m = S.subs.reduce((t, s) => t + perMonth(s), 0);
  const have = S.subs.map(s => s.name.toLowerCase());
  const sugg = {};
  S.tx.filter(t => t.kind === "out").forEach(t => { const p = t.party.toLowerCase();
    for (const [k, n, e] of KNOWN) if (p.includes(k) && !have.some(h => h.includes(n.toLowerCase().split(" ")[0])) && !sugg[n]) sugg[n] = { n, e, t }; });
  const sl = Object.values(sugg);

  main().innerHTML = `
    <section class="hero"><button class="status" id="status"></button>
      <div class="label">Subscriptions</div><div class="bal">≈ ${money(m)}<small> / month</small></div>
      <div class="check">≈ ${money(m * 12)} a year · ${S.subs.length} active</div></section>
    <div class="card list">${items.length ? items.map(({ s, d }) => {
      const days = d ? Math.round((d - today) / 864e5) : null;
      const due = days === null ? "set date" : days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`;
      const cls = days !== null && days <= 3 ? "soon" : days !== null && days <= 7 ? "week" : "";
      return `<div class="tx sub" data-id="${esc(s.id)}"><div class="ico plain">${esc(s.emoji)}</div>
        <div class="m"><div>${esc(s.name)}</div><div>${s.cycle[0].toUpperCase() + s.cycle.slice(1)} · ${esc(subPrice(s))}</div>${s.note ? `<div class="note">${esc(s.note)}</div>` : ""}</div>
        <div class="r"><div class="due ${cls}">${due}</div><div class="note">${d ? d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }) : ""}</div></div></div>`;
    }).join("") : `<div class="empty">No subscriptions yet.</div>`}</div>
    ${sl.length ? `<div class="day"><span>Might be subscriptions</span></div><div class="card list">${sl.map((x, j) =>
      `<div class="tx"><div class="ico plain">${x.e}</div><div class="m"><div>${esc(x.n)}</div><div>${money(x.t.amount)} on ${txDate(x.t).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}</div></div>
      <button class="pill" data-j="${j}">Add</button></div>`).join("")}</div>` : ""}`;

  $("#status").onclick = () => sync();
  $$(".sub").forEach(el => el.onclick = () => openSubForm(S.subs.find(s => s.id === el.dataset.id)));
  $$("[data-j]").forEach(b => b.onclick = () => { const x = sl[+b.dataset.j];
    openSubForm(null, { name: x.n, emoji: x.e, amount: Math.abs(x.t.amount), next_date: localInput(stepDate(txDate(x.t), "monthly")).slice(0, 10) }); });
}

function openSubForm(s = null, preset = {}) {
  const v = { id: uuid(), name: "", amount: "", currency: "HKD", cycle: "monthly", next_date: "", emoji: "🔁", note: "", ...preset, ...(s || {}) };
  const opt = (val, arr) => arr.map(a => `<option ${a === val ? "selected" : ""}>${a}</option>`).join("");
  openSheet(`
    <div class="sheet-head"><b>${s ? "Edit subscription" : "Add subscription"}</b><button class="x" data-close>Cancel</button></div>
    <div class="row2"><input id="sName" class="field" placeholder="Name (e.g. Netflix)" value="${esc(v.name)}"><input id="sEmoji" class="field emoji" value="${esc(v.emoji)}"></div>
    <div class="row2"><input id="sAmt" class="field" inputmode="decimal" placeholder="Amount" value="${esc(v.amount)}"><select id="sCur" class="field">${opt(v.currency, Object.keys(FX))}</select></div>
    <div class="row2"><select id="sCycle" class="field">${opt(v.cycle, ["monthly", "yearly", "weekly"])}</select><input id="sNext" class="field" type="date" value="${esc(v.next_date || "")}"></div>
    <input id="sNote" class="field" placeholder="Note (optional)" value="${esc(v.note)}">
    <div class="acts">${s ? `<button class="del" id="sDel">Delete</button>` : ""}<button class="save" id="sSave">Save</button></div>
  `, p => {
    $("[data-close]", p).onclick = closeSheet;
    $("#sSave", p).onclick = () => {
      const name = $("#sName", p).value.trim(); if (!name) return $("#sName", p).focus();
      queue("sub_save", { sub: { id: v.id, name, amount: num($("#sAmt", p).value), currency: $("#sCur", p).value,
        cycle: $("#sCycle", p).value, next_date: $("#sNext", p).value || null, emoji: $("#sEmoji", p).value.trim() || "🔁", note: $("#sNote", p).value.trim() } });
      closeSheet();
    };
    if (s) $("#sDel", p).onclick = () => { queue("sub_delete", { id: s.id }); closeSheet(); };
  }, "tall");
}

/* ------------------------------------------------------------ settings */

function openSettings() {
  const c = S.cfg;
  const endpoint = rpcBase(c) + "ss_log";
  openSheet(`
    <div class="sheet-head"><b>Settings</b><button class="x" data-close>Close</button></div>
    <div class="card inset">
      <div class="kv"><span>Database</span><b>${esc(new URL(normaliseUrl(c.url)).host)}</b></div>
      <div class="kv"><span>Last synced</span><b>${S.lastSync ? ago(S.lastSync) : "never"}</b></div>
      <div class="kv"><span>Waiting to save</span><b>${S.outbox.length}</b></div>
      <button class="cancel wide" id="stSync">Sync now</button>
    </div>
    <div class="label sp">For your iPhone Shortcuts: tap to copy</div>
    <div class="card inset">
      <button class="copy" data-copy="${esc(endpoint)}"><span>Log URL</span><code>${esc(endpoint)}</code></button>
      <button class="copy" data-copy="${esc(rpcBase(c) + "ss_balance")}"><span>Balance URL</span><code>…/ss_balance</code></button>
      <button class="copy" data-copy="${esc(c.anon)}"><span>apikey header</span><code>${esc(c.anon.slice(0, 18))}…</code></button>
      <button class="copy" data-copy="${esc(c.key)}"><span>Secret key</span><code>••••••${esc(c.key.slice(-4))}</code></button>
      <p class="note">Step-by-step Shortcut setup is in the <a href="https://github.com/shivynand/Shivyspend#3-iphone-shortcuts" target="_blank" rel="noopener">guide</a>.</p>
    </div>
    <div class="label sp">Bring over the old Shivyspend log</div>
    <div class="card inset">
      <textarea id="stImport" class="field" rows="4" placeholder="Paste the old log here: first line is the balance, then lines like  2026-11-01 08:40|MTR|12.4|Transport"></textarea>
      <button class="cancel wide" id="stImportBtn">Import</button>
    </div>
    <div class="acts col">
      <button class="cancel" id="stCsv">Export everything (CSV)</button>
      <button class="del" id="stOut">Disconnect this device</button>
    </div>
    <p class="note c">Shivyspend · your data lives in your own Supabase database.</p>
  `, p => {
    $("[data-close]", p).onclick = closeSheet;
    $("#stSync", p).onclick = () => { sync(); closeSheet(); };
    $$(".copy", p).forEach(b => b.onclick = async () => {
      try { await navigator.clipboard.writeText(b.dataset.copy); toast("Copied " + b.querySelector("span").textContent); }
      catch { prompt("Copy this:", b.dataset.copy); }
    });
    $("#stImportBtn", p).onclick = () => importOld($("#stImport", p).value);
    $("#stCsv", p).onclick = exportCsv;
    $("#stOut", p).onclick = () => {
      if (S.outbox.length && !confirm(`${S.outbox.length} change(s) haven't reached the database yet and will be lost. Disconnect anyway?`)) return;
      if (!confirm("Forget the database keys on this device? Your data stays safe in Supabase.")) return;
      Object.values(LS).forEach(k => localStorage.removeItem(k));
      location.reload();
    };
  }, "tall");
}

async function importOld(text) {
  text = String(text || "").trim(); if (!text) return toast("Paste the old log first");
  let subsPart = "";
  const k = text.indexOf("---SUBS---");
  if (k >= 0) { subsPart = text.slice(k + 10); text = text.slice(0, k); }
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  let oldBal = null;
  if (lines.length && !lines[0].includes("|")) oldBal = lines.shift();
  const rows = lines.filter(l => l.includes("|")).map(l => {
    const p = l.split("|").map(x => x.trim());
    const d = new Date((p[0] || "").replace(" ", "T"));
    const inc = p[3] === "Income";
    return { occurred_at: isNaN(d) ? null : d.toISOString(), party: p[1] || "", amount: String(Math.abs(num(p[2]))),
             kind: inc ? "in" : "out", category: !inc && CATS[p[3]] ? p[3] : null, method: inc ? "fps" : "apple_pay" };
  }).filter(r => num(r.amount) > 0);
  const subs = subsPart.split(/\r?\n/).filter(l => l.includes("|")).map(l => { const p = l.split("|").map(x => x.trim());
    return { id: uuid(), name: p[0] || "Subscription", amount: num(p[1]), currency: (p[2] || "HKD").toUpperCase(), cycle: (p[3] || "monthly").toLowerCase(),
             next_date: /^\d{4}-\d{2}-\d{2}$/.test(p[4] || "") ? p[4] : null, emoji: p[5] || "🔁", note: p[6] || "" }; });
  if (!rows.length && !subs.length) return toast("Couldn't find any transactions in that");
  try {
    await sync();
    const r = rows.length ? await api("ss_import", { rows }) : { imported: 0, skipped: 0 };
    for (const s of subs) await api("ss_sub_save", { sub: s });
    await sync();
    toast(`Imported ${r.imported} transaction${r.imported === 1 ? "" : "s"}${r.skipped ? `, skipped ${r.skipped} already there` : ""}${subs.length ? ` and ${subs.length} subscriptions` : ""}`);
    if (oldBal !== null && num(oldBal) !== balance() &&
        confirm(`The old app said your balance was ${CUR}${num(oldBal).toFixed(2)}. Set the balance to that?`)) {
      queue("reconcile", { id: uuid(), actual: oldBal, note: "Balance from old app" });
    }
    closeSheet();
  } catch (e) {
    toast(e.offline ? "Import needs a connection" : "Import failed: " + e.message);
  }
}

function exportCsv() {
  const q = v => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const lines = [["date", "kind", "amount", "party", "category", "method", "note"].join(",")]
    .concat(S.tx.map(t => [txDate(t).toISOString(), t.kind, t.amount.toFixed(2), t.party, t.kind === "out" ? catOf(t) : "", t.method, t.note].map(q).join(",")));
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" }));
  a.download = `shivyspend-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
}

/* --------------------------------------------------------------- setup */

function renderSetup() {
  $("#tabs").hidden = true; $("#fab").hidden = true;
  main().innerHTML = `
    <section class="setup-card">
      <div class="logo">💳</div>
      <h1>Shivyspend</h1>
      <p class="note">Connect your database once. The guide shows where to find each of these.</p>
      <label class="label sp" for="cUrl">Supabase project URL</label>
      <input id="cUrl" class="field" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="https://xxxx.supabase.co">
      <label class="label sp" for="cAnon">Publishable key</label>
      <input id="cAnon" class="field" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="sb_publishable_…">
      <label class="label sp" for="cKey">Secret key (from the SQL script)</label>
      <input id="cKey" class="field" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="64 letters and numbers">
      <div id="cErr" class="err"></div>
      <button class="save wide" id="cGo">Connect</button>
      <p class="note c"><a href="https://github.com/shivynand/Shivyspend#setup" target="_blank" rel="noopener">Setup guide</a></p>
    </section>`;
  $("#cGo").onclick = async () => {
    const cfg = { url: normaliseUrl($("#cUrl").value), anon: $("#cAnon").value.trim(), key: $("#cKey").value.trim() };
    const err = $("#cErr");
    if (!cfg.url || !cfg.anon || !cfg.key) { err.textContent = "Fill in all three."; return; }
    $("#cGo").disabled = true; $("#cGo").textContent = "Connecting…"; err.textContent = "";
    try {
      await makeApi(cfg)("ss_ping");
      S.cfg = cfg; save(LS.cfg, cfg); api = makeApi(cfg);
      await sync();
      render();
      if (!S.tx.length) openReconcile();
    } catch (e) {
      err.textContent = e.offline ? "Couldn't reach that URL. Check it, and your connection." :
        e.auth ? "The database says that secret key is wrong." :
        e.code === "PGRST202" ? "Connected, but the Shivyspend functions aren't there. Run supabase/schema.sql in the SQL editor first." :
        e.message;
      $("#cGo").disabled = false; $("#cGo").textContent = "Connect";
    }
  };
}

/* ---------------------------------------------------------------- toast */

let toastTimer;
function toast(msg, action, fn) {
  const el = $("#toast");
  el.innerHTML = esc(msg) + (action ? ` <button>${esc(action)}</button>` : "");
  el.classList.add("show");
  if (action) $("button", el).onclick = () => { el.classList.remove("show"); fn(); };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), action ? 5000 : 2600);
}

/* ================================================================= start == */

$$("#tabs button").forEach(b => b.onclick = () => { S.tab = b.dataset.tab; save(LS.ui, { ...load(LS.ui, {}), tab: S.tab }); window.scrollTo(0, 0); render(); });
$("#gear").onclick = () => S.cfg && openSettings();
$("#fab").onclick = () => S.tab === "subs" ? openSubForm() : openTxForm();
$("#sheet").addEventListener("click", e => { if (e.target.id === "sheet") closeSheet(); });

render();
if (S.cfg) {
  sync();
  const q = new URLSearchParams(location.search).get("add");
  if (q === "in" || q === "out") openTxForm(null, { kind: q });
}
// Pick up payments your Shortcuts logged while the app was closed.
document.addEventListener("visibilitychange", () => { if (!document.hidden) sync(); });
addEventListener("online", () => sync());
addEventListener("focus", () => sync());
setInterval(() => { if (!document.hidden && S.cfg) { sync(); renderStatus(); } }, 60000);

if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) navigator.serviceWorker.register("./sw.js");

window.__ss = S;   // handy for debugging in Safari's inspector
