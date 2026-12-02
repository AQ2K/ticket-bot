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

const CDN = "https://scontent.cdninstagram.com";
const CSP = "default-src 'self' blob:; script-src 'self' blob: 'nonce-testnonce' 'wasm-unsafe-eval'; style-src 'self' data: blob: 'unsafe-inline'; " +
  "connect-src 'self' *.cdninstagram.com; img-src 'self' data: blob: *.cdninstagram.com; media-src 'self' data: blob:";
const HOME = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Instagram</title></head>
<body><h1>Instagram (fake)</h1><script type="application/json">["DTSGInitialData",[],{"token":"DTSG_TOKEN"},258]{"client_revision":1012345678}</script></body></html>`;
// صورة PNG من بكسل واحد — تمثّل كل صور ومقاطع الـ CDN الوهمي
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

const person = (pk, username, extra = {}) => ({ pk, username, full_name: "Some Name", profile_pic_url: `${CDN}/avatar-${pk}.jpg`, ...extra });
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
const image = (name) => ({ image_versions2: { candidates: [{ url: `${CDN}/${name}-full.jpg` }, { url: `${CDN}/${name}-thumb.jpg` }] }, taken_at: 1796200000 });
const video = (name) => ({ ...image(name), video_versions: [{ url: `${CDN}/${name}.mp4` }], video_duration: 7.4 });
const webProfile = (user, extra = {}) => ({
  id: String(user.pk), username: user.username, full_name: user.full_name, biography: "سطر أول\nسطر <b>ثانٍ</b>", profile_pic_url: user.profile_pic_url,
  profile_pic_url_hd: `${CDN}/avatar-${user.pk}-hd.jpg`, edge_followed_by: { count: 1234 }, edge_follow: { count: 321 },
  edge_owner_to_timeline_media: { count: 45 }, is_verified: Boolean(user.is_verified), is_private: false, followed_by_viewer: true, follows_viewer: false, ...extra,
});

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
  if (url.pathname === "/api/v1/users/111/info/") {
    return json(route, 200, {
      status: "ok",
      user: { pk: 111, username: "me.account", full_name: "حسابي أنا", biography: "نبذة الحساب", profile_pic_url: `${CDN}/avatar-111.jpg`,
        follower_count: fake.followers.length, following_count: fake.following.length, media_count: 12, is_verified: false, is_private: false },
    });
  }
  if (url.pathname === "/api/v1/users/web_profile_info/") {
    const username = url.searchParams.get("username");
    if (username === "me.account") return json(route, 200, { status: "ok", data: { user: webProfile(person(111, "me.account")) } });
    if (username === "locked.one") return json(route, 200, { status: "ok", data: { user: webProfile(person(900, "locked.one"), { is_private: true, followed_by_viewer: false }) } });
    if (username === "daily.news") return json(route, 200, { status: "ok", data: { user: webProfile(person(300, "daily.news", { is_verified: true }), { is_business_account: true, category_name: "أخبار", business_email: "news@example.com", public_phone_country_code: "966", business_phone_number: "500000000", address_street: "طريق الملك", city_name: "الرياض" }) } });
    const found = [...fake.following, ...fake.followers].find((u) => u.username === username);
    return found ? json(route, 200, { status: "ok", data: { user: webProfile(found) } }) : json(route, 404, { status: "fail", message: "not found" });
  }
  if (url.pathname === "/api/v1/feed/reels_media/") {
    const id = url.searchParams.get("reel_ids");
    return json(route, 200, { status: "ok", reels: id === "300" ? { 300: { items: [image("story-1"), video("story-2")] } } : {} });
  }
  if (/^\/api\/v1\/media\/\d+\/info\/$/.test(url.pathname)) {
    fake.lastMediaId = url.pathname.split("/")[4];
    return json(route, 200, { status: "ok", items: [{ carousel_media: [image("post-1"), video("post-2"), image("post-3")] }] });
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
const context = await browser.newContext({ ...devices["iPhone 14"], locale: "ar", permissions: ["clipboard-read", "clipboard-write"] });
await context.route("https://www.instagram.com/**", handle);
await context.route(`${CDN}/**`, (route) => route.fulfill({ status: 200, contentType: "image/png", headers: { "access-control-allow-origin": "*" }, body: PIXEL }));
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
// التنقل في المتصفح الحقيقي يُلغي طلبات الصفحة السابقة؛ نحاكي ذلك حتى لا يختلط عدّاد الطلبات بين صفحتين
page.on("framenavigated", (frame) => { if (frame === page.mainFrame()) fake.inflight = 0; });
const problems = [];
page.on("pageerror", (error) => problems.push("pageerror: " + error.message));
page.on("console", (message) => {
  // ردود 4xx المحاكاة والطلبات المقطوعة عمداً يسجّلها المتصفح كأخطاء تحميل — متوقعة وليست خللاً في الأداة
  if (message.type() === "error" && !/^Failed to load resource|net::ERR_FAILED/.test(message.text())) problems.push("console: " + message.text());
});
const dialogs = [];
page.on("dialog", (dialog) => { dialogs.push(dialog.message()); dialog.dismiss(); });

const $ = (selector) => page.locator(selector);
const inTool = (fn, arg) => page.evaluate(fn, arg);
const go = (name) => $(`[data-nav=${name}]`).click();
const doneCount = async () => Number(await $("[data-job=done]").textContent());
const waitDone = (n) => page.waitForFunction(
  (min) => Number(document.querySelector("#ig-cleaner-root").shadowRoot.querySelector("[data-job=done]").textContent) >= min, n, { timeout: 60000 });
const scanText = () => inTool(() => document.querySelector("#ig-cleaner-root").shadowRoot.querySelector("[data-scan=text]").textContent);
const waitScan = (pattern) => page.waitForFunction(
  (source) => new RegExp(source).test(document.querySelector("#ig-cleaner-root").shadowRoot.querySelector("[data-scan=text]").textContent), pattern, { timeout: 60000 });
/** فحص كامل من القسم الحالي ثم فتح قسم التصفية. */
const scanThenClean = async () => {
  await $("[data-act=scan]").click();
  await waitScan("^📊");
  await go("clean");
};
const setSpeed = async (values) => {
  await go("settings");
  for (const [key, value] of Object.entries(values)) {
    await $(`[data-set=${key}]`).fill(String(value));
    await $(`[data-set=${key}]`).blur();
  }
};
const watchCsp = () => inTool(() => document.addEventListener("securitypolicyviolation", (e) => console.error("CSP violation: " + e.violatedDirective + " " + e.blockedURI)));
// بعد أول لصق يكون كود الأداة محفوظاً، فالمحمّل (ما تحمله الإشارة المرجعية) يشغّله مباشرة
const open = async () => {
  await page.goto("https://www.instagram.com/");
  await watchCsp();
  await inTool(loaderCode);
  await $("[data-act=scan]").waitFor();
};
// صفحة جديدة بلا حالة محفوظة (أو بحالة معيّنة)، مع إمكان تعديل أزمنة الفحص
const fresh = async (hook, stored) => {
  await page.goto("https://www.instagram.com/");
  await watchCsp();
  await inTool(([h, saved]) => {
    if (saved) localStorage.setItem("igCleaner.v1", JSON.stringify(saved));
    else localStorage.removeItem("igCleaner.v1");
    if (h) Object.assign(window.__igCleanerTest, h);
  }, [hook || null, stored || null]);
  await inTool(toolCode);
  await $("[data-act=scan]").waitFor();
};
const tabCounts = async () => (await $("[data-tab]").allTextContents()).map((text) => {
  const value = text.match(/\(([^)]+)\)/)[1];
  return value === "—" ? null : Number(value);
});
const cooldownNote = $(".note.bad").filter({ hasText: "فترة تهدئة" });
const posts = () => fake.requests.filter((r) => r.method === "POST");
const step = (text) => console.log("✓ " + text);

