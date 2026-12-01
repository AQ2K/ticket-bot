"""
🧹 تصفية متابعي Instagram — لحساب مالك البوت فقط
================================================
وضعان:
  • unfollow ← إلغاء متابعة الحسابات التي تتابعها ولا تتابعك.
  • remove   ← حذف المتابعين المشتبه بأنهم وهميون من قائمة متابعيك.

هذا الملف مستقل تماماً عن تيليجرام: عميل Instagram، تصنيف الحسابات، حدود
الحماية، وحلقة التنفيذ. الواجهة (الأزرار والرسائل) في ‎main.py‎ و ‎keyboards.py‎.

⚠️ لا توجد واجهة رسمية (API) لإلغاء المتابعة أو حذف متابع، لذلك نستخدم نفس نقاط
الاتصال التي يستخدمها موقع instagram.com بجلسة دخول المالك. الأتمتة مخالفة لشروط
Instagram؛ الحدود هنا تقلّل الخطر ولا تلغيه:
  • طلب واحد فقط في كل لحظة، وتأخير عشوائي بين العمليات واستراحات طويلة دورية.
  • حد أقصى للعمليات في الساعة وفي اليوم (نافذة متحركة تُحفظ بين مرات التشغيل).
  • توقف فوري عند أي إشارة من Instagram (429، ‎feedback_required‎، ‎checkpoint‎...)
    مع فترة تهدئة إجبارية — لا إعادة محاولة ولا التفاف على التحذير.
"""

from __future__ import annotations

import asyncio
import html
import json
import logging
import math
import random
import re
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any
from urllib.parse import unquote

import httpx

import config

logger = logging.getLogger(__name__)

BASE_URL = "https://www.instagram.com"

# معرّفات واجهة الويب العلنية (ليست أسراراً — يرسلها موقع instagram.com مع كل طلب)
_WEB_APP_ID = "936619743392459"
_ASBD_ID = "359341"
_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/130.0 Safari/537.36"
)

# مسارات الطلبات — غير موثّقة وقد يغيّرها Instagram. إن توقفت العمليات بخطأ «نقطة الاتصال تغيّرت»:
# افتح instagram.com ← F12 ← Network، نفّذ العملية يدوياً مرة، وانسخ مسار الطلب الجديد إلى هنا.
_PATH_LIST = "/api/v1/friendships/{viewer}/{kind}/"  # kind = followers | following
_PATH_UNFOLLOW = "/api/v1/friendships/destroy/{user}/"
_PATH_REMOVE_FOLLOWER = "/api/v1/web/friendships/{user}/remove_follower/"
_PATH_PROFILE = "/api/v1/users/web_profile_info/"

# صورة الحساب الافتراضية (بدون صورة) تظهر بأحد هذين المعرّفين داخل رابط الصورة
_DEFAULT_PIC_IDS = (
    "44884218_345707102882519_2446069589734326272_n",
    "464760996_1254146839119862_3605321457742435801_n",
)

MODE_UNFOLLOW = "unfollow"
MODE_REMOVE = "remove"
MODES = (MODE_UNFOLLOW, MODE_REMOVE)

# حالات العملية
STATUS_RUNNING = "running"
STATUS_DONE = "done"
STATUS_STOPPED = "stopped"  # أوقفها المالك
STATUS_BLOCKED = "blocked"  # Instagram طلب التوقف
STATUS_SESSION = "session"  # الجلسة غير صالحة
STATUS_FAILED = "failed"  # أخطاء متتالية غير مفهومة

# أسباب الانتظار أثناء التنفيذ
WAIT_QUOTA = "quota"
WAIT_BURST = "burst"


# ═══════════════════════════════════════════════════════════
# 🚨 الأخطاء — نص كل خطأ يُعرض للمالك كما هو
# ═══════════════════════════════════════════════════════════


class CleanerError(Exception):
    """أساس كل أخطاء التصفية."""


class SessionError(CleanerError):
    """جلسة الدخول غير مضافة، غير صالحة، أو منتهية."""


class BlockedError(CleanerError):
    """Instagram طلب التوقف صراحةً (حد المعدّل، حظر إجراء، أو طلب تحقق)."""


class ThrottledError(CleanerError):
    """Instagram ردّ بصفحة HTML بدل البيانات — خنق مؤقت أو نقطة اتصال تغيّرت."""


