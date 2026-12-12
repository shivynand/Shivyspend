// End-to-end test against the local stack (Postgres + PostgREST + dev/server.mjs).
//   node dev/e2e.cjs <secret-key> [screenshot-dir]
const { chromium, devices } = require("playwright");
const assert = require("node:assert/strict");

const KEY = process.argv[2];
const SHOTS = process.argv[3];
const APP = process.env.APP || "http://localhost:8080/";
const RPC = APP + "rest/v1/rpc/";

const rpc = async (fn, args = {}) => {
  const r = await fetch(RPC + fn, { method: "POST", headers: { "Content-Type": "application/json", apikey: "x" },
    body: JSON.stringify({ key: KEY, ...args }) });
  const b = await r.json(); if (!r.ok) throw new Error(fn + ": " + b.message); return b;
};
const step = (s) => console.log("✓ " + s);

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ ...devices["iPhone 15"] });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", m => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  let n = 0;
  const shot = async name => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${String(++n).padStart(2, "0")}-${name}.png` }); };
  const balText = () => page.locator("#balBtn").innerText();
  const settle = () => page.waitForFunction(() => window.__ss.outbox.length === 0 && /Synced/.test(document.querySelector("#status")?.textContent || ""), null, { timeout: 10000 });

  // 1. Setup
  await page.goto(APP);
  await shot("setup");
  await page.fill("#cUrl", APP.replace(/\/$/, ""));
  await page.fill("#cAnon", "sb_publishable_localtest");
  await page.fill("#cKey", "wrong");
  await page.click("#cGo");
  await page.waitForSelector("text=secret key is wrong");
  step("wrong secret key is rejected at setup");
  await page.fill("#cKey", KEY);
  await page.click("#cGo");
  await page.waitForSelector("text=Starting balance");
  await page.fill("#rAmt", "5000");
  await page.click("#rFix");
  await settle();
  assert.equal(await balText(), "HK$5,000.00");
  step("connected and starting balance set");

  // 2. Wallet Shortcut logs payments in the background while the app is closed
  await rpc("ss_log", { amount: "HK$48.00", merchant: "Café de Coral", note: "Mox" });
  await rpc("ss_log", { amount: "HK$48.00", merchant: "Café de Coral", note: "Mox" });   // automation fired twice
  await rpc("ss_log", { amount: "HK$38.00", merchant: "Starbucks Pacific Place" });
  await rpc("ss_log", { amount: "HK$120.00", merchant: "Some Shop Ltd" });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.waitForSelector("text=Some Shop Ltd");
  await settle();
  assert.equal(await balText(), "HK$4,794.00");
  step("Shortcut-logged payments appear on focus; duplicate ignored");
  await shot("home-after-shortcut");

  // 3. Review queue
  await page.click("#reviewBtn");
  await page.waitForSelector(".who");
  await shot("review");
  // order is newest first: Some Shop, Starbucks, Café
  assert.equal(await page.locator(".who").innerText(), "Some Shop Ltd");
  await page.click('#rvCat .pk[data-c="Shopping"]');
  await page.waitForFunction(() => document.querySelector(".who")?.textContent === "Starbucks Pacific Place");
  await page.click("#rvOk");   // accept guess (Food)
  await page.waitForFunction(() => document.querySelector(".who")?.textContent === "Café de Coral");
  await page.click('#rvCat .pk[data-c="Food"]');
  await page.waitForSelector("#sheet", { state: "hidden" });
  await settle();
  assert.equal(await page.locator("#reviewBtn").count(), 0);
  step("review queue categorises everything");

  // The category is remembered for next time
  const r = await rpc("ss_log", { amount: "25", merchant: "café de coral" });
  assert.equal(r.tx.category, "Food");
  assert.match(r.message, /HK\$25\.00 at café de coral · HK\$4,769\.00 left/);
  step("learned rule auto-files the next Café de Coral payment: " + r.message);

  // 4. Quick add: FPS money in
  await page.click("#fab");
  await page.click('#fKind [data-k="in"]');
  await page.fill("#fAmt", "1200");
  await page.fill("#fParty", "Kush");
  await shot("quick-add-in");
  await page.click("#fSave");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await settle();
  assert.equal(await balText(), "HK$5,969.00");
  const sync1 = await rpc("ss_sync");
  const kush = sync1.tx.find(t => t.party === "Kush");
  assert.equal(kush.kind, "in"); assert.equal(kush.method, "fps"); assert.equal(+kush.amount, 1200);
  step("FPS money in added from the app and saved to the database");

  // 5. Offline: change is kept, then sent when back online
  await ctx.setOffline(true);
  await page.click("#fab");
  await page.click('#fKind [data-k="out"]');
  await page.fill("#fAmt", "50");
  await page.click("#fRecent .chip >> text=Kush").catch(async () => page.fill("#fParty", "Kush"));
  await page.fill("#fParty", "Kush");
  await page.click('#fCat .pk[data-c="Transfer"]');
  await page.click("#fSave");
  await page.waitForSelector(".status.warn");
  assert.match(await page.locator("#status").innerText(), /Offline · 1 change waiting/);
  assert.equal(await balText(), "HK$5,919.00");
  await shot("offline-pending");
  // the outbox survives a reload (app killed while offline)
  const outbox = await page.evaluate(() => localStorage.getItem("ss.outbox"));
  assert.match(outbox, /"merchant":"Kush"/);
  await ctx.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await settle();
  assert.equal((await rpc("ss_balance")).balance, 5919);
  step("offline payment queued, shown immediately, and saved once back online");

  // 6. Reload: data comes back
  await page.reload();
  await settle();
  assert.equal(await balText(), "HK$5,919.00");
  step("reload keeps everything");

  // 7. Balance check: bank says 5,880 → missing 39
  await page.click("#checkBtn");
  await page.fill("#rAmt", "5,880.00");
  await page.waitForSelector("text=less");
  await shot("reconcile");
  await page.click("#rFix");
  await settle();
  assert.equal(await balText(), "HK$5,880.00");
  assert.equal((await rpc("ss_balance")).balance, 5880);
  step("balance check corrects drift (−HK$39)");

  // 8. Edit + delete + undo
  await page.click(".tx >> text=Some Shop Ltd");
  await page.fill("#fAmt", "100");
  await page.click("#fSave");
  await settle();
  assert.equal(await balText(), "HK$5,900.00");
  await page.click(".tx >> text=Some Shop Ltd");
  await page.click("#fDel");
  await settle();
  assert.equal(await balText(), "HK$6,000.00");
  await page.click("#toast button");   // Undo
  await settle();
  assert.equal(await balText(), "HK$5,900.00");
  const back = (await rpc("ss_sync")).tx.find(t => t.party === "Some Shop Ltd");
  assert.equal(back.category, "Shopping");
  step("edit, delete and undo all reach the database");

  // 9. Subscriptions
  await page.click('#tabs [data-tab="subs"]');
  await page.click("#fab");
  await page.fill("#sName", "Netflix");
  await page.fill("#sAmt", "93");
  await page.fill("#sNext", "2026-12-20");
  await page.click("#sSave");
  await settle();
  assert.equal((await rpc("ss_sync")).subs[0].name, "Netflix");
  await shot("subs");
  step("subscription saved");

  // 10. Import from the old app
  await page.click('#tabs [data-tab="spend"]');
  await page.click("#gear");
  await shot("settings");
  page.once("dialog", d => d.dismiss());
  await page.fill("#stImport", "8432.60\n2026-11-01 08:40|MTR|12.4|Transport\n2026-11-03 19:10|Uniqlo|299|Shopping\n2026-11-04 10:00|Mum|500|Income\n---SUBS---\nSpotify|68|HKD|monthly|2026-12-15|🎧|");
  await page.click("#stImportBtn");
  await page.waitForSelector("text=Imported 3 transactions");
  await settle();
  const s2 = await rpc("ss_sync");
  assert.ok(s2.tx.find(t => t.party === "Uniqlo" && t.category === "Shopping" && +t.amount === -299));
  assert.ok(s2.tx.find(t => t.party === "Mum" && t.kind === "in"));
  assert.equal(s2.subs.length, 2);
  step("old Shivyspend log imported");

  // Final: UI balance == database balance, and month chips include November
  await page.click('.months .chip >> text="Nov 2026"');
  await shot("november");
  await page.click('.months .chip >> text="All time"');
  const uiBal = await balText();
  const dbBal = (await rpc("ss_balance")).balance;
  assert.equal(uiBal, "HK$" + dbBal.toLocaleString("en-HK", { minimumFractionDigits: 2 }));
  await page.click('.months .chip >> text="Dec 2026"');
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot("home-final");
  step(`UI balance matches database: ${uiBal}`);

  assert.deepEqual(errors, [], "no console errors");
  step("no console errors");
  await browser.close();
})().catch(e => { console.error("✗ " + e.stack); process.exit(1); });
