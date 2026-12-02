#!/usr/bin/env python3
"""
🖥️ تصفية متابعي Instagram — سيرفر محلي بواجهة ويب
==================================================
التشغيل:
    pip install httpx
    python server.py            ← ثم افتح http://127.0.0.1:8765
    python server.py --demo     ← تجربة الواجهة بحسابات وهمية (لا يتصل بـ Instagram)

كل شيء يعمل على جهازك: الجلسة والإعدادات تُحفظ في ‎data/state.json‎ بجانب هذا الملف،
والطلبات تخرج إلى Instagram من شبكتك أنت. المنطق في ‎ig_cleaner.py‎ والواجهة في ‎ui.html‎.

الأمان: السيرفر يستمع على ‎127.0.0.1‎ فقط (جهازك وحده). كل طلب للواجهة البرمجية يحتاج
رمزاً يُولَّد عند كل تشغيل ويُضمَّن في الصفحة، فلا يستطيع موقع آخر في متصفحك التحكم به.
مع ‎--host 0.0.0.0‎ (للفتح من الجوال على نفس الشبكة) يُطلب مفتاح دخول يُطبع عند التشغيل.
"""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import hmac
import json
import logging
import os
import secrets
import socket
import sys
import threading
import time
import webbrowser
from collections.abc import Awaitable, Callable
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlsplit

import httpx

import ig_cleaner as igc

logger = logging.getLogger("ig_cleaner.server")

HERE = Path(__file__).resolve().parent
MAX_BODY = 4 * 1024 * 1024  # أقصى حجم لطلب من الواجهة (قائمة المعرّفات المحددة)
LOOPBACK = ("127.0.0.1", "localhost", "::1")
KEY_COOKIE = "igc_key"

_JOB_VIEW = ("mode", "total", "done", "failed", "events", "status", "last", "error", "wait_until", "wait_reason", "started")