class ApiError(CleanerError):
    """رد غير متوقع من Instagram."""


class NetworkError(CleanerError):
    """تعذّر الاتصال بـ Instagram."""


# ═══════════════════════════════════════════════════════════
# 🛡️ حدود الحماية
# ═══════════════════════════════════════════════════════════


@dataclass(frozen=True)
class Limits:
    """كل أزمنة الانتظار بالثواني. القيم القابلة للتعديل تُقرأ من ‎config.py‎."""

    action_delay: tuple[float, float] = (30.0, 75.0)  # بين كل عمليتين
    burst_size: tuple[int, int] = (8, 12)  # عدد العمليات قبل الاستراحة الطويلة
    burst_pause: tuple[float, float] = (300.0, 600.0)  # مدة الاستراحة الطويلة
    hourly_cap: int = 30
    daily_cap: int = 120
    max_failures: int = 3  # أخطاء متتالية توقف العملية
    block_cooldown: float = 24 * 3600.0  # تهدئة بعد تحذير صريح من Instagram
    throttle_cooldown: float = 30 * 60.0  # تهدئة بعد خنق أثناء الفحص
    # الفحص (قراءة القوائم)
    scan_delay: tuple[float, float] = (1.5, 3.5)
    scan_burst_pages: int = 15
    scan_burst_pause: tuple[float, float] = (10.0, 20.0)
    scan_retries: int = 3
    scan_retry_pause: float = 30.0
    max_list: int = 20000  # أقصى عدد حسابات يُقرأ من كل قائمة
    # الفحص الأدق (طلب إضافي لكل حساب)
    deep_limit: int = 40
    deep_delay: tuple[float, float] = (4.0, 8.0)

    @classmethod
    def from_config(cls) -> Limits:
        return cls(
            action_delay=config.IG_CLEAN_ACTION_DELAY,
            burst_size=config.IG_CLEAN_BURST_SIZE,
            burst_pause=config.IG_CLEAN_BURST_PAUSE,
            hourly_cap=config.IG_CLEAN_HOURLY_CAP,
            daily_cap=config.IG_CLEAN_DAILY_CAP,
        )

    @property
    def seconds_per_action(self) -> float:
        """متوسط زمن العملية الواحدة (للتقدير فقط)."""
        delay = sum(self.action_delay) / 2
        pause_share = (sum(self.burst_pause) / 2) / (sum(self.burst_size) / 2)
        return max(delay + pause_share, 3600.0 / self.hourly_cap)


def prune_log(log: list[float], now: float) -> None:
    """حذف العمليات الأقدم من 24 ساعة من السجل (في مكانه)."""
    log[:] = [ts for ts in log if now - ts < 86400.0]


def quota_used(log: list[float], now: float) -> tuple[int, int]:
    """عدد العمليات في آخر ساعة وفي آخر 24 ساعة."""
    return sum(1 for ts in log if now - ts < 3600.0), sum(1 for ts in log if now - ts < 86400.0)


def quota_wait(log: list[float], now: float, limits: Limits) -> float:
    """كم ثانية يجب الانتظار قبل أن تُسمح العملية التالية (0 ← مسموحة الآن)."""
    prune_log(log, now)
    wait = 0.0
    for window, cap in ((3600.0, limits.hourly_cap), (86400.0, limits.daily_cap)):
        recent = sorted(ts for ts in log if now - ts < window)
        if len(recent) >= cap:
            # تُفتح خانة عندما تخرج العملية رقم (العدد − الحد) من النافذة
            wait = max(wait, recent[len(recent) - cap] + window - now)
    return max(wait, 0.0)


def estimate_seconds(count: int, limits: Limits) -> float:
    """تقدير مدة تنفيذ عدد من العمليات مع مراعاة الحد اليومي."""
    if count <= 0:
        return 0.0
    full_days, rest = divmod(count, limits.daily_cap)
    if rest == 0:
        full_days, rest = full_days - 1, limits.daily_cap
    return full_days * 86400.0 + rest * limits.seconds_per_action


# ═══════════════════════════════════════════════════════════
# 🔍 تحليل ردود Instagram
# ═══════════════════════════════════════════════════════════

