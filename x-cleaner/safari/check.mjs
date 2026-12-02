#!/usr/bin/env node
// 🧪 فحص نسخة متصفح X في Chromium بمقاس آيفون، على X وهمي يُحاكى بالكامل (لا يُرسل أي طلب حقيقي).
// الصفحة الوهمية تحمل سياسة أمان (CSP) صارمة مثل x.com: بلا unsafe-inline/unsafe-eval للسكربتات.
// التشغيل:  npm install playwright terser && node build.mjs && node check.mjs [مجلد-للقطات]
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const { chromium, devices } = createRequire(import.meta.url)("playwright");

const here = dirname(fileURLToPath(import.meta.url));
const shots = process.argv[2];
const bookmarklet = readFileSync(join(here, "dist", "bookmarklet.txt"), "utf8").trim();
const toolCode = readFileSync(join(here, "dist", "tool.txt"), "utf8");
const loaderCode = decodeURIComponent(bookmarklet.slice("javascript:".length));
assert.ok(bookmarklet.length < 3000 && !/[ #\n]/.test(bookmarklet), "عنوان الإشارة قصير وبلا محارف يفسدها المتصفح");

const CDN = "https://pbs.twimg.com";
const CSP = "default-src 'self'; script-src 'self' 'nonce-testnonce' 'unsafe-inline' 'wasm-unsafe-eval' *.twimg.com; style-src 'self' data: 'unsafe-inline'; " +
  "connect-src 'self' *.twimg.com; img-src 'self' data: blob: *.twimg.com; media-src 'self' data: blob:";
const HOME = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>X</title><script nonce="testnonce">window.__xpage=1;<\/script></head><body><h1>X (fake)</h1></body></html>`;
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

// حساب بشكل نتيجة GraphQL لـ X
function xUser(id, screen, extra = {}) {
  const legacy = {
    screen_name: screen, name: extra.name !== undefined ? extra.name : "اسم " + screen,
    profile_image_url_https: `${CDN}/profile_images/${id}/avatar_normal.jpg`,
    followers_count: 0, friends_count: 0, statuses_count: 0, favourites_count: 0,
    following: Boolean(extra.following), followed_by: Boolean(extra.followed_by), protected: Boolean(extra.protected),
    verified: false, description: "", created_at: "Wed Oct 10 20:19:24 +0000 2018", location: "", ...extra.legacy,
  };
  return { rest_id: String(id), is_blue_verified: Boolean(extra.verified), legacy, professional: extra.professional, __typename: "User" };
}
function botUser(id) {
  return xUser(id, "x" + (1000000 + id * 37), { name: "", legacy: { profile_image_url_https: `${CDN}/sticky/default_profile_images/default_profile_normal.png` } });
}

const mutual = Array.from({ length: 6 }, (_, i) => xUser(100 + i, "friend_" + i, { following: true, followed_by: true }));
const fake = {
  following: [...mutual, ...Array.from({ length: 30 }, (_, i) => xUser(200 + i, "stranger_" + i, { following: true })), xUser(300, "news", { following: true, verified: true })],
  followers: [...mutual, ...Array.from({ length: 9 }, (_, i) => xUser(400 + i, "fan_" + i, { followed_by: true })), ...Array.from({ length: 5 }, (_, i) => botUser(500 + i))],
  requests: [],
  inflight: 0,
  maxInflight: 0,
  failPostsWith: null,
  rateLimit: { op: null, left: 0 },
};
const json = (route, status, body) => route.fulfill({ status, contentType: "application/json; charset=utf-8", body: JSON.stringify(body) });

/** خط زمني GraphQL لصفحة من قائمة. */
function timeline(items, start, size) {
  const page = items.slice(start, start + size);
  const entries = page.map((u) => ({ entryId: "user-" + u.rest_id, content: { itemContent: { user_results: { result: u } } } }));
  if (start + size < items.length) entries.push({ entryId: "cursor-bottom-x", content: { value: "cursor:" + (start + size) } });
  return { data: { user: { result: { timeline: { timeline: { instructions: [{ type: "TimelineAddEntries", entries }] } } } } } };
}

async function handle(route) {
  const request = route.request();
  const url = new URL(request.url());
  if (url.pathname === "/") return route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", headers: { "content-security-policy": CSP }, body: HOME });
  fake.requests.push({ method: request.method(), path: url.pathname, url: request.url(), headers: request.headers(), body: request.postData() || "" });
  fake.inflight += 1;
  fake.maxInflight = Math.max(fake.maxInflight, fake.inflight);
  await new Promise((r) => setTimeout(r, 40));
  fake.inflight -= 1;
  const gql = url.pathname.match(/\/i\/api\/graphql\/[^/]+\/(\w+)$/);
  const op = gql && gql[1];
  if (op === "Followers" || op === "Following") {
    if (fake.rateLimit.left > 0 && fake.rateLimit.op === op) {
      fake.rateLimit.left -= 1;
      return json(route, 429, { errors: [{ code: 88, message: "Rate limit exceeded" }] });
    }
    const vars = JSON.parse(url.searchParams.get("variables") || "{}");
    const items = op === "Followers" ? fake.followers : fake.following;
    const start = vars.cursor ? Number(vars.cursor.split(":")[1]) : 0;
    return json(route, 200, timeline(items, start, 12));
  }
  if (op === "UserByRestId" || op === "UserByScreenName") {
    const vars = JSON.parse(url.searchParams.get("variables") || "{}");
    if (op === "UserByRestId") return json(route, 200, { data: { user: { result: xUser(111, "me_account", { name: "حسابي أنا", legacy: { followers_count: 1200, friends_count: 300, statuses_count: 5000 } }) } } });
    const screen = vars.screen_name;
    if (screen === "ghosted") return json(route, 200, { data: { user: { result: { __typename: "UserUnavailable", reason: "Suspended" } } } });
    if (screen === "news") {
      return json(route, 200, { data: { user: { result: xUser(300, "news", { verified: true, professional: { category: [{ name: "وسيلة إعلامية" }] },
        legacy: { description: "آخر الأخبار", followers_count: 128400, friends_count: 87, statuses_count: 50120, favourites_count: 42, location: "الرياض", created_at: "Mon Mar 21 20:50:14 +0000 2016", url: "https://t.co/x", entities: { url: { urls: [{ expanded_url: "https://news.example.com" }] } } } }) } } });
    }
    const found = [...fake.following, ...fake.followers].find((u) => u.legacy.screen_name === screen);
    return found ? json(route, 200, { data: { user: { result: found } } }) : json(route, 200, { data: { user: {} } });
  }
  if (op === "RemoveFollower" && request.method() === "POST") {
    if (fake.failPostsWith) return json(route, fake.failPostsWith.status, fake.failPostsWith.body);
    const id = JSON.parse(request.postData() || "{}").variables.target_user_id;
    fake.followers = fake.followers.filter((u) => u.rest_id !== String(id));
    return json(route, 200, { data: { remove_follower: { unfollow_followers: { __typename: "UnfollowFollowersResponse" } } } });
  }
  if (url.pathname.endsWith("/friendships/destroy.json") && request.method() === "POST") {
    if (fake.failPostsWith) return json(route, fake.failPostsWith.status, fake.failPostsWith.body);
    const id = new URLSearchParams(request.postData() || "").get("user_id");
    fake.following = fake.following.filter((u) => u.rest_id !== String(id));
    return json(route, 200, { id_str: String(id), following: false, screen_name: "x" });
  }
  return json(route, 404, { errors: [{ code: 34, message: "Sorry, that page does not exist" }] });
}

const browser = await chromium.launch();
const context = await browser.newContext({ ...devices["iPhone 14"], locale: "ar", permissions: ["clipboard-read", "clipboard-write"] });
await context.route("https://x.com/**", handle);
await context.route(`${CDN}/**`, (route) => route.fulfill({ status: 200, contentType: "image/png", headers: { "access-control-allow-origin": "*" }, body: PIXEL }));
await context.addInitScript(() => {
  window.__xCleanerTest = { scanDelay: [0.03, 0.06], scanPause: [0.05, 0.1], scanBackoff: [0.3, 0.3, 0.3] };
});
await context.addCookies(
  [["twid", "u%3D111", false], ["ct0", "CT0TOKEN", false], ["auth_token", "secret", true]].map(([name, value, httpOnly]) => ({
    name, value, httpOnly, domain: ".x.com", path: "/", secure: true,
  })),
);
const page = await context.newPage();
page.on("framenavigated", (frame) => { if (frame === page.mainFrame()) fake.inflight = 0; });
const problems = [];
page.on("pageerror", (error) => problems.push("pageerror: " + error.message));
page.on("console", (message) => {
  if (message.type() === "error" && !/^Failed to load resource|net::ERR_FAILED/.test(message.text())) problems.push("console: " + message.text());
});
const dialogs = [];
page.on("dialog", (dialog) => { dialogs.push(dialog.message()); dialog.dismiss(); });

const $ = (selector) => page.locator(selector);
const inTool = (fn, arg) => page.evaluate(fn, arg);
const go = (name) => $(`[data-nav=${name}]`).click();
const doneCount = async () => Number(await $("[data-job=done]").textContent());
const waitDone = (n) => page.waitForFunction((min) => Number(document.querySelector("#ig-cleaner-root").shadowRoot.querySelector("[data-job=done]").textContent) >= min, n, { timeout: 60000 });
const waitScan = (pattern) => page.waitForFunction((src) => new RegExp(src).test(document.querySelector("#ig-cleaner-root").shadowRoot.querySelector("[data-scan=text]").textContent), pattern, { timeout: 60000 });
const setSpeed = async (values) => {
  await go("settings");
  for (const [key, value] of Object.entries(values)) {
    await $(`[data-set=${key}]`).fill(String(value));
    await $(`[data-set=${key}]`).blur();
  }
};
const watchCsp = () => inTool(() => document.addEventListener("securitypolicyviolation", (e) => console.error("CSP violation: " + e.violatedDirective + " " + e.blockedURI)));
const open = async () => { await page.goto("https://x.com/"); await watchCsp(); await inTool(loaderCode); await $("[data-act=scan]").waitFor(); };
const fresh = async (hook, stored) => {
  await page.goto("https://x.com/");
  await watchCsp();
  await inTool(([h, saved]) => { if (saved) localStorage.setItem("xCleaner.v1", JSON.stringify(saved)); else localStorage.removeItem("xCleaner.v1"); if (h) Object.assign(window.__xCleanerTest, h); }, [hook || null, stored || null]);
  await inTool(toolCode);
  await $("[data-act=scan]").waitFor();
};
const tabCounts = async () => (await $("[data-tab]").allTextContents()).map((t) => { const v = t.match(/\(([^)]+)\)/)[1]; return v === "—" ? null : Number(v); });
const cooldownNote = $(".note.bad").filter({ hasText: "فترة تهدئة" });
const posts = () => fake.requests.filter((r) => r.method === "POST");
const step = (text) => console.log("✓ " + text);

// 1) خارج x.com: تنبيه فقط
await page.goto("about:blank");
await inTool(toolCode);
await inTool(loaderCode);
for (let i = 0; i < 40 && dialogs.length < 2; i += 1) await page.waitForTimeout(50);
assert.equal(dialogs.length, 2);
assert.equal(await inTool(() => Boolean(window.__xCleaner) || Boolean(document.getElementById("igc-paste"))), false);
step("خارج X: تنبيه فقط");

// 2) الاختصارات
await page.goto("https://x.com/");
assert.equal(await inTool(`(() => { let c = 0; const completion = () => { c += 1; }; ${toolCode}; return c; })()`), 1);
await $("[data-act=scan]").waitFor();
step("طريقة الاختصارات: الكود يعمل ويستدعي completion");

// 3) الإشارة: لصق مرة واحدة
await page.goto("https://x.com/");
await watchCsp();
await inTool(loaderCode);
await $("#igc-paste textarea").fill(toolCode);
await $("#igc-paste button").first().click();
await $("[data-act=scan]").waitFor();
assert.equal(await inTool(() => localStorage.getItem("xCleaner.code").length), toolCode.trim().length);
step("طريقة الإشارة: لصق مرة واحدة ثم تشغيل مباشر");

// 4) الرئيسية: معلومات حسابك بطلب واحد (UserByRestId)
await $(".hero-user").filter({ hasText: "@me_account" }).waitFor();
assert.equal(await $(".hero-name").textContent(), "حسابي أنا");
assert.deepEqual(await $(".hero-counts b").allTextContents(), ["5,000", "1,200", "300"]);
assert.ok(fake.requests.filter((r) => /UserByRestId/.test(r.path)).length >= 1, "جُلبت معلومات الحساب");
const first = fake.requests.find((r) => /Followers|Following|UserByRestId/.test(r.path));
assert.equal(first.headers["authorization"].slice(0, 7), "Bearer ");
assert.equal(first.headers["x-csrf-token"], "CT0TOKEN");
assert.equal(first.headers["x-twitter-auth-type"], "OAuth2Session");
const infoBefore = fake.requests.filter((r) => /UserByRestId/.test(r.path)).length;
await open();
await $(".hero-user").filter({ hasText: "@me_account" }).waitFor();
await page.waitForTimeout(300);
assert.equal(fake.requests.filter((r) => /UserByRestId/.test(r.path)).length, infoBefore, "المعلومات محفوظة — لا طلب جديد عند إعادة الفتح");
step("الرئيسية: بطاقة الحساب بترويسات X، محفوظة عند إعادة الفتح");

// 5) الفحص: المتابِعون أولاً، التبويبات، بطاقات الأرقام
await $("[data-act=scan]").click();
await waitScan("^📊");
assert.deepEqual(await $("[data-tile] b").allTextContents(), ["31", "14", "6", "5"]);
const lists = fake.requests.filter((r) => /\/(Followers|Following)$/.test(r.path));
assert.match(lists[0].path, /Followers$/);
if (shots) await page.screenshot({ path: join(shots, "x-home.png") });
await $("[data-tile=nofollowback]").click();
assert.deepEqual(await $("[data-tab]").allTextContents(), ["لا يتابعونني (31)", "يتابعونني ولا أتابعهم (14)", "متبادل (6)", "كل متابعيني (20)", "كل من أتابعهم (37)"]);
step("الفحص: " + (await $("[data-tile] span").allTextContents()).join(" · "));
if (shots) await page.screenshot({ path: join(shots, "x-lists.png") });

// 6) الفلتر ونسخ الأسماء
await $("[data-tab=followers]").click();
await $("[data-set=filter]").selectOption("suspect");
assert.equal(await $(".item").count(), 5);
await $("[data-act=copy]").click();
assert.deepEqual((await inTool(() => navigator.clipboard.readText())).split("\n"), fake.followers.slice(-5).map((u) => u.legacy.screen_name));
await $("[data-set=filter]").selectOption("all");
await $("[data-tab=nofollowback]").click();
step("الفلتر «المشتبه بهم» ونسخ الأسماء");

// 7) سرعة 3 ثوانٍ، حماية حساب، تحديد الكل، تنفيذ إلغاء المتابعة (REST destroy.json)
await setSpeed({ delay: 3, burst: 0, hourly: 0, daily: 0 });
await go("clean");
await $(".item .star").first().click();
await $("[data-act=all]").click();
assert.equal(await $("[data-act=go]").textContent(), "إلغاء متابعة 30 حساب");
await $("[data-act=go]").click();
await $("[data-act=confirm]").click();
await waitDone(2);
if (shots) await page.screenshot({ path: join(shots, "x-job.png") });
await $("[data-act=stop]").click();
const stoppedAt = await doneCount();
assert.equal(fake.following.length, 37 - stoppedAt);
assert.ok(fake.following.some((u) => u.rest_id === "100"), "الصديق المتبادل لم يُمس");
const post = posts()[0];
assert.match(post.path, /friendships\/destroy\.json$/);
assert.equal(new URLSearchParams(post.body).get("user_id").length > 0, true);
assert.equal(post.headers["x-csrf-token"], "CT0TOKEN");
step(`إلغاء متابعة ${stoppedAt} ثم إيقاف — عبر destroy.json`);

// 8) إعادة تحميل: محفوظة وتُستكمل بطلبك
const before = posts().length;
await open();
await go("clean");
assert.match(await $("[data-card=job] h2").textContent(), /متوقفة/);
await page.waitForTimeout(400);
assert.equal(posts().length, before);
await $("[data-act=resume]").click();
await waitDone(stoppedAt + 1);
await $("[data-act=stop]").click();
step("بعد إعادة التحميل: محفوظة وتُستكمل بطلبك");

// 9) حذف المتابعين المشتبه بهم (GraphQL RemoveFollower)
await $("[data-act=dismiss]").click();
await $("[data-act=scan]").click();
await $("[data-card=lists]").waitFor({ timeout: 60000 });
await $("[data-tab=followers]").click();
await $("[data-set=filter]").selectOption("suspect");
await $("[data-act=all]").click();
assert.equal(await $("[data-act=go]").textContent(), "حذف 5 حسابات");
await $("[data-act=go]").click();
await $("[data-act=confirm]").click();
await waitDone(3);
assert.ok(fake.requests.some((r) => /RemoveFollower$/.test(r.path) && r.method === "POST"));
const rf = posts().find((r) => /RemoveFollower$/.test(r.path));
assert.equal(JSON.parse(rf.body).queryId.length > 0, true);
step("حذف المتابعين: المسار RemoveFollower صحيح");

// 10) تحذير أثناء التنفيذ ← توقف فوري وتهدئة 24 ساعة (نبدأ عملية إلغاء متابعة جديدة تفشل أول POST)
await $("[data-act=dismiss]").click();
await $("[data-set=filter]").selectOption("all");
await $("[data-tab=following]").click();
await $("[data-act=all]").click();
fake.failPostsWith = { status: 403, body: { errors: [{ code: 326, message: "account temporarily locked" }] } };
await $("[data-act=go]").click();
await $("[data-act=confirm]").click();
await $("[data-card=job] h2").filter({ hasText: "طلب التهدئة" }).waitFor({ timeout: 30000 });
fake.failPostsWith = null;
assert.match(await cooldownNote.textContent(), /الباقي: يوم/);
assert.equal(await $("[data-act=scan]").isDisabled(), true);
step("تحذير X: توقف فوري وتهدئة");

// 11) السجل
await go("log");
await $("[data-log=actions]").click();
assert.ok(await $(".logrow").count() >= 4);
step("السجل محفوظ");

// 12) الأدوات: بطاقة حساب + لوحة OSINT (تاريخ الإنشاء والموقع) — بعد تخطّي تهدئة الخطوة 10 يدوياً
await cooldownNote.getByRole("button", { name: "تخطّي الآن" }).click();
await go("tools");
await $("[data-tool=input]").fill("@news");
await $("[data-act=tool]").click();
await $("[data-tool=profile]").waitFor();
const card = await $("[data-tool=profile]").textContent();
assert.match(card, /@news/);
assert.match(card, /موثّق/);
assert.match(card, /128,400/);
const osint = await $("[data-osint]").textContent();
assert.match(osint, /رقم الحساب.*300/s);
assert.match(osint, /تاريخ الإنشاء.*2016/s, "تاريخ إنشاء X العلني يظهر");
assert.match(osint, /الموقع.*الرياض/s);
assert.match(osint, /لا تُكشف بيانات خاصة/);
const archiveHref = await $("[data-osint] a").first().getAttribute("href");
assert.equal(archiveHref, "https://web.archive.org/web/*/https://x.com/news");
if (shots) await page.screenshot({ path: join(shots, "x-tools.png") });
step("الأدوات: بطاقة حساب + تاريخ الإنشاء والموقع");

// 13) حساب معلّق + مدخل خاطئ
await $("[data-tool=input]").fill("ghosted");
await $("[data-act=tool]").click();
await $("[data-tool=message]").filter({ hasText: "غير متاح" }).waitFor();
await $("[data-tool=input]").fill("مدخل غلط!!");
await $("[data-act=tool]").click();
await $("[data-tool=message]").filter({ hasText: "لم أفهم المدخل" }).waitFor();
await $("[data-tool=input]").fill("https://twitter.com/friend_0");
await $("[data-act=tool]").click();
await $("[data-tool=profile]").waitFor();
assert.match(await $("[data-tool=profile]").textContent(), /@friend_0/);
step("الأدوات: رابط تويتر، حساب معلّق، ومدخل خاطئ");

// 14) 429 أثناء الفحص ← انتظار ثم إكمال
await $("[data-tool=input]").fill("");
await fresh();
fake.rateLimit = { op: "Followers", left: 2 };
await $("[data-act=scan]").click();
await waitScan("^📊");
assert.deepEqual((await tabCounts()).slice(3), [fake.followers.length, fake.following.length]);
assert.equal(await cooldownNote.count(), 0);
step("429 أثناء الفحص: انتظر ثم أكمل");

// 15) تخطّي التهدئة يدوياً
await fresh(null, { blockedUntil: Date.now() / 1000 + 3000, blockedReason: "X طلب التمهّل (HTTP 429).", blockedKind: "scan" });
assert.equal(await $("[data-act=scan]").isDisabled(), true);
await cooldownNote.getByRole("button", { name: "تخطّي الآن" }).click();
assert.equal(await $("[data-act=scan]").isDisabled(), false);
assert.equal(await inTool(() => JSON.parse(localStorage.getItem("xCleaner.v1")).blockedUntil), 0);
step("زر تخطّي: يُلغي مؤقّت الأداة يدوياً");

assert.equal(fake.maxInflight, 1, "طلب واحد فقط في كل لحظة");
assert.deepEqual(problems, []);
step("لا أخطاء ولا مخالفات CSP، وطلب واحد في كل لحظة");
await browser.close();
console.log("\nكل الفحوص نجحت.");