class Problem(Exception):
    """خطأ يُعرض نصه للمستخدم في الواجهة."""

    def __init__(self, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.status = status


# ═══════════════════════════════════════════════════════════
# 🧠 التطبيق — كل الحالة تُقرأ وتُعدَّل داخل حلقة asyncio واحدة
# ═══════════════════════════════════════════════════════════


class CleanerApp:
    """حالة الأداة ومهامها الخلفية (الفحص والتنفيذ).

    خيوط خادم HTTP لا تلمس الحالة مباشرة: تستدعي ‎call()‎ فتُنفَّذ الدالة داخل
    حلقة asyncio الوحيدة — فلا حاجة لأقفال ولا يتزامن تعديلان.
    """

    def __init__(self, data_dir: Path, *, transport: httpx.AsyncBaseTransport | None = None, demo_session: str = "") -> None:
        self.data_file = data_dir / "state.json"
        self.transport = transport
        self.demo_session = demo_session  # غير فارغ ← وضع التجربة
        self.token = secrets.token_urlsafe(24)  # رمز الواجهة البرمجية — يتغير مع كل تشغيل
        # في وضع التجربة لا داعي لتمهّل القراءة: لا يوجد حساب حقيقي نحميه
        self.scan_limits = igc.Limits(scan_delay=(0.2, 0.5), scan_burst_pause=(0.5, 1.0)) if demo_session else igc.Limits()
        saved = self._load()
        self.saved_session: str = saved["sessionid"]
        self.settings: dict[str, int] = saved["settings"]
        self.state: dict = saved["state"]
        self.client: igc.InstagramClient | None = None
        self.lists: dict[str, dict[str, dict]] = {"following": {}, "followers": {}}
        self.scan: dict[str, Any] = self._idle_scan()
        self.version = 0  # يزيد كلما تغيّرت القوائم ← الواجهة تعيد تحميلها
        self.scan_task: asyncio.Task | None = None
        self.job_task: asyncio.Task | None = None
        self.loop = asyncio.new_event_loop()
        self._thread = threading.Thread(target=self._run_loop, name="ig-cleaner-loop", daemon=True)

    # ── دورة الحياة ──────────────────────────────────────────

    def _run_loop(self) -> None:
        asyncio.set_event_loop(self.loop)
        self.loop.run_forever()

    def start(self) -> None:
        self._thread.start()

    def call(self, function: Callable[..., Awaitable[Any]], *args: Any) -> Any:
        """تنفيذ دالة من دوال الواجهة البرمجية داخل حلقة asyncio وانتظار نتيجتها."""
        return asyncio.run_coroutine_threadsafe(function(*args), self.loop).result(timeout=30)

    def stop(self) -> None:
        """إيقاف المهام وحفظ الحالة — العملية الجارية تبقى قابلة للإكمال في التشغيل التالي."""
        if not self._thread.is_alive():
            return
        with contextlib.suppress(Exception):
            self.call(self._shutdown)
        self.loop.call_soon_threadsafe(self.loop.stop)
        self._thread.join(timeout=5)

    async def _shutdown(self) -> None:
        await self._cancel(self.scan_task)
        await self._interrupt_job("أُغلق السيرفر أثناء التنفيذ — يمكنك إكمال الباقي.")
        if self.client is not None:
            await self.client.close()
            self.client = None
        self.save()

    @staticmethod
    async def _cancel(task: asyncio.Task | None) -> None:
        if task is not None and not task.done():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    # ── الحفظ ────────────────────────────────────────────────

    def _load(self) -> dict:
        raw: dict = {}
        if self.data_file.is_file():
            try:
                raw = json.loads(self.data_file.read_text(encoding="utf-8"))
                if not isinstance(raw, dict):
                    raise ValueError("not an object")
            except (OSError, ValueError):
                # ملف تالف ← نحتفظ به جانباً ونبدأ من جديد بدل أن يتعطل التشغيل
                with contextlib.suppress(OSError):
                    self.data_file.replace(self.data_file.with_suffix(".bad.json"))
                raw = {}
        state = igc.get_state({})
        state["log"] = [float(ts) for ts in raw.get("log", []) if isinstance(ts, (int, float))]
        state["whitelist"] = {str(item) for item in raw.get("whitelist", [])}
        state["blocked_until"] = float(raw.get("blocked_until") or 0.0)
        state["blocked_reason"] = str(raw.get("blocked_reason") or "")
        job = raw.get("job")
        if isinstance(job, dict) and isinstance(job.get("queue"), list) and job.get("mode") in igc.MODES:
            if job.get("status") == igc.STATUS_RUNNING:
                # السيرفر أُغلق فجأة أثناء التنفيذ ← لا نكمل من تلقاء أنفسنا، القرار لك
                job["status"] = igc.STATUS_STOPPED
                job["error"] = "أُغلق السيرفر أثناء التنفيذ — يمكنك إكمال الباقي."
            job["wait_until"] = job["wait_reason"] = None
            job.setdefault("events", [])
            state["job"] = job
        return {
            "sessionid": str(raw.get("sessionid") or ""),
            "settings": igc.clean_settings(raw.get("settings")),
            "state": state,
        }

    def save(self) -> None:
        payload = {
            "sessionid": self.saved_session,
            "settings": self.settings,
            "log": self.state["log"],
            "whitelist": sorted(self.state["whitelist"]),
            "blocked_until": self.state["blocked_until"],
            "blocked_reason": self.state["blocked_reason"],
            "job": self.state["job"],
        }
        self.data_file.parent.mkdir(parents=True, exist_ok=True)
        temp = self.data_file.with_suffix(".tmp")
        temp.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        with contextlib.suppress(OSError):
            os.chmod(temp, 0o600)  # الملف يحتوي جلسة الحساب
        temp.replace(self.data_file)

    # ── أدوات داخلية ─────────────────────────────────────────

    @staticmethod
    def _idle_scan() -> dict[str, Any]:
        return {
            "status": "idle", "following": 0, "followers": 0, "error": "", "ts": 0.0,
            "following_complete": True, "followers_complete": True,
        }

    @property
    def sessionid(self) -> str:
        return self.demo_session or self.saved_session or os.environ.get("IG_CLEAN_SESSIONID", "").strip()

    def _get_client(self) -> igc.InstagramClient:
        if self.client is None:
            self.client = igc.InstagramClient(self.sessionid, transport=self.transport)
        return self.client

    def _job_running(self) -> bool:
        job = self.state["job"]
        return bool(job and job["status"] == igc.STATUS_RUNNING)

    def _scan_running(self) -> bool:
        return self.scan_task is not None and not self.scan_task.done()

    def _cooldown(self) -> float:
        return max(self.state["blocked_until"] - time.time(), 0.0)

    def _require_idle(self, *, cooldown: bool = True) -> None:
        """رفض ما لا يصح أثناء فحص أو تنفيذ أو فترة تهدئة."""
        if self._job_running():
            raise Problem("توجد عملية جارية — أوقفها أولاً.", 409)
        if self._scan_running():
            raise Problem("يوجد فحص جارٍ — انتظر حتى ينتهي أو ألغِه.", 409)
        if cooldown and self._cooldown() > 0:
            raise Problem("فترة تهدئة بعد تحذير من Instagram — انتظر حتى تنتهي.", 409)

    async def _interrupt_job(self, reason: str) -> None:
        job = self.state["job"]
        if job and job["status"] == igc.STATUS_RUNNING:
            job["status"], job["error"] = igc.STATUS_STOPPED, reason
            job["wait_until"] = job["wait_reason"] = None
        await self._cancel(self.job_task)

    # ── الواجهة البرمجية (كلها تعمل داخل الحلقة) ─────────────

    async def api_state(self) -> dict:
        now = time.time()
        igc.prune_log(self.state["log"], now)
        hour, day = igc.quota_used(self.state["log"], now)
        job = self.state["job"]
        viewer = ""
        with contextlib.suppress(igc.SessionError):
            viewer = igc.viewer_id_from_session(self.sessionid) if self.sessionid else ""
        return {
            "now": now,
            "demo": bool(self.demo_session),
            "session": {"present": bool(self.sessionid), "viewer": viewer, "saved": bool(self.saved_session)},
            "settings": self.settings,
            "spec": igc.SETTINGS_SPEC,
            "jitter": igc.JITTER,
            "scan": self.scan,
            "version": self.version,
            "quota": {"hour": hour, "day": day},
            "cooldown": {"until": self.state["blocked_until"] if self._cooldown() > 0 else 0, "reason": self.state["blocked_reason"]},
            "job": {**{key: job[key] for key in _JOB_VIEW}, "remaining": len(job["queue"])} if job else None,
        }

    async def api_lists(self) -> dict:
        followers = []
        for user in self.lists["followers"].values():
            signals = igc.fake_signals(user)
            followers.append({**user, "signals": signals, "suspect": igc.fake_score(signals) >= igc.SUSPECT_SCORE})
        return {
            "version": self.version,
            "following": list(self.lists["following"].values()),
            "followers": followers,
            "whitelist": sorted(self.state["whitelist"]),
        }

    async def api_session(self, body: dict) -> dict:
        """حفظ جلسة جديدة (أو حذفها بقيمة فارغة). لا تُعاد الجلسة للواجهة أبداً."""
        if self.demo_session:
            raise Problem("وضع التجربة لا يستخدم جلسة حقيقية.")
        self._require_idle(cooldown=False)
        value = str(body.get("sessionid") or "").strip().strip("\"'")
        if value.lower().startswith("sessionid="):
            value = value.split("=", 1)[1].split(";", 1)[0].strip()
        if value:
            try:
                igc.viewer_id_from_session(value)
            except igc.SessionError as exc:
                raise Problem(str(exc)) from None
        self.saved_session = value
        if self.client is not None:
            await self.client.close()
            self.client = None
        # حساب آخر ← القوائم والعملية السابقة لم تعد تخصه
        self.lists = {"following": {}, "followers": {}}
        self.scan = self._idle_scan()
        self.state["job"] = None
        self.version += 1
        self.save()
        return await self.api_state()

    async def api_settings(self, body: dict) -> dict:
        if self._job_running():
            raise Problem("أوقف العملية الجارية قبل تغيير السرعة.", 409)
        self.settings = igc.clean_settings({**self.settings, **body})
        self.save()
        return await self.api_state()

    async def api_scan(self, body: dict) -> dict:
        if not self.sessionid:
            raise Problem("أضف جلسة حسابك أولاً.")
        self._require_idle()
        self.scan = {**self._idle_scan(), "status": "running"}
        self.scan_task = self.loop.create_task(self._scan())
        return await self.api_state()

    async def api_scan_cancel(self, body: dict) -> dict:
        await self._cancel(self.scan_task)
        return await self.api_state()

    async def api_start(self, body: dict) -> dict:
        """بدء التنفيذ على الحسابات المحددة — تؤخذ بياناتها من آخر فحص لا من المتصفح."""
        mode, ids = body.get("mode"), body.get("ids")
        if mode not in igc.MODES or not isinstance(ids, list):
            raise Problem("طلب غير صالح.")
        self._require_idle()
        if self.scan["status"] != "done":
            raise Problem("افحص الحساب أولاً.")
        source = self.lists[igc.MODE_LIST[mode]]
        whitelist = self.state["whitelist"]
        seen: set[str] = set()
        targets = []
        for raw in ids:
            user_id = str(raw)
            if user_id in source and user_id not in whitelist and user_id not in seen:
                seen.add(user_id)
                targets.append(source[user_id])
        if not targets:
            raise Problem("لم تحدد أي حساب من القائمة الحالية — أعد الفحص إن تغيّرت.")
        self.state["job"] = igc.new_job(mode, targets, time.time())
        self.save()
        self.job_task = self.loop.create_task(self._run_job(warmup=False))
        return await self.api_state()

    async def api_stop(self, body: dict) -> dict:
        await self._interrupt_job("أوقفتها أنت — يمكنك إكمال الباقي.")
        self.save()
        return await self.api_state()

    async def api_resume(self, body: dict) -> dict:
        job = self.state["job"]
        if not job or not job["queue"]:
            raise Problem("لا توجد عملية يمكن إكمالها.")
        if not self.sessionid:
            raise Problem("أضف جلسة حسابك أولاً.")
        self._require_idle()
        job["status"], job["error"] = igc.STATUS_RUNNING, None
        self.save()
        self.job_task = self.loop.create_task(self._run_job(warmup=True))
        return await self.api_state()

    async def api_dismiss(self, body: dict) -> dict:
        """إخفاء بطاقة العملية المنتهية أو المتوقفة."""
        if self._job_running():
            raise Problem("العملية ما زالت جارية.", 409)
        self.state["job"] = None
        self.save()
        return await self.api_state()

    async def api_whitelist(self, body: dict) -> dict:
        """⭐ حماية حساب: لا يُحدَّد ولا يُنفَّذ عليه شيء حتى تزيل النجمة."""
        user_id = str(body.get("id") or "")
        if not user_id.isdigit():
            raise Problem("طلب غير صالح.")
        (self.state["whitelist"].add if body.get("on") else self.state["whitelist"].discard)(user_id)
        self.save()
        return {"whitelist": sorted(self.state["whitelist"])}

    # ── المهام الخلفية ───────────────────────────────────────

    async def _scan(self) -> None:
        """قراءة قائمتي المتابَعين والمتابِعين."""
        scan = self.scan
        limits = self.scan_limits

        async def progress(kind: str, count: int) -> None:
            scan[kind] = count

        try:
            client = self._get_client()
            following, following_ok = await client.fetch_list("following", limits, on_progress=progress)
            followers, followers_ok = await client.fetch_list("followers", limits, on_progress=progress)
        except asyncio.CancelledError:
            scan.update(status="idle")
            raise
        except igc.CleanerError as exc:
            igc.register_block(self.state, exc, limits, time.time())
            scan.update(status="error", error=str(exc))
            self.save()
        except Exception:  # noqa: BLE001 — أي خطأ يظهر في الواجهة بدل أن يختفي داخل المهمة
            logger.exception("خطأ غير متوقع أثناء الفحص")
            scan.update(status="error", error="خطأ غير متوقع — راجع نافذة السيرفر.")
        else:
            self.lists = {"following": following, "followers": followers}
            scan.update(
                status="done", ts=time.time(), following=len(following), followers=len(followers),
                following_complete=following_ok, followers_complete=followers_ok,
            )
            self.version += 1

    async def _run_job(self, *, warmup: bool) -> None:
        """تشغيل حلقة التنفيذ بالسرعة المحفوظة، مع حفظ الحالة بعد كل عملية."""
        job = self.state["job"]
        limits = igc.Limits.from_settings(self.settings)
        kind = igc.MODE_LIST[job["mode"]]

        async def notify(_job: dict) -> None:
            self.save()

        def on_success(target: dict) -> None:
            self.lists[kind].pop(target["id"], None)  # القائمة في الواجهة تبقى مطابقة دون فحص جديد

        try:
            await igc.run_job(self.state, self._get_client(), limits, notify=notify, on_success=on_success, warmup=warmup)
        except igc.CleanerError as exc:  # تعذّر إنشاء العميل (صيغة الجلسة)
            job["status"], job["error"] = igc.STATUS_SESSION, str(exc)
        except Exception:  # noqa: BLE001
            logger.exception("خطأ غير متوقع أثناء التنفيذ")
            job["status"], job["error"] = igc.STATUS_FAILED, "خطأ غير متوقع — راجع نافذة السيرفر."
        finally:
            job["wait_until"] = job["wait_reason"] = None
            self.scan.update(following=len(self.lists["following"]), followers=len(self.lists["followers"]))
            self.version += 1
            self.save()


# ═══════════════════════════════════════════════════════════
# 🌍 خادم HTTP
# ═══════════════════════════════════════════════════════════

_GET_ROUTES = {"/api/state": "api_state", "/api/lists": "api_lists"}
_POST_ROUTES = {
    "/api/session": "api_session",
    "/api/settings": "api_settings",
    "/api/scan": "api_scan",
    "/api/scan/cancel": "api_scan_cancel",
    "/api/start": "api_start",
    "/api/stop": "api_stop",
    "/api/resume": "api_resume",
    "/api/dismiss": "api_dismiss",
    "/api/whitelist": "api_whitelist",
}
_PAGE_CSP = (
    "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; "
    "connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
)
_FORBIDDEN_PAGE = (
    "<!doctype html><meta charset='utf-8'><body dir='rtl' style='font-family:sans-serif;padding:2rem'>"
    "<h2>⛔ غير مسموح</h2><p>افتح الرابط الكامل المطبوع في نافذة السيرفر (مع المفتاح).</p>"
)


def make_handler(app: CleanerApp, *, allowed_hosts: frozenset[str] | None, access_key: str | None) -> type[BaseHTTPRequestHandler]:
    """allowed_hosts: قيم ترويسة Host المقبولة في الوضع المحلي. access_key: مفتاح الدخول في وضع الشبكة."""
    page = (HERE / "ui.html").read_text(encoding="utf-8")

    class Handler(BaseHTTPRequestHandler):
        server_version = "IGCleaner"
        sys_version = ""

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002 — توقيع المكتبة
            logger.debug("%s %s", self.address_string(), format % args)

        # ── الردود ──

        def _send(self, status: int, body: bytes, content_type: str, extra: dict[str, str] | None = None) -> None:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("X-Frame-Options", "DENY")
            self.send_header("Referrer-Policy", "no-referrer")
            for name, value in (extra or {}).items():
                self.send_header(name, value)
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)

        def _json(self, status: int, payload: Any) -> None:
            self._send(status, json.dumps(payload, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8")

        def _html(self, status: int, text: str, extra: dict[str, str] | None = None) -> None:
            headers = {"Content-Security-Policy": _PAGE_CSP, **(extra or {})}
            self._send(status, text.encode("utf-8"), "text/html; charset=utf-8", headers)

        # ── الحماية ──

        def _host_ok(self) -> bool:
            """الوضع المحلي: نرفض أي اسم نطاق غير عنوان الجهاز نفسه (يمنع هجمات DNS rebinding)."""
            return allowed_hosts is None or self.headers.get("Host", "").lower() in allowed_hosts

        def _has_key(self) -> bool:
            if access_key is None:
                return True
            cookie = SimpleCookie(self.headers.get("Cookie", ""))
            return KEY_COOKIE in cookie and hmac.compare_digest(cookie[KEY_COOKIE].value, access_key)

        def _api_allowed(self) -> bool:
            token = self.headers.get("X-Token", "")
            if not hmac.compare_digest(token.encode(), app.token.encode()):
                return False
            origin = self.headers.get("Origin")
            return origin is None or urlsplit(origin).netloc.lower() == self.headers.get("Host", "").lower()

        # ── التوجيه ──

        def do_GET(self) -> None:  # noqa: N802 — اسم تفرضه المكتبة
            url = urlsplit(self.path)
            if not self._host_ok():
                self._html(403, _FORBIDDEN_PAGE)
                return
            if url.path == "/":
                self._page(url.query)
            elif url.path in _GET_ROUTES:
                self._api(_GET_ROUTES[url.path], None)
            else:
                self._json(404, {"error": "غير موجود"})

        def do_POST(self) -> None:  # noqa: N802
            url = urlsplit(self.path)
            if not self._host_ok():
                self._json(403, {"error": "غير مسموح"})
                return
            if url.path not in _POST_ROUTES:
                self._json(404, {"error": "غير موجود"})
                return
            try:
                length = int(self.headers.get("Content-Length") or 0)
            except ValueError:
                length = -1
            if not 0 <= length <= MAX_BODY:
                self._json(413, {"error": "الطلب أكبر من المسموح"})
                return
            try:
                body = json.loads(self.rfile.read(length) or b"{}")
            except ValueError:
                body = None
            if not isinstance(body, dict):
                self._json(400, {"error": "طلب غير صالح"})
                return
            self._api(_POST_ROUTES[url.path], body)

        def _page(self, query: str) -> None:
            if access_key is not None and not self._has_key():
                given = parse_qs(query).get("key", [""])[0]
                if given and hmac.compare_digest(given, access_key):
                    cookie = f"{KEY_COOKIE}={access_key}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000"
                    self._send(303, b"", "text/plain", {"Location": "/", "Set-Cookie": cookie})
                else:
                    self._html(403, _FORBIDDEN_PAGE)
                return
            self._html(200, page.replace("__TOKEN__", app.token))

        def _api(self, name: str, body: dict | None) -> None:
            if not self._has_key() or not self._api_allowed():
                self._json(403, {"error": "انتهت صلاحية الصفحة — أعد تحميلها."})
                return
            function = getattr(app, name)
            try:
                result = app.call(function) if body is None else app.call(function, body)
            except Problem as exc:
                self._json(exc.status, {"error": str(exc)})
            except Exception:  # noqa: BLE001 — لا نُسقط الخادم بسبب طلب واحد
                logger.exception("خطأ غير متوقع في %s", name)
                self._json(500, {"error": "خطأ غير متوقع — راجع نافذة السيرفر."})
            else:
                self._json(200, result)

    return Handler


def serve(app: CleanerApp, host: str, port: int) -> tuple[ThreadingHTTPServer, str]:
    """إنشاء خادم HTTP. يُرجع الخادم والرابط الذي يُفتح في المتصفح."""
    local = host in LOOPBACK
    access_key = None if local else secrets.token_urlsafe(9)
    server = ThreadingHTTPServer((host, port), make_handler(app, allowed_hosts=None, access_key=access_key))
    server.daemon_threads = True
    port = server.server_address[1]
    if local:
        hosts = frozenset({f"127.0.0.1:{port}", f"localhost:{port}", f"[::1]:{port}"})
        server.RequestHandlerClass = make_handler(app, allowed_hosts=hosts, access_key=None)
        return server, f"http://127.0.0.1:{port}/"
    return server, f"http://{_lan_ip()}:{port}/?key={access_key}"


def _lan_ip() -> str:
    """عنوان هذا الجهاز على الشبكة المحلية (لا يُرسل أي شيء فعلياً)."""
    with contextlib.closing(socket.socket(socket.AF_INET, socket.SOCK_DGRAM)) as probe:
        try:
            probe.connect(("10.255.255.255", 1))
            return probe.getsockname()[0]
        except OSError:
            return "127.0.0.1"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="تصفية متابعي Instagram — سيرفر محلي بواجهة ويب")
    parser.add_argument("--host", default="127.0.0.1", help="العنوان (الافتراضي 127.0.0.1 — جهازك فقط؛ 0.0.0.0 للفتح من الشبكة بمفتاح)")
    parser.add_argument("--port", type=int, default=8765, help="المنفذ (الافتراضي 8765)")
    parser.add_argument("--data", type=Path, default=HERE / "data", help="مجلد حفظ الجلسة والإعدادات")
    parser.add_argument("--demo", action="store_true", help="تجربة الواجهة بحسابات وهمية دون الاتصال بـ Instagram")
    parser.add_argument("--no-browser", action="store_true", help="لا تفتح المتصفح تلقائياً")
    args = parser.parse_args(argv)

    # نافذة أوامر لا تدعم العربية أو الرموز (بعض إعدادات ويندوز) لا يجب أن توقف التشغيل
    for stream in (sys.stdout, sys.stderr):
        with contextlib.suppress(Exception):
            stream.reconfigure(errors="replace")

    logging.basicConfig(format="%(asctime)s | %(levelname)s | %(message)s", level=logging.INFO)
    logging.getLogger("httpx").setLevel(logging.WARNING)

    transport, demo_session, data_dir = None, "", args.data
    if args.demo:
        import demo

        transport, demo_session = httpx.MockTransport(demo.demo_instagram().handler), demo.DEMO_SESSION
        data_dir = args.data / "demo"  # التجربة لا تلمس بياناتك الحقيقية

    app = CleanerApp(data_dir, transport=transport, demo_session=demo_session)
    try:
        server, url = serve(app, args.host, args.port)
    except OSError as exc:
        print(f"❌ تعذّر فتح المنفذ {args.port}: {exc}\n   جرّب منفذاً آخر: python server.py --port 8770", file=sys.stderr)
        return 1
    app.start()
    print(f"\n🧹 تصفية متابعي Instagram{' — وضع التجربة 🎭' if args.demo else ''}")
    print(f"   افتح هذا الرابط في المتصفح:  {url}")
    if args.host not in LOOPBACK:
        print("   ⚠️ السيرفر مفتوح للشبكة: لا تشارك الرابط — من يملكه يتحكم بحسابك.")
    print("   للإيقاف: Ctrl+C\n")
    if not args.no_browser:
        with contextlib.suppress(Exception):
            webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n👋 جاري الإيقاف...")
    finally:
        server.server_close()
        app.stop()
    return 0


if __name__ == "__main__":
    sys.exit(main())