_SESSION_RE = re.compile(r"login_required|not[ _]logged[ _]in|user_not_logged", re.IGNORECASE)
_BLOCK_RE = re.compile(
    r"feedback_required|checkpoint|challenge|action_blocked|try again later|rate limit|wait a few minutes|spam",
    re.IGNORECASE,
)
_DTSG_RES = (
    re.compile(r'"DTSGInitialData",\[\],\{"token":"([^"]+)"'),
    re.compile(r'"dtsg":\{"token":"([^"]+)"'),
)
_REVISION_RE = re.compile(r'"client_revision":(\d+)')
_CSRF_RE = re.compile(r'"csrf_token":"([^"]+)"')


def viewer_id_from_session(sessionid: str) -> str:
    """رقم الحساب هو الجزء الأول من ‎sessionid‎ (‎123456%3Aabc...‎)."""
    viewer_id = unquote(sessionid or "").split(":", 1)[0]
    if not viewer_id.isdigit():
        raise SessionError("🔐 صيغة <code>sessionid</code> غير صحيحة — انسخ قيمة الكوكي كاملة كما هي.")
    return viewer_id


def tokens_from_html(page: str) -> dict[str, str] | None:
    """رموز الجلسة التي يرسلها الموقع مع طلبات التعديل (‎fb_dtsg‎ ورقم إصدار الواجهة)."""
    for pattern in _DTSG_RES:
        match = pattern.search(page)
        if match:
            revision = _REVISION_RE.search(page)
            return {"fb_dtsg": match.group(1), "revision": revision.group(1) if revision else ""}
    return None


def jazoest(fb_dtsg: str) -> str:
    """المجموع الاختباري الذي يرسله الموقع مع ‎fb_dtsg‎: ‎"2"‎ ثم مجموع رموز الأحرف."""
    return f"2{sum(map(ord, fb_dtsg))}"


def _load_json(text: str) -> Any:
    body = text.strip()
    if body.startswith("for (;;);"):
        body = body[len("for (;;);"):]
    try:
        return json.loads(body)
    except ValueError:
        return None


def _error_detail(data: dict) -> str:
    """نص الخطأ القادم من Instagram مختصراً ومُهرَّباً (يُعرض داخل رسائل HTML) — لا يحتوي بيانات دخول."""
    keys = ("message", "error_type", "error_title", "errors", "error", "errorSummary")
    parts = [str(data[key]) for key in keys if data.get(key)]
    if data.get("checkpoint_url") or data.get("lock"):
        parts.append("checkpoint")
    return html.escape(" ".join(parts)[:200], quote=False)


def parse_api_response(status: int, location: str, text: str) -> dict:
    """تحويل رد Instagram إلى بيانات، أو رفع الخطأ المناسب."""
    if 300 <= status < 400:
        if "/accounts/login" in location:
            raise SessionError("🔐 انتهت جلسة Instagram (تحويل لصفحة الدخول) — حدّث السر <code>IG_CLEAN_SESSIONID</code>.")
        if "challenge" in location or "checkpoint" in location:
            raise BlockedError("Instagram يطلب تحققاً من الحساب (checkpoint) — افتح التطبيق وأكمل التحقق.")
        raise ApiError(f"تحويل غير متوقع (HTTP {status}).")

    data = _load_json(text)
    detail = _error_detail(data) if isinstance(data, dict) else ""
    if isinstance(data, dict):
        if _SESSION_RE.search(detail):
            raise SessionError("🔐 جلسة Instagram غير صالحة أو منتهية — حدّث السر <code>IG_CLEAN_SESSIONID</code>.")
        if data.get("spam") is True or _BLOCK_RE.search(detail):
            raise BlockedError(f"Instagram طلب التوقف: {detail or 'spam'}")
    if status == 429:
        raise BlockedError("Instagram طلب التوقف: تجاوز حد الطلبات (HTTP 429).")
    if status == 401:
        raise SessionError("🔐 Instagram رفض الجلسة (HTTP 401) — حدّث السر <code>IG_CLEAN_SESSIONID</code>.")
    if status >= 400:
        raise ApiError(f"HTTP {status}: {detail or 'رد غير متوقع'}")
    if not isinstance(data, dict):
        raise ThrottledError("Instagram ردّ بصفحة بدل البيانات (خنق مؤقت، أو أن نقطة الاتصال تغيّرت).")
    if data.get("status") == "fail" or data.get("errors") or data.get("error"):
        raise ApiError(detail or "Instagram رفض الطلب.")
    return data


