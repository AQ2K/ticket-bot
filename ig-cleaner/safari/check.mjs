#!/usr/bin/env node
// 🧪 فحص نسخة المتصفح في Chromium بمقاس آيفون، على Instagram وهمي يُحاكى بالكامل (لا يُرسل أي طلب حقيقي).
// الصفحة الوهمية تحمل سياسة أمان (CSP) صارمة مثل Instagram: بلا unsafe-inline ولا unsafe-eval للسكربتات.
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

const CSP = "default-src 'self' blob:; script-src 'self' blob: 'nonce-testnonce' 'wasm-unsafe-eval'; style-src 'self' data: blob: 'unsafe-inline'; connect-src 'self'; img-src 'self' data: blob:; media-src 'self' data: blob:";
const HOME = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Instagram</title></head>
<body><h1>Instagram (fake)</h1><script type="application/json">["DTSGInitialData",[],{"token":"DTSG_TOKEN"},258]{"client_revision":1012345678}</script></body></html>`;

const person = (pk, username, extra = {}) => ({ pk, username, full_name: "Some Name", profile_pic_url: "https://cdn.example/x.jpg", ...extra });
const bot = (pk) => person(pk, `user${10000000 + pk * 7919}`, { full_name: "", has_anonymous_profile_picture: true });
const mutual = Array.from({ length: 6 }, (_, i) => person(100 + i, `friend.${i}`));
const fake = {
  following: [...mutual, ...Array.from({ length: 30 }, (_, i) => person(200 + i, `stranger_${i}`)), person(300, "daily.news", { is_verified: true })],
  followers: [...mutual, ...Array.from({ length: 9 }, (_, i) => person(400 + i, `fan.${i}`)), ...Array.from({ length: 5 }, (_, i) => bot(500 + i))],
  requests: [],
  inflight: 0,
  maxInflight: 0,
  failPostsWith: null,
  rateLimit: { kind: null, left: 0 }, // ردّ 429 على قراءة قائمة معيّنة لعدد من المرات
};
const json = (route, status, body) => route.fulfill({ status, contentType: "application/json; charset=utf-8", body: JSON.stringify(body) });

async function handle(route) {
  const request = route.request();
  const url = new URL(request.url());
  if (url.pathname === "/") {
    return route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", headers: { "content-security-policy": CSP }, body: HOME });
  }
  fake.requests.push({ method: request.method(), path: url.pathname, query: url.searchParams.get("query"), headers: request.headers(), body: request.postData() || "" });
  fake.inflight += 1;
  fake.maxInflight = Math.max(fake.maxInflight, fake.inflight);
  await new Promise((resolve) => setTimeout(resolve, 40));
  fake.inflight -= 1;
  const list = url.pathname.match(/^\/api\/v1\/friendships\/111\/(followers|following)\/$/);
  if (list) {
    if (fake.rateLimit.left > 0 && fake.rateLimit.kind === list[1]) {
      fake.rateLimit.left -= 1;
      return json(route, 429, { message: "Please wait a few minutes before you try again.", status: "fail" });
    }
    const items = fake[list[1]];
    const query = url.searchParams.get("query");
    if (query !== null) return json(route, 200, { users: items.filter((u) => u.username === query), status: "ok" });
    const start = Number(url.searchParams.get("max_id") || 0);
    const body = { users: items.slice(start, start + 12), status: "ok" };
    if (start + 12 < items.length) body.next_max_id = String(start + 12);
    return json(route, 200, body);
  }
  if (request.method() === "POST" && fake.failPostsWith) return json(route, fake.failPostsWith.status, fake.failPostsWith.body);
  const destroy = url.pathname.match(/^\/api\/v1\/friendships\/destroy\/(\d+)\/$/);
  if (destroy && request.method() === "POST") {
    fake.following = fake.following.filter((u) => u.pk !== Number(destroy[1]));
    return json(route, 200, { status: "ok", friendship_status: { following: false, outgoing_request: false } });
  }
  const remove = url.pathname.match(/^\/api\/v1\/web\/friendships\/(\d+)\/remove_follower\/$/);
  if (remove && request.method() === "POST") {
    fake.followers = fake.followers.filter((u) => u.pk !== Number(remove[1]));
    return json(route, 200, { status: "ok" });
  }
  return json(route, 404, { status: "fail", message: "not found" });
}

const browser = await chromium.launch();
const context = await browser.newContext({ ...devices["iPhone 14"], locale: "ar" });
await context.route("https://www.instagram.com/**", handle);
// أزمنة انتظار الفحص الحقيقية (ثوانٍ ودقائق) تُقصَّر هنا حتى ينتهي الفحص الآلي سريعاً
await context.addInitScript(() => {
  window.__igCleanerTest = { scanDelay: [0.03, 0.06], scanPause: [0.05, 0.1], scanBackoff: [0.3, 0.3, 0.3] };
});
await context.addCookies(
  [["ds_user_id", "111", false], ["csrftoken", "CSRF123", false], ["sessionid", "111%3Asecret", true]].map(([name, value, httpOnly]) => ({
    name, value, httpOnly, domain: ".instagram.com", path: "/", secure: true,
  })),
);
const page = await context.newPage();
const problems = [];
page.on("pageerror", (error) => problems.push("pageerror: " + error.message));
page.on("console", (message) => {
  // رد 400 المحاكى للتحذير يسجّله المتصفح كخطأ تحميل — متوقع وليس خللاً في الأداة
  if (message.type() === "error" && !/^Failed to load resource|net::ERR_FAILED/.test(message.text())) problems.push("console: " + message.text());
});

const $ = (selector) => page.locator(selector);
const doneCount = async () => Number(await $("[data-job=done]").textContent());
const waitDone = (n) => page.waitForFunction(
  (min) => Number(document.querySelector("#ig-cleaner-root").shadowRoot.querySelector("[data-job=done]").textContent) >= min, n, { timeout: 60000 });
const setSpeed = async (values) => {
  for (const [key, value] of Object.entries(values)) {
    await $(`[data-set=${key}]`).fill(String(value));
    await $(`[data-set=${key}]`).blur();
  }
};
const watchCsp = () => page.evaluate(() => document.addEventListener("securitypolicyviolation", (e) => console.error("CSP violation: " + e.violatedDirective + " " + e.blockedURI)));
// بعد أول لصق يكون كود الأداة محفوظاً، فالمحمّل (ما تحمله الإشارة المرجعية) يشغّله مباشرة
const open = async () => {
  await page.goto("https://www.instagram.com/");
  await watchCsp();
  await page.evaluate(loaderCode);
  await $("[data-act=scan]").waitFor();
};
const step = (text) => console.log("✓ " + text);

// 1) خارج instagram.com لا تفعل الأداة ولا المحمّل شيئاً غير تنبيه
await page.goto("about:blank");
const dialogs = [];
page.on("dialog", (dialog) => { dialogs.push(dialog.message()); dialog.dismiss(); });
await page.evaluate(toolCode);
await page.evaluate(loaderCode);
// كود الأداة يُحقن كعنصر script، فتنبيهه يأتي بعد لحظة
for (let i = 0; i < 40 && dialogs.length < 2; i += 1) await page.waitForTimeout(50);
assert.equal(dialogs.length, 2);
assert.equal(await page.evaluate(() => Boolean(window.__igCleaner) || Boolean(document.getElementById("igc-paste"))), false);
step("خارج Instagram: تنبيه فقط");

// 2) الاختصارات: نفس الكود يستدعي completion إن وُجدت، ولا يتعطل إن لم توجد
await page.goto("https://www.instagram.com/");
assert.equal(await page.evaluate(`(() => { let called = 0; const completion = () => { called += 1; }; ${toolCode}; return called; })()`), 1);
await $("[data-act=scan]").waitFor();
step("طريقة الاختصارات: الكود يعمل ويستدعي completion");

// 3) الإشارة المرجعية: المحمّل القصير يطلب لصق الكود مرة واحدة ثم يشغّله بعنوان blob: (المسموح في CSP)
await page.goto("https://www.instagram.com/");
await watchCsp();
await page.evaluate(loaderCode);
await $("#igc-paste textarea").fill("hello");
await $("#igc-paste button").first().click();
assert.equal(dialogs.length, 3, "نص ليس كود الأداة يُرفض");
assert.equal(await page.evaluate(() => localStorage.getItem("igCleaner.code")), null);
await $("#igc-paste textarea").fill(toolCode);
await $("#igc-paste button").first().click();
await $("[data-act=scan]").waitFor();
assert.equal(await $("#igc-paste").count(), 0);
assert.equal(await page.evaluate(() => localStorage.getItem("igCleaner.code").length), toolCode.trim().length);
await open();
assert.equal(await $("#igc-paste").count(), 0, "المرة الثانية بلا لصق");
assert.match(await $(".chip").first().textContent(), /حساب رقم 111/);
await page.evaluate(loaderCode); // ضغطة ثانية على الإشارة لا تكرر الواجهة
assert.equal(await page.evaluate(() => document.querySelectorAll("#ig-cleaner-root").length), 1);
step("طريقة الإشارة: لصق مرة واحدة ثم تشغيل مباشر");

// 4) الفحص
await $("[data-act=scan]").click();
await $("[data-card=lists]").waitFor({ timeout: 60000 });
assert.deepEqual(await $("[data-tab]").allTextContents(), ["أتابعهم ولا يتابعوني (31)", "كل متابعيني (20)", "كل من أتابعهم (37)"]);
const firstList = fake.requests.find((r) => r.path.includes("/following/"));
assert.equal(firstList.headers["x-ig-app-id"], "936619743392459");
assert.equal(firstList.headers["x-csrftoken"], "CSRF123");
assert.equal(firstList.headers["x-requested-with"], "XMLHttpRequest");
step("الفحص: " + (await $("[data-tab]").allTextContents()).join(" · "));
if (shots) await page.screenshot({ path: join(shots, "safari-lists.png") });

// 4) سرعة 3 ثوانٍ بلا استراحات ولا حدود، ثم تحديد الكل والتنفيذ
await $("details summary").click();
await setSpeed({ delay: 3, burst: 0, hourly: 0, daily: 0 });
assert.match(await $("[data-speed=rate]").textContent(), /سريع جداً/);
await $(".item .star").first().click(); // حماية أول حساب
await $("[data-act=all]").click();
assert.equal(await $("[data-act=all]").textContent(), "تحديد الكل (30)");
assert.equal(await $("[data-act=go]").textContent(), "إلغاء متابعة 30 حساب");
await $("[data-act=go]").click();
await $("[data-act=confirm]").click();
await waitDone(2);
assert.match(await $("[data-job=wait]").textContent(), /الحساب التالي بعد/);
assert.equal(await page.evaluate(() => window.__igCleaner.background()), true, "الصوت الصامت يعمل أثناء التنفيذ");
assert.equal(await $("[data-set=delay]").isDisabled(), true);
if (shots) await page.screenshot({ path: join(shots, "safari-job.png") });
await $("[data-act=stop]").click();
const stoppedAt = await doneCount();
assert.equal(await page.evaluate(() => window.__igCleaner.background()), false, "يتوقف الصوت مع توقف التنفيذ");
assert.equal(fake.following.length, 37 - stoppedAt);
assert.ok(fake.following.some((u) => u.pk === 100), "الصديق المتبادل لم يُمس");
const post = fake.requests.find((r) => r.method === "POST");
assert.match(post.path, /^\/api\/v1\/friendships\/destroy\/\d+\/$/);
const form = new URLSearchParams(post.body);
assert.equal(form.get("fb_dtsg"), "DTSG_TOKEN");
assert.equal(form.get("jazoest"), "2" + [..."DTSG_TOKEN"].reduce((sum, ch) => sum + ch.charCodeAt(0), 0));
assert.equal(post.headers["x-csrftoken"], "CSRF123");
assert.equal(post.headers["content-type"], "application/x-www-form-urlencoded");
step(`تنفيذ ${stoppedAt} ثم إيقاف — الطلب بنفس حقول الموقع`);

// 5) إعادة تحميل الصفحة: العملية محفوظة ولا تكمل وحدها، ثم «إكمال الباقي»
const postsBefore = fake.requests.filter((r) => r.method === "POST").length;
await open();
assert.match(await $("[data-card=job] h2").textContent(), /متوقفة/);
assert.equal(await $("[data-act=resume]").textContent(), `▶️ إكمال الباقي (${30 - stoppedAt})`);
assert.equal(await $("[data-set=delay]").inputValue(), "3");
await page.waitForTimeout(500);
assert.equal(fake.requests.filter((r) => r.method === "POST").length, postsBefore);
await $("[data-act=resume]").click();
await waitDone(stoppedAt + 1);
await $("[data-act=stop]").click();
step("بعد إعادة التحميل: محفوظة وتُستكمل بطلبك فقط");

// 6) حذف المتابعين المشتبه بهم — أول عمليتين يُتأكد منهما من القائمة
await $("[data-card=job] button.ghost").click();
await $("[data-act=scan]").click();
await $("[data-card=lists]").waitFor({ timeout: 60000 });
await $("[data-tab=followers]").click();
await $(".toolbar label input[type=checkbox]").check();
assert.equal(await $(".item").count(), 5);
await $("[data-act=all]").click();
assert.equal(await $("[data-act=go]").textContent(), "حذف 5 حسابات");
await $("[data-act=go]").click();
await $("[data-act=confirm]").click();
await waitDone(3);
const checks = fake.requests.filter((r) => r.query).map((r) => r.query);
assert.equal(checks.length, 2);
assert.ok(fake.requests.some((r) => /^\/api\/v1\/web\/friendships\/\d+\/remove_follower\/$/.test(r.path)));
step("حذف المتابعين: المسار صحيح والتأكد من أول عمليتين فقط");

// 7) تحذير من Instagram ← توقف فوري وتهدئة
fake.failPostsWith = { status: 400, body: { message: "feedback_required", spam: true, status: "fail" } };
await $("[data-card=job] h2").filter({ hasText: "طلب التهدئة" }).waitFor({ timeout: 30000 });
const postsAtBlock = fake.requests.filter((r) => r.method === "POST").length;
assert.match(await $(".note.bad").first().textContent(), /فترة تهدئة/);
assert.equal(await $("[data-act=scan]").isDisabled(), true);
assert.equal(await $("[data-act=resume]").isHidden(), true);
await page.waitForTimeout(4500);
assert.equal(fake.requests.filter((r) => r.method === "POST").length, postsAtBlock, "لا طلب بعد التحذير");
step("تحذير Instagram: توقف فوري وتهدئة بلا أي طلب");
if (shots) await page.screenshot({ path: join(shots, "safari-blocked.png") });

// زر التحديث يمسح الكود المحفوظ فيطلب المحمّل لصقه من جديد
await $("main > p button").click();
assert.equal(await page.evaluate(() => localStorage.getItem("igCleaner.code")), null);

// 8) متصفح يرفض fetch (كما حدث على iOS) ← تنتقل الأداة إلى XMLHttpRequest والفحص ينجح
await page.evaluate(() => { localStorage.removeItem("igCleaner.v1"); });
await page.goto("https://www.instagram.com/");
await watchCsp();
await page.evaluate(() => {
  const real = window.fetch;
  window.fetch = (url, init) => (String(url).includes("/api/v1/") ? Promise.reject(new TypeError("Load failed")) : real(url, init));
});
await page.evaluate(toolCode);
await $("[data-act=scan]").click();
await $("[data-card=lists]").waitFor({ timeout: 60000 });
assert.match((await $("[data-tab]").allTextContents())[2], /كل من أتابعهم/);
step("fetch مرفوض: الفحص ينجح عبر XMLHttpRequest");

// 9) فشل الاتصال كلياً ← رسالة فيها السبب الحقيقي ومعلومات التشخيص
await page.goto("https://www.instagram.com/");
await context.route("https://www.instagram.com/api/v1/friendships/**", (route) => route.abort());
await page.evaluate(toolCode);
await $("[data-act=scan]").click();
const failure = $(".note.bad").filter({ hasText: "توقف الفحص" });
await failure.waitFor({ timeout: 30000 });
const failureText = await failure.textContent();
assert.match(failureText, /تعذّر الاتصال بـ Instagram \(TypeError: .+ · Error: XHR error\)/);
assert.match(failureText, /الإصدار \d+ · سياق (الصفحة|معزول) · csrf ✓ · الصفحة 200 · القائمة fetch ✗ .+ · القائمة XHR ✗/);
await context.unroute("https://www.instagram.com/api/v1/friendships/**");
step("فشل الاتصال: " + failureText.slice(0, 110) + "…");

// صفحة جديدة بلا حالة محفوظة، مع إمكان تعديل أزمنة الفحص
const fresh = async (hook, stored) => {
  await page.goto("https://www.instagram.com/");
  await watchCsp();
  await page.evaluate(([h, saved]) => {
    if (saved) localStorage.setItem("igCleaner.v1", JSON.stringify(saved));
    else localStorage.removeItem("igCleaner.v1");
    if (h) Object.assign(window.__igCleanerTest, h);
  }, [hook || null, stored || null]);
  await page.evaluate(toolCode);
  await $("[data-act=scan]").waitFor();
};
const tabCounts = async () => (await $("[data-tab]").allTextContents()).map((text) => Number(text.match(/\((\d+)\)/)[1]));
const cooldownNote = $(".note.bad").filter({ hasText: "فترة تهدئة" });

// 10) حد القراءة (429) أثناء الفحص ← انتظار ثم إكمال من نفس الصفحة، بلا تهدئة
await fresh();
fake.rateLimit = { kind: "followers", left: 2 };
await $("[data-act=scan]").click();
await $("[data-card=lists]").waitFor({ timeout: 60000 });
assert.deepEqual((await tabCounts()).slice(1), [fake.followers.length, fake.following.length]);
assert.equal(await cooldownNote.count(), 0);
assert.equal(await $(".note.bad").filter({ hasText: "توقف الفحص" }).count(), 0);
step("429 أثناء الفحص: انتظر ثم أكمل القراءة كاملة");

// 11) حد القراءة لا ينفك ← يبقى ما قُرئ صالحاً، والتهدئة ساعة لا يوماً
await fresh();
fake.rateLimit = { kind: "following", left: 99 };
await $("[data-act=scan]").click();
await $("[data-card=lists]").waitFor({ timeout: 60000 });
fake.rateLimit.left = 0;
assert.deepEqual(await tabCounts(), [0, fake.followers.length, 0]);
assert.match(await $(".note.bad").filter({ hasText: "توقف الفحص" }).textContent(), /توقف الفحص قبل أن يكتمل: Instagram طلب التمهّل.*429/);
assert.match(await cooldownNote.textContent(), /الباقي: (ساعة|\d+ دقيقة)\./);
assert.match(await $(".note").filter({ hasText: "لم تُقرأ كاملة" }).textContent(), /قائمة من تتابعهم لم تُقرأ كاملة/);
await $("[data-tab=followers]").click();
assert.equal(await $(".item").count(), fake.followers.length);
assert.equal(await $("[data-act=scan]").isDisabled(), true);
step("429 متكرر: القراءة الجزئية تبقى، وتهدئة ساعة");

// 12) إيقاف الفحص بيدك يُبقي ما قُرئ — وتبويب «أتابعهم ولا يتابعوني» يتعطل لأن المتابِعين لم يكتملوا
await fresh({ scanDelay: [1.5, 1.5] });
await $("[data-act=scan]").click();
await $("[data-act=scan-stop]").waitFor();
await page.waitForFunction(() => /يتابعك 12/.test(document.querySelector("#ig-cleaner-root").shadowRoot.querySelector(".card:nth-of-type(2) .grow").textContent), null, { timeout: 15000 });
await $("[data-act=scan-stop]").click();
await $("[data-card=lists]").waitFor();
assert.deepEqual(await tabCounts(), [0, 12, 0]);
assert.match(await $(".card:nth-of-type(2) .grow").textContent(), /قراءة جزئية/);
assert.match(await $(".note.bad").filter({ hasText: "لم تُقرأ كاملة" }).textContent(), /هذه القائمة معطّلة/);
assert.equal(await cooldownNote.count(), 0);
step("إيقاف الفحص: ما قُرئ يبقى للاستخدام");

// 13) تهدئة 24 ساعة سجّلها إصدار سابق بسبب 429 في الفحص تصبح ساعة من وقت حدوثها
await fresh(null, { blockedUntil: Date.now() / 1000 + 86400 - 600, blockedReason: "Instagram طلب التوقف: تجاوز حد الطلبات (HTTP 429)." });
assert.match(await cooldownNote.textContent(), /الباقي: 50 دقيقة\./);
step("ترحيل التهدئة القديمة: 24 ساعة ← ساعة");

assert.equal(fake.maxInflight, 1, "طلب واحد فقط في كل لحظة");
assert.deepEqual(problems, []);
step("لا أخطاء ولا مخالفات CSP، وطلب واحد في كل لحظة");
await browser.close();
console.log("\nكل الفحوص نجحت.");
