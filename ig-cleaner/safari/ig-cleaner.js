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
  const VERSION = 5;
  const APP_ID = "936619743392459";
  const ASBD_ID = "359341";
  // مسارات غير موثّقة وقد يغيّرها Instagram — إن توقفت العمليات بخطأ «نقطة الاتصال تغيّرت» فحدّثها هنا
  const PATH = {
    list: (viewer, kind) => `/api/v1/friendships/${viewer}/${kind}/`,
    unfollow: (id) => `/api/v1/friendships/destroy/${id}/`,
    remove: (id) => `/api/v1/web/friendships/${id}/remove_follower/`,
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
    nofollowback: { label: "أتابعهم ولا يتابعوني", mode: "unfollow", verb: "إلغاء متابعة" },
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
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({ ...store, whitelist: [...store.whitelist] }));
    } catch (error) {
      // التخزين ممتلئ أو معطّل (التصفح الخاص) — نكمل بدون حفظ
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
  const selected = { nofollowback: new Set(), followers: new Set(), following: new Set() };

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
      --bg: #f4f5f7; --card: #ffffff; --ink: #1c2330; --muted: #667085; --line: #e3e6ec;
      --accent: #2f6fed; --accent-ink: #ffffff; --accent-soft: #e9f0ff;
      --ok: #17804d; --ok-soft: #e4f5ec; --warn: #a15c00; --warn-soft: #fff3dc;
      --bad: #c0362c; --bad-soft: #fde8e6;
      position: fixed; inset: 0; z-index: 2147483646; overflow-y: auto; -webkit-overflow-scrolling: touch;
      background: var(--bg); color: var(--ink); direction: rtl; text-align: start;
      font: 15px/1.7 -apple-system, "Segoe UI", Tahoma, "Geeza Pro", "Noto Sans Arabic", system-ui, sans-serif;
      -webkit-text-size-adjust: 100%;
    }
    @media (prefers-color-scheme: dark) {
      .app {
        --bg: #11141a; --card: #1a1f28; --ink: #e8ebf1; --muted: #98a2b3; --line: #2a313d;
        --accent: #6b9bff; --accent-ink: #0d1420; --accent-soft: #1d2a45;
        --ok: #55c58c; --ok-soft: #16301f; --warn: #f0b659; --warn-soft: #3a2c10;
        --bad: #ff8478; --bad-soft: #3d1a17;
      }
    }
    * { box-sizing: border-box; }
    [hidden] { display: none !important; }
    .wrap { max-width: 860px; margin: 0 auto; padding: 0 14px; }
    header { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding-top: calc(14px + env(safe-area-inset-top)); padding-bottom: 6px; }
    h1 { font-size: 19px; margin: 0; flex: 1; min-width: 160px; }
    h2 { font-size: 16px; margin: 0 0 10px; }
    main { display: grid; gap: 12px; padding-top: 8px; padding-bottom: 130px; }
    .card { background: var(--card); border: 1px solid var(--line); border-radius: 14px; padding: 14px 16px; }
    .muted { color: var(--muted); }
    .small { font-size: 13px; }
    .row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
    .grow { flex: 1; min-width: 0; }
    p { margin: 0; }
    button, input { font: inherit; color: inherit; }
    button { border: 1px solid var(--line); background: var(--card); border-radius: 10px; padding: 8px 14px; cursor: pointer; white-space: nowrap; -webkit-tap-highlight-color: transparent; }
    button:disabled { opacity: .5; }
    button.primary { background: var(--accent); border-color: var(--accent); color: var(--accent-ink); font-weight: 600; }
    button.danger { background: var(--bad); border-color: var(--bad); color: #fff; font-weight: 600; }
    button.ghost { border-color: transparent; background: transparent; color: var(--accent); padding-inline: 8px; }
    input[type=number], input[type=search] { border: 1px solid var(--line); background: var(--bg); border-radius: 10px; padding: 8px 10px; min-width: 0; font-size: 16px; }
    input[type=number] { width: 84px; text-align: center; direction: ltr; }
    .chip { display: inline-flex; align-items: center; border-radius: 999px; padding: 2px 10px; font-size: 13px; background: var(--accent-soft); color: var(--accent); }
    .chip.ok { background: var(--ok-soft); color: var(--ok); }
    .chip.warn { background: var(--warn-soft); color: var(--warn); }
    .chip.bad { background: var(--bad-soft); color: var(--bad); }
    .note { border-radius: 10px; padding: 9px 12px; background: var(--warn-soft); color: var(--warn); font-size: 14px; }
    .note.bad { background: var(--bad-soft); color: var(--bad); }
    .note.info { background: var(--accent-soft); color: var(--accent); }
    .speed { display: grid; gap: 10px; }
    .speed label { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    details { margin-top: 10px; }
    summary { color: var(--accent); cursor: pointer; font-size: 14px; }
    .tabs { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 12px; }
    .tabs button { border-radius: 999px; }
    .tabs button.on { background: var(--accent); border-color: var(--accent); color: var(--accent-ink); font-weight: 600; }
    .toolbar { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; margin-bottom: 8px; }
    .toolbar input[type=search] { flex: 1; min-width: 140px; }
    .list { border: 1px solid var(--line); border-radius: 12px; overflow: hidden; }
    .item { display: flex; align-items: center; gap: 10px; padding: 8px 12px; border-bottom: 1px solid var(--line); }
    .item:last-child { border-bottom: 0; }
    .item.protected { opacity: .6; }
    .item input { width: 22px; height: 22px; flex: none; accent-color: var(--accent); }
    .who { flex: 1; min-width: 0; }
    .who a { color: var(--ink); font-weight: 600; text-decoration: none; direction: ltr; unicode-bidi: isolate; }
    .who div { color: var(--muted); font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .tags { display: flex; gap: 4px; flex-wrap: wrap; justify-content: flex-end; }
    .tag { font-size: 12px; border-radius: 6px; padding: 0 6px; background: var(--bg); color: var(--muted); border: 1px solid var(--line); white-space: nowrap; }
    .tag.sus { background: var(--warn-soft); color: var(--warn); border-color: transparent; }
    .tag.ver { background: var(--accent-soft); color: var(--accent); border-color: transparent; }
    .star { border: 0; background: transparent; padding: 4px; font-size: 18px; line-height: 1; opacity: .35; }
    .star.on { opacity: 1; }
    .empty { padding: 26px 12px; text-align: center; color: var(--muted); }
    .bar { height: 10px; border-radius: 999px; background: var(--bg); overflow: hidden; border: 1px solid var(--line); margin: 10px 0; }
    .bar i { display: block; height: 100%; background: var(--accent); width: 0; transition: width .4s; }
    .events { display: flex; gap: 5px; flex-wrap: wrap; margin-top: 10px; max-height: 84px; overflow: hidden; }
    .events span { font-size: 12px; border-radius: 6px; padding: 0 6px; background: var(--ok-soft); color: var(--ok); direction: ltr; unicode-bidi: isolate; }
    .events span.fail { background: var(--bad-soft); color: var(--bad); }
    .stats { display: flex; gap: 18px; flex-wrap: wrap; }
    .stats b { font-size: 20px; }
    .actionbar { position: fixed; left: 0; right: 0; bottom: 0; z-index: 2; background: var(--card); border-top: 1px solid var(--line); padding-top: 10px; padding-bottom: calc(10px + env(safe-area-inset-bottom)); box-shadow: 0 -6px 18px rgba(0,0,0,.08); }
    .actionbar .wrap { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
    .modal { position: fixed; inset: 0; z-index: 3; background: rgba(0,0,0,.45); display: flex; align-items: center; justify-content: center; padding: 16px; }
    .modal .card { max-width: 460px; width: 100%; display: grid; gap: 10px; }
    .modal h3 { margin: 0; font-size: 17px; }
    .toast { position: fixed; top: calc(12px + env(safe-area-inset-top)); left: 16px; right: 16px; margin: 0 auto; width: fit-content; max-width: calc(100% - 32px); z-index: 4; background: var(--ink); color: var(--bg); border-radius: 10px; padding: 8px 14px; font-size: 14px; }
    .fab { position: fixed; z-index: 2147483646; left: 14px; bottom: calc(84px + env(safe-area-inset-bottom)); width: 52px; height: 52px; border-radius: 50%; border: 0; font-size: 24px; background: #2f6fed; color: #fff; box-shadow: 0 4px 14px rgba(0,0,0,.3); padding: 0; }
  `;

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

  const num = (value) => Number(value).toLocaleString("en");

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

  const ui = {};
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

  function build() {
    ui.account = el("span", { class: "chip" });
    ui.cooldown = el("div", { class: "note bad", hidden: true });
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
    const speedCard = el("section", { class: "card" },
      el("h2", null, "⏱️ السرعة"),
      el("div", { class: "row", style: "margin-bottom:10px" }, ...ui.presets),
      el("div", { class: "speed" }, el("label", null, "الفترة بين كل حساب وحساب", numberInput("delay"), "ثانية")),
      ui.speedSummary,
      el("label", { class: "row small", style: "margin-top:10px" }, ui.background, "الاستمرار عند قفل الشاشة أو الخروج من سفاري (تجريبي)"),
      el("details", null,
        el("summary", null, "خيارات أكثر: الاستراحات والحدود"),
        el("div", { class: "speed", style: "margin-top:10px" },
          el("label", null, "استراحة بعد كل", numberInput("burst"), "حساب، لمدة", numberInput("pause"), "ثانية", el("span", { class: "muted small" }, "(0 = بلا استراحة)")),
          el("label", null, "الحد الأقصى في الساعة", numberInput("hourly"), "وفي 24 ساعة", numberInput("daily"), el("span", { class: "muted small" }, "(0 = بلا حد)"))),
        ui.speedRisk));

    ui.scanText = el("div", { class: "grow" });
    ui.scanCancel = el("button", { hidden: true, "data-act": "scan-stop", onclick: () => scanAbort && scanAbort.abort() }, "⏹ إيقاف واستخدام ما قُرئ");
    ui.scanStart = el("button", { class: "primary", "data-act": "scan", onclick: startScan }, "فحص الحساب");
    ui.scanWarn = el("div", { class: "note bad", style: "margin-top:10px", hidden: true });
    const scanCard = el("section", { class: "card" }, el("h2", null, "🔎 الفحص"), el("div", { class: "row" }, ui.scanText, ui.scanCancel, ui.scanStart), ui.scanWarn);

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
      class: "ghost", hidden: true,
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

    ui.tabs = el("div", { class: "tabs" });
    ui.tabWarn = el("div", { class: "note", style: "margin-bottom:10px", hidden: true });
    ui.search = el("input", {
      type: "search", placeholder: "بحث باليوزر أو الاسم", "aria-label": "بحث",
      oninput: () => {
        shown = PAGE;
        renderLists();
      },
    });
    ui.suspectOnly = el("input", {
      type: "checkbox",
      onchange: () => {
        shown = PAGE;
        renderLists();
      },
    });
    ui.suspectWrap = el("label", { class: "row small", hidden: true }, ui.suspectOnly, "المشتبه بهم فقط");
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
      el("div", { class: "toolbar" }, ui.search, ui.suspectWrap, ui.selectAll, ui.selectNone),
      ui.list,
      el("div", { class: "row", style: "margin-top:10px;justify-content:center" }, ui.more),
      el("p", { class: "small muted", style: "margin-top:10px" }, "⭐ النجمة تحمي الحساب: لا يُحدَّد ولا يُنفَّذ عليه شيء حتى تزيلها."));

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

    ui.toast = el("div", { class: "toast", hidden: true, role: "status" });
    ui.app = el("div", { class: "app", lang: "ar", dir: "rtl" },
      el("header", { class: "wrap" },
        el("h1", null, "🧹 تصفية المتابعين"), ui.account,
        el("button", { class: "ghost", "aria-label": "إخفاء الأداة", onclick: hide }, "✕ إخفاء")),
      el("main", { class: "wrap" }, ui.cooldown, speedCard, scanCard, ui.jobCard, ui.listsCard,
        el("p", { class: "small muted", style: "text-align:center" },
          el("button", {
            class: "ghost small",
            onclick: () => {
              try {
                localStorage.removeItem("igCleaner.code");
              } catch (error) {
                // لا تخزين — لا شيء يُمسح
              }
              toast("تم. عند ضغط الإشارة في المرة القادمة ستطلب لصق الكود الجديد.");
            },
          }, "🔄 تحديث كود الأداة (لمن يستخدم الإشارة المرجعية)"),
          el("span", { "data-version": VERSION }, " · الإصدار " + VERSION))),
      ui.actionbar, ui.confirm, ui.toast);
    ui.fab = el("button", { class: "fab", hidden: true, "aria-label": "إظهار أداة التصفية", onclick: show }, "🧹");
    root.append(ui.app, ui.fab);
  }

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

  function readSettings() {
    const out = {};
    for (const key of FIELDS) out[key] = Number(ui[key].value) || 0;
    return out;
  }

  function fillSettings() {
    for (const key of FIELDS) ui[key].value = store.settings[key];
    renderSpeed();
  }

  function renderSpeed() {
    const settings = readSettings();
    const hourly = pace(settings, 0).hourly;
    let level = "ok";
    let label = "هادئ";
    let risk = "سرعة قريبة من الاستخدام العادي — أقل احتمالاً لتقييد الحساب.";
    if (hourly > 200) {
      level = "bad";
      label = "سريع جداً";
      risk = "بهذه السرعة يغلب أن يقيّد Instagram الحساب مؤقتاً (حظر إجراء) بعد عدد قليل من العمليات.";
    } else if (hourly > 60) {
      level = "warn";
      label = "سريع";
      risk = "أسرع من الاستخدام العادي — احتمال تقييد الحساب أعلى، خصوصاً مع أعداد كبيرة.";
    }
    const chips = [el("span", { class: "chip " + level, "data-speed": "rate" }, "≈ " + num(Math.round(hourly)) + " حساب في الساعة · " + label)];
    if (settings.daily === 0) chips.push(el("span", { class: "chip warn" }, "بلا حد يومي"));
    else if (settings.daily > 300) chips.push(el("span", { class: "chip warn" }, "حد يومي مرتفع"));
    ui.speedSummary.replaceChildren(...chips);
    ui.speedRisk.textContent = risk + " التقدير تقريبي — Instagram لا يعلن حدوده. عند أي تحذير منه تتوقف العملية فوراً.";
  }

  function sourceOf(name) {
    if (!lists) return [];
    if (name === "followers") return [...lists.followers.values()];
    if (name === "following") return [...lists.following.values()];
    return [...lists.following.values()].filter((user) => !lists.followers.has(user.id));
  }

  function filtered() {
    const query = ui.search.value.trim().toLowerCase();
    const suspectOnly = tab === "followers" && ui.suspectOnly.checked;
    return sourceOf(tab).filter((user) =>
      (!suspectOnly || user.suspect) && (!query || user.username.toLowerCase().includes(query) || user.name.toLowerCase().includes(query)));
  }

  /** لماذا لا يصح الاعتماد على هذا التبويب الآن؟ */
  function tabProblem() {
    if (tab === "nofollowback" && !scan.followersComplete) {
      return { block: true, text: "قائمة متابعيك لم تُقرأ كاملة، فلا يمكن معرفة من لا يتابعك بدقة. هذه القائمة معطّلة حتى لا تُلغى متابعة حسابات تتابعك فعلاً — أعد الفحص حتى يكتمل." };
    }
    if (tab !== "followers" && !scan.followingComplete) return { block: false, text: "قائمة من تتابعهم لم تُقرأ كاملة — يظهر هنا من قُرئ منهم فقط." };
    if (tab === "nofollowback" && lists && lists.followers.size === 0 && lists.following.size > 0) {
      return { block: false, text: "قائمة متابعيك رجعت فارغة — غالباً خلل من Instagram وليست الحقيقة. تأكد من صفحتك قبل أن تحدد أي حساب." };
    }
    if (tab === "followers" && !scan.followersComplete) return { block: false, text: "قائمة متابعيك لم تُقرأ كاملة — يظهر هنا من قُرئ منهم فقط." };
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
      tab === "following" && lists.followers.has(user.id) && el("span", { class: "tag" }, "يتابعك"),
      tab === "followers" && lists.following.has(user.id) && el("span", { class: "tag" }, "تتابعه"),
      tab === "followers" && user.suspect && el("span", { class: "tag sus", title: user.signals.map((signal) => SIGNALS[signal]).join("، ") }, "مشتبه"),
      user.private && el("span", { class: "tag" }, "خاص"));
    const star = el("button", {
      class: "star" + (isProtected ? " on" : ""), "aria-label": (isProtected ? "إزالة حماية " : "حماية ") + user.username,
      onclick: () => {
        if (isProtected) store.whitelist.delete(user.id);
        else {
          store.whitelist.add(user.id);
          for (const set of Object.values(selected)) set.delete(user.id);
        }
        save();
        renderLists();
      },
    }, "⭐");
    return el("div", { class: "item" + (isProtected ? " protected" : ""), "data-id": user.id },
      checkbox,
      el("div", { class: "who" },
        el("a", { href: "https://www.instagram.com/" + encodeURIComponent(user.username) + "/", target: "_blank", rel: "noopener noreferrer" }, "@" + user.username),
        el("div", null, user.name || "—")),
      tags, star);
  }

  function renderLists() {
    if (!lists) return;
    ui.tabs.replaceChildren(...Object.entries(TABS).map(([name, meta]) =>
      el("button", {
        class: name === tab ? "on" : "", "data-tab": name,
        onclick: () => {
          tab = name;
          shown = PAGE;
          ui.search.value = "";
          renderLists();
        },
      }, meta.label + " (" + num(sourceOf(name).length) + ")")));
    const problem = tabProblem();
    ui.tabWarn.hidden = !problem;
    if (problem) {
      ui.tabWarn.textContent = problem.text;
      ui.tabWarn.className = "note" + (problem.block ? " bad" : "");
    }
    ui.suspectWrap.hidden = tab !== "followers";
    const items = problem && problem.block ? [] : filtered();
    const rows = items.slice(0, shown).map(renderItem);
    if (!items.length) rows.push(el("div", { class: "empty" }, problem && problem.block ? "القائمة معطّلة" : "لا توجد حسابات هنا"));
    ui.list.replaceChildren(...rows);
    ui.more.hidden = items.length <= shown;
    ui.more.textContent = "عرض المزيد (" + num(items.length - shown) + ")";
    const selectable = items.filter((user) => !store.whitelist.has(user.id)).length;
    ui.selectAll.textContent = "تحديد الكل (" + num(selectable) + ")";
    ui.selectAll.disabled = !selectable;
    renderActionBar();
  }

  function renderActionBar() {
    const picked = selected[tab].size;
    const problem = lists ? tabProblem() : null;
    ui.actionbar.hidden = !lists || jobRunning() || scan.status !== "done" || !picked;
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

  function render() {
    const viewer = viewerId();
    ui.account.textContent = viewer ? "حساب رقم " + viewer : "غير مسجّل الدخول";
    ui.account.className = "chip" + (viewer ? "" : " bad");
    const cooling = cooldownLeft();
    ui.cooldown.hidden = !cooling;
    if (cooling) ui.cooldown.textContent = "⛔ فترة تهدئة بعد تحذير من Instagram — الباقي: " + duration(cooling) + ". " + store.blockedReason;
    const running = jobRunning();
    for (const key of FIELDS) ui[key].disabled = running;
    for (const button of ui.presets) button.disabled = running;
    renderScan();
    renderJob();
    ui.listsCard.hidden = scan.status !== "done" || running || !lists;
    if (!ui.listsCard.hidden) renderLists();
    else renderActionBar();
  }

  // حساب آخر سجّل الدخول في هذا المتصفح ← العملية المحفوظة لا تخصه
  if (store.job && store.viewer && store.viewer !== viewerId()) store.job = null;
  store.viewer = viewerId();
  save();

  build();
  fillSettings();
  (document.body || document.documentElement).append(host);
  render();
  setInterval(() => {
    if (ui.app.hidden) return;
    if (jobRunning()) renderJob();
    if (scan.waitUntil) renderScan();
  }, 500);

  window.__igCleaner = { show, hide, background: () => keepAlive.active() };
})();