def find_friendship_status(node: Any, depth: int = 0) -> dict | None:
    """البحث عن ‎friendship_status‎ في أي مستوى من الرد."""
    if depth > 6:
        return None
    if isinstance(node, dict):
        status = node.get("friendship_status")
        if isinstance(status, dict):
            return status
        children: Any = node.values()
    elif isinstance(node, list):
        children = node
    else:
        return None
    for child in children:
        found = find_friendship_status(child, depth + 1)
        if found is not None:
            return found
    return None


def slim_user(raw: Any) -> dict | None:
    """اختصار بيانات الحساب القادمة من القوائم إلى ما نحتاجه فقط."""
    if not isinstance(raw, dict):
        return None
    user_id = str(raw.get("pk_id") or raw.get("pk") or raw.get("id") or "")
    username = raw.get("username")
    if not user_id.isdigit() or not username:
        return None
    picture = str(raw.get("profile_pic_url") or "")
    return {
        "id": user_id,
        "username": str(username),
        "name": str(raw.get("full_name") or "").strip(),
        "verified": bool(raw.get("is_verified")),
        "private": bool(raw.get("is_private")),
        "nopic": bool(raw.get("has_anonymous_profile_picture")) or any(pid in picture for pid in _DEFAULT_PIC_IDS),
    }


# ═══════════════════════════════════════════════════════════
# 👻 تصنيف الحسابات
# ═══════════════════════════════════════════════════════════

# وزن كل إشارة — المجموع هو «درجة الاشتباه»
_SIGNAL_WEIGHTS = {"nopic": 2, "digits": 1, "noname": 1, "noposts": 2, "massfollow": 2, "active": -2}
LIST_SCORE = 2  # أقل درجة ليظهر الحساب في قائمة المشتبه بهم
PRESELECT_SCORE = 4  # من هذه الدرجة يُحدَّد الحساب تلقائياً (والمالك يراجع قبل التنفيذ)

_MANY_DIGITS_RE = re.compile(r"\d{4,}")


def fake_signals(user: dict) -> list[str]:
    """إشارات الاشتباه بأن الحساب وهمي. تقديرية — لذلك يراجع المالك القائمة قبل التنفيذ."""
    signals = []
    username = user["username"]
    if user.get("nopic"):
        signals.append("nopic")
    digits = sum(ch.isdigit() for ch in username)
    if _MANY_DIGITS_RE.search(username) or (len(username) >= 6 and digits / len(username) >= 0.35):
        signals.append("digits")
    if not user.get("name"):
        signals.append("noname")
    counts = user.get("counts")
    if counts:
        posts, followers, following = counts.get("posts"), counts.get("followers"), counts.get("following")
        mass = following is not None and followers is not None and following >= 1000 and followers * 10 <= following
        if posts == 0:
            signals.append("noposts")
        if mass:
            signals.append("massfollow")
        if posts is not None and posts >= 3 and not mass:
            signals.append("active")  # ينشر ونسبته طبيعية ← غالباً حساب حقيقي
    return signals


def fake_score(signals: list[str]) -> int:
    return sum(_SIGNAL_WEIGHTS[name] for name in signals)


def unfollow_candidates(followers: dict[str, dict], following: dict[str, dict], whitelist: set[str]) -> list[dict]:
    """من تتابعهم ولا يتابعونك (بترتيب قائمة المتابَعين)."""
    return [
        {**user, "signals": [], "score": 0}
        for user_id, user in following.items()
        if user_id not in followers and user_id not in whitelist
    ]


def fake_candidates(followers: dict[str, dict], following: dict[str, dict], whitelist: set[str]) -> list[dict]:
    """متابعون مشتبه بأنهم وهميون — نستثني الموثّقين ومن تتابعهم أنت والمستثنين."""
    candidates = []
    for user_id, user in followers.items():
        if user_id in following or user_id in whitelist or user["verified"]:
            continue
        signals = fake_signals(user)
        score = fake_score(signals)
        if score >= LIST_SCORE:
            candidates.append({**user, "signals": signals, "score": score})
    candidates.sort(key=lambda item: -item["score"])
    return candidates


def default_selection(mode: str, candidates: list[dict]) -> set[str]:
    """التحديد المبدئي: في إلغاء المتابعة الكل عدا الموثّقين، وفي الحذف أصحاب الدرجة العالية فقط."""
    if mode == MODE_UNFOLLOW:
        return {item["id"] for item in candidates if not item["verified"]}
    return {item["id"] for item in candidates if item["score"] >= PRESELECT_SCORE}


