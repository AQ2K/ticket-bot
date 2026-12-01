"""اختبار واجهة التصفية داخل البوت من البداية للنهاية — تيليجرام و Instagram كلاهما محاكاة."""

from __future__ import annotations

import asyncio
import contextlib
import json
import os
import sys
from pathlib import Path

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
os.environ.setdefault("BOT_TOKEN", "123456:TEST")

from telegram import Update  # noqa: E402
from telegram.request import BaseRequest  # noqa: E402

import config  # noqa: E402
import ig_cleaner as igc  # noqa: E402
import keyboards as kb  # noqa: E402
import main  # noqa: E402
from test_ig_cleaner import SESSION, FakeInstagram, user  # noqa: E402

OWNER = config.OWNER_ID
STRANGER = 4242
QUICK = igc.Limits(
    action_delay=(0.0, 0.0), burst_size=(50, 50), burst_pause=(0.0, 0.0), hourly_cap=500, daily_cap=500,
    scan_delay=(0.0, 0.0), scan_burst_pause=(0.0, 0.0), scan_retry_pause=0.0, deep_delay=(0.0, 0.0),
)


class FakeTelegram(BaseRequest):
    """بديل لخوادم تيليجرام: يسجّل كل نداء ويردّ بنجاح."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, dict]] = []
        self.next_id = 100

    @property
    def read_timeout(self):
        return 1.0

    async def initialize(self) -> None:
        pass

    async def shutdown(self) -> None:
        pass

    async def do_request(self, url, method, request_data=None, *args, **kwargs):
        name = url.rsplit("/", 1)[-1]
        params = dict(request_data.parameters) if request_data else {}
        self.calls.append((name, params))
        if name == "getMe":
            result = {"id": 999, "is_bot": True, "first_name": "Bot", "username": "test_bot"}
        elif name in ("sendMessage", "editMessageText"):
            if name == "sendMessage":
                self.next_id += 1
            message_id = params.get("message_id", self.next_id)
            result = {"message_id": message_id, "date": 0, "chat": {"id": params["chat_id"], "type": "private"}, "text": "x"}
        else:
            result = True
        return 200, json.dumps({"ok": True, "result": result}).encode()

    def last(self, name: str) -> dict:
        return next(params for call, params in reversed(self.calls) if call == name)

    def texts(self) -> list[str]:
        return [params["text"] for call, params in self.calls if call in ("sendMessage", "editMessageText")]


class Env:
    def __init__(self, app, telegram: FakeTelegram, instagram: FakeInstagram) -> None:
        self.app, self.telegram, self.instagram = app, telegram, instagram
        self._update_id = 0

    @property
    def state(self) -> dict:
        return igc.get_state(self.app.bot_data)

    def _sender(self, user_id: int) -> dict:
        return {"id": user_id, "is_bot": False, "first_name": "Tester"}

    async def press(self, data: str, message_id: int = 100, user_id: int = OWNER) -> None:
        self._update_id += 1
        payload = {
            "update_id": self._update_id,
            "callback_query": {
                "id": str(self._update_id), "from": self._sender(user_id), "chat_instance": "c", "data": data,
                "message": {"message_id": message_id, "date": 0, "chat": {"id": user_id, "type": "private"}, "text": "x"},
            },
        }
        await self.app.process_update(Update.de_json(payload, self.app.bot))

    async def command(self, text: str, user_id: int = OWNER) -> None:
        self._update_id += 1
        payload = {
            "update_id": self._update_id,
            "message": {
                "message_id": self._update_id, "date": 0, "chat": {"id": user_id, "type": "private"},
                "from": self._sender(user_id), "text": text,
                "entities": [{"type": "bot_command", "offset": 0, "length": len(text.split()[0])}],
            },
        }
        await self.app.process_update(Update.de_json(payload, self.app.bot))

    async def wait_scan(self) -> None:
        if main.CLEANER.task is not None:
            await asyncio.wait_for(asyncio.shield(main.CLEANER.task), 5)

    async def wait_job(self) -> None:
        if main.CLEANER.job_task is not None:
            await asyncio.wait_for(asyncio.shield(main.CLEANER.job_task), 5)

    def buttons(self) -> list[tuple[str, str | None]]:
        """أزرار آخر رسالة أرسلها أو عدّلها البوت: (النص، بيانات الزر)."""
        params = next(p for call, p in reversed(self.telegram.calls) if call in ("sendMessage", "editMessageText"))
        markup = params.get("reply_markup")
        markup = json.loads(markup) if isinstance(markup, str) else (markup or {})
        return [(b["text"], b.get("callback_data")) for row in markup.get("inline_keyboard", []) for b in row]


@contextlib.asynccontextmanager
async def bot_env(tmp_path, monkeypatch, followers, following, limits=QUICK, bot_data=None):
    monkeypatch.setattr(config, "PERSISTENCE_FILE", tmp_path / "bot.pickle")
    monkeypatch.setattr(config, "IG_CLEAN_SESSIONID", SESSION)
    monkeypatch.setattr(main, "IG_LIMITS", limits)
    monkeypatch.setattr(main, "CLEANER", main.CleanerUI())
    instagram = FakeInstagram(followers, following, page_size=3)
    monkeypatch.setattr(
        main, "_cleaner_client",
        lambda: main.CLEANER.client or setattr(
            main.CLEANER, "client", igc.InstagramClient(SESSION, transport=httpx.MockTransport(instagram.handler))
        ) or main.CLEANER.client,
    )
    telegram = FakeTelegram()
    app = main.build_application()
    app.bot._request = (telegram, telegram)
    await app.initialize()
    if bot_data:
        app.bot_data.update(bot_data)
    try:
        yield Env(app, telegram, instagram)
    finally:
        await main.post_stop(app)
        await app.shutdown()
        await main.post_shutdown(app)


def people(prefix: str, ids) -> list[dict]:
    return [user(i, f"{prefix}{i}") for i in ids]


def test_cleaner_is_owner_only(tmp_path, monkeypatch):
    async def scenario():
        async with bot_env(tmp_path, monkeypatch, [], people("u", range(1, 4))) as env:
            await env.command("/start", STRANGER)
            assert not any(data and data.startswith("igc:") for _, data in env.buttons())
            await env.command("/start")
            assert ("🧹 تصفية متابعي Instagram", "igc:home") in env.buttons()

            await env.command("/clean", STRANGER)
            assert env.telegram.texts()[-1] == kb.ADMIN_ONLY_TEXT
            await env.press("igc:scan:unfollow", user_id=STRANGER)
            await env.press("igc:go", user_id=STRANGER)
            assert env.telegram.last("answerCallbackQuery")["text"] == kb.ADMIN_ONLY_TEXT
            assert main.CLEANER.task is None and env.instagram.requests == [] and env.state["job"] is None

    asyncio.run(scenario())


def test_setup_screen_without_session(tmp_path, monkeypatch):
    async def scenario():
        async with bot_env(tmp_path, monkeypatch, [], []) as env:
            monkeypatch.setattr(config, "IG_CLEAN_SESSIONID", "")
            await env.command("/clean")
            assert "IG_CLEAN_SESSIONID" in env.telegram.texts()[-1]
            await env.press("igc:scan:unfollow")
            assert main.CLEANER.task is None and env.instagram.requests == []

    asyncio.run(scenario())


def test_unfollow_flow_end_to_end(tmp_path, monkeypatch):
    following = people("u", range(1, 12)) + [user(50, "nasa", is_verified=True)]
    followers = people("u", (1, 2))  # u1 و u2 يتابعانني ← 9 حسابات + الموثّق لا يتابعونني

    async def scenario():
        async with bot_env(tmp_path, monkeypatch, followers, following) as env:
            await env.command("/clean")
            assert ("🚫 من لا يتابعني", "igc:scan:unfollow") in env.buttons()

            await env.press("igc:scan:unfollow")
            await env.wait_scan()
            text = env.telegram.texts()[-1]
            assert "10</b> حساب" in text and "@u3" in text and "@u1<" not in text
            assert "<b>9</b>" in text  # الموثّق غير محدَّد مبدئياً
            assert ("✅ 1", "igc:t:0") in env.buttons()

            await env.press("igc:t:0")  # إلغاء تحديد u3
            assert ("⬜ 1", "igc:t:0") in env.buttons() and "<b>8</b>" in env.telegram.texts()[-1]
            await env.press("igc:pg:1")  # الصفحة الثانية فيها nasa الموثّق
            assert "@nasa" in env.telegram.texts()[-1] and "موثّق" in env.telegram.texts()[-1]

            await env.press("igc:confirm")
            assert "إلغاء متابعة 8 حساب" in env.telegram.texts()[-1]
            assert ("✅ ابدأ التنفيذ", "igc:go") in env.buttons()

            await env.press("igc:wl")  # استثناء غير المحدَّدين (u3 و nasa) دائماً
            assert env.state["whitelist"] == {"3", "50"}

            await env.press("igc:go")
            await env.wait_job()
            job = env.state["job"]
            assert job["status"] == igc.STATUS_DONE and job["done"] == 8 and job["failed"] == []
            assert sorted(u["username"] for u in env.instagram.lists["following"]) == ["nasa", "u1", "u2", "u3"]
            assert "اكتملت التصفية" in env.telegram.texts()[-2]
            assert env.telegram.texts()[-1] == kb.CLEANER_DONE_PING_TEXT
            assert len(env.state["log"]) == 8

            # الفحص التالي يقرأ القوائم من جديد ولا يعرض المستثنين
            await env.press("igc:scan:unfollow")
            await env.wait_scan()
            assert "كل من تتابعهم يتابعونك" in env.telegram.texts()[-1]

    asyncio.run(scenario())


def test_remove_flow_with_deep_check(tmp_path, monkeypatch):
    ghost = user(1, "user9988776", full_name="", has_anonymous_profile_picture=True)
    maybe = user(2, "plainname", has_anonymous_profile_picture=True)  # بدون صورة فقط ← يُعرض ولا يُحدَّد
    real = user(3, "ahmed.ali", full_name="Ahmed")
    friend = user(4, "bot55555", full_name="", has_anonymous_profile_picture=True)

    async def scenario():
        async with bot_env(tmp_path, monkeypatch, [ghost, maybe, real, friend], [friend]) as env:
            await env.press("igc:scan:remove")
            await env.wait_scan()
            text = env.telegram.texts()[-1]
            assert "@user9988776" in text and "@plainname" in text and "@ahmed.ali" not in text and "@bot55555" not in text
            assert main.CLEANER.selected == {"1"}
            assert any(data == "igc:deep" for _, data in env.buttons())

            await env.press("igc:deep")
            await env.wait_scan()
            # الحساب الوهمي في المحاكاة: 0 منشورات ويتابع 4000 ← الاثنان صارا محدَّدين
            assert main.CLEANER.selected == {"1", "2"}
            assert "يتابع 4,000" in env.telegram.texts()[-1]

            await env.press("igc:confirm")
            assert "لا يُتراجع عنه" in env.telegram.texts()[-1]
            await env.press("igc:go")
            await env.wait_job()
            assert env.state["job"]["status"] == igc.STATUS_DONE
            assert sorted(u["username"] for u in env.instagram.lists["followers"]) == ["ahmed.ali", "bot55555"]

    asyncio.run(scenario())


def test_block_during_scan_starts_cooldown(tmp_path, monkeypatch):
    async def scenario():
        async with bot_env(tmp_path, monkeypatch, [], people("u", range(1, 6))) as env:
            env.instagram.override = lambda request: (
                httpx.Response(429, json={"message": "rate limited"}) if "friendships" in request.url.path else None
            )
            await env.press("igc:scan:unfollow")
            await env.wait_scan()
            assert "توقف الفحص" in env.telegram.texts()[-1] and "فترة التهدئة" in env.telegram.texts()[-1]
            assert env.state["blocked_until"] > 0

            sent = len(env.instagram.requests)
            await env.press("igc:scan:unfollow")
            assert "تهدئة" in env.telegram.last("answerCallbackQuery")["text"]
            assert main.CLEANER.task is None and len(env.instagram.requests) == sent

    asyncio.run(scenario())


def test_stop_cancels_running_job(tmp_path, monkeypatch):
    slow = igc.Limits(action_delay=(30.0, 30.0), burst_size=(50, 50), hourly_cap=500, daily_cap=500,
                      scan_delay=(0.0, 0.0), scan_burst_pause=(0.0, 0.0))

    async def scenario():
        async with bot_env(tmp_path, monkeypatch, [user(99, "fan")], people("u", range(1, 6)), limits=slow) as env:
            await env.press("igc:scan:unfollow")
            await env.wait_scan()
            await env.press("igc:confirm")
            await env.press("igc:go")
            await env.press("igc:go")  # ضغطة ثانية لا تبدأ عملية ثانية
            for _ in range(50):  # ننتظر أول عملية ثم الدخول في التأخير الطويل
                await asyncio.sleep(0.01)
                if env.state["job"]["done"] == 1:
                    break
            assert env.state["job"]["done"] == 1 and ("⏹ إيقاف", "igc:stop") in env.buttons()

            await env.press("igc:scan:remove")  # لا فحص أثناء التنفيذ
            assert env.telegram.last("answerCallbackQuery")["text"] == kb.CLEANER_JOB_BUSY_TEXT

            await env.press("igc:stop", message_id=env.state["job"]["message_id"])
            job = env.state["job"]
            assert job["status"] == igc.STATUS_STOPPED and job["done"] == 1 and len(job["queue"]) == 4
            assert main.CLEANER.job_task is None and "أُوقفت العملية" in env.telegram.texts()[-1]
            assert len(env.instagram.paths("POST")) == 1

    asyncio.run(scenario())


def test_job_resumes_after_restart(tmp_path, monkeypatch):
    following = people("u", range(1, 5))
    saved = igc.get_state({})
    saved["job"] = igc.new_job(igc.MODE_UNFOLLOW, [igc.slim_user(u) for u in following[2:]], OWNER, 0.0)
    saved["job"].update(total=4, done=2, message_id=77)

    async def scenario():
        async with bot_env(tmp_path, monkeypatch, [], following[2:], bot_data={"ig_cleaner": saved}) as env:
            await main.post_init(env.app)
            assert main.CLEANER.job_task is not None
            await env.wait_job()
            job = env.state["job"]
            assert job["status"] == igc.STATUS_DONE and job["done"] == 4
            assert env.instagram.lists["following"] == []
            assert env.telegram.last("editMessageText")["message_id"] == 77

    asyncio.run(scenario())


def test_leaving_status_screen_stops_live_edits(tmp_path, monkeypatch):
    slow = igc.Limits(action_delay=(0.05, 0.05), burst_size=(50, 50), hourly_cap=500, daily_cap=500,
                      scan_delay=(0.0, 0.0), scan_burst_pause=(0.0, 0.0))

    async def scenario():
        async with bot_env(tmp_path, monkeypatch, [user(99, "fan")], people("u", range(1, 5)), limits=slow) as env:
            await env.press("igc:scan:unfollow")
            await env.wait_scan()
            await env.press("igc:confirm")
            await env.press("igc:go")
            await env.press("igc:home", message_id=env.state["job"]["message_id"])  # غادر شاشة الحالة
            assert env.state["job"]["message_id"] is None
            edits_before = sum(1 for call, _ in env.telegram.calls if call == "editMessageText")
            await env.wait_job()
            # لا تعديل على الرسالة التي صارت تعرض الشاشة الرئيسية — النتيجة تصل برسالة جديدة
            assert sum(1 for call, _ in env.telegram.calls if call == "editMessageText") == edits_before
            assert "اكتملت التصفية" in env.telegram.last("sendMessage")["text"]

    asyncio.run(scenario())


def test_list_buttons_after_restart_ask_for_new_scan(tmp_path, monkeypatch):
    async def scenario():
        async with bot_env(tmp_path, monkeypatch, [], []) as env:
            for data in ("igc:t:0", "igc:pg:2", "igc:confirm", "igc:go", "igc:all:0", "igc:deep", "igc:wl"):
                await env.press(data)
                assert env.telegram.last("answerCallbackQuery")["text"] == kb.CLEANER_EXPIRED_TEXT
            assert env.state["job"] is None and env.instagram.requests == []

    asyncio.run(scenario())


def test_empty_followers_list_selects_nothing(tmp_path, monkeypatch):
    """قائمة متابعين فارغة غالباً خلل من Instagram ← نعرض القائمة بتحذير ودون أي تحديد تلقائي."""

    async def scenario():
        async with bot_env(tmp_path, monkeypatch, [], people("u", range(1, 5))) as env:
            await env.press("igc:scan:unfollow")
            await env.wait_scan()
            text = env.telegram.texts()[-1]
            assert main.CLEANER.selected == set() and len(main.CLEANER.candidates) == 4
            assert "رجعت فارغة" in text and "تتابع <b>4</b> · يتابعك <b>0</b>" in text
            await env.press("igc:confirm")
            assert env.telegram.last("answerCallbackQuery")["text"] == kb.CLEANER_NOTHING_SELECTED_TEXT
            assert env.state["job"] is None

    asyncio.run(scenario())