// 1) خارج instagram.com لا تفعل الأداة ولا المحمّل شيئاً غير تنبيه
await page.goto("about:blank");
await inTool(toolCode);
await inTool(loaderCode);
// كود الأداة يُحقن كعنصر script، فتنبيهه يأتي بعد لحظة
for (let i = 0; i < 40 && dialogs.length < 2; i += 1) await page.waitForTimeout(50);
assert.equal(dialogs.length, 2);
assert.equal(await inTool(() => Boolean(window.__igCleaner) || Boolean(document.getElementById("igc-paste"))), false);
step("خارج Instagram: تنبيه فقط");

// 2) الاختصارات: نفس الكود يستدعي completion إن وُجدت، ولا يتعطل إن لم توجد
await page.goto("https://www.instagram.com/");
assert.equal(await inTool(`(() => { let called = 0; const completion = () => { called += 1; }; ${toolCode}; return called; })()`), 1);
await $("[data-act=scan]").waitFor();
step("طريقة الاختصارات: الكود يعمل ويستدعي completion");

// 3) الإشارة المرجعية: المحمّل القصير يطلب لصق الكود مرة واحدة ثم يشغّله بعنوان blob: (المسموح في CSP)
await page.goto("https://www.instagram.com/");
await watchCsp();
await inTool(loaderCode);
await $("#igc-paste textarea").fill("hello");
await $("#igc-paste button").first().click();
assert.equal(dialogs.length, 3, "نص ليس كود الأداة يُرفض");
assert.equal(await inTool(() => localStorage.getItem("igCleaner.code")), null);
await $("#igc-paste textarea").fill(toolCode);
await $("#igc-paste button").first().click();
await $("[data-act=scan]").waitFor();
assert.equal(await $("#igc-paste").count(), 0);
assert.equal(await inTool(() => localStorage.getItem("igCleaner.code").length), toolCode.trim().length);
await open();
assert.equal(await $("#igc-paste").count(), 0, "المرة الثانية بلا لصق");
await inTool(loaderCode); // ضغطة ثانية على الإشارة لا تكرر الواجهة
assert.equal(await inTool(() => document.querySelectorAll("#ig-cleaner-root").length), 1);
step("طريقة الإشارة: لصق مرة واحدة ثم تشغيل مباشر");