def rescore(candidate: dict) -> None:
    """إعادة حساب الإشارات والدرجة بعد جلب أرقام الحساب (الفحص الأدق)."""
    candidate["signals"] = fake_signals(candidate)
    candidate["score"] = fake_score(candidate["signals"])


# ═══════════════════════════════════════════════════════════
# 🌐 عميل Instagram (نفس طلبات موقع instagram.com)
# ═══════════════════════════════════════════════════════════

Sleep = Callable[[float], Awaitable[None]]
ScanProgress = Callable[[str, int], Awaitable[None]]


class InstagramClient:
    """عميل بجلسة المالك. كل الطلبات تمرّ من قفل واحد — لا طلبات متزامنة أبداً."""

    TOKENS_MAX_AGE = 3600.0

    def __init__(self, sessionid: str, *, transport: httpx.AsyncBaseTransport | None = None) -> None:
        if not sessionid:
            raise SessionError("🔐 لم تُضف جلسة Instagram بعد (السر <code>IG_CLEAN_SESSIONID</code>).")
        self.viewer_id = viewer_id_from_session(sessionid)
        cookies = httpx.Cookies()
        cookies.set("sessionid", sessionid, domain=".instagram.com")
        cookies.set("ds_user_id", self.viewer_id, domain=".instagram.com")
        self._http = httpx.AsyncClient(
            base_url=BASE_URL,
            cookies=cookies,
            headers={"User-Agent": _USER_AGENT, "Accept-Language": "en-US,en;q=0.9"},
            timeout=httpx.Timeout(20.0),
            follow_redirects=False,
            transport=transport,
        )
        self._lock = asyncio.Lock()
        self._claim = "0"
        self._web_session_id = ":".join(
            "".join(random.choices("abcdefghijklmnopqrstuvwxyz0123456789", k=6)) for _ in range(3)
        )
        self._tokens: dict[str, str] | None = None
        self._tokens_at = 0.0
        self._csrf = ""
        # أول عمليتين من كل نوع نتأكد منهما بطلب إضافي إن لم يؤكدهما الرد نفسه
        self._verify_budget = {"following": 2, "followers": 2}

    async def close(self) -> None:
        await self._http.aclose()

    # ── الطلبات ──────────────────────────────────────────────

    async def _request(self, method: str, path: str, **kwargs: Any) -> httpx.Response:
        async with self._lock:
            try:
                response = await self._http.request(method, path, **kwargs)
            except httpx.HTTPError as exc:
                # لا نُظهر تفاصيل الاستثناء: قد تحتوي ترويسات الطلب
                raise NetworkError(f"تعذّر الاتصال بـ Instagram ({exc.__class__.__name__}).") from None
        claim = response.headers.get("x-ig-set-www-claim")
        if claim:
            self._claim = claim
        return response

    def _api_headers(self) -> dict[str, str]:
        headers = {
            "X-IG-App-ID": _WEB_APP_ID,
            "X-ASBD-ID": _ASBD_ID,
            "X-IG-WWW-Claim": self._claim,
            "X-Web-Session-ID": self._web_session_id,
            "X-Requested-With": "XMLHttpRequest",
            "Accept": "*/*",
            "Referer": f"{BASE_URL}/",
        }
        if self._csrf:
            headers["X-CSRFToken"] = self._csrf
        return headers

    def _cookie(self, name: str) -> str:
        for cookie in self._http.cookies.jar:
            if cookie.name == name and cookie.value:
                return cookie.value
        return ""

    async def ensure_started(self) -> None:
        """تحميل الصفحة الرئيسية مرة كل ساعة لأخذ رموز الجلسة و ‎csrftoken‎ (كما يفعل المتصفح)."""
        if self._tokens and time.monotonic() - self._tokens_at < self.TOKENS_MAX_AGE:
            return
        response = await self._request("GET", "/", headers={"Accept": "text/html,application/xhtml+xml"})
        if 300 <= response.status_code < 400:
            parse_api_response(response.status_code, response.headers.get("location", ""), "")
        if response.status_code == 429:
            raise BlockedError("Instagram طلب التوقف: تجاوز حد الطلبات (HTTP 429).")
        if response.status_code != 200:
            raise ApiError(f"تعذّر فتح Instagram (HTTP {response.status_code}).")
        page = response.text
        tokens = tokens_from_html(page)
        if tokens is None:
            raise SessionError(
                "🔐 لم يتعرّف Instagram على الجلسة (الصفحة لا تحتوي رموز حساب مسجّل الدخول).\n"
                "الجلسة منتهية، أو أن Instagram أبطلها لأنها استُخدمت من خادم — حدّث السر <code>IG_CLEAN_SESSIONID</code>."
            )
        csrf = self._cookie("csrftoken")
        if not csrf:
            match = _CSRF_RE.search(page)
            csrf = match.group(1) if match else ""
            if csrf:
                self._http.cookies.set("csrftoken", csrf, domain=".instagram.com")
        if not csrf:
            raise SessionError("🔐 لم يرسل Instagram رمز الحماية (csrftoken) — الجلسة غير صالحة على الأرجح.")
        self._tokens, self._tokens_at, self._csrf = tokens, time.monotonic(), csrf

    async def _api_get(self, path: str, params: dict[str, str]) -> dict:
        response = await self._request("GET", path, params=params, headers=self._api_headers())
        return parse_api_response(response.status_code, response.headers.get("location", ""), response.text)

    async def _api_post(self, path: str, form: dict[str, str]) -> dict:
        assert self._tokens is not None, "ensure_started() أولاً"
        headers = {**self._api_headers(), "Content-Type": "application/x-www-form-urlencoded", "Origin": BASE_URL}
        if self._tokens["revision"]:
            headers["X-Instagram-AJAX"] = self._tokens["revision"]
        body = {**form, "jazoest": jazoest(self._tokens["fb_dtsg"]), "fb_dtsg": self._tokens["fb_dtsg"]}
        response = await self._request("POST", path, data=body, headers=headers)
        return parse_api_response(response.status_code, response.headers.get("location", ""), response.text)

    # ── قراءة القوائم ────────────────────────────────────────

    async def fetch_list(
        self,
        kind: str,
        limits: Limits,
        *,
        on_progress: ScanProgress | None = None,
        sleep: Sleep = asyncio.sleep,
        rng: Any = random,
    ) -> tuple[dict[str, dict], bool]:
        """قراءة قائمة ‎followers‎ أو ‎following‎ كاملة. تُرجع (الحسابات، هل اكتملت القائمة)."""
        await self.ensure_started()
        users: dict[str, dict] = {}
        max_id: str | None = None
        pages = retries = 0
        while True:
            params = {"count": "50", "search_surface": "follow_list_page"}
            if max_id:
                params["max_id"] = max_id
            try:
                data = await self._api_get(_PATH_LIST.format(viewer=self.viewer_id, kind=kind), params)
            except ThrottledError:
                # القوائم الطويلة تُخنق أحياناً في منتصفها — ننتظر ثم نكمل، بعدد محاولات محدود
                retries += 1
                if retries > limits.scan_retries:
                    raise
                await sleep(limits.scan_retry_pause * retries)
                continue
            retries = 0
            batch = data.get("users")
            if not isinstance(batch, list):
                raise ApiError("رد غير متوقع عند قراءة القائمة.")
            for raw in batch:
                user = slim_user(raw)
                if user:
                    users[user["id"]] = user
            pages += 1
            if on_progress:
                await on_progress(kind, len(users))
            next_id = data.get("next_max_id")
            if not next_id or str(next_id) == max_id or not batch:
                return users, True
            if len(users) >= limits.max_list:
                return users, False
            max_id = str(next_id)
            if pages % limits.scan_burst_pages == 0:
                await sleep(rng.uniform(*limits.scan_burst_pause))
            else:
                await sleep(rng.uniform(*limits.scan_delay))

    async def in_list(self, kind: str, username: str) -> bool:
        """هل الحساب ما زال في القائمة؟ (بحث داخل القائمة — طلب واحد)."""
        data = await self._api_get(
            _PATH_LIST.format(viewer=self.viewer_id, kind=kind),
            {"count": "12", "query": username, "search_surface": "follow_list_page"},
        )
        users = data.get("users")
        if not isinstance(users, list):
            raise ApiError("رد غير متوقع عند التأكد من العملية.")
        return any(isinstance(user, dict) and user.get("username") == username for user in users)

    async def profile_counts(self, username: str) -> dict | None:
        """أرقام حساب (منشورات/متابِعون/متابَعون) للفحص الأدق."""
        data = await self._api_get(_PATH_PROFILE, {"username": username})
        user = (data.get("data") or {}).get("user")
        if not isinstance(user, dict):
            return None
        return {
            "posts": (user.get("edge_owner_to_timeline_media") or {}).get("count"),
            "followers": (user.get("edge_followed_by") or {}).get("count"),
            "following": (user.get("edge_follow") or {}).get("count"),
        }

    # ── العمليات ─────────────────────────────────────────────

    async def _confirm_gone(self, kind: str, user: dict, sleep: Sleep) -> None:
        """رد «ok» وحده لا يثبت شيئاً — نتأكد فعلياً من أول عمليتين ثم نثق بالرد."""
        if self._verify_budget[kind] <= 0:
            return
        await sleep(2.0)
        if await self.in_list(kind, user["username"]):
            raise ApiError("Instagram ردّ بنجاح لكن الحساب ما زال في القائمة — يبدو أن نقطة الاتصال تغيّرت.")
        self._verify_budget[kind] -= 1

    async def unfollow(self, user: dict, *, sleep: Sleep = asyncio.sleep) -> None:
        """إلغاء متابعة حساب. تُرفع ‎CleanerError‎ إن لم تتأكد العملية."""
        await self.ensure_started()
        data = await self._api_post(
            _PATH_UNFOLLOW.format(user=user["id"]),
            {
                "container_module": "profile",
                "nav_chain": "PolarisProfilePostsTabRoot:profilePage:1:via_cold_start",
                "user_id": user["id"],
            },
        )
        status = find_friendship_status(data)
        if status and (status.get("following") or status.get("outgoing_request")):
            raise ApiError("Instagram ردّ لكن المتابعة ما زالت قائمة.")
        if status and status.get("following") is False:
            return
        await self._confirm_gone("following", user, sleep)

    async def remove_follower(self, user: dict, *, sleep: Sleep = asyncio.sleep) -> None:
        """حذف حساب من قائمة متابعيك. تُرفع ‎CleanerError‎ إن لم تتأكد العملية."""
        await self.ensure_started()
        data = await self._api_post(_PATH_REMOVE_FOLLOWER.format(user=user["id"]), {})
        status = find_friendship_status(data)
        if status and status.get("followed_by"):
            raise ApiError("Instagram ردّ لكن الحساب ما زال يتابعك.")
        if status and status.get("followed_by") is False:
            return
        await self._confirm_gone("followers", user, sleep)


