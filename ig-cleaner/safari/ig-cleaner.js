/*
 * 🧹 تصفية متابعي Instagram — نسخة المتصفح (تعمل على الآيفون بدون كمبيوتر ولا سيرفر)
 * ==================================================================================
 * تُشغَّل داخل صفحة instagram.com نفسها (إشارة مرجعية أو اختصار — انظر README)، فتستخدم
 * تسجيل دخولك الموجود في المتصفح: لا نسخ كوكي، ولا إرسال أي شيء لغير Instagram.
 *
 * نفس منطق ig_cleaner.py: طلب واحد في كل لحظة، السرعة تحددها أنت، توقف فوري عند أي
 * تحذير من Instagram مع تهدئة 24 ساعة، والتأكد فعلياً من أول عمليتين.
 *
 * ملاحظة للتعديل: التعليقات هنا أسطر كاملة فقط — سكربت البناء يحذفها سطراً سطراً.
 */
(() => {
  "use strict";

  if (window.__igCleaner) {
    window.__igCleaner.show();
    return;
  }
  if (!/(^|\.)instagram\.com$/i.test(location.hostname)) {
    alert("افتح instagram.com في المتصفح وسجّل الدخول، ثم شغّل الأداة من هناك.");
    return;
  }

  // ═══════════════ الثوابت ═══════════════

  // رقم البناء يظهر أسفل الأداة وفي رسائل الخطأ — ليُعرف من لقطة الشاشة أي نسخة تعمل
  const VERSION = 9;
  const APP_ID = "936619743392459";
  const ASBD_ID = "359341";
  // مسارات غير موثّقة وقد يغيّرها Instagram — إن توقفت العمليات بخطأ «نقطة الاتصال تغيّرت» فحدّثها هنا
  const PATH = {
    list: (viewer, kind) => `/api/v1/friendships/${viewer}/${kind}/`,
    unfollow: (id) => `/api/v1/friendships/destroy/${id}/`,
    remove: (id) => `/api/v1/web/friendships/${id}/remove_follower/`,
    // قراءة فقط: معلومات حساب، ستوريات، ووسائط منشور
    info: (id) => `/api/v1/users/${id}/info/`,
    profile: "/api/v1/users/web_profile_info/",
    stories: "/api/v1/feed/reels_media/",
    media: (id) => `/api/v1/media/${id}/info/`,
  };
  const DEFAULT_PIC_IDS = ["44884218_345707102882519_2446069589734326272_n", "464760996_1254146839119862_3605321457742435801_n"];
  // الإعدادات: [الافتراضي، الأدنى، الأعلى]
  const SPEC = { delay: [20, 3, 3600], burst: [10, 0, 1000], pause: [300, 0, 7200], hourly: [60, 0, 10000], daily: [150, 0, 100000] };
  const FIELDS = Object.keys(SPEC);
  const PRESETS = {
    calm: { delay: 45, burst: 10, pause: 600, hourly: 30, daily: 120 },
    medium: { delay: 20, burst: 10, pause: 300, hourly: 60, daily: 150 },
    fast: { delay: 5, burst: 20, pause: 120, hourly: 200, daily: 400 },
  };
  const JITTER = 0.25;
  const BLOCK_COOLDOWN = 24 * 3600;
  const THROTTLE_COOLDOWN = 30 * 60;
  // حد القراءة أثناء الفحص (429) أخف من حظر الإجراء: ننتظر ونكمل، وإن تكرر فتهدئة ساعة لا يوماً
  const SCAN_COOLDOWN = 60 * 60;
  // window.__igCleanerTest يُستخدم في الفحص الآلي فقط لتقصير الانتظار
  const TEST = window.__igCleanerTest || {};
  const SCAN_BACKOFF = TEST.scanBackoff || [60, 120, 240];
  const SCAN_DELAY = TEST.scanDelay || [1.5, 3.5];
  const SCAN_PAUSE = TEST.scanPause || [10, 20];
  const MAX_FAILURES = 3;
  const MAX_LIST = 20000;
  const PAGE = 200;
  const STORE_KEY = "igCleaner.v1";
  const MODE_LIST = { unfollow: "following", remove: "followers" };
  const TABS = {
    nofollowback: { label: "لا يتابعونني", mode: "unfollow", verb: "إلغاء متابعة" },
    fans: { label: "يتابعونني ولا أتابعهم", mode: "remove", verb: "حذف" },
    mutual: { label: "متبادل", mode: "unfollow", verb: "إلغاء متابعة" },
    followers: { label: "كل متابعيني", mode: "remove", verb: "حذف" },
    following: { label: "كل من أتابعهم", mode: "unfollow", verb: "إلغاء متابعة" },
  };
  const SIGNALS = { nopic: "بدون صورة", digits: "يوزر عشوائي", noname: "بدون اسم" };
  const LOGIN_HINT = "سجّل الدخول في instagram.com في هذا المتصفح ثم أعد تشغيل الأداة.";

  // ═══════════════ الأخطاء ═══════════════

  class CleanerError extends Error {}
  class SessionError extends CleanerError {}
  class BlockedError extends CleanerError {}
  class RateLimitError extends BlockedError {}
  class ThrottledError extends CleanerError {}
  class ApiError extends CleanerError {}
  class NetworkError extends CleanerError {}
  class Cancelled extends Error {}

  // ═══════════════ الحفظ (localStorage في متصفحك فقط) ═══════════════

  const now = () => Date.now() / 1000;
  const rand = (low, high) => low + Math.random() * (high - low);

  function cleanSettings(raw) {
    const out = {};
    for (const key of FIELDS) {
      const [fallback, low, high] = SPEC[key];
      const value = Math.trunc(Number(raw && raw[key]));
      out[key] = Number.isFinite(value) ? Math.min(Math.max(value, low), high) : fallback;
    }
    return out;
  }

  function loadStore() {
    let raw = {};
    try {
      raw = JSON.parse(localStorage.getItem(STORE_KEY) || "{}") || {};
    } catch (error) {
      raw = {};
    }
    const job = raw.job && Array.isArray(raw.job.queue) && MODE_LIST[raw.job.mode] ? raw.job : null;
    if (job) {
      if (job.status === "running") {
        // الصفحة أُغلقت أثناء التنفيذ ← لا نكمل من تلقاء أنفسنا
        job.status = "stopped";
        job.error = "أُغلقت الصفحة أثناء التنفيذ — يمكنك إكمال الباقي.";
      }
      job.waitUntil = null;
      job.waitReason = null;
      job.events = job.events || [];
      job.failed = job.failed || [];
    }
    return {
      viewer: String(raw.viewer || ""),
      settings: cleanSettings(raw.settings),
      whitelist: new Set((raw.whitelist || []).map(String)),
      log: (raw.log || []).filter((ts) => typeof ts === "number"),
      job,
      blockedUntil: migrateBlock(raw, job),
      blockedReason: String(raw.blockedReason || ""),
      blockedKind: String(raw.blockedKind || "action"),
      background: raw.background !== false,
      protectedNames: raw.protectedNames && typeof raw.protectedNames === "object" ? raw.protectedNames : {},
      // معلومات حسابك (تُجلب مرة كل بضع ساعات)، وآخر قائمة متابِعين كاملة لمعرفة من تغيّر
      profile: raw.profile && raw.profile.data ? raw.profile : null,
      snapshot: raw.snapshot && typeof raw.snapshot.list === "string" ? raw.snapshot : null,
      ignoreLost: Array.isArray(raw.ignoreLost) ? raw.ignoreLost.map(String) : [],
      changes: Array.isArray(raw.changes) ? raw.changes : [],
      history: Array.isArray(raw.history) ? raw.history : [],
    };
  }

  /** الإصدارات قبل 5 فرضت 24 ساعة حتى على حد القراءة أثناء الفحص — نقصّرها إلى ساعة من وقت حدوثها. */
  function migrateBlock(raw, job) {
    const until = Number(raw.blockedUntil) || 0;
    const fromScan = !raw.blockedKind && !(job && job.status === "blocked") && /429/.test(String(raw.blockedReason || ""));
    return fromScan ? Math.min(until, until - BLOCK_COOLDOWN + SCAN_COOLDOWN) : until;
  }

  const store = loadStore();

  function save() {
    const write = (data) => localStorage.setItem(STORE_KEY, JSON.stringify({ ...data, whitelist: [...store.whitelist] }));
    try {
      write(store);
    } catch (error) {
      // التخزين ممتلئ ← نحفظ بلا قائمة المتابِعين (أكبر ما فيه) حتى لا تضيع العملية والإعدادات
      try {
        write({ ...store, snapshot: null });
      } catch (again) {
        // التخزين معطّل (التصفح الخاص) — نكمل بدون حفظ
      }
    }
  }

  // ═══════════════ حدود السرعة ═══════════════

  function pruneLog() {
    const limit = now() - 86400;
    store.log = store.log.filter((ts) => ts > limit);
  }

  function quotaUsed() {
    const current = now();
    return { hour: store.log.filter((ts) => current - ts < 3600).length, day: store.log.filter((ts) => current - ts < 86400).length };
  }

  /** كم ثانية يجب الانتظار قبل العملية التالية حسب حدّي الساعة واليوم (0 = مسموحة الآن). */
  function quotaWait(settings) {
    pruneLog();
    const current = now();
    let wait = 0;
    for (const [span, cap] of [[3600, settings.hourly], [86400, settings.daily]]) {
      if (cap <= 0) continue;
      const recent = store.log.filter((ts) => current - ts < span).sort((a, b) => a - b);
      if (recent.length >= cap) wait = Math.max(wait, recent[recent.length - cap] + span - current);
    }
    return Math.max(wait, 0);
  }

  /** عدد الحسابات في الساعة بهذه الإعدادات، وزمن تنفيذ عدد معيّن. */
  function pace(settings, total) {
    const jitter = 1 + JITTER / 2;
    let per = settings.delay * jitter;
    if (settings.burst > 0 && settings.pause > 0) per += (settings.pause * jitter) / settings.burst;
    let hourly = 3600 / Math.max(per, 1);
    if (settings.hourly > 0) hourly = Math.min(hourly, settings.hourly);
    let seconds = total ? (total / hourly) * 3600 : 0;
    if (total && settings.daily > 0 && total > settings.daily) {
      const fullDays = Math.ceil(total / settings.daily) - 1;
      seconds = fullDays * 86400 + ((total - fullDays * settings.daily) / hourly) * 3600;
    }
    return { hourly, seconds };
  }

  // ═══════════════ طلبات Instagram (نفس طلبات الموقع، بجلسة المتصفح) ═══════════════

  const SESSION_RE = /login_required|not[ _]logged[ _]in|user_not_logged/i;
  const BLOCK_RE = /feedback_required|checkpoint|challenge|action_blocked|spam/i;
  const RATE_RE = /try again later|rate limit|wait a few minutes/i;

  function cookie(name) {
    const match = document.cookie.match(new RegExp("(?:^|; )" + name + "=([^;]*)"));
    return match ? decodeURIComponent(match[1]) : "";
  }

  const viewerId = () => cookie("ds_user_id");

  let wwwClaim = null;
  function claim() {
    if (wwwClaim === null) {
      try {
        wwwClaim = sessionStorage.getItem("www-claim-v2") || "0";
      } catch (error) {
        wwwClaim = "0";
      }
    }
    return wwwClaim;
  }

  const webSessionId = [0, 0, 0].map(() => Math.random().toString(36).slice(2, 8).padEnd(6, "0")).join(":");

  function apiHeaders() {
    const headers = {
      "X-IG-App-ID": APP_ID,
      "X-ASBD-ID": ASBD_ID,
      "X-IG-WWW-Claim": claim(),
      "X-Web-Session-ID": webSessionId,
      "X-Requested-With": "XMLHttpRequest",
      Accept: "*/*",
    };
    const csrf = cookie("csrftoken");
    if (csrf) headers["X-CSRFToken"] = csrf;
    return headers;
  }

  function errorDetail(data) {
    const parts = ["message", "error_type", "error_title", "errors", "error", "errorSummary"]
      .filter((key) => data[key])
      .map((key) => (typeof data[key] === "string" ? data[key] : JSON.stringify(data[key])));
    if (data.checkpoint_url || data.lock) parts.push("checkpoint");
    return parts.join(" ").slice(0, 200);
  }

  /** تحويل رد Instagram إلى بيانات، أو رمي الخطأ المناسب. */
  function parseResponse(status, redirected, finalUrl, text) {
    if (redirected && finalUrl.includes("/accounts/login")) throw new SessionError("انتهى تسجيل الدخول. " + LOGIN_HINT);
    if (redirected && /challenge|checkpoint/.test(finalUrl)) throw new BlockedError("Instagram يطلب تحققاً من الحساب (checkpoint) — أكمل التحقق في التطبيق.");
    let data = null;
    try {
      data = JSON.parse(text.trim().replace(/^for \(;;\);/, ""));
    } catch (error) {
      data = null;
    }
    const isObject = data !== null && typeof data === "object" && !Array.isArray(data);
    const detail = isObject ? errorDetail(data) : "";
    if (isObject && SESSION_RE.test(detail)) throw new SessionError("Instagram لا يرى تسجيل دخول صالحاً. " + LOGIN_HINT);
    if (isObject && (data.spam === true || BLOCK_RE.test(detail))) throw new BlockedError("Instagram طلب التوقف: " + (detail || "spam"));
    if (status === 429 || (isObject && RATE_RE.test(detail))) {
      throw new RateLimitError("Instagram طلب التمهّل: تجاوز حد الطلبات" + (status === 429 ? " (HTTP 429)" : "") + (detail ? " — " + detail : "") + ".");
    }
    if (status === 401) throw new SessionError("Instagram رفض الطلب (HTTP 401). " + LOGIN_HINT);
    if (status >= 400) throw new ApiError("HTTP " + status + ": " + (detail || "رد غير متوقع"));
    if (!isObject) throw new ThrottledError("Instagram ردّ بصفحة بدل البيانات (خنق مؤقت، أو أن نقطة الاتصال تغيّرت).");
    if (data.status === "fail" || data.errors || data.error) throw new ApiError(detail || "Instagram رفض الطلب.");
    return data;
  }

  const describe = (error) => (error && error.name ? error.name + ": " : "") + (error && error.message ? error.message : String(error));

  async function viaFetch(url, init) {
    const response = await fetch(url, init);
    const text = await response.text();
    return { status: response.status, text, url: response.url || url, redirected: response.redirected, claim: response.headers.get("x-ig-set-www-claim") };
  }

  function viaXhr(url, init) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open(init.method || "GET", url);
      for (const [name, value] of Object.entries(init.headers || {})) xhr.setRequestHeader(name, value);
      xhr.timeout = 30000;
      xhr.onload = () => {
        const finalUrl = xhr.responseURL || url;
        resolve({ status: xhr.status, text: xhr.responseText, url: finalUrl, redirected: finalUrl.split("#")[0] !== url, claim: xhr.getResponseHeader("x-ig-set-www-claim") });
      };
      xhr.onerror = () => reject(new Error("XHR error"));
      xhr.ontimeout = () => reject(new Error("XHR timeout"));
      xhr.send(init.body || null);
    });
  }

  // بعض سياقات التشغيل على iOS ترفض fetch — عندها نجرّب XMLHttpRequest ونبقى عليه إن نجح
  let useXhr = false;

  async function transport(url, init) {
    if (!useXhr) {
      let fetchError;
      try {
        return await viaFetch(url, init);
      } catch (error) {
        fetchError = error;
      }
      // طلب تعديل فشل لا يُعاد إرساله بطريقة أخرى: قد يكون وصل فعلاً
      if (init.method === "POST") throw new NetworkError("تعذّر الاتصال بـ Instagram (" + describe(fetchError) + ").");
      try {
        const reply = await viaXhr(url, init);
        useXhr = true;
        return reply;
      } catch (xhrError) {
        throw new NetworkError("تعذّر الاتصال بـ Instagram (" + describe(fetchError) + " · " + describe(xhrError) + ").");
      }
    }
    try {
      return await viaXhr(url, init);
    } catch (error) {
      throw new NetworkError("تعذّر الاتصال بـ Instagram (" + describe(error) + ").");
    }
  }

  /** معلومات تشخيص تُلحق برسالة الخطأ عند فشل الاتصال — تكفي لقطة شاشة واحدة لمعرفة السبب. */
  async function diagnose() {
    const parts = ["الإصدار " + VERSION, typeof window.require === "function" ? "سياق الصفحة" : "سياق معزول", "csrf " + (cookie("csrftoken") ? "✓" : "✗")];
    const probe = async (label, run) => {
      try {
        parts.push(label + " " + (await run()).status);
      } catch (error) {
        parts.push(label + " ✗ " + describe(error));
      }
    };
    const bare = { method: "GET", headers: {}, credentials: "same-origin" };
    const listUrl = location.origin + PATH.list(viewerId(), "following") + "?count=1";
    await probe("الصفحة", () => viaFetch(location.origin + "/", bare));
    await probe("القائمة fetch", () => viaFetch(listUrl, bare));
    await probe("القائمة XHR", () => viaXhr(listUrl, bare));
    return parts.join(" · ");
  }

  // طلب واحد فقط في كل لحظة: كل طلب ينتظر انتهاء الذي قبله
  let requestChain = Promise.resolve();

  function request(method, path, params, form) {
    const run = async () => {
      const url = new URL(path, location.origin);
      for (const [key, value] of Object.entries(params || {})) url.searchParams.set(key, value);
      const init = { method, headers: apiHeaders(), credentials: "same-origin" };
      if (form) {
        init.headers["Content-Type"] = "application/x-www-form-urlencoded";
        init.body = new URLSearchParams(form).toString();
      }
      const reply = await transport(url.toString(), init);
      if (reply.claim) wwwClaim = reply.claim;
      return parseResponse(reply.status, reply.redirected, reply.url, reply.text);
    };
    const result = requestChain.then(run, run);
    requestChain = result.catch(() => undefined);
    return result;
  }

  let tokens = null;

  function tokensFromHtml(html) {
    const match = /"DTSGInitialData",\[\],\{"token":"([^"]+)"/.exec(html) || /"dtsg":\{"token":"([^"]+)"/.exec(html);
    if (!match) return null;
    const revision = /"client_revision":(\d+)/.exec(html);
    return { fbDtsg: match[1], revision: revision ? revision[1] : "" };
  }

  /** رموز الجلسة التي يرسلها الموقع مع طلبات التعديل: من الصفحة المحمّلة، وإلا من نسخة جديدة منها. */
  async function sessionTokens() {
    if (tokens) return tokens;
    try {
      const req = window.require;
      if (typeof req === "function") {
        const token = req("DTSGInitialData").token;
        if (token) {
          const site = req("SiteData");
          tokens = { fbDtsg: token, revision: site && site.client_revision ? String(site.client_revision) : "" };
          return tokens;
        }
      }
    } catch (error) {
      // سجل الوحدات غير متاح — نقرأ من HTML
    }
    tokens = tokensFromHtml(document.documentElement.innerHTML);
    if (!tokens) {
      const page = await transport(location.origin + "/", { method: "GET", headers: {}, credentials: "same-origin" });
      tokens = tokensFromHtml(page.text);
    }
    if (!tokens) throw new SessionError("لم أجد رموز الجلسة في الصفحة. " + LOGIN_HINT);
    return tokens;
  }

  const jazoest = (token) => "2" + [...token].reduce((sum, ch) => sum + ch.charCodeAt(0), 0);

  async function post(path, form) {
    const session = await sessionTokens();
    const body = { ...form, jazoest: jazoest(session.fbDtsg), fb_dtsg: session.fbDtsg };
    return request("POST", path, null, body);
  }

  function slimUser(raw) {
    if (!raw || typeof raw !== "object") return null;
    const id = String(raw.pk_id || raw.pk || raw.id || "");
    if (!/^\d+$/.test(id) || !raw.username) return null;
    const picture = String(raw.profile_pic_url || "");
    const user = {
      id,
      username: String(raw.username),
      name: String(raw.full_name || "").trim(),
      verified: Boolean(raw.is_verified),
      private: Boolean(raw.is_private),
      nopic: Boolean(raw.has_anonymous_profile_picture) || DEFAULT_PIC_IDS.some((pic) => picture.includes(pic)),
      pic: picture,
    };
    const digits = (user.username.match(/\d/g) || []).length;
    user.signals = [];
    if (user.nopic) user.signals.push("nopic");
    if (/\d{4,}/.test(user.username) || (user.username.length >= 6 && digits / user.username.length >= 0.35)) user.signals.push("digits");
    if (!user.name) user.signals.push("noname");
    // بدون صورة (2) + يوزر عشوائي (1) + بدون اسم (1) — من 3 فأكثر «مشتبه»
    user.suspect = (user.nopic ? 2 : 0) + user.signals.filter((signal) => signal !== "nopic").length >= 3;
    return user;
  }

  function sleep(seconds, signal) {
    return new Promise((resolve, reject) => {
      if (signal.aborted) {
        reject(new Cancelled());
        return;
      }
      const onAbort = () => {
        clearTimeout(timer);
        reject(new Cancelled());
      };
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      }, Math.max(seconds, 0) * 1000);
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  /**
   * قراءة قائمة followers أو following بتمهّل داخل الخريطة users (فيبقى ما قُرئ إن توقفت القراءة).
   * تُرجع true إن اكتملت القائمة. hooks = {progress(kind, count), wait(seconds)}.
   */
  async function fetchList(kind, users, hooks, signal) {
    let maxId = null;
    let pages = 0;
    let throttles = 0;
    let rateLimits = 0;
    let slow = 1;
    for (;;) {
      const params = { count: "50", search_surface: "follow_list_page" };
      if (maxId) params.max_id = maxId;
      let data;
      try {
        data = await request("GET", PATH.list(viewerId(), kind), params);
      } catch (error) {
        if (error instanceof RateLimitError && rateLimits < SCAN_BACKOFF.length) {
          // Instagram طلب التمهّل ← ننتظر مدة متصاعدة ثم نكمل من نفس الصفحة، ونبطّئ بقية القراءة
          slow = 2;
          await hooks.wait(SCAN_BACKOFF[rateLimits]);
          rateLimits += 1;
          continue;
        }
        // القوائم الطويلة تُخنق أحياناً في منتصفها — ننتظر ثم نكمل، بعدد محاولات محدود
        if (!(error instanceof ThrottledError) || ++throttles > 3) throw error;
        await hooks.wait(30 * throttles);
        continue;
      }
      if (signal.aborted) throw new Cancelled();
      throttles = 0;
      if (!Array.isArray(data.users)) throw new ApiError("رد غير متوقع عند قراءة القائمة.");
      for (const raw of data.users) {
        const user = slimUser(raw);
        if (user) users.set(user.id, user);
      }
      pages += 1;
      hooks.progress(kind, users.size);
      const next = data.next_max_id;
      if (!next || String(next) === maxId || !data.users.length) return true;
      if (users.size >= MAX_LIST) return false;
      maxId = String(next);
      await sleep((pages % 15 === 0 ? rand(...SCAN_PAUSE) : rand(...SCAN_DELAY)) * slow, signal);
    }
  }

  async function inList(kind, username) {
    const data = await request("GET", PATH.list(viewerId(), kind), { count: "12", query: username, search_surface: "follow_list_page" });
    if (!Array.isArray(data.users)) throw new ApiError("رد غير متوقع عند التأكد من العملية.");
    return data.users.some((user) => user && user.username === username);
  }

  function friendshipStatus(node, depth) {
    if (!node || typeof node !== "object" || depth > 6) return null;
    if (!Array.isArray(node) && node.friendship_status && typeof node.friendship_status === "object") return node.friendship_status;
    for (const child of Object.values(node)) {
      const found = friendshipStatus(child, depth + 1);
      if (found) return found;
    }
    return null;
  }

  // أول عمليتين من كل نوع نتأكد منهما فعلياً من القائمة إن لم يؤكدهما الرد نفسه
  const verifyBudget = { following: 2, followers: 2 };

  async function confirmGone(kind, user, signal) {
    if (verifyBudget[kind] <= 0) return;
    await sleep(2, signal);
    if (await inList(kind, user.username)) throw new ApiError("Instagram ردّ بنجاح لكن الحساب ما زال في القائمة — يبدو أن نقطة الاتصال تغيّرت.");
    verifyBudget[kind] -= 1;
  }

  async function unfollow(user, signal) {
    const data = await post(PATH.unfollow(user.id), {
      container_module: "profile",
      nav_chain: "PolarisProfilePostsTabRoot:profilePage:1:via_cold_start",
      user_id: user.id,
    });
    const status = friendshipStatus(data, 0);
    if (status && (status.following || status.outgoing_request)) throw new ApiError("Instagram ردّ لكن المتابعة ما زالت قائمة.");
    if (status && status.following === false) return;
    await confirmGone("following", user, signal);
  }

  async function removeFollower(user, signal) {
    const data = await post(PATH.remove(user.id), {});
    const status = friendshipStatus(data, 0);
    if (status && status.followed_by) throw new ApiError("Instagram ردّ لكن الحساب ما زال يتابعك.");
    if (status && status.followed_by === false) return;
    await confirmGone("followers", user, signal);
  }

  /** تسجيل فترة التهدئة. أثناء الفحص حد القراءة (429) يعني ساعة؛ أي تحذير أثناء التنفيذ يعني 24 ساعة. */
  function registerBlock(error, duringScan) {
    let cooldown = 0;
    if (duringScan && error instanceof RateLimitError) cooldown = SCAN_COOLDOWN;
    else if (error instanceof BlockedError) cooldown = BLOCK_COOLDOWN;
    else if (error instanceof ThrottledError) cooldown = THROTTLE_COOLDOWN;
    if (!cooldown) return;
    store.blockedUntil = Math.max(store.blockedUntil, now() + cooldown);
    store.blockedReason = error.message;
    store.blockedKind = duringScan ? "scan" : "action";
  }

  // ═══════════════ معلومات الحسابات والوسائط (قراءة فقط) ═══════════════

  // بيانات تواصل عامة ينشرها الحساب نفسه (أعمال/مبدع) — لا بيانات خاصة
  const joinPhone = (code, number) => [code ? "+" + String(code).replace(/^\+/, "") : "", String(number || "").trim()].filter(Boolean).join(" ").trim();
  const joinAddr = (...parts) => parts.map((part) => String(part || "").trim()).filter(Boolean).join("، ");

  function profileFromInfo(user) {
    const hd = user.hd_profile_pic_url_info && user.hd_profile_pic_url_info.url;
    const status = user.friendship_status || {};
    return {
      id: String(user.pk_id || user.pk || user.id || ""),
      username: String(user.username || ""),
      name: String(user.full_name || "").trim(),
      bio: String(user.biography || ""),
      pic: String(user.profile_pic_url || ""),
      picHd: String(hd || user.profile_pic_url || ""),
      followers: user.follower_count,
      following: user.following_count,
      posts: user.media_count,
      verified: Boolean(user.is_verified),
      private: Boolean(user.is_private),
      category: String(user.category || ""),
      link: String(user.external_url || ""),
      iFollow: Boolean(status.following),
      followsMe: Boolean(status.followed_by),
      businessEmail: String(user.public_email || ""),
      businessPhone: joinPhone(user.public_phone_country_code, user.contact_phone_number || user.public_phone_number),
      address: joinAddr(user.address_street, user.city_name, user.zip_code),
      isBusiness: Boolean(user.is_business),
      isPro: Boolean(user.is_professional_account),
    };
  }

  function profileFromWeb(user) {
    const edge = (name) => (user[name] && typeof user[name].count === "number" ? user[name].count : undefined);
    return {
      id: String(user.id || ""),
      username: String(user.username || ""),
      name: String(user.full_name || "").trim(),
      bio: String(user.biography || ""),
      pic: String(user.profile_pic_url || ""),
      picHd: String(user.profile_pic_url_hd || user.profile_pic_url || ""),
      followers: edge("edge_followed_by"),
      following: edge("edge_follow"),
      posts: edge("edge_owner_to_timeline_media"),
      verified: Boolean(user.is_verified),
      private: Boolean(user.is_private),
      category: String(user.category_name || ""),
      link: String(user.external_url || ""),
      iFollow: Boolean(user.followed_by_viewer),
      followsMe: Boolean(user.follows_viewer),
      businessEmail: String(user.business_email || user.public_email || ""),
      businessPhone: joinPhone(user.public_phone_country_code, user.business_phone_number || user.public_phone_number),
      address: joinAddr(user.address_street, user.city_name, user.zip),
      isBusiness: Boolean(user.is_business_account || user.is_business),
      isPro: Boolean(user.is_professional_account),
    };
  }

  /** معلومات حساب علنية بيوزره (نفس ما تعرضه صفحة الحساب). */
  async function fetchProfile(username) {
    let data;
    try {
      data = await request("GET", PATH.profile, { username });
    } catch (error) {
      if (error instanceof ApiError && /HTTP 404/.test(error.message)) throw new ApiError("لم أجد حساباً بهذا اليوزر.");
      throw error;
    }
    const user = data.data && data.data.user;
    if (!user || !user.id) throw new ApiError("لم أجد حساباً بهذا اليوزر.");
    return profileFromWeb(user);
  }

  /** يوزر حسابك من بيانات الصفحة المحمّلة (احتياط إن لم تُجب نقطة معلومات الحساب). */
  function usernameFromPage() {
    const id = viewerId();
    if (!id) return "";
    const html = document.documentElement.innerHTML;
    const name = '"username":"([A-Za-z0-9._]+)"';
    const key = '"(?:id|pk|pk_id)":"?' + id + '"?';
    const match = new RegExp(key + "[^{}]{0,400}?" + name).exec(html) || new RegExp(name + "[^{}]{0,400}?" + key).exec(html);
    return match ? match[1] : "";
  }

  let meLoading = false;

  /** معلومات حسابك للبطاقة الرئيسية — طلب واحد يُحفظ 6 ساعات، ولا يُرسل أثناء التهدئة. */
  async function loadMe(force) {
    const id = viewerId();
    if (!id || meLoading) return;
    const fresh = store.profile && store.profile.id === id && now() - store.profile.t < 6 * 3600;
    if (cooldownLeft() > 0 || scan.status === "running" || (fresh && !force)) {
      if (force && cooldownLeft() > 0) toast("فترة تهدئة — الباقي " + duration(cooldownLeft()) + ".");
      return;
    }
    meLoading = true;
    try {
      let data;
      try {
        data = profileFromInfo((await request("GET", PATH.info(id), null)).user || {});
        if (!data.username) throw new ApiError("رد بلا يوزر");
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        const username = usernameFromPage();
        if (!username) throw error;
        data = await fetchProfile(username);
      }
      store.profile = { t: now(), id, data };
      save();
    } catch (error) {
      if (error instanceof RateLimitError) {
        registerBlock(error, true);
        save();
      }
      if (force) toast(error instanceof CleanerError ? error.message : "تعذّر جلب معلومات الحساب.");
    }
    meLoading = false;
    render();
  }

  function mediaOf(entry) {
    if (!entry || typeof entry !== "object") return null;
    const video = (entry.video_versions || [])[0];
    const images = (entry.image_versions2 && entry.image_versions2.candidates) || [];
    const image = images[0] && images[0].url;
    if (video && video.url) return { video: true, url: video.url, thumb: image || "", seconds: Number(entry.video_duration) || 0, t: entry.taken_at };
    if (image) return { video: false, url: image, thumb: (images[images.length - 1] && images[images.length - 1].url) || image, seconds: 0, t: entry.taken_at };
    return null;
  }

  /** الستوريات الحالية لحساب تستطيع رؤيته. القراءة لا تسجّل مشاهدة. */
  async function fetchStories(profile) {
    if (profile.private && !profile.iFollow && profile.id !== viewerId()) throw new ApiError("الحساب خاص ولا تتابعه — لا يمكن رؤية ستورياته.");
    const data = await request("GET", PATH.stories, { reel_ids: profile.id });
    const reel = (data.reels && data.reels[profile.id]) || (Array.isArray(data.reels_media) && data.reels_media[0]) || {};
    return (reel.items || []).map(mediaOf).filter(Boolean);
  }

  /** رمز المنشور في الرابط (shortcode) ← رقمه: عدد بأساس 64 بأبجدية Instagram. */
  function shortcodeToId(shortcode) {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let id = BigInt(0);
    // روابط المنشورات الخاصة أطول؛ الرقم في أول 11 حرفاً
    for (const ch of shortcode.slice(0, 11)) {
      const value = alphabet.indexOf(ch);
      if (value < 0) throw new ApiError("رابط المنشور غير صالح.");
      id = id * BigInt(64) + BigInt(value);
    }
    return id.toString();
  }

  /** صور ومقاطع منشور أو ريل من رابطه. */
  async function fetchMedia(shortcode) {
    let data;
    try {
      data = await request("GET", PATH.media(shortcodeToId(shortcode)), null);
    } catch (error) {
      if (error instanceof ApiError && /HTTP 404/.test(error.message)) throw new ApiError("لم أجد المنشور — قد يكون محذوفاً أو لحساب خاص لا تتابعه.");
      throw error;
    }
    const entry = Array.isArray(data.items) ? data.items[0] : null;
    if (!entry) throw new ApiError("لم أجد وسائط في هذا المنشور.");
    const parts = Array.isArray(entry.carousel_media) && entry.carousel_media.length ? entry.carousel_media : [entry];
    return parts.map(mediaOf).filter(Boolean);
  }

  /** حفظ قائمة المتابِعين الكاملة ومقارنتها بالسابقة: من تابعك ومن ألغى متابعتك. */
  function recordSnapshot(followers) {
    const current = new Map([...followers.values()].map((user) => [user.id, user.username]));
    const old = store.snapshot;
    if (old && old.viewer === viewerId()) {
      const previous = new Map(old.list ? old.list.split(",").map((pair) => pair.split(":")) : []);
      const mine = new Set(store.ignoreLost);
      const lost = [...previous].filter(([id]) => !current.has(id) && !mine.has(id)).map(([id, u]) => ({ id, u }));
      const gained = [...current].filter(([id]) => !previous.has(id)).map(([id, u]) => ({ id, u }));
      if (lost.length || gained.length) {
        const entry = { t: now(), lost: lost.slice(0, 200), gained: gained.slice(0, 200), lostCount: lost.length, gainedCount: gained.length };
        store.changes = [entry, ...store.changes].slice(0, 20);
      }
    }
    store.ignoreLost = [];
    store.snapshot = { t: now(), viewer: viewerId(), list: [...current].map(([id, username]) => id + ":" + username).join(",") };
  }

  // ═══════════════ الاستمرار في الخلفية (تجريبي) ═══════════════

  // iOS يعلّق صفحات سفاري عند قفل الشاشة أو الخروج من التطبيق، إلا الصفحة التي تشغّل صوتاً.
  // لذلك نشغّل أثناء التنفيذ فقط مقطعاً صامتاً مكرراً. يبدأ من ضغطة «ابدأ» نفسها لأن المتصفح لا يسمح بغير ذلك.
  const keepAlive = {
    audio: null,
    start() {
      if (!store.background) return;
      try {
        if (!this.audio) {
          const samples = 8000;
          const bytes = new Uint8Array(44 + samples);
          const view = new DataView(bytes.buffer);
          const text = (offset, value) => {
            for (let i = 0; i < value.length; i += 1) bytes[offset + i] = value.charCodeAt(i);
          };
          // ملف WAV من ثانية واحدة: 8 بت، قناة واحدة، 8000 عيّنة — والقيمة 128 هي الصمت
          text(0, "RIFF");
          view.setUint32(4, 36 + samples, true);
          text(8, "WAVEfmt ");
          view.setUint32(16, 16, true);
          view.setUint16(20, 1, true);
          view.setUint16(22, 1, true);
          view.setUint32(24, 8000, true);
          view.setUint32(28, 8000, true);
          view.setUint16(32, 1, true);
          view.setUint16(34, 8, true);
          text(36, "data");
          view.setUint32(40, samples, true);
          bytes.fill(128, 44);
          this.audio = new Audio(URL.createObjectURL(new Blob([bytes], { type: "audio/wav" })));
          this.audio.loop = true;
          this.audio.setAttribute("playsinline", "");
        }
        const playing = this.audio.play();
        if (playing && playing.catch) playing.catch(() => undefined);
        if (navigator.mediaSession && window.MediaMetadata) {
          navigator.mediaSession.metadata = new MediaMetadata({ title: "تصفية المتابعين — جارية", artist: "Instagram" });
        }
      } catch (error) {
        // غير مدعوم هنا — تبقى الأداة تعمل ما دامت الصفحة مفتوحة
      }
    },
    stop() {
      if (this.audio) this.audio.pause();
    },
    active() {
      return Boolean(this.audio && !this.audio.paused);
    },
  };

  // ═══════════════ الحالة في الذاكرة ═══════════════

  const scan = { status: "idle", following: 0, followers: 0, error: "", followingComplete: true, followersComplete: true, waitUntil: null };
  let lists = null;
  let scanAbort = null;
  let jobAbort = null;
  let tab = "nofollowback";
  let shown = PAGE;
  const selected = { nofollowback: new Set(), fans: new Set(), mutual: new Set(), followers: new Set(), following: new Set() };

  const jobRunning = () => Boolean(store.job && store.job.status === "running");
  const cooldownLeft = () => Math.max(store.blockedUntil - now(), 0);

  // ═══════════════ الفحص والتنفيذ ═══════════════

  async function startScan() {
    if (jobRunning() || scan.status === "running" || cooldownLeft() > 0) return;
    if (!viewerId()) {
      toast(LOGIN_HINT);
      return;
    }
    Object.assign(scan, { status: "running", following: 0, followers: 0, error: "", waitUntil: null });
    const controller = new AbortController();
    const signal = controller.signal;
    scanAbort = controller;
    const hooks = {
      progress: (kind, count) => {
        scan[kind] = count;
        renderScan();
      },
      // الصفحة قد تُعلَّق في الخلفية، فنعتمد على الوقت الفعلي لا على عدّاد واحد طويل
      wait: async (seconds) => {
        scan.waitUntil = now() + seconds;
        renderScan();
        while (now() < scan.waitUntil) await sleep(Math.min(scan.waitUntil - now(), 5), signal);
        scan.waitUntil = null;
      },
    };
    render();
    const read = { following: new Map(), followers: new Map() };
    const complete = { following: false, followers: false };
    let failure = null;
    try {
      // المتابِعون أولاً: بهم وحدهم يعمل تبويب «كل متابعيني»، وباكتمالهم يصح تبويب «أتابعهم ولا يتابعوني» ولو لم يكتمل الباقي
      complete.followers = await fetchList("followers", read.followers, hooks, signal);
      complete.following = await fetchList("following", read.following, hooks, signal);
    } catch (error) {
      failure = error;
    }
    scan.waitUntil = null;
    const stoppedByUser = failure instanceof Cancelled;
    if (failure && !stoppedByUser) {
      if (failure instanceof CleanerError) registerBlock(failure, true);
      scan.error = failure instanceof CleanerError ? failure.message : "خطأ غير متوقع: " + describe(failure);
      if (failure instanceof NetworkError) scan.error += " [" + (await diagnose()) + "]";
      save();
    }
    if (!failure || read.following.size + read.followers.size > 0) {
      // ما قُرئ يبقى صالحاً للاستخدام حتى لو توقف الفحص قبل نهايته — والتبويبات تعرف أي قائمة لم تكتمل
      lists = read;
      Object.assign(scan, {
        status: "done", following: read.following.size, followers: read.followers.size,
        followingComplete: complete.following, followersComplete: complete.followers,
      });
      for (const set of Object.values(selected)) set.clear();
      if (complete.followers) {
        recordSnapshot(read.followers);
        save();
      }
    } else if (stoppedByUser && lists) {
      Object.assign(scan, { status: "done", following: lists.following.size, followers: lists.followers.size });
    } else {
      scan.status = stoppedByUser ? "idle" : "error";
    }
    if (scanAbort === controller) scanAbort = null;
    render();
  }

  function startJob(mode, ids) {
    if (jobRunning() || scan.status !== "done" || cooldownLeft() > 0) return;
    const source = lists[MODE_LIST[mode]];
    const targets = ids.filter((id) => source.has(id) && !store.whitelist.has(id)).map((id) => ({ id, username: source.get(id).username }));
    if (!targets.length) {
      toast("لم تحدد أي حساب من القائمة الحالية.");
      return;
    }
    store.job = {
      mode, queue: targets, total: targets.length, done: 0, failed: [], events: [],
      status: "running", last: null, error: null, waitUntil: null, waitReason: null,
    };
    save();
    keepAlive.start();
    runJob(false);
  }

  function resumeJob() {
    const job = store.job;
    if (!job || !job.queue.length || jobRunning() || scan.status === "running" || cooldownLeft() > 0) return;
    job.status = "running";
    job.error = null;
    save();
    keepAlive.start();
    runJob(true);
  }

  function stopJob() {
    const job = store.job;
    if (!job || job.status !== "running") return;
    job.status = "stopped";
    job.error = "أوقفتها أنت — يمكنك إكمال الباقي.";
    job.waitUntil = null;
    job.waitReason = null;
    if (jobAbort) jobAbort.abort();
    keepAlive.stop();
    save();
    render();
  }

  /** حلقة التنفيذ: حساباً حساباً بالسرعة المحفوظة، والحالة تُحفظ بعد كل عملية. */
  async function runJob(warmup) {
    const job = store.job;
    const settings = { ...store.settings };
    const act = job.mode === "unfollow" ? unfollow : removeFollower;
    const kind = MODE_LIST[job.mode];
    const controller = new AbortController();
    const signal = controller.signal;
    jobAbort = controller;
    let sincePause = 0;
    let failures = 0;

    const wait = async (seconds, reason) => {
      job.waitUntil = now() + seconds;
      job.waitReason = reason;
      save();
      render();
      // الصفحة قد تُعلَّق في الخلفية، فنعتمد على الوقت الفعلي لا على عدّاد واحد طويل
      while (now() < job.waitUntil) await sleep(Math.min(job.waitUntil - now(), 5), signal);
      job.waitUntil = null;
      job.waitReason = null;
    };
    const delay = () => rand(settings.delay, settings.delay * (1 + JITTER));
    const record = (target, ok) => {
      job.queue.shift();
      job.last = target.username;
      job.events = [...job.events, { u: target.username, ok }].slice(-60);
    };

    render();
    try {
      if (warmup) await wait(delay(), "delay");
      while (job.queue.length && job.status === "running") {
        const quota = quotaWait(settings);
        if (quota > 0) {
          await wait(quota + rand(1, 10), "quota");
          continue;
        }
        const target = job.queue[0];
        let attempted = false;
        try {
          await sessionTokens();
          attempted = true;
          store.log.push(now());
          await act(target, signal);
          record(target, true);
          job.done += 1;
          job.error = null;
          failures = 0;
          if (lists) lists[kind].delete(target.id);
          store.history = [{ t: now(), m: job.mode === "unfollow" ? "u" : "r", u: target.username }, ...store.history].slice(0, 500);
          // من حذفته أنت لا يُحسب لاحقاً ضمن «من ألغى متابعتك»
          if (job.mode === "remove") store.ignoreLost = [...store.ignoreLost, target.id].slice(-5000);
        } catch (error) {
          if (error instanceof Cancelled) throw error;
          if (error instanceof BlockedError) {
            job.status = "blocked";
            job.error = error.message;
            registerBlock(error, false);
            break;
          }
          if (error instanceof SessionError) {
            job.status = "session";
            job.error = error.message;
            break;
          }
          failures += 1;
          job.error = error instanceof CleanerError ? error.message : "خطأ غير متوقع: " + error.message;
          if (attempted) {
            // لا نعيد المحاولة على نفس الحساب: لا نعرف إن وصل الطلب أم لا
            record(target, false);
            job.failed = [...job.failed, target.username].slice(-100);
          }
          if (failures >= MAX_FAILURES) {
            job.status = "failed";
            break;
          }
        }
        if (job.status !== "running" || !job.queue.length) break;
        sincePause += 1;
        if (settings.burst > 0 && settings.pause > 0 && sincePause >= settings.burst) {
          sincePause = 0;
          await wait(rand(settings.pause, settings.pause * (1 + JITTER)), "burst");
        } else {
          await wait(delay(), "delay");
        }
      }
      if (job.status === "running" && !job.queue.length) job.status = "done";
    } catch (error) {
      if (!(error instanceof Cancelled)) {
        job.status = "failed";
        job.error = "خطأ غير متوقع: " + error.message;
      }
    }
    job.waitUntil = null;
    job.waitReason = null;
    if (jobAbort === controller) {
      jobAbort = null;
      keepAlive.stop();
    }
    if (lists) Object.assign(scan, { following: lists.following.size, followers: lists.followers.size });
    save();
    render();
  }

  // ═══════════════ الواجهة ═══════════════

  const CSS = `
    :host { all: initial; }
    .app {
      --bg: #f5f4f8; --card: #ffffff; --ink: #191624; --muted: #6f6b7d; --line: #e7e4ee; --soft: #efedf5;
      --accent: #6b4eff; --accent-ink: #ffffff; --accent-soft: #ece8ff;
      --ok: #15803d; --ok-soft: #e3f6ea; --warn: #9a5b00; --warn-soft: #fff1d6; --bad: #c2332b; --bad-soft: #fde7e5;
      --hero: linear-gradient(135deg, #5b3df5 0%, #b83af3 55%, #ff5c8a 100%);
      --nav-h: 58px;
      position: fixed; inset: 0; z-index: 2147483646; overflow-y: auto; -webkit-overflow-scrolling: touch;
      scroll-padding-bottom: calc(var(--nav-h) + 90px);
      background: var(--bg); color: var(--ink); direction: rtl; text-align: start;
      font: 15px/1.7 -apple-system, "SF Arabic", "Segoe UI", Tahoma, "Geeza Pro", "Noto Sans Arabic", system-ui, sans-serif;
      -webkit-text-size-adjust: 100%;
    }
    @media (prefers-color-scheme: dark) {
      .app {
        --bg: #0f0e15; --card: #1a1824; --ink: #eceaf5; --muted: #9b97ab; --line: #2b2839; --soft: #232031;
        --accent: #9d8bff; --accent-ink: #120f1f; --accent-soft: #272246;
        --ok: #5fd08f; --ok-soft: #14301f; --warn: #f2bb62; --warn-soft: #3a2c10; --bad: #ff8a7f; --bad-soft: #3d1a17;
      }
    }
    * { box-sizing: border-box; }
    [hidden] { display: none !important; }
    .wrap { max-width: 720px; margin: 0 auto; padding-left: 14px; padding-right: 14px; }
    .top { display: flex; align-items: center; gap: 10px; padding-top: calc(12px + env(safe-area-inset-top)); padding-bottom: 8px; }
    .top h1 { font-size: 18px; margin: 0; flex: 1; }
    h2 { font-size: 16px; margin: 0 0 10px; }
    h3 { font-size: 15px; margin: 0; }
    p { margin: 0; }
    main { padding-bottom: calc(var(--nav-h) + 90px + env(safe-area-inset-bottom)); }
    .view { display: grid; gap: 12px; }
    .card { background: var(--card); border: 1px solid var(--line); border-radius: 16px; padding: 14px 16px; min-width: 0; }
    .muted { color: var(--muted); }
    .small { font-size: 13px; }
    .center { text-align: center; }
    .row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
    .grow { flex: 1; min-width: 0; }
    .stack { display: grid; gap: 10px; }
    .ic { width: 22px; height: 22px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; flex: none; }
    button, input, select { font: inherit; color: inherit; }
    button, .btn {
      border: 1px solid var(--line); background: var(--card); color: var(--ink); border-radius: 12px; padding: 8px 14px; cursor: pointer;
      white-space: nowrap; -webkit-tap-highlight-color: transparent; text-decoration: none; display: inline-flex; align-items: center; justify-content: center; gap: 6px;
    }
    button:disabled { opacity: .5; }
    .primary { background: var(--accent); border-color: var(--accent); color: var(--accent-ink); font-weight: 600; }
    .danger { background: var(--bad); border-color: var(--bad); color: #fff; font-weight: 600; }
    .ghost { border-color: transparent; background: transparent; color: var(--accent); padding-inline: 8px; }
    input[type=number], input[type=search], input[type=text], select {
      border: 1px solid var(--line); background: var(--soft); border-radius: 12px; padding: 9px 12px; min-width: 0; font-size: 16px;
    }
    input[type=number] { width: 84px; text-align: center; direction: ltr; }
    input[type=checkbox] { width: 22px; height: 22px; flex: none; accent-color: var(--accent); }
    .chip { display: inline-flex; align-items: center; border-radius: 999px; padding: 2px 10px; font-size: 13px; background: var(--accent-soft); color: var(--accent); white-space: nowrap; flex: none; }
    .chip.ok { background: var(--ok-soft); color: var(--ok); }
    .chip.warn { background: var(--warn-soft); color: var(--warn); }
    .chip.bad { background: var(--bad-soft); color: var(--bad); }
    .note { border-radius: 12px; padding: 9px 12px; background: var(--warn-soft); color: var(--warn); font-size: 14px; }
    .note.bad { background: var(--bad-soft); color: var(--bad); }
    .note.info { background: var(--accent-soft); color: var(--accent); }

    .hero { background: var(--hero); color: #fff; border-radius: 20px; padding: 18px; display: grid; gap: 14px; }
    .hero-name { font-size: 19px; font-weight: 700; line-height: 1.3; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .hero-user { opacity: .85; direction: ltr; text-align: right; unicode-bidi: isolate; font-size: 14px; }
    .hero-bio { font-size: 13px; opacity: .9; white-space: pre-line; max-height: 4.8em; overflow: hidden; }
    .hero-counts { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; text-align: center; }
    .hero-counts div { background: rgba(255,255,255,.16); border-radius: 12px; padding: 8px 4px; }
    .hero-counts b { display: block; font-size: 18px; line-height: 1.2; font-variant-numeric: tabular-nums; }
    .hero-counts span { font-size: 12px; opacity: .9; }
    .hero-btn { background: rgba(255,255,255,.18); border: 0; color: #fff; width: 38px; height: 38px; padding: 0; border-radius: 50%; }
    .av { position: relative; width: 40px; height: 40px; border-radius: 50%; flex: none; display: grid; place-items: center; overflow: hidden; background: var(--accent-soft); color: var(--accent); font-weight: 700; }
    .av img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
    .av.big { width: 64px; height: 64px; font-size: 24px; border: 2px solid rgba(255,255,255,.7); background: rgba(255,255,255,.2); color: #fff; }
    .av.xl { width: 84px; height: 84px; font-size: 30px; }

    .tiles { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
    .tile { text-align: start; display: grid; gap: 2px; justify-items: start; padding: 12px 14px; border-radius: 16px; white-space: normal; }
    .tile b { font-size: 24px; line-height: 1.2; font-variant-numeric: tabular-nums; }
    .tile span { font-size: 13px; color: var(--muted); }
    .tile.warn b { color: var(--warn); }

    .nav { position: fixed; left: 0; right: 0; bottom: 0; z-index: 3; background: var(--card); border-top: 1px solid var(--line); padding-bottom: env(safe-area-inset-bottom); }
    .nav .wrap { display: grid; grid-template-columns: repeat(5, 1fr); padding-left: 6px; padding-right: 6px; }
    .nav button { border: 0; background: transparent; border-radius: 0; height: var(--nav-h); padding: 4px 0; flex-direction: column; gap: 2px; font-size: 11px; color: var(--muted); }
    .nav button.on { color: var(--accent); font-weight: 600; }

    .seg { display: flex; background: var(--soft); border-radius: 12px; padding: 3px; gap: 3px; }
    .seg button { flex: 1; border: 0; background: transparent; border-radius: 10px; padding: 6px 8px; font-size: 14px; }
    .seg button.on { background: var(--card); font-weight: 600; box-shadow: 0 1px 3px rgba(0,0,0,.12); }
    .tabs { display: flex; gap: 6px; overflow-x: auto; margin: 0 -16px 12px; padding: 0 16px 2px; scrollbar-width: none; }
    .tabs::-webkit-scrollbar { display: none; }
    .tabs button { border-radius: 999px; flex: none; }
    .tabs button.on { background: var(--accent); border-color: var(--accent); color: var(--accent-ink); font-weight: 600; }
    .toolbar { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; margin-bottom: 8px; }
    .toolbar input[type=search] { flex: 1; min-width: 130px; }
    .toolbar button { padding: 6px 10px; font-size: 14px; flex: 1; }
    .list { border: 1px solid var(--line); border-radius: 14px; overflow: hidden; }
    .item { display: flex; align-items: center; gap: 10px; padding: 8px 12px; border-bottom: 1px solid var(--line); }
    .item:last-child { border-bottom: 0; }
    .item.protected { opacity: .6; }
    .who { flex: 1; min-width: 0; }
    .who a { color: var(--ink); font-weight: 600; text-decoration: none; direction: ltr; unicode-bidi: isolate; }
    .who div { color: var(--muted); font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .tags { display: flex; gap: 4px; flex-wrap: wrap; justify-content: flex-end; }
    .tag { font-size: 12px; border-radius: 6px; padding: 0 6px; background: var(--soft); color: var(--muted); white-space: nowrap; }
    .tag.sus { background: var(--warn-soft); color: var(--warn); }
    .tag.ver { background: var(--accent-soft); color: var(--accent); }
    .tag.ok { background: var(--ok-soft); color: var(--ok); }
    .star { border: 0; background: transparent; padding: 4px; font-size: 18px; line-height: 1; opacity: .3; }
    .star.on { opacity: 1; }
    .empty { padding: 26px 12px; text-align: center; color: var(--muted); }
    .speed { display: grid; gap: 10px; }
    .speed label { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .linebtn { width: 100%; justify-content: space-between; white-space: normal; text-align: start; font-size: 14px; }

    .bar { height: 10px; border-radius: 999px; background: var(--soft); overflow: hidden; margin: 10px 0; }
    .bar i { display: block; height: 100%; background: var(--accent); width: 0; transition: width .4s; }
    .events { display: flex; gap: 5px; flex-wrap: wrap; margin-top: 10px; max-height: 84px; overflow: hidden; }
    .events span { font-size: 12px; border-radius: 6px; padding: 0 6px; background: var(--ok-soft); color: var(--ok); direction: ltr; unicode-bidi: isolate; }
    .events span.fail { background: var(--bad-soft); color: var(--bad); }
    .stats { display: flex; gap: 18px; flex-wrap: wrap; }
    .stats b { font-size: 20px; font-variant-numeric: tabular-nums; }

    .media { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
    .shot { border: 1px solid var(--line); border-radius: 14px; overflow: hidden; display: grid; background: var(--soft); }
    .shot .pic { position: relative; aspect-ratio: 9 / 14; background: var(--soft); }
    .shot .pic img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
    .shot .badge { position: absolute; top: 6px; inset-inline-start: 6px; background: rgba(0,0,0,.6); color: #fff; border-radius: 6px; padding: 0 6px; font-size: 12px; }
    .shot .acts { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; padding: 8px; background: var(--card); }
    .shot .acts > * { padding: 6px 4px; font-size: 13px; }
    .who-card { display: grid; gap: 10px; justify-items: center; text-align: center; }
    .who-card .hero-counts div { background: var(--soft); }
    .who-card .bio { white-space: pre-line; font-size: 14px; }
    .logrow { display: flex; gap: 8px; align-items: baseline; padding: 6px 0; border-bottom: 1px solid var(--line); }
    .logrow:last-child { border-bottom: 0; }
    .logrow a { color: var(--ink); font-weight: 600; text-decoration: none; direction: ltr; unicode-bidi: isolate; }
    .names { display: flex; flex-wrap: wrap; gap: 6px; }
    .names a { font-size: 13px; border-radius: 8px; padding: 1px 8px; background: var(--soft); color: var(--ink); text-decoration: none; direction: ltr; unicode-bidi: isolate; }

    .actionbar { position: fixed; left: 0; right: 0; bottom: calc(var(--nav-h) + env(safe-area-inset-bottom)); z-index: 2; background: var(--card); border-top: 1px solid var(--line); padding: 10px 0; box-shadow: 0 -6px 18px rgba(0,0,0,.08); }
    .actionbar .wrap { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
    .modal { position: fixed; inset: 0; z-index: 5; background: rgba(0,0,0,.5); display: flex; align-items: center; justify-content: center; padding: 16px; }
    .modal .card { max-width: 460px; width: 100%; display: grid; gap: 10px; }
    .toast { position: fixed; top: calc(12px + env(safe-area-inset-top)); left: 16px; right: 16px; margin: 0 auto; width: fit-content; max-width: calc(100% - 32px); z-index: 6; background: var(--ink); color: var(--bg); border-radius: 12px; padding: 8px 14px; font-size: 14px; }
    .fab { position: fixed; z-index: 2147483646; left: 14px; bottom: calc(84px + env(safe-area-inset-bottom)); width: 54px; height: 54px; border-radius: 50%; border: 0; font-size: 24px; background: linear-gradient(135deg, #5b3df5, #ff5c8a); color: #fff; box-shadow: 0 4px 14px rgba(0,0,0,.3); padding: 0; }
  `;

  const ICONS = {
    home: "M3 11l9-8 9 8v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z",
    users: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8",
    search: "M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.3-4.3",
    clock: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 6v6l4 2",
    sliders: "M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6",
    refresh: "M21 12a9 9 0 0 1-15.5 6.2M3 12a9 9 0 0 1 15.5-6.2M18 2v4h-4M6 22v-4h4",
  };

  /** إنشاء عنصر. نصوص Instagram تُضاف كنص فقط — لا innerHTML في أي مكان. */
  function el(tag, props, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
      if (key === "class") node.className = value;
      else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
      else if (value === true) node.setAttribute(key, "");
      else if (value !== false && value != null) node.setAttribute(key, value);
    }
    node.append(...children.filter((child) => child != null && child !== false));
    return node;
  }

  function icon(name) {
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("class", "ic");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(NS, "path");
    path.setAttribute("d", ICONS[name]);
    svg.append(path);
    return svg;
  }

  /** صورة حساب دائرية؛ إن لم تُحمَّل يبقى الحرف الأول من اليوزر. */
  function avatar(url, name, extra) {
    const box = el("span", { class: "av" + (extra ? " " + extra : "") }, (name || "?").slice(0, 1).toUpperCase());
    if (url) {
      const image = el("img", { src: url, alt: "", loading: "lazy" });
      image.addEventListener("error", () => image.remove());
      box.append(image);
    }
    return box;
  }

  const profileUrl = (username) => "https://www.instagram.com/" + encodeURIComponent(username) + "/";
  const userLink = (username) => el("a", { href: profileUrl(username), target: "_blank", rel: "noopener noreferrer" }, "@" + username);
  const num = (value) => Number(value).toLocaleString("en");
  const stat = (value) => (typeof value === "number" ? num(value) : "—");

  /** صيغة المعدود العربية: 1 مفرد، 2 مثنى، 3–10 جمع، 11 فأكثر مفرد. */
  function count(n, one, two, few) {
    if (n === 1) return one;
    if (n === 2) return two;
    const tail = n % 100;
    return num(n) + " " + (tail >= 3 && tail <= 10 ? few : one);
  }
  const accounts = (n) => count(n, "حساب", "حسابان", "حسابات");

  function duration(seconds) {
    seconds = Math.max(0, Math.round(seconds));
    if (seconds < 60) return count(seconds, "ثانية", "ثانيتان", "ثوانٍ");
    const minutes = Math.ceil(seconds / 60);
    const d = Math.floor(minutes / 1440);
    const h = Math.floor((minutes % 1440) / 60);
    const m = minutes % 60;
    return [d && count(d, "يوم", "يومان", "أيام"), h && count(h, "ساعة", "ساعتان", "ساعات"), m && count(m, "دقيقة", "دقيقتان", "دقائق")]
      .filter(Boolean)
      .join(" و ");
  }

  const ago = (timestamp) => (now() - timestamp < 60 ? "الآن" : "قبل " + duration(now() - timestamp));

  const ui = {};
  const views = {};
  let view = "home";
  let listFilter = "all";
  let logTab = "changes";
  const host = el("div", { id: "ig-cleaner-root" });
  const root = host.attachShadow({ mode: "open" });
  root.append(el("style", null, CSS));

  function numberInput(key) {
    ui[key] = el("input", {
      type: "number", inputmode: "numeric", min: SPEC[key][1], max: SPEC[key][2], "data-set": key,
      oninput: () => renderSpeed(),
      onchange: () => {
        store.settings = cleanSettings({ ...store.settings, ...readSettings() });
        save();
        fillSettings();
      },
    });
    return ui[key];
  }

  // ── بناء الأقسام ──

  function buildHome() {
    ui.heroPic = el("span");
    ui.heroName = el("div", { class: "hero-name" });
    ui.heroUser = el("div", { class: "hero-user" });
    ui.heroBio = el("div", { class: "hero-bio", hidden: true });
    ui.heroCounts = el("div", { class: "hero-counts" });
    ui.tiles = el("div", { class: "tiles", hidden: true });
    ui.changes = el("section", { class: "card stack", "data-card": "changes", hidden: true });
    ui.scanSlotHome = el("div");
    ui.quota = el("p", { class: "small muted center" });
    views.home = el("div", { class: "view", "data-view": "home" },
      el("section", { class: "hero" },
        el("div", { class: "row" }, ui.heroPic, el("div", { class: "grow" }, ui.heroName, ui.heroUser),
          el("button", { class: "hero-btn", "aria-label": "تحديث معلومات الحساب", "data-act": "me", onclick: () => loadMe(true) }, icon("refresh"))),
        ui.heroBio, ui.heroCounts),
      ui.scanSlotHome, ui.tiles, ui.changes, ui.quota);
  }

  function buildScan() {
    ui.scanText = el("div", { class: "grow", "data-scan": "text" });
    ui.scanCancel = el("button", { hidden: true, "data-act": "scan-stop", onclick: () => scanAbort && scanAbort.abort() }, "⏹ إيقاف واستخدام ما قُرئ");
    ui.scanStart = el("button", { class: "primary", "data-act": "scan", onclick: startScan }, "فحص الحساب");
    ui.scanWarn = el("div", { class: "note bad", style: "margin-top:10px", hidden: true });
    ui.scanCard = el("section", { class: "card", "data-card": "scan" },
      el("h2", null, "🔎 الفحص"), el("div", { class: "row" }, ui.scanText, ui.scanCancel, ui.scanStart), ui.scanWarn);
  }

  function buildClean() {
    ui.jobTitle = el("h2");
    ui.jobDone = el("b", { "data-job": "done" }, "0");
    ui.jobTotal = el("b", { "data-job": "total" }, "0");
    ui.jobFailed = el("b");
    ui.jobFailedWrap = el("span", { hidden: true }, "لم تتأكد: ", ui.jobFailed);
    ui.jobLeft = el("b");
    ui.jobLeftWrap = el("span", { hidden: true }, "الباقي: ", ui.jobLeft);
    ui.jobBar = el("i");
    ui.jobWait = el("div", { class: "muted", "data-job": "wait" });
    ui.jobError = el("div", { class: "note bad", style: "margin-top:8px", hidden: true });
    ui.jobEvents = el("div", { class: "events" });
    ui.jobDismiss = el("button", {
      class: "ghost", "data-act": "dismiss", hidden: true,
      onclick: () => {
        store.job = null;
        save();
        render();
      },
    }, "إخفاء");
    ui.jobResume = el("button", { class: "primary", "data-act": "resume", hidden: true, onclick: resumeJob });
    ui.jobStop = el("button", { class: "danger", "data-act": "stop", hidden: true, onclick: stopJob }, "⏹ إيقاف");
    ui.jobCard = el("section", { class: "card", "data-card": "job", hidden: true },
      ui.jobTitle,
      el("div", { class: "stats" }, el("span", null, ui.jobDone, el("span", { class: "muted" }, " من "), ui.jobTotal), ui.jobFailedWrap, ui.jobLeftWrap),
      el("div", { class: "bar" }, ui.jobBar), ui.jobWait, ui.jobError, ui.jobEvents,
      el("p", { class: "small muted", style: "margin-top:10px" }, "لا تغلق تبويب Instagram. إن توقف العدّ عند قفل الشاشة أو الخروج من سفاري فسيكمل تلقائياً عند عودتك."),
      el("div", { class: "row", style: "margin-top:12px" }, el("span", { class: "grow" }), ui.jobDismiss, ui.jobResume, ui.jobStop));

    ui.speedLine = el("button", { class: "linebtn", "data-act": "speed", onclick: () => setView("settings") });
    ui.tabs = el("div", { class: "tabs" });
    ui.tabWarn = el("div", { class: "note", style: "margin-bottom:10px", hidden: true });
    ui.search = el("input", {
      type: "search", placeholder: "بحث باليوزر أو الاسم", "aria-label": "بحث",
      oninput: () => {
        shown = PAGE;
        renderLists();
      },
    });
    ui.filter = el("select", {
      "aria-label": "تصفية القائمة", "data-set": "filter",
      onchange: () => {
        listFilter = ui.filter.value;
        shown = PAGE;
        renderLists();
      },
    }, ...Object.entries(FILTERS).map(([value, meta]) => el("option", { value }, meta.label)));
    ui.selectAll = el("button", {
      "data-act": "all",
      onclick: () => {
        for (const user of filtered()) if (!store.whitelist.has(user.id)) selected[tab].add(user.id);
        renderLists();
      },
    });
    ui.selectNone = el("button", {
      onclick: () => {
        selected[tab].clear();
        renderLists();
      },
    }, "إلغاء التحديد");
    ui.copy = el("button", { "data-act": "copy", onclick: copyList }, "نسخ الأسماء");
    ui.list = el("div", { class: "list" });
    ui.more = el("button", {
      hidden: true,
      onclick: () => {
        shown += PAGE;
        renderLists();
      },
    });
    ui.listsCard = el("section", { class: "card", "data-card": "lists", hidden: true },
      ui.tabs, ui.tabWarn,
      el("div", { class: "toolbar" }, ui.search, ui.filter),
      el("div", { class: "toolbar" }, ui.selectAll, ui.selectNone, ui.copy),
      ui.list,
      el("div", { class: "row", style: "margin-top:10px;justify-content:center" }, ui.more),
      el("p", { class: "small muted", style: "margin-top:10px" }, "⭐ النجمة تحمي الحساب: لا يُحدَّد ولا يُنفَّذ عليه شيء حتى تزيلها."));
    ui.cleanEmpty = el("section", { class: "card empty", hidden: true }, "افحص حسابك أولاً لتظهر القوائم هنا.");
    ui.scanSlotClean = el("div");
    views.clean = el("div", { class: "view", "data-view": "clean", hidden: true }, ui.jobCard, ui.scanSlotClean, ui.speedLine, ui.cleanEmpty, ui.listsCard);
  }

  function buildTools() {
    ui.toolInput = el("input", {
      type: "text", class: "grow", placeholder: "يوزر، أو رابط حساب/منشور/ريل/ستوري", "aria-label": "يوزر أو رابط", autocomplete: "off",
      autocapitalize: "off", spellcheck: "false", "data-tool": "input",
      onkeydown: (event) => {
        if (event.key === "Enter") runTool();
      },
    });
    ui.toolGo = el("button", { class: "primary", "data-act": "tool", onclick: () => runTool() }, "عرض");
    ui.toolOut = el("div", { class: "stack", "data-tool": "out" });
    views.tools = el("div", { class: "view", "data-view": "tools", hidden: true },
      el("section", { class: "card stack" },
        el("h2", { style: "margin:0" }, "🔎 معلومات حساب وتحميل"),
        el("div", { class: "row" }, ui.toolInput, ui.toolGo),
        el("div", { class: "row" },
          el("button", { class: "small", "data-act": "my-stories", onclick: () => runTool(myUsername(), "stories") }, "ستورياتي"),
          el("button", { class: "small", onclick: () => runTool(myUsername(), "profile") }, "حسابي")),
        el("p", { class: "small muted" }, "اكتب يوزر لعرض معلوماته وصورته وستورياته، أو الصق رابط منشور أو ريل لحفظه. الستوريات تُعرض دون أن تُسجَّل كمشاهدة.")),
      ui.toolOut);
  }

  function buildLog() {
    ui.logSeg = el("div", { class: "seg" },
      ...[["changes", "تغيّر المتابعين"], ["actions", "ما نفّذته الأداة"]].map(([name, label]) =>
        el("button", {
          "data-log": name,
          onclick: () => {
            logTab = name;
            renderLog();
          },
        }, label)));
    ui.logOut = el("div", { class: "stack" });
    views.log = el("div", { class: "view", "data-view": "log", hidden: true }, ui.logSeg, ui.logOut);
  }

  function buildSettings() {
    ui.speedSummary = el("p", { class: "row", style: "margin-top:10px" });
    ui.speedRisk = el("p", { class: "small muted", style: "margin-top:6px" });
    ui.presets = Object.entries({ calm: "🐢 هادئ", medium: "🚶 متوسط", fast: "⚡ سريع" }).map(([name, label]) =>
      el("button", {
        "data-preset": name,
        onclick: () => {
          store.settings = cleanSettings(PRESETS[name]);
          save();
          fillSettings();
        },
      }, label));
    ui.background = el("input", {
      type: "checkbox", "data-set": "background",
      onchange: () => {
        store.background = ui.background.checked;
        save();
        if (!store.background) keepAlive.stop();
        else if (jobRunning()) keepAlive.start();
      },
    });
    ui.background.checked = store.background;
    ui.protected = el("div", { class: "stack" });
    views.settings = el("div", { class: "view", "data-view": "settings", hidden: true },
      el("section", { class: "card" },
        el("h2", null, "⏱️ سرعة التنفيذ"),
        el("div", { class: "row", style: "margin-bottom:10px" }, ...ui.presets),
        el("div", { class: "speed" },
          el("label", null, "الفترة بين كل حساب وحساب", numberInput("delay"), "ثانية"),
          el("label", null, "استراحة بعد كل", numberInput("burst"), "حساب، لمدة", numberInput("pause"), "ثانية", el("span", { class: "muted small" }, "(0 = بلا استراحة)")),
          el("label", null, "الحد الأقصى في الساعة", numberInput("hourly"), "وفي 24 ساعة", numberInput("daily"), el("span", { class: "muted small" }, "(0 = بلا حد)"))),
        ui.speedSummary, ui.speedRisk),
      el("section", { class: "card stack" },
        el("h2", { style: "margin:0" }, "🌙 العمل في الخلفية"),
        el("label", { class: "row" }, ui.background, el("span", { class: "grow" }, "الاستمرار عند قفل الشاشة أو الخروج من سفاري (تجريبي)")),
        el("p", { class: "small muted" }, "يشغّل صوتاً صامتاً أثناء التنفيذ حتى لا يعلّق الآيفون الصفحة. قد يوقف موسيقى تطبيق آخر، وقد لا ينجح على كل جهاز.")),
      el("section", { class: "card stack", "data-card": "protected" }, el("h2", { style: "margin:0" }, "⭐ الحسابات المحمية"), ui.protected),
      el("section", { class: "card stack" },
        el("h2", { style: "margin:0" }, "ℹ️ عن الأداة"),
        el("p", { class: "small muted" }, "تعمل داخل متصفحك فقط وبتسجيل دخولك، ولا ترسل شيئاً لغير Instagram. الأتمتة مخالفة لشروط Instagram: كلما زادت السرعة والعدد زاد احتمال تقييد الحساب."),
        el("div", { class: "row" },
          el("span", { class: "chip", "data-version": VERSION }, "الإصدار " + VERSION),
          el("button", {
            class: "ghost small", "data-act": "forget-code",
            onclick: () => {
              try {
                localStorage.removeItem("igCleaner.code");
              } catch (error) {
                // لا تخزين — لا شيء يُمسح
              }
              toast("تم. عند ضغط الإشارة في المرة القادمة ستطلب لصق الكود الجديد.");
            },
          }, "🔄 تحديث كود الأداة (للإشارة المرجعية)"))));
  }

  function build() {
    ui.account = el("span", { class: "chip", "data-me": "id" });
    ui.cooldown = el("div", { class: "note bad", style: "margin-bottom:12px", hidden: true });
    buildScan();
    buildHome();
    buildClean();
    buildTools();
    buildLog();
    buildSettings();

    ui.selectedCount = el("span", { class: "grow" });
    ui.go = el("button", { class: "primary", "data-act": "go", onclick: openConfirm });
    ui.actionbar = el("div", { class: "actionbar", hidden: true }, el("div", { class: "wrap" }, ui.selectedCount, ui.go));

    ui.confirmTitle = el("h3");
    ui.confirmText = el("p");
    ui.confirmSpeed = el("p", { class: "small muted" });
    ui.confirm = el("div", { class: "modal", hidden: true },
      el("div", { class: "card" },
        ui.confirmTitle, ui.confirmText, ui.confirmSpeed,
        el("p", { class: "note small" }, "الأتمتة مخالفة لشروط Instagram. كلما زادت السرعة والعدد زاد احتمال تقييد الحساب أو حظره."),
        el("div", { class: "row" },
          el("span", { class: "grow" }),
          el("button", { onclick: () => { ui.confirm.hidden = true; } }, "رجوع"),
          el("button", {
            class: "primary", "data-act": "confirm",
            onclick: () => {
              ui.confirm.hidden = true;
              const ids = [...selected[tab]];
              selected[tab].clear();
              startJob(TABS[tab].mode, ids);
              ui.app.scrollTo(0, 0);
            },
          }, "ابدأ"))));

    ui.navButtons = NAV.map(([name, label, glyph]) => el("button", { "data-nav": name, onclick: () => setView(name) }, icon(glyph), label));
    ui.toast = el("div", { class: "toast", hidden: true, role: "status" });
    ui.app = el("div", { class: "app", lang: "ar", dir: "rtl" },
      el("header", { class: "wrap top" },
        el("h1", null, "🧹 تصفية المتابعين"), ui.account,
        el("button", { class: "ghost", "aria-label": "إخفاء الأداة", onclick: hide }, "✕")),
      el("main", { class: "wrap" }, ui.cooldown, views.home, views.clean, views.tools, views.log, views.settings),
      ui.actionbar,
      el("nav", { class: "nav" }, el("div", { class: "wrap" }, ...ui.navButtons)),
      ui.confirm, ui.toast);
    ui.fab = el("button", { class: "fab", hidden: true, "aria-label": "إظهار أداة التصفية", onclick: show }, "🧹");
    root.append(ui.app, ui.fab);
  }

  const NAV = [["home", "الرئيسية", "home"], ["clean", "التصفية", "users"], ["tools", "أدوات", "search"], ["log", "السجل", "clock"], ["settings", "الإعدادات", "sliders"]];
  const FILTERS = {
    all: { label: "الكل", test: () => true },
    suspect: { label: "المشتبه بهم", test: (user) => user.suspect },
    nopic: { label: "بدون صورة", test: (user) => user.nopic },
    private: { label: "حسابات خاصة", test: (user) => user.private },
    verified: { label: "موثّقون", test: (user) => user.verified },
    plain: { label: "غير الموثّقين", test: (user) => !user.verified },
  };

  let toastTimer = null;
  function toast(text) {
    ui.toast.textContent = text;
    ui.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      ui.toast.hidden = true;
    }, 3500);
  }

  function show() {
    ui.app.hidden = false;
    ui.fab.hidden = true;
    render();
  }

  function hide() {
    ui.app.hidden = true;
    ui.fab.hidden = false;
  }

  function setView(name) {
    view = name;
    for (const [key, node] of Object.entries(views)) node.hidden = key !== name;
    for (const button of ui.navButtons) button.className = button.getAttribute("data-nav") === name ? "on" : "";
    if (name === "home") ui.scanSlotHome.append(ui.scanCard);
    if (name === "clean") ui.scanSlotClean.append(ui.scanCard);
    render();
    ui.app.scrollTo(0, 0);
  }

  // ── السرعة ──

  function readSettings() {
    const out = {};
    for (const key of FIELDS) out[key] = Number(ui[key].value) || 0;
    return out;
  }

  function fillSettings() {
    for (const key of FIELDS) ui[key].value = store.settings[key];
    renderSpeed();
  }

  function speedLevel(settings) {
    const hourly = pace(settings, 0).hourly;
    if (hourly > 200) return { hourly, level: "bad", label: "سريع جداً", risk: "بهذه السرعة يغلب أن يقيّد Instagram الحساب مؤقتاً (حظر إجراء) بعد عدد قليل من العمليات." };
    if (hourly > 60) return { hourly, level: "warn", label: "سريع", risk: "أسرع من الاستخدام العادي — احتمال تقييد الحساب أعلى، خصوصاً مع أعداد كبيرة." };
    return { hourly, level: "ok", label: "هادئ", risk: "سرعة قريبة من الاستخدام العادي — أقل احتمالاً لتقييد الحساب." };
  }

  function renderSpeed() {
    const settings = readSettings();
    const speed = speedLevel(settings);
    const chips = [el("span", { class: "chip " + speed.level, "data-speed": "rate" }, "≈ " + num(Math.round(speed.hourly)) + " حساب في الساعة · " + speed.label)];
    if (settings.daily === 0) chips.push(el("span", { class: "chip warn" }, "بلا حد يومي"));
    else if (settings.daily > 300) chips.push(el("span", { class: "chip warn" }, "حد يومي مرتفع"));
    ui.speedSummary.replaceChildren(...chips);
    ui.speedRisk.textContent = speed.risk + " التقدير تقريبي — Instagram لا يعلن حدوده. عند أي تحذير منه تتوقف العملية فوراً.";
  }

  // ── القوائم ──

  function sourceOf(name) {
    if (!lists) return [];
    const followers = lists.followers;
    const following = lists.following;
    if (name === "followers") return [...followers.values()];
    if (name === "following") return [...following.values()];
    if (name === "fans") return [...followers.values()].filter((user) => !following.has(user.id));
    if (name === "mutual") return [...following.values()].filter((user) => followers.has(user.id));
    return [...following.values()].filter((user) => !followers.has(user.id));
  }

  function filtered() {
    const query = ui.search.value.trim().toLowerCase();
    const test = FILTERS[listFilter].test;
    return sourceOf(tab).filter((user) => test(user) && (!query || user.username.toLowerCase().includes(query) || user.name.toLowerCase().includes(query)));
  }

  /** لماذا لا يصح الاعتماد على هذا التبويب الآن؟ block = لا يُعرض ولا يُنفَّذ منه شيء. */
  function tabProblem(name) {
    const partialFollowers = !scan.followersComplete;
    const partialFollowing = !scan.followingComplete;
    if (name === "nofollowback" && partialFollowers) {
      return { block: true, text: "قائمة متابعيك لم تُقرأ كاملة، فلا يمكن معرفة من لا يتابعك بدقة. هذه القائمة معطّلة حتى لا تُلغى متابعة حسابات تتابعك فعلاً — أعد الفحص حتى يكتمل." };
    }
    if (name === "fans" && partialFollowing) {
      return { block: true, text: "قائمة من تتابعهم لم تُقرأ كاملة، فلا يمكن معرفة من لا تتابعه بدقة. هذه القائمة معطّلة حتى لا يُحذف متابع تتابعه فعلاً — أعد الفحص حتى يكتمل." };
    }
    if (name === "nofollowback" && lists && lists.followers.size === 0 && lists.following.size > 0) {
      return { block: false, text: "قائمة متابعيك رجعت فارغة — غالباً خلل من Instagram وليست الحقيقة. تأكد من صفحتك قبل أن تحدد أي حساب." };
    }
    if ((name === "followers" || name === "fans" || name === "mutual") && partialFollowers) return { block: false, text: "قائمة متابعيك لم تُقرأ كاملة — يظهر هنا من قُرئ منهم فقط." };
    if ((name === "following" || name === "nofollowback" || name === "mutual") && partialFollowing) return { block: false, text: "قائمة من تتابعهم لم تُقرأ كاملة — يظهر هنا من قُرئ منهم فقط." };
    return null;
  }

  function renderItem(user) {
    const picked = selected[tab];
    const isProtected = store.whitelist.has(user.id);
    const checkbox = el("input", {
      type: "checkbox", "aria-label": "تحديد " + user.username, disabled: isProtected,
      onchange: (event) => {
        if (event.target.checked) picked.add(user.id);
        else picked.delete(user.id);
        renderActionBar();
      },
    });
    checkbox.checked = picked.has(user.id) && !isProtected;
    const tags = el("div", { class: "tags" },
      user.verified && el("span", { class: "tag ver" }, "موثّق"),
      tab === "following" && lists.followers.has(user.id) && el("span", { class: "tag ok" }, "يتابعك"),
      tab === "followers" && lists.following.has(user.id) && el("span", { class: "tag ok" }, "تتابعه"),
      user.suspect && MODE_LIST[TABS[tab].mode] === "followers" && el("span", { class: "tag sus", title: user.signals.map((signal) => SIGNALS[signal]).join("، ") }, "مشتبه"),
      user.private && el("span", { class: "tag" }, "خاص"));
    const star = el("button", {
      class: "star" + (isProtected ? " on" : ""), "aria-label": (isProtected ? "إزالة حماية " : "حماية ") + user.username,
      onclick: () => {
        toggleProtect(user, !isProtected);
        renderLists();
      },
    }, "⭐");
    return el("div", { class: "item" + (isProtected ? " protected" : ""), "data-id": user.id },
      checkbox, avatar(user.pic, user.username),
      el("div", { class: "who" }, userLink(user.username), el("div", null, user.name || "—")),
      tags, star);
  }

  function toggleProtect(user, on) {
    if (on) {
      store.whitelist.add(user.id);
      store.protectedNames[user.id] = user.username;
      for (const set of Object.values(selected)) set.delete(user.id);
    } else {
      store.whitelist.delete(user.id);
      delete store.protectedNames[user.id];
    }
    save();
  }

  function renderLists() {
    if (!lists) return;
    ui.tabs.replaceChildren(...Object.entries(TABS).map(([name, meta]) => {
      const problem = tabProblem(name);
      return el("button", {
        class: name === tab ? "on" : "", "data-tab": name,
        onclick: () => {
          tab = name;
          shown = PAGE;
          ui.search.value = "";
          renderLists();
        },
      }, meta.label + " (" + (problem && problem.block ? "—" : num(sourceOf(name).length)) + ")");
    }));
    const problem = tabProblem(tab);
    ui.tabWarn.hidden = !problem;
    if (problem) {
      ui.tabWarn.textContent = problem.text;
      ui.tabWarn.className = "note" + (problem.block ? " bad" : "");
    }
    const items = problem && problem.block ? [] : filtered();
    const rows = items.slice(0, shown).map(renderItem);
    if (!items.length) rows.push(el("div", { class: "empty" }, problem && problem.block ? "القائمة معطّلة" : "لا توجد حسابات هنا"));
    ui.list.replaceChildren(...rows);
    ui.more.hidden = items.length <= shown;
    ui.more.textContent = "عرض المزيد (" + num(items.length - shown) + ")";
    const selectable = items.filter((user) => !store.whitelist.has(user.id)).length;
    ui.selectAll.textContent = "تحديد الكل (" + num(selectable) + ")";
    ui.selectAll.disabled = !selectable;
    ui.copy.disabled = !items.length;
    renderActionBar();
  }

  async function copyList() {
    const names = filtered().map((user) => user.username);
    try {
      await navigator.clipboard.writeText(names.join("\n"));
      toast("نُسخت " + count(names.length, "يوزر واحد", "يوزران", "يوزرات") + ".");
    } catch (error) {
      toast("تعذّر النسخ في هذا المتصفح.");
    }
  }

  function renderActionBar() {
    const picked = selected[tab].size;
    const problem = lists ? tabProblem(tab) : null;
    ui.actionbar.hidden = view !== "clean" || !lists || jobRunning() || scan.status !== "done" || !picked;
    ui.selectedCount.textContent = "المحدَّد: " + accounts(picked);
    ui.go.textContent = TABS[tab].verb + " " + accounts(picked);
    ui.go.disabled = Boolean(problem && problem.block) || cooldownLeft() > 0;
  }

  function openConfirm() {
    const picked = selected[tab].size;
    const meta = TABS[tab];
    ui.confirmTitle.textContent = meta.verb + " " + accounts(picked) + "؟";
    ui.confirmText.textContent = meta.mode === "remove"
      ? "سيُحذف المحدَّدون من قائمة متابعيك تلقائياً. لا يصلهم إشعار، ولا يُتراجع عن الحذف إلا إذا تابعوك من جديد."
      : "ستُلغى متابعتك للحسابات المحدَّدة تلقائياً.";
    ui.confirmSpeed.textContent = "الفترة بين كل حساب: " + duration(store.settings.delay) + " · المدة التقريبية: " +
      duration(pace(store.settings, picked).seconds) + " · يمكنك الإيقاف في أي لحظة.";
    ui.confirm.hidden = false;
  }

  // ── التنفيذ والفحص ──

  const JOB_TITLES = {
    running: (job) => "⚙️ جاري " + (job.mode === "unfollow" ? "إلغاء المتابعة" : "حذف المتابعين") + "...",
    done: () => "✅ اكتملت العملية",
    stopped: () => "⏹ العملية متوقفة",
    blocked: () => "⛔ توقفت العملية — Instagram طلب التهدئة",
    session: () => "🔐 توقفت العملية — مشكلة في تسجيل الدخول",
    failed: () => "⚠️ توقفت العملية — أخطاء متتالية",
  };
  const WAIT_TEXT = { delay: "الحساب التالي بعد", burst: "استراحة — الاستئناف بعد", quota: "بلغت الحد المسموح — الاستئناف بعد" };

  function renderJob() {
    const job = store.job;
    ui.jobCard.hidden = !job;
    if (!job) return;
    const running = job.status === "running";
    ui.jobTitle.textContent = JOB_TITLES[job.status](job);
    ui.jobDone.textContent = num(job.done);
    ui.jobTotal.textContent = num(job.total);
    ui.jobFailedWrap.hidden = !job.failed.length;
    ui.jobFailed.textContent = num(job.failed.length);
    ui.jobLeftWrap.hidden = running || !job.queue.length;
    ui.jobLeft.textContent = num(job.queue.length);
    ui.jobBar.style.width = (job.total ? Math.round(((job.total - job.queue.length) / job.total) * 100) : 0) + "%";
    ui.jobWait.textContent = running && job.waitUntil ? WAIT_TEXT[job.waitReason] + " " + duration(job.waitUntil - now())
      : job.last ? "آخر حساب: @" + job.last : "";
    ui.jobError.hidden = !job.error || job.status === "done";
    ui.jobError.textContent = job.error || "";
    ui.jobError.className = "note" + (job.status === "stopped" ? " info" : " bad");
    ui.jobEvents.replaceChildren(...job.events.slice(-24).reverse().map((event) =>
      el("span", { class: event.ok ? "" : "fail" }, (event.ok ? "✓ " : "✗ ") + "@" + event.u)));
    ui.jobStop.hidden = !running;
    ui.jobResume.hidden = running || !job.queue.length || cooldownLeft() > 0 || scan.status === "running";
    ui.jobResume.textContent = "▶️ إكمال الباقي (" + num(job.queue.length) + ")";
    ui.jobDismiss.hidden = running;
  }

  function renderScan() {
    const running = scan.status === "running";
    ui.scanStart.hidden = running;
    ui.scanStart.disabled = jobRunning() || cooldownLeft() > 0;
    ui.scanStart.textContent = scan.status === "done" ? "إعادة الفحص" : "فحص الحساب";
    ui.scanCancel.hidden = !running;
    const counts = "تتابع " + num(scan.following) + " · يتابعك " + num(scan.followers);
    const partial = !scan.followingComplete || !scan.followersComplete;
    let text = "يقرأ قائمة متابعيك وقائمة من تتابعهم، ثم تحدد أنت من القوائم.";
    if (running && scan.waitUntil) text = "⏸️ Instagram طلب التمهّل — يكمل الفحص بعد " + duration(scan.waitUntil - now()) + ". " + counts;
    else if (running) text = "⏳ جاري القراءة... " + counts + " — يمكنك إيقافها والبدء بما قُرئ.";
    else if (scan.status === "done" && partial) text = "📊 قراءة جزئية: " + counts + " — القوائم تعرض ما قُرئ فقط.";
    else if (scan.status === "done") text = "📊 " + counts + " — قارن الرقمين بصفحتك: إن اختلفا كثيراً فالقراءة ناقصة.";
    ui.scanText.textContent = text;
    ui.scanWarn.hidden = running || !scan.error;
    ui.scanWarn.textContent = scan.error ? (scan.status === "done" ? "توقف الفحص قبل أن يكتمل: " : "توقف الفحص: ") + scan.error : "";
  }

  // ── الرئيسية ──

  function renderHome() {
    const me = store.profile && store.profile.id === viewerId() ? store.profile.data : null;
    const picture = avatar(me && me.pic, me ? me.username : "", "big");
    ui.heroPic.replaceWith(picture);
    ui.heroPic = picture;
    ui.heroName.textContent = me ? (me.name || "@" + me.username) + (me.verified ? " ✓" : "") : "حسابك";
    ui.heroUser.textContent = me ? "@" + me.username : viewerId() ? "رقم الحساب " + viewerId() : LOGIN_HINT;
    // أثناء التهدئة لا يُرسل أي طلب، فلا صورة ولا أرقام بعد — نقول ذلك بدل بطاقة فارغة بلا تفسير
    const waiting = !me && cooldownLeft() > 0;
    const hint = !me && !waiting && Boolean(viewerId());
    ui.heroBio.hidden = !(waiting || hint || (me && me.bio));
    ui.heroBio.textContent = waiting ? "تظهر صورتك واسمك وأرقامك هنا بعد انتهاء فترة التهدئة."
      : hint ? "اضغط زر ⟳ لعرض صورتك واسمك وأرقامك."
      : me ? me.bio : "";
    const scanned = scan.status === "done" && scan.followersComplete && scan.followingComplete;
    const figures = [
      [me ? me.posts : undefined, "منشور"],
      [me && typeof me.followers === "number" ? me.followers : scanned ? scan.followers : undefined, "متابِع"],
      [me && typeof me.following === "number" ? me.following : scanned ? scan.following : undefined, "يتابع"],
    ];
    ui.heroCounts.replaceChildren(...figures.map(([value, label]) => el("div", null, el("b", null, stat(value)), el("span", null, label))));

    ui.tiles.hidden = !lists;
    if (lists) {
      const tile = (name, label, extra) => {
        const problem = tabProblem(name);
        return el("button", {
          class: "tile" + (extra || ""), "data-tile": name,
          onclick: () => {
            tab = name;
            shown = PAGE;
            setView("clean");
          },
        }, el("b", null, problem && problem.block ? "—" : num(sourceOf(name).length)), el("span", null, label));
      };
      const suspects = [...lists.followers.values()].filter((user) => user.suspect).length;
      ui.tiles.replaceChildren(
        tile("nofollowback", "لا يتابعونك", " warn"),
        tile("fans", "يتابعونك ولا تتابعهم"),
        tile("mutual", "متابعة متبادلة"),
        el("button", {
          class: "tile", "data-tile": "suspects",
          onclick: () => {
            tab = "followers";
            listFilter = "suspect";
            ui.filter.value = "suspect";
            shown = PAGE;
            setView("clean");
          },
        }, el("b", null, num(suspects)), el("span", null, "متابعون مشتبه بهم")));
    }

    const latest = store.changes[0];
    ui.changes.hidden = !latest;
    if (latest) {
      ui.changes.replaceChildren(
        el("div", { class: "row" }, el("h3", { class: "grow" }, "📈 منذ الفحص السابق"), el("span", { class: "small muted" }, ago(latest.t))),
        el("div", { class: "row" },
          el("span", { class: "chip ok" }, "+" + num(latest.gainedCount) + " متابع جديد"),
          el("span", { class: "chip bad" }, "−" + num(latest.lostCount) + " ألغوا المتابعة")),
        latest.lost.length ? el("div", { class: "names" }, ...latest.lost.slice(0, 8).map((user) => userLink(user.u))) : null,
        el("button", {
          class: "ghost small", style: "justify-self:start",
          onclick: () => {
            logTab = "changes";
            setView("log");
          },
        }, "عرض الكل في السجل"));
    }
    const used = quotaUsed();
    ui.quota.textContent = "عمليات الأداة: " + num(used.hour) + " في آخر ساعة · " + num(used.day) + " في آخر 24 ساعة";
  }

  // ── السجل ──

  function renderLog() {
    for (const button of ui.logSeg.children) button.className = button.getAttribute("data-log") === logTab ? "on" : "";
    const cards = [];
    if (logTab === "changes") {
      if (!store.changes.length) {
        cards.push(el("section", { class: "card empty" }, store.snapshot ? "لا تغيّر في متابعيك منذ بدأت الأداة تحفظ قائمتهم." : "بعد أول فحص كامل تحفظ الأداة قائمة متابعيك، ومع كل فحص تالٍ تعرض هنا من تابعك ومن ألغى متابعتك."));
      }
      for (const entry of store.changes) {
        cards.push(el("section", { class: "card stack", "data-change": "1" },
          el("div", { class: "row" },
            el("span", { class: "chip ok" }, "+" + num(entry.gainedCount)), el("span", { class: "chip bad" }, "−" + num(entry.lostCount)),
            el("span", { class: "grow" }), el("span", { class: "small muted" }, ago(entry.t))),
          entry.lost.length ? el("div", { class: "stack" }, el("p", { class: "small muted" }, "ألغوا متابعتك:"), el("div", { class: "names" }, ...entry.lost.map((user) => userLink(user.u)))) : null,
          entry.gained.length ? el("div", { class: "stack" }, el("p", { class: "small muted" }, "تابعوك:"), el("div", { class: "names" }, ...entry.gained.map((user) => userLink(user.u)))) : null));
      }
    } else {
      if (!store.history.length) cards.push(el("section", { class: "card empty" }, "لم تنفّذ الأداة شيئاً بعد."));
      else {
        cards.push(el("section", { class: "card" },
          el("div", { class: "row", style: "margin-bottom:6px" },
            el("h3", { class: "grow" }, "آخر " + accounts(store.history.length)),
            el("button", {
              class: "ghost small",
              onclick: () => {
                store.history = [];
                save();
                renderLog();
              },
            }, "مسح السجل")),
          ...store.history.slice(0, 300).map((entry) =>
            el("div", { class: "logrow" },
              el("span", { class: "tag " + (entry.m === "u" ? "" : "sus") }, entry.m === "u" ? "أُلغيت متابعته" : "حُذف من متابعيك"),
              el("span", { class: "grow" }, userLink(entry.u)),
              el("span", { class: "small muted" }, ago(entry.t))))));
      }
    }
    ui.logOut.replaceChildren(...cards);
  }

  // ── الإعدادات ──

  function renderSettings() {
    const ids = [...store.whitelist];
    if (!ids.length) {
      ui.protected.replaceChildren(el("p", { class: "small muted" }, "لا حسابات محمية. اضغط ⭐ بجانب أي حساب في القوائم ليُستثنى من التحديد والتنفيذ."));
      return;
    }
    ui.protected.replaceChildren(
      el("p", { class: "small muted" }, accounts(ids.length) + " لا يُحدَّد ولا يُنفَّذ عليه شيء."),
      el("div", { class: "names" }, ...ids.map((id) => {
        const username = store.protectedNames[id];
        return el("span", { class: "row", style: "gap:2px" },
          username ? userLink(username) : el("span", { class: "small muted" }, "رقم " + id),
          el("button", {
            class: "ghost small", "aria-label": "إزالة الحماية",
            onclick: () => {
              toggleProtect({ id, username }, false);
              renderSettings();
            },
          }, "✕"));
      })));
  }

  // ── الأدوات: معلومات حساب، ستوريات، منشور ──

  const myUsername = () => (store.profile && store.profile.id === viewerId() && store.profile.data.username) || "";

  /** تحويل ما كتبه المستخدم إلى هدف: منشور بالرابط، ستوريات حساب، أو حساب. */
  function parseTarget(raw) {
    const text = raw.trim();
    const media = /instagram\.com\/(?:[^/?#]+\/)?(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/i.exec(text);
    if (media) return { kind: "media", shortcode: media[1] };
    const stories = /instagram\.com\/stories\/([A-Za-z0-9._]+)/i.exec(text);
    if (stories) return { kind: "stories", username: stories[1] };
    const account = /instagram\.com\/([A-Za-z0-9._]{1,30})\/?(?:[?#].*)?$/i.exec(text) || /^@?([A-Za-z0-9._]{1,30})$/.exec(text);
    return account ? { kind: "profile", username: account[1] } : null;
  }

  function toolMessage(text, bad) {
    ui.toolOut.replaceChildren(el("div", { class: "note" + (bad ? " bad" : " info"), "data-tool": "message" }, text));
  }

  async function runTool(value, forceKind) {
    if (value !== undefined) ui.toolInput.value = value;
    const raw = ui.toolInput.value;
    if (!raw.trim()) {
      toolMessage(forceKind ? "لم أتعرّف على يوزر حسابك بعد — اكتبه في الخانة." : "اكتب يوزر أو الصق رابطاً أولاً.", true);
      return;
    }
    const target = parseTarget(raw);
    if (!target) {
      toolMessage("لم أفهم المدخل — اكتب يوزر مثل ahmed.ali أو الصق رابطاً من Instagram.", true);
      return;
    }
    if (forceKind && target.kind === "profile") target.kind = forceKind;
    if (cooldownLeft() > 0) {
      toolMessage("فترة تهدئة بعد تحذير من Instagram — الباقي " + duration(cooldownLeft()) + ".", true);
      return;
    }
    ui.toolGo.disabled = true;
    toolMessage("⏳ جاري الجلب...");
    try {
      if (target.kind === "media") {
        renderMediaCards("📥 وسائط المنشور", await fetchMedia(target.shortcode), []);
      } else {
        const profile = await fetchProfile(target.username);
        const card = profileCard(profile);
        ui.toolOut.replaceChildren(card);
        if (target.kind === "stories") await showStories(profile, card);
      }
    } catch (error) {
      if (error instanceof RateLimitError) {
        registerBlock(error, true);
        save();
      }
      toolMessage(error instanceof CleanerError ? error.message : "خطأ غير متوقع: " + describe(error), true);
    }
    ui.toolGo.disabled = false;
    renderTop();
  }

  function copyBtn(text) {
    return el("button", {
      class: "ghost small", "aria-label": "نسخ",
      onclick: async () => {
        try {
          await navigator.clipboard.writeText(text);
          toast("نُسخ.");
        } catch (error) {
          toast("تعذّر النسخ في هذا المتصفح.");
        }
      },
    }, "نسخ");
  }

  /** معلومات أوسع من بيانات الحساب العلنية نفسها: رقمه، نوعه، وما نشره من تواصل، + روابط أرشيف وبحث. */
  function osintBlock(profile) {
    const type = profile.isBusiness ? "حساب أعمال" : profile.isPro ? "حساب إبداعي" : "حساب شخصي";
    const line = (label, value, copyable) => el("div", { class: "logrow" },
      el("span", { class: "muted", style: "min-width:84px;flex:none" }, label),
      el("span", { class: "grow", style: "word-break:break-word;direction:ltr;unicode-bidi:plaintext" }, value || "—"),
      copyable && value ? copyBtn(value) : null);
    const archive = "https://web.archive.org/web/*/https://www.instagram.com/" + encodeURIComponent(profile.username) + "/";
    const search = "https://www.google.com/search?q=" + encodeURIComponent("instagram " + profile.username);
    return el("div", { class: "stack", style: "width:100%;border-top:1px solid var(--line);padding-top:10px;text-align:start", "data-osint": "1" },
      el("h3", null, "🔎 معلومات أوسع"),
      line("رقم الحساب", profile.id, true),
      line("النوع", type + (profile.category ? " · " + profile.category : "")),
      line("بريد عام", profile.businessEmail || "لم ينشره الحساب", Boolean(profile.businessEmail)),
      line("رقم عام", profile.businessPhone || "لم ينشره الحساب", Boolean(profile.businessPhone)),
      profile.address ? line("العنوان", profile.address) : null,
      el("div", { class: "row" },
        el("a", { class: "btn", href: archive, target: "_blank", rel: "noopener noreferrer" }, "🕰️ الأرشيف"),
        el("a", { class: "btn", href: search, target: "_blank", rel: "noopener noreferrer" }, "🔎 بحث Google")),
      el("p", { class: "small muted" }, "البريد والرقم يظهران فقط إذا نشرهما الحساب نفسه (أعمال/مبدع). تاريخ الإنشاء تجده في «نبذة عن هذا الحساب» داخل تطبيق Instagram. لا تُكشف بيانات خاصة لم ينشرها صاحب الحساب."));
  }

  function profileCard(profile) {
    const facts = [
      profile.verified && el("span", { class: "tag ver" }, "موثّق"),
      profile.private && el("span", { class: "tag" }, "حساب خاص"),
      profile.followsMe && el("span", { class: "tag ok" }, "يتابعك"),
      profile.iFollow && el("span", { class: "tag ok" }, "تتابعه"),
      profile.category && el("span", { class: "tag" }, profile.category),
    ];
    const storiesButton = el("button", { class: "primary", "data-act": "stories", onclick: () => showStories(profile, card).catch((error) => toast(error.message)) }, "📖 ستورياته");
    const card = el("section", { class: "card who-card", "data-tool": "profile" },
      avatar(profile.picHd || profile.pic, profile.username, "xl"),
      el("div", null, el("h3", null, profile.name || "@" + profile.username), el("div", { class: "muted", style: "direction:ltr" }, "@" + profile.username)),
      el("div", { class: "tags", style: "justify-content:center" }, ...facts),
      profile.bio ? el("p", { class: "bio" }, profile.bio) : null,
      el("div", { class: "hero-counts", style: "width:100%" },
        ...[[profile.posts, "منشور"], [profile.followers, "متابِع"], [profile.following, "يتابع"]].map(([value, label]) => el("div", null, el("b", null, stat(value)), el("span", null, label)))),
      profile.link ? el("a", { class: "small", href: profile.link, target: "_blank", rel: "noopener noreferrer", style: "color:var(--accent);word-break:break-all" }, profile.link) : null,
      osintBlock(profile),
      el("div", { class: "row", style: "justify-content:center" },
        storiesButton,
        el("a", { class: "btn", href: profile.picHd || profile.pic, target: "_blank", rel: "noopener noreferrer" }, "🖼️ الصورة كاملة"),
        el("a", { class: "btn", href: profileUrl(profile.username), target: "_blank", rel: "noopener noreferrer" }, "فتح الحساب")));
    return card;
  }

  async function showStories(profile, card) {
    const old = ui.toolOut.querySelector("[data-tool=media]");
    if (old) old.remove();
    if (cooldownLeft() > 0) throw new ApiError("فترة تهدئة — الباقي " + duration(cooldownLeft()) + ".");
    const note = el("div", { class: "note info", "data-tool": "message" }, "⏳ جاري جلب الستوريات...");
    ui.toolOut.append(note);
    try {
      const items = await fetchStories(profile);
      note.remove();
      if (!items.length) ui.toolOut.append(el("div", { class: "note info", "data-tool": "message" }, "لا توجد ستوريات حالية لـ @" + profile.username + " (الستوري يختفي بعد 24 ساعة)."));
      else renderMediaCards("📖 ستوريات @" + profile.username, items, [card]);
    } catch (error) {
      note.remove();
      if (error instanceof RateLimitError) {
        registerBlock(error, true);
        save();
      }
      ui.toolOut.append(el("div", { class: "note bad", "data-tool": "message" }, error instanceof CleanerError ? error.message : "خطأ غير متوقع: " + describe(error)));
    }
  }

  /** حفظ صورة أو مقطع: الضغطة الأولى تجهّز الملف، والثانية تفتح قائمة المشاركة («حفظ الصورة/الفيديو») — iOS يشترط ضغطة مباشرة. */
  function saveButton(item, index) {
    let file = null;
    const button = el("button", { class: "primary", "data-act": "save" }, "📥 حفظ");
    button.addEventListener("click", async () => {
      if (file) {
        try {
          await navigator.share({ files: [file] });
        } catch (error) {
          if (error.name !== "AbortError") toast("تعذّر فتح قائمة المشاركة — استخدم «فتح» ثم اضغط مطوّلاً للحفظ.");
        }
        return;
      }
      button.disabled = true;
      button.textContent = "⏳ تجهيز...";
      try {
        const blob = await (await fetch(item.url)).blob();
        const type = blob.type || (item.video ? "video/mp4" : "image/jpeg");
        const ready = new File([blob], "instagram-" + (index + 1) + (item.video ? ".mp4" : ".jpg"), { type });
        if (!navigator.canShare || !navigator.canShare({ files: [ready] })) throw new Error("no file sharing");
        file = ready;
        button.textContent = "✅ اضغط للحفظ";
      } catch (error) {
        button.textContent = "📥 حفظ";
        toast("تعذّر تجهيز الملف هنا — استخدم «فتح» ثم اضغط مطوّلاً للحفظ.");
      }
      button.disabled = false;
    });
    return button;
  }

  function renderMediaCards(title, items, keep) {
    const cards = items.map((item, index) =>
      el("div", { class: "shot", "data-media": item.video ? "video" : "image" },
        el("div", { class: "pic" },
          item.thumb ? el("img", { src: item.thumb, alt: "", loading: "lazy" }) : null,
          el("span", { class: "badge" }, item.video ? "🎬 " + (item.seconds ? Math.round(item.seconds) + " ث" : "فيديو") : "🖼️ صورة")),
        el("div", { class: "acts" }, saveButton(item, index), el("a", { class: "btn", href: item.url, target: "_blank", rel: "noopener noreferrer" }, "فتح"))));
    const section = el("section", { class: "card stack", "data-tool": "media" },
      el("div", { class: "row" }, el("h3", { class: "grow" }, title), el("span", { class: "chip" }, count(items.length, "عنصر واحد", "عنصران", "عناصر"))),
      items.length ? el("div", { class: "media" }, ...cards) : el("p", { class: "muted" }, "لا توجد وسائط."));
    ui.toolOut.replaceChildren(...keep, section);
  }

  // ── العرض العام ──

  function clearCooldown() {
    store.blockedUntil = 0;
    store.blockedReason = "";
    save();
    render();
    toast("أُلغي مؤقّت الأداة. إن كان Instagram ما زال يحدّ الطلبات فسيرجع التحذير فوراً — لا تكرر المحاولة بسرعة فذلك يطيل التقييد.");
  }

  function renderTop() {
    const viewer = viewerId();
    ui.account.hidden = Boolean(viewer);
    ui.account.textContent = "غير مسجّل الدخول";
    ui.account.className = "chip bad";
    const cooling = cooldownLeft();
    ui.cooldown.hidden = !cooling;
    ui.cooldown.replaceChildren(...(cooling ? [
      el("span", { class: "grow" }, "⛔ فترة تهدئة (مؤقّت الأداة) — الباقي: " + duration(cooling) + ". " + store.blockedReason),
      el("button", { class: "ghost small", style: "color:inherit;flex:none", onclick: clearCooldown }, "تخطّي الآن"),
    ] : []));
  }

  function render() {
    renderTop();
    const running = jobRunning();
    for (const key of FIELDS) ui[key].disabled = running;
    for (const button of ui.presets) button.disabled = running;
    renderScan();
    renderJob();
    const speed = speedLevel(store.settings);
    ui.speedLine.replaceChildren(
      el("span", null, "⏱️ كل " + duration(store.settings.delay) + " · ≈ " + num(Math.round(speed.hourly)) + " حساب في الساعة"),
      el("span", { class: "chip " + speed.level }, speed.label + " · تعديل"));
    ui.listsCard.hidden = scan.status !== "done" || running || !lists;
    ui.cleanEmpty.hidden = Boolean(lists) || scan.status === "running" || running;
    if (!ui.listsCard.hidden) renderLists();
    else renderActionBar();
    if (view === "home") renderHome();
    if (view === "log") renderLog();
    if (view === "settings") renderSettings();
  }

  // حساب آخر سجّل الدخول في هذا المتصفح ← ما حُفظ لا يخصه
  if (store.viewer && store.viewer !== viewerId()) {
    Object.assign(store, { job: null, profile: null, snapshot: null, ignoreLost: [], changes: [], history: [] });
  }
  store.viewer = viewerId();
  save();

  build();
  fillSettings();
  (document.body || document.documentElement).append(host);
  setView("home");
  let coolingShown = cooldownLeft() > 0;
  let ticks = 0;
  setInterval(() => {
    if (ui.app.hidden) return;
    if (jobRunning()) renderJob();
    if (scan.waitUntil) renderScan();
    // انتهاء التهدئة يحدّث الشاشة من نفسه (يتفعّل زر الفحص ويختفي التنبيه) لكن دون أي طلب تلقائي:
    // لو طلبنا تلقائياً لحظة انتهائها وInstagram ما زال يحدّ الطلبات لتجدّدت التهدئة بلا نهاية.
    const cooling = cooldownLeft() > 0;
    ticks += 1;
    if (cooling !== coolingShown) {
      coolingShown = cooling;
      render();
    } else if (cooling && ticks % 20 === 0) {
      renderTop();
    }
  }, 500);
  loadMe(false);

  window.__igCleaner = { show, hide, background: () => keepAlive.active() };
})();