// 4) الرئيسية: معلومات حسابك تُجلب بطلب واحد وتُحفظ
await $(".hero-user").filter({ hasText: "@me.account" }).waitFor();
assert.equal(await $(".hero-name").textContent(), "حسابي أنا");
assert.deepEqual(await $(".hero-counts b").allTextContents(), ["12", "20", "37"]);
assert.equal(await $(".hero .av img").getAttribute("src"), `${CDN}/avatar-111.jpg`);
const infoCalls = () => fake.requests.filter((r) => r.path === "/api/v1/users/111/info/").length;
const infoBefore = infoCalls();
await open();
await $(".hero-user").filter({ hasText: "@me.account" }).waitFor();
await page.waitForTimeout(300);
assert.equal(infoCalls(), infoBefore, "معلومات الحساب محفوظة — لا طلب جديد عند إعادة الفتح");
step("الرئيسية: بطاقة الحساب بالاسم والصورة والأرقام");

// 5) الفحص: المتابِعون أولاً، ثم بطاقات الأرقام والتبويبات الخمسة
await $("[data-act=scan]").click();
await waitScan("^📊");
assert.deepEqual(await $("[data-tile] b").allTextContents(), ["31", "14", "6", "5"]);
const lists = fake.requests.filter((r) => /friendships\/111\//.test(r.path));
assert.match(lists[0].path, /\/followers\/$/);
assert.equal(lists[0].headers["x-ig-app-id"], "936619743392459");
assert.equal(lists[0].headers["x-csrftoken"], "CSRF123");
assert.equal(lists[0].headers["x-requested-with"], "XMLHttpRequest");
if (shots) await page.screenshot({ path: join(shots, "safari-home.png") });
await $("[data-tile=nofollowback]").click();
assert.deepEqual(await $("[data-tab]").allTextContents(), ["لا يتابعونني (31)", "يتابعونني ولا أتابعهم (14)", "متبادل (6)", "كل متابعيني (20)", "كل من أتابعهم (37)"]);
assert.match(await $(".item .av img").first().getAttribute("src"), /avatar-\d+\.jpg$/);
step("الفحص: " + (await $("[data-tile] span").allTextContents()).join(" · "));
if (shots) await page.screenshot({ path: join(shots, "safari-lists.png") });

// 6) الفلتر ونسخ الأسماء
await $("[data-tab=followers]").click();
await $("[data-set=filter]").selectOption("suspect");
assert.equal(await $(".item").count(), 5);
await $("[data-act=copy]").click();
assert.deepEqual((await inTool(() => navigator.clipboard.readText())).split("\n"), fake.followers.slice(-5).map((u) => u.username));
await $("[data-set=filter]").selectOption("all");
await $("[data-tab=nofollowback]").click();
step("الفلتر «المشتبه بهم» ونسخ الأسماء");

// 7) سرعة 3 ثوانٍ بلا استراحات ولا حدود، حماية حساب، ثم تحديد الكل والتنفيذ
await setSpeed({ delay: 3, burst: 0, hourly: 0, daily: 0 });
assert.match(await $("[data-speed=rate]").textContent(), /سريع جداً/);
await go("clean");
assert.match(await $("[data-act=speed]").textContent(), /كل 3 ثوانٍ/);
await $(".item .star").first().click(); // حماية أول حساب
await $("[data-act=all]").click();
assert.equal(await $("[data-act=all]").textContent(), "تحديد الكل (30)");
assert.equal(await $("[data-act=go]").textContent(), "إلغاء متابعة 30 حساب");
await $("[data-act=go]").click();
await $("[data-act=confirm]").click();
await waitDone(2);
assert.match(await $("[data-job=wait]").textContent(), /الحساب التالي بعد/);
assert.equal(await inTool(() => window.__igCleaner.background()), true, "الصوت الصامت يعمل أثناء التنفيذ");
if (shots) await page.screenshot({ path: join(shots, "safari-job.png") });
await $("[data-act=stop]").click();
const stoppedAt = await doneCount();
assert.equal(await inTool(() => window.__igCleaner.background()), false, "يتوقف الصوت مع توقف التنفيذ");
assert.equal(fake.following.length, 37 - stoppedAt);
assert.ok(fake.following.some((u) => u.pk === 100), "الصديق المتبادل لم يُمس");
const post = posts()[0];
assert.match(post.path, /^\/api\/v1\/friendships\/destroy\/\d+\/$/);
const form = new URLSearchParams(post.body);
assert.equal(form.get("fb_dtsg"), "DTSG_TOKEN");
assert.equal(form.get("jazoest"), "2" + [..."DTSG_TOKEN"].reduce((sum, ch) => sum + ch.charCodeAt(0), 0));
assert.equal(post.headers["x-csrftoken"], "CSRF123");
assert.equal(post.headers["content-type"], "application/x-www-form-urlencoded");
await go("settings");
assert.equal(await $("[data-set=delay]").isDisabled(), false);
assert.match(await $("[data-card=protected]").textContent(), /@stranger_0/);
step(`تنفيذ ${stoppedAt} ثم إيقاف — الطلب بنفس حقول الموقع`);

// 8) إعادة تحميل الصفحة: العملية محفوظة ولا تكمل وحدها، ثم «إكمال الباقي»
const postsBefore = posts().length;
await open();
await go("clean");
assert.match(await $("[data-card=job] h2").textContent(), /متوقفة/);
assert.equal(await $("[data-act=resume]").textContent(), `▶️ إكمال الباقي (${30 - stoppedAt})`);
await page.waitForTimeout(500);
assert.equal(posts().length, postsBefore);
await $("[data-act=resume]").click();
await waitDone(stoppedAt + 1);
await $("[data-act=stop]").click();
const unfollowed = await doneCount();
step("بعد إعادة التحميل: محفوظة وتُستكمل بطلبك فقط");

// 9) حذف المتابعين المشتبه بهم — أول عمليتين يُتأكد منهما من القائمة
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
assert.equal(fake.requests.filter((r) => r.query).length, 2);
assert.ok(fake.requests.some((r) => /^\/api\/v1\/web\/friendships\/\d+\/remove_follower\/$/.test(r.path)));
step("حذف المتابعين: المسار صحيح والتأكد من أول عمليتين فقط");

// 10) تحذير من Instagram أثناء التنفيذ ← توقف فوري وتهدئة 24 ساعة
fake.failPostsWith = { status: 400, body: { message: "feedback_required", spam: true, status: "fail" } };
await $("[data-card=job] h2").filter({ hasText: "طلب التهدئة" }).waitFor({ timeout: 30000 });
fake.failPostsWith = null;
const postsAtBlock = posts().length;
assert.match(await cooldownNote.textContent(), /الباقي: يوم\./);
assert.equal(await $("[data-act=scan]").isDisabled(), true);
assert.equal(await $("[data-act=resume]").isHidden(), true);
await go("tools");
await $("[data-tool=input]").fill("daily.news");
await $("[data-act=tool]").click();
assert.match(await $("[data-tool=message]").textContent(), /فترة تهدئة/);
await page.waitForTimeout(4500);
assert.equal(posts().length, postsAtBlock, "لا طلب بعد التحذير");
step("تحذير Instagram: توقف فوري وتهدئة بلا أي طلب");
if (shots) await page.screenshot({ path: join(shots, "safari-blocked.png") });

// 11) السجل: ما نفّذته الأداة
await go("log");
await $("[data-log=actions]").click();
const logged = await $(".logrow").count();
assert.equal(logged, unfollowed + 3);
assert.match(await $(".logrow").first().textContent(), /حُذف من متابعيك/);
step(`السجل: ${logged} عملية محفوظة`);

// 12) «من ألغى متابعتي»: مقارنة فحصين كاملين — ومن حذفته الأداة بنفسها لا يُحسب
const removedByTool = 20 - fake.followers.length;
assert.equal(removedByTool, 3);
await fresh(null, await inTool(() => ({ ...JSON.parse(localStorage.getItem("igCleaner.v1")), blockedUntil: 0, job: null })));
const leaver = fake.followers.find((u) => u.username === "fan.2");
fake.followers = fake.followers.filter((u) => u !== leaver);
fake.followers.push(person(777, "new.follower"));
await $("[data-act=scan]").click();
await waitScan("^📊");
const changes = await $("[data-card=changes]").textContent();
assert.match(changes, /\+1 متابع جديد/);
assert.match(changes, /−1 ألغوا المتابعة/);
assert.match(changes, /@fan\.2/);
await go("log");
await $("[data-log=changes]").click();
assert.match(await $("[data-change]").first().textContent(), /ألغوا متابعتك:@fan\.2.*تابعوك:@new\.follower/s);
step("من ألغى متابعتي: +1 / −1 بين فحصين، دون احتساب من حذفتهم الأداة");
if (shots) {
  await go("home");
  await page.screenshot({ path: join(shots, "safari-changes.png") });
}

// 13) الأدوات: معلومات حساب، ستوريات، وحفظ
await inTool(() => {
  navigator.canShare = () => true;
  navigator.share = async (data) => { window.__shared = data.files[0].name + ":" + data.files[0].type + ":" + data.files[0].size; };
});
await go("tools");
await $("[data-tool=input]").fill("@daily.news");
await $("[data-act=tool]").click();
await $("[data-tool=profile]").waitFor();
const card = await $("[data-tool=profile]").textContent();
assert.match(card, /@daily\.news/);
assert.match(card, /موثّق/);
assert.match(card, /تتابعه/);
assert.match(card, /1,234/);
assert.match(card, /سطر <b>ثانٍ<\/b>/, "نبذة الحساب تُعرض كنص لا كـ HTML");
const osint = await $("[data-osint]").textContent();
assert.match(osint, /رقم الحساب.*300/s, "رقم الحساب يظهر");
assert.match(osint, /حساب أعمال · أخبار/);
assert.match(osint, /news@example\.com/, "البريد العام المنشور يظهر");
assert.match(osint, /\+966 500000000/, "الرقم العام المنشور يظهر");
assert.match(osint, /طريق الملك، الرياض/);
assert.match(osint, /لا تُكشف بيانات خاصة/);
const archiveHref = await $("[data-osint] a").first().getAttribute("href");
assert.equal(archiveHref, "https://web.archive.org/web/*/https://www.instagram.com/daily.news/");
assert.equal(await $("[data-tool=profile] b").count(), 3, "لا وسوم محقونة من النبذة");
assert.equal(await $("[data-tool=profile] .av img").getAttribute("src"), `${CDN}/avatar-300-hd.jpg`);
await $("[data-act=stories]").click();
await $("[data-tool=media]").waitFor();
assert.deepEqual(await $("[data-media]").evaluateAll((nodes) => nodes.map((n) => n.getAttribute("data-media"))), ["image", "video"]);
assert.deepEqual(await $("[data-media] a").evaluateAll((nodes) => nodes.map((n) => n.href)), [`${CDN}/story-1-full.jpg`, `${CDN}/story-2.mp4`]);
assert.equal(fake.requests.filter((r) => r.path === "/api/v1/feed/reels_media/").length, 1);
// الزر في أسفل الصفحة تحت شريط التنقل الثابت — نمرّره لوسط الشاشة كما يفعل المستخدم
await $("[data-act=save]").first().evaluate((node) => node.scrollIntoView({ block: "center" }));
await $("[data-act=save]").first().click();
await $("[data-act=save]").first().filter({ hasText: "اضغط للحفظ" }).waitFor();
await $("[data-act=save]").first().click();
assert.equal(await inTool(() => window.__shared), `instagram-1.jpg:image/png:${PIXEL.length}`);
if (shots) await page.screenshot({ path: join(shots, "safari-tools.png"), fullPage: false });
step("الأدوات: بطاقة حساب، ستوريات، وحفظ عبر قائمة المشاركة");

// 14) الأدوات: منشور بالرابط، حساب خاص، حساب غير موجود، ورابط ستوري
await $("[data-tool=input]").fill("https://www.instagram.com/reel/CabcDEF_123/?igsh=abc");
await $("[data-act=tool]").click();
await $("[data-tool=media]").waitFor();
assert.equal(await $("[data-media]").count(), 3);
const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
assert.equal(fake.lastMediaId, [..."CabcDEF_123"].reduce((id, ch) => id * 64n + BigInt(alphabet.indexOf(ch)), 0n).toString());
await $("[data-tool=input]").fill("nobody.here");
await $("[data-act=tool]").click();
await $("[data-tool=message]").filter({ hasText: "لم أجد حساباً" }).waitFor();
await $("[data-tool=input]").fill("https://www.instagram.com/stories/locked.one/123/");
await $("[data-act=tool]").click();
await $("[data-tool=message]").filter({ hasText: "الحساب خاص ولا تتابعه" }).waitFor();
assert.equal(fake.requests.filter((r) => r.path === "/api/v1/feed/reels_media/").length, 1, "لا طلب ستوريات لحساب خاص لا تتابعه");
await $("[data-tool=input]").fill("fan.0");
await $("[data-act=tool]").click();
await $("[data-tool=profile]").waitFor();
const plain = await $("[data-osint]").textContent();
assert.match(plain, /حساب شخصي/);
assert.match(plain, /بريد عام.*لم ينشره الحساب/s, "حساب عادي: لا بريد عام");
assert.match(plain, /رقم عام.*لم ينشره الحساب/s, "حساب عادي: لا رقم عام");
await $("[data-tool=input]").fill("ليس يوزر!");
await $("[data-act=tool]").click();
await $("[data-tool=message]").filter({ hasText: "لم أفهم المدخل" }).waitFor();
step("الأدوات: منشور بالرابط، وحساب خاص، وغير موجود، ومدخل خاطئ");

// 15) زر التحديث يمسح الكود المحفوظ فيطلب المحمّل لصقه من جديد
await go("settings");
await $("[data-act=forget-code]").click();
assert.equal(await inTool(() => localStorage.getItem("igCleaner.code")), null);

// 16) متصفح يرفض fetch (كما حدث على iOS) ← تنتقل الأداة إلى XMLHttpRequest والفحص ينجح
await page.goto("https://www.instagram.com/");
await watchCsp();
await inTool(() => {
  localStorage.removeItem("igCleaner.v1");
  const real = window.fetch;
  window.fetch = (url, init) => (String(url).includes("/api/v1/") ? Promise.reject(new TypeError("Load failed")) : real(url, init));
});
await inTool(toolCode);
await $("[data-act=scan]").click();
await waitScan("^📊");
assert.deepEqual((await tabCounts()).slice(3), [fake.followers.length, fake.following.length]);
step("fetch مرفوض: الفحص ينجح عبر XMLHttpRequest");

// 17) فشل الاتصال كلياً ← رسالة فيها السبب الحقيقي ومعلومات التشخيص
await fresh();
await context.route("https://www.instagram.com/api/v1/friendships/**", (route) => route.abort());
await $("[data-act=scan]").click();
const failure = $(".note.bad").filter({ hasText: "توقف الفحص" });
await failure.waitFor({ timeout: 30000 });
const failureText = await failure.textContent();
assert.match(failureText, /تعذّر الاتصال بـ Instagram \(TypeError: .+ · Error: XHR error\)/);
assert.match(failureText, /الإصدار \d+ · سياق (الصفحة|معزول) · csrf ✓ · الصفحة 200 · القائمة fetch ✗ .+ · القائمة XHR ✗/);
await context.unroute("https://www.instagram.com/api/v1/friendships/**");
step("فشل الاتصال: " + failureText.slice(0, 110) + "…");

// 18) حد القراءة (429) أثناء الفحص ← انتظار ثم إكمال من نفس الصفحة، بلا تهدئة
await fresh();
fake.rateLimit = { kind: "followers", left: 2 };
await $("[data-act=scan]").click();
await waitScan("^📊");
assert.deepEqual((await tabCounts()).slice(3), [fake.followers.length, fake.following.length]);
assert.equal(await cooldownNote.count(), 0);
assert.equal(await $(".note.bad").filter({ hasText: "توقف الفحص" }).count(), 0);
step("429 أثناء الفحص: انتظر ثم أكمل القراءة كاملة");

// 19) حد القراءة لا ينفك ← يبقى ما قُرئ صالحاً، والتهدئة ساعة لا يوماً
await fresh();
fake.rateLimit = { kind: "following", left: 99 };
await $("[data-act=scan]").click();
await waitScan("^📊 قراءة جزئية");
fake.rateLimit.left = 0;
assert.deepEqual(await tabCounts(), [0, null, 0, fake.followers.length, 0]);
assert.match(await $(".note.bad").filter({ hasText: "توقف الفحص" }).textContent(), /توقف الفحص قبل أن يكتمل: Instagram طلب التمهّل.*429/);
assert.match(await cooldownNote.textContent(), /الباقي: (ساعة|\d+ دقيقة)\./);
await go("clean");
assert.match(await $(".note").filter({ hasText: "لم تُقرأ كاملة" }).textContent(), /قائمة من تتابعهم لم تُقرأ كاملة/);
await $("[data-tab=fans]").click();
assert.match(await $(".note.bad").filter({ hasText: "لم تُقرأ كاملة" }).textContent(), /حتى لا يُحذف متابع تتابعه فعلاً/);
await $("[data-tab=followers]").click();
assert.equal(await $(".item").count(), fake.followers.length);
assert.equal(await $("[data-act=scan]").isDisabled(), true);
step("429 متكرر: القراءة الجزئية تبقى، وتهدئة ساعة");

// 20) إيقاف الفحص بيدك يُبقي ما قُرئ — والتبويبان اللذان يحتاجان قائمة كاملة يتعطلان
await fresh({ scanDelay: [1.5, 1.5] });
await $("[data-act=scan]").click();
await waitScan("يتابعك 12");
await $("[data-act=scan-stop]").click();
await waitScan("^📊 قراءة جزئية");
assert.deepEqual(await tabCounts(), [null, null, 0, 12, 0]);
await go("clean");
assert.match(await $(".note.bad").filter({ hasText: "لم تُقرأ كاملة" }).textContent(), /هذه القائمة معطّلة/);
assert.equal(await cooldownNote.count(), 0);
assert.equal(await inTool(() => JSON.parse(localStorage.getItem("igCleaner.v1")).snapshot), null, "قراءة ناقصة لا تُحفظ كقائمة متابِعين");
step("إيقاف الفحص: ما قُرئ يبقى للاستخدام");

// 21) تهدئة 24 ساعة سجّلها إصدار سابق بسبب 429 في الفحص تصبح ساعة من وقت حدوثها
await fresh(null, { blockedUntil: Date.now() / 1000 + 86400 - 600, blockedReason: "Instagram طلب التوقف: تجاوز حد الطلبات (HTTP 429)." });
assert.match(await cooldownNote.textContent(), /الباقي: 50 دقيقة\./);
const infoAtCooldown = infoCalls();
await page.waitForTimeout(300);
assert.equal(infoCalls(), infoAtCooldown, "لا جلب لمعلومات الحساب أثناء التهدئة");
assert.match(await $(".hero-user").textContent(), /رقم الحساب 111/);
step("ترحيل التهدئة القديمة: 24 ساعة ← ساعة");

// 22) انتهاء التهدئة والأداة مفتوحة ← يتفعّل الفحص ويختفي التنبيه، لكن دون أي طلب تلقائي (حتى لا تتجدد التهدئة)
const infoAtStart = fake.requests.filter((r) => r.path === "/api/v1/users/111/info/").length;
await fresh(null, { blockedUntil: Date.now() / 1000 + 2, blockedReason: "Instagram طلب التمهّل: تجاوز حد الطلبات (HTTP 429)." , blockedKind: "scan" });
assert.equal(await cooldownNote.count(), 1);
assert.equal(await $("[data-act=scan]").isDisabled(), true);
assert.match(await $(".hero-bio").textContent(), /بعد انتهاء فترة التهدئة/);
await page.waitForFunction(() => document.querySelector("#ig-cleaner-root").shadowRoot.querySelector("[data-act=scan]").disabled === false, null, { timeout: 10000 });
assert.equal(await cooldownNote.count(), 0);
assert.match(await $(".hero-bio").textContent(), /اضغط زر ⟳/);
await page.waitForTimeout(600);
assert.equal(fake.requests.filter((r) => r.path === "/api/v1/users/111/info/").length, infoAtStart, "لا طلب تلقائي لحظة انتهاء التهدئة");
// الزر ⟳ يجلب المعلومات عند طلب المستخدم
await $("[data-act=me]").click();
await $(".hero-user").filter({ hasText: "@me.account" }).waitFor({ timeout: 10000 });
step("انتهاء التهدئة: يتفعّل الفحص بلا طلب تلقائي، والمعلومات بالطلب فقط");

// 23) زر «تخطّي الآن» يُلغي مؤقّت الأداة يدوياً
await fresh(null, { blockedUntil: Date.now() / 1000 + 3000, blockedReason: "Instagram طلب التمهّل: تجاوز حد الطلبات (HTTP 429)." , blockedKind: "scan" });
assert.equal(await $("[data-act=scan]").isDisabled(), true);
await cooldownNote.getByRole("button", { name: "تخطّي الآن" }).click();
assert.equal(await cooldownNote.count(), 0);
assert.equal(await $("[data-act=scan]").isDisabled(), false);
assert.equal(await inTool(() => JSON.parse(localStorage.getItem("igCleaner.v1")).blockedUntil), 0);
step("زر تخطّي: يُلغي مؤقّت الأداة يدوياً");

assert.equal(fake.maxInflight, 1, "طلب واحد فقط في كل لحظة");
assert.deepEqual(problems, []);
step("لا أخطاء ولا مخالفات CSP، وطلب واحد في كل لحظة");
await browser.close();
console.log("\nكل الفحوص نجحت.");