# ═══════════════════════════════════════════════════════════
# 💾 الحالة المحفوظة (داخل bot_data — تبقى بين مرات التشغيل)
# ═══════════════════════════════════════════════════════════


def get_state(bot_data: dict) -> dict:
    """حالة التصفية: سجل العمليات (للحدود)، الاستثناءات، العملية الجارية، وفترة التهدئة."""
    state = bot_data.setdefault("ig_cleaner", {})
    state.setdefault("log", [])
    state.setdefault("whitelist", set())
    state.setdefault("job", None)
    state.setdefault("blocked_until", 0.0)
    state.setdefault("blocked_reason", "")
    return state


def new_job(mode: str, targets: list[dict], chat_id: int, now: float) -> dict:
    return {
        "mode": mode,
        "queue": [{"id": item["id"], "username": item["username"]} for item in targets],
        "total": len(targets),
        "done": 0,
        "failed": [],
        "status": STATUS_RUNNING,
        "last": None,
        "error": None,
        "wait_until": None,
        "wait_reason": None,
        "chat_id": chat_id,
        "message_id": None,
        "started": now,
    }


def register_block(state: dict, error: CleanerError, limits: Limits, now: float) -> None:
    """تسجيل فترة التهدئة الإجبارية بعد تحذير أو خنق من Instagram."""
    if isinstance(error, BlockedError):
        cooldown = limits.block_cooldown
    elif isinstance(error, ThrottledError):
        cooldown = limits.throttle_cooldown
    else:
        return
    state["blocked_until"] = max(state.get("blocked_until", 0.0), now + cooldown)
    state["blocked_reason"] = str(error)


# ═══════════════════════════════════════════════════════════
# ⚙️ حلقة التنفيذ
# ═══════════════════════════════════════════════════════════

Notify = Callable[[dict], Awaitable[None]]


async def run_job(
    state: dict,
    client: InstagramClient,
    limits: Limits,
    *,
    notify: Notify | None = None,
    warmup: bool = False,
    sleep: Sleep = asyncio.sleep,
    clock: Callable[[], float] = time.time,
    rng: Any = random,
) -> None:
    """تنفيذ العملية المحفوظة في ‎state["job"]‎ حساباً حساباً ضمن حدود الحماية.

    الحالة تُحدَّث بعد كل عملية، فإن أُعيد تشغيل البوت تُستأنف من حيث توقفت
    (‎warmup=True‎ ← انتظار عادي قبل أول عملية بعد الاستئناف).
    """
    job = state["job"]
    act = client.unfollow if job["mode"] == MODE_UNFOLLOW else client.remove_follower
    burst_left = rng.randint(*limits.burst_size)
    failures = 0

    async def tell() -> None:
        if notify:
            await notify(job)

    async def wait(seconds: float, reason: str) -> None:
        job["wait_until"], job["wait_reason"] = clock() + seconds, reason
        await tell()
        await sleep(seconds)
        job["wait_until"], job["wait_reason"] = None, None

    if warmup:
        await sleep(rng.uniform(*limits.action_delay))

    while job["queue"] and job["status"] == STATUS_RUNNING:
        quota = quota_wait(state["log"], clock(), limits)
        if quota > 0:
            await wait(quota + rng.uniform(5.0, 60.0), WAIT_QUOTA)
            continue

        target = job["queue"][0]
        attempted = False
        try:
            await client.ensure_started()
            attempted = True
            state["log"].append(clock())
            await act(target, sleep=sleep)
        except BlockedError as exc:
            job["status"], job["error"] = STATUS_BLOCKED, str(exc)
            register_block(state, exc, limits, clock())
            break
        except SessionError as exc:
            job["status"], job["error"] = STATUS_SESSION, str(exc)
            break
        except CleanerError as exc:
            failures += 1
            job["error"] = str(exc)
            if attempted:
                # لا نعيد المحاولة على نفس الحساب: لا نعرف إن وصل الطلب أم لا
                job["queue"].pop(0)
                job["failed"] = (job["failed"] + [target["username"]])[-50:]
                job["last"] = target["username"]
            if failures >= limits.max_failures:
                job["status"] = STATUS_FAILED
                break
        else:
            job["queue"].pop(0)
            job["done"] += 1
            job["last"] = target["username"]
            job["error"] = None
            failures = 0

        if not job["queue"]:
            break
        burst_left -= 1
        if burst_left <= 0:
            burst_left = rng.randint(*limits.burst_size)
            await wait(rng.uniform(*limits.burst_pause), WAIT_BURST)
        else:
            await tell()
            await sleep(rng.uniform(*limits.action_delay))

    if job["status"] == STATUS_RUNNING and not job["queue"]:
        job["status"] = STATUS_DONE
    job["wait_until"], job["wait_reason"] = None, None
    await tell()


async def deep_check(
    client: InstagramClient,
    candidates: list[dict],
    limits: Limits,
    *,
    on_progress: Callable[[int, int], Awaitable[None]] | None = None,
    sleep: Sleep = asyncio.sleep,
    rng: Any = random,
) -> int:
    """الفحص الأدق: جلب أرقام أعلى المشتبه بهم (طلب لكل حساب) وإعادة حساب درجاتهم.

    تُرجع عدد الحسابات التي فُحصت. أي تحذير من Instagram يُرفع للمستدعي ليوقف كل شيء.
    """
    targets = [item for item in candidates if "counts" not in item][: limits.deep_limit]
    for index, candidate in enumerate(targets, 1):
        counts = await client.profile_counts(candidate["username"])
        if counts:
            candidate["counts"] = counts
            rescore(candidate)
        if on_progress:
            await on_progress(index, len(targets))
        if index < len(targets):
            await sleep(rng.uniform(*limits.deep_delay))
    return len(targets)


def format_eta(seconds: float) -> tuple[int, int, int]:
    """تقسيم المدة إلى (أيام، ساعات، دقائق) مع تقريب الدقائق للأعلى."""
    minutes = max(1, math.ceil(seconds / 60))
    hours, minutes = divmod(minutes, 60)
    days, hours = divmod(hours, 24)
    return days, hours, minutes
