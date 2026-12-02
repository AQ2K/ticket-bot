"""اختبارات منطق التصفية — كلها بمحاكاة (httpx.MockTransport)، لا يُرسل أي طلب حقيقي."""

from __future__ import annotations

import asyncio
import json
import random
import sys
from pathlib import Path
from urllib.parse import parse_qs

import httpx
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import ig_cleaner as igc  # noqa: E402
from demo import DEMO_SESSION, HOME_HTML, FakeInstagram, demo_instagram, user  # noqa: E402

FAST = igc.Limits(
    action_delay=(1.0, 1.0), burst_size=3, burst_pause=(100.0, 100.0), hourly_cap=5, daily_cap=8,
    scan_delay=(1.0, 1.0), scan_burst_pause=(5.0, 5.0), scan_retry_pause=10.0,
)


def client_for(fake: FakeInstagram) -> igc.InstagramClient:
    return igc.InstagramClient(DEMO_SESSION, transport=httpx.MockTransport(fake.handler))


class FakeTime:
    """ساعة ونوم وهميان: النوم يقدّم الساعة فوراً ويسجّل المدد."""

    def __init__(self, now: float = 1_000_000.0) -> None:
        self.now = now
        self.sleeps: list[float] = []

    def clock(self) -> float:
        return self.now

    async def sleep(self, seconds: float) -> None:
        self.sleeps.append(seconds)
        self.now += seconds


def run(coro):
    return asyncio.run(coro)


# ── دوال صِرفة ───────────────────────────────────────────────


def test_viewer_id_from_session():
    assert igc.viewer_id_from_session(DEMO_SESSION) == "111"
    assert igc.viewer_id_from_session("222:abc:1") == "222"
    for bad in ("", "abc%3Adef", "not-a-session"):
        with pytest.raises(igc.SessionError):
            igc.viewer_id_from_session(bad)


def test_tokens_and_jazoest():
    assert igc.tokens_from_html(HOME_HTML) == {"fb_dtsg": "DTSG_TOKEN", "revision": "1012345678"}
    assert igc.tokens_from_html("<html>login page</html>") is None
    assert igc.jazoest("AB") == f"2{65 + 66}"


@pytest.mark.parametrize(
    ("status", "location", "body", "error"),
    [
        (302, "https://www.instagram.com/accounts/login/?next=/", "", igc.SessionError),
        (302, "https://www.instagram.com/challenge/?next=/", "", igc.BlockedError),
        (429, "", "{}", igc.BlockedError),
        (400, "", '{"message":"feedback_required","spam":true,"status":"fail"}', igc.BlockedError),
        (400, "", '{"message":"checkpoint_required","checkpoint_url":"/x","status":"fail"}', igc.BlockedError),
        (401, "", '{"message":"Please wait a few minutes before you try again.","require_login":true}', igc.BlockedError),
        (403, "", '{"message":"login_required","status":"fail"}', igc.SessionError),
        (401, "", "<html>", igc.SessionError),
        (200, "", "<!DOCTYPE html><html>", igc.ThrottledError),
        (200, "", '{"status":"fail","message":"something else"}', igc.ApiError),
        (500, "", "oops", igc.ApiError),
    ],
)
def test_parse_api_response_errors(status, location, body, error):
    with pytest.raises(error):
        igc.parse_api_response(status, location, body)


def test_parse_api_response_ok():
    assert igc.parse_api_response(200, "", 'for (;;);{"status":"ok","users":[]}') == {"status": "ok", "users": []}


def test_clean_settings_clamps_and_defaults():
    assert igc.clean_settings(None) == igc.default_settings()
    cleaned = igc.clean_settings({"delay": "5", "burst": -4, "pause": 10**9, "hourly": "abc", "daily": 0, "x": 1})
    assert cleaned == {"delay": 5, "burst": 0, "pause": 7200, "hourly": 60, "daily": 0}
    assert igc.clean_settings({"delay": 1})["delay"] == 3  # أقل فترة مسموحة 3 ثوانٍ
    assert igc.clean_settings({"delay": 7.9})["delay"] == 7


def test_limits_from_settings():
    limits = igc.Limits.from_settings({"delay": 5, "burst": 0, "pause": 300, "hourly": 0, "daily": 0})
    assert limits.action_delay == (5.0, 6.25) and limits.burst_size == 0
    assert limits.hourly_cap == 0 and limits.daily_cap == 0
    paused = igc.Limits.from_settings({"delay": 10, "burst": 20, "pause": 120})
    assert paused.burst_size == 20 and paused.burst_pause == (120.0, 150.0)
    assert igc.Limits.from_settings({"burst": 20, "pause": 0}).burst_size == 0  # مدة 0 ← بلا استراحات


def test_quota_wait_windows():
    limits = igc.Limits(hourly_cap=3, daily_cap=5)
    now = 100_000.0
    assert igc.quota_wait([], now, limits) == 0
    assert igc.quota_wait([now - 10, now - 20], now, limits) == 0
    # ثلاث عمليات في الساعة ← ننتظر حتى تخرج الأقدم من نافذة الساعة
    assert igc.quota_wait([now - 3000, now - 20, now - 10], now, limits) == pytest.approx(600)
    # خمس عمليات في اليوم (اثنتان فقط في آخر ساعة) ← ننتظر حتى تخرج الأقدم من نافذة اليوم
    log = [now - 80_000, now - 70_000, now - 60_000, now - 20, now - 10]
    assert igc.quota_wait(log, now, limits) == pytest.approx(6_400)
    # ما هو أقدم من 24 ساعة يُحذف من السجل ولا يُحسب
    log = [now - 90_000, now - 10]
    assert igc.quota_wait(log, now, limits) == 0 and log == [now - 10]


def test_quota_disabled_when_caps_are_zero():
    unlimited = igc.Limits(hourly_cap=0, daily_cap=0)
    now = 100_000.0
    assert igc.quota_wait([now - i for i in range(500)], now, unlimited) == 0


def test_fake_signals():
    slim = igc.slim_user
    ghost = slim(user(1, "user83746251", full_name="", has_anonymous_profile_picture=True))
    real = slim(user(2, "ahmed.ali", full_name="Ahmed Ali"))
    nopic = slim(user(3, "sara_k", profile_pic_url="https://cdn/44884218_345707102882519_2446069589734326272_n.jpg"))
    assert set(igc.fake_signals(ghost)) == {"nopic", "digits", "noname"}
    assert igc.fake_score(igc.fake_signals(ghost)) >= igc.SUSPECT_SCORE
    assert igc.fake_signals(real) == []
    assert igc.fake_signals(nopic) == ["nopic"] and igc.fake_score(["nopic"]) < igc.SUSPECT_SCORE
    assert slim({"pk": "x", "username": "a"}) is None and slim({"pk": 5}) is None and slim("junk") is None


# ── العميل ───────────────────────────────────────────────────


def test_fetch_list_paginates_with_web_headers():
    fake = FakeInstagram(followers=[], following=[user(i, f"u{i}") for i in range(1, 6)])
    clock = FakeTime()

    async def scenario():
        client = client_for(fake)
        progress = []

        async def on_progress(kind, count):
            progress.append((kind, count))

        users, complete = await client.fetch_list("following", FAST, on_progress=on_progress, sleep=clock.sleep, rng=random.Random(1))
        await client.close()
        return users, complete, progress

    users, complete, progress = run(scenario())
    assert complete and list(users) == ["1", "2", "3", "4", "5"]
    assert progress == [("following", 2), ("following", 4), ("following", 5)]
    assert clock.sleeps == [1.0, 1.0]  # تأخير بين الصفحات فقط
    home, first = fake.requests[0], fake.requests[1]
    assert home.url.path == "/" and f"sessionid={DEMO_SESSION}" in home.headers["cookie"]
    assert first.headers["x-ig-app-id"] == "936619743392459"
    assert first.headers["x-csrftoken"] == "COOKIE_CSRF" and "csrftoken=COOKIE_CSRF" in first.headers["cookie"]
    assert first.url.params["search_surface"] == "follow_list_page"


def test_fetch_list_stops_at_max_list():
    fake = FakeInstagram(followers=[user(i, f"u{i}") for i in range(1, 9)], following=[])
    clock = FakeTime()
    limits = igc.Limits(max_list=4, scan_delay=(1.0, 1.0))
    users, complete = run(client_for(fake).fetch_list("followers", limits, sleep=clock.sleep))
    assert not complete and len(users) == 4


def test_fetch_list_retries_throttle_then_gives_up():
    fake = FakeInstagram(followers=[user(i, f"u{i}") for i in range(1, 5)], following=[])
    clock = FakeTime()
    throttled = {"left": 2}

    def override(request):
        if request.url.params.get("max_id") == "2" and throttled["left"] > 0:
            throttled["left"] -= 1
            return httpx.Response(200, text="<!DOCTYPE html><html>", headers={"content-type": "text/html"})
        return None

    fake.override = override

    def scenario():
        return client_for(fake).fetch_list("followers", FAST, sleep=clock.sleep, rng=random.Random(1))

    users, complete = run(scenario())
    assert complete and len(users) == 4
    assert clock.sleeps == [1.0, 10.0, 20.0]  # تأخير عادي ثم انتظاران متصاعدان بعد الخنق

    throttled["left"] = 99
    with pytest.raises(igc.ThrottledError):
        run(scenario())


def test_session_rejected_when_page_has_no_tokens():
    fake = FakeInstagram([], [])
    fake.override = lambda request: httpx.Response(200, text="<html>Log in</html>") if request.url.path == "/" else None
    with pytest.raises(igc.SessionError):
        run(client_for(fake).ensure_started())


def test_csrf_falls_back_to_html_token():
    fake = FakeInstagram([], [user(1, "a")])
    fake.set_csrf_cookie = False
    run(client_for(fake).fetch_list("following", FAST))
    request = fake.requests[1]
    assert request.headers["x-csrftoken"] == "HTML_CSRF" and "csrftoken=HTML_CSRF" in request.headers["cookie"]


def test_unfollow_sends_web_form_and_trusts_friendship_status():
    target = user(7, "target")
    fake = FakeInstagram(followers=[], following=[target])
    run(client_for(fake).unfollow(igc.slim_user(target), sleep=FakeTime().sleep))
    post = next(r for r in fake.requests if r.method == "POST")
    form = parse_qs(post.content.decode())
    assert post.url.path == "/api/v1/friendships/destroy/7/"
    assert form["user_id"] == ["7"] and form["fb_dtsg"] == ["DTSG_TOKEN"] and form["jazoest"] == [igc.jazoest("DTSG_TOKEN")]
    assert post.headers["x-csrftoken"] == "COOKIE_CSRF" and post.headers["origin"] == "https://www.instagram.com"
    assert post.headers["x-instagram-ajax"] == "1012345678"
    # الرد أكّد أن المتابعة انتهت ← لا طلب تأكد إضافي
    assert [r.url.params.get("query") for r in fake.requests if r.method == "GET" and "friendships" in r.url.path] == []


def test_remove_follower_verifies_first_two_then_trusts_ok():
    people = [user(i, f"f{i}") for i in range(1, 5)]
    fake = FakeInstagram(followers=people, following=[])
    clock = FakeTime()

    async def scenario():
        client = client_for(fake)
        for person in people:
            await client.remove_follower(igc.slim_user(person), sleep=clock.sleep)

    run(scenario())
    assert fake.lists["followers"] == []
    checks = [r.url.params["query"] for r in fake.requests if r.method == "GET" and r.url.params.get("query")]
    assert checks == ["f1", "f2"]  # أول عمليتين فقط يُتأكد منهما


def test_action_that_does_not_take_effect_is_reported():
    """إن تغيّرت نقطة الاتصال وردّ Instagram بـ ok دون أن يحذف شيئاً نكتشف ذلك بدل أن نعدّها نجاحاً."""
    person = user(1, "stays")
    fake = FakeInstagram(followers=[person], following=[])
    fake.override = lambda request: httpx.Response(200, json={"status": "ok"}) if request.method == "POST" else None
    with pytest.raises(igc.ApiError):
        run(client_for(fake).remove_follower(igc.slim_user(person), sleep=FakeTime().sleep))


def test_unfollow_still_following_is_an_error():
    person = user(1, "sticky")
    fake = FakeInstagram(followers=[], following=[person])
    fake.override = lambda request: (
        httpx.Response(200, json={"status": "ok", "friendship_status": {"following": True}}) if request.method == "POST" else None
    )
    with pytest.raises(igc.ApiError):
        run(client_for(fake).unfollow(igc.slim_user(person), sleep=FakeTime().sleep))


# ── حلقة التنفيذ ─────────────────────────────────────────────


def make_job(fake: FakeInstagram, mode: str, count: int) -> dict:
    targets = [igc.slim_user(u) for u in fake.lists[igc.MODE_LIST[mode]][:count]]
    state = igc.get_state({})
    state["job"] = igc.new_job(mode, targets, now=0.0)
    return state


def test_run_job_uses_the_chosen_delay_and_nothing_else():
    """الإعداد «5 ثوانٍ بلا استراحات ولا حدود»: ينتظر الفترة المختارة بين كل حسابين فقط."""
    fake = FakeInstagram(followers=[], following=[user(i, f"u{i}") for i in range(1, 31)])
    clock = FakeTime()
    state = make_job(fake, igc.MODE_UNFOLLOW, 30)
    limits = igc.Limits.from_settings({"delay": 5, "burst": 0, "pause": 0, "hourly": 0, "daily": 0})
    removed = []
    run(igc.run_job(state, client_for(fake), limits, on_success=removed.append, sleep=clock.sleep, clock=clock.clock, rng=random.Random(4)))
    job = state["job"]
    assert job["status"] == igc.STATUS_DONE and job["done"] == 30 and fake.lists["following"] == []
    assert len(clock.sleeps) == 29 and all(5.0 <= pause <= 6.25 for pause in clock.sleeps)
    assert [item["username"] for item in removed] == [f"u{i}" for i in range(1, 31)]
    assert job["events"][-1] == {"u": "u30", "ok": True} and len(job["events"]) == 30


def test_run_job_paces_and_respects_quota():
    fake = FakeInstagram(followers=[], following=[user(i, f"u{i}") for i in range(1, 8)])
    clock = FakeTime()
    state = make_job(fake, igc.MODE_UNFOLLOW, 7)
    updates = []

    async def notify(job):
        updates.append((job["done"], job["wait_reason"]))

    run(igc.run_job(state, client_for(fake), FAST, notify=notify, sleep=clock.sleep, clock=clock.clock, rng=random.Random(3)))
    job = state["job"]
    assert job["status"] == igc.STATUS_DONE and job["done"] == 7 and job["queue"] == [] and job["failed"] == []
    assert fake.lists["following"] == [] and len(fake.paths("POST")) == 7
    # استراحة طويلة بعد كل 3 عمليات، وانتظار الحد (5 في الساعة) بعد العملية الخامسة
    assert clock.sleeps.count(100.0) == 2
    assert (1, igc.WAIT_DELAY) in updates and (3, igc.WAIT_BURST) in updates and (5, igc.WAIT_QUOTA) in updates
    log = sorted(state["log"])
    assert all(sum(1 for ts in log if 0 <= ts - start < 3600) <= FAST.hourly_cap for start in log)
    assert job["wait_until"] is None and job["wait_reason"] is None


def test_run_job_daily_cap_spreads_over_days():
    fake = FakeInstagram(followers=[user(i, f"f{i}") for i in range(1, 12)], following=[])
    clock = FakeTime()
    state = make_job(fake, igc.MODE_REMOVE, 11)
    start = clock.now
    run(igc.run_job(state, client_for(fake), FAST, sleep=clock.sleep, clock=clock.clock, rng=random.Random(5)))
    assert state["job"]["status"] == igc.STATUS_DONE and state["job"]["done"] == 11
    assert clock.now - start > 86400  # 11 عملية بحد 8 يومياً ← تمتد لليوم التالي
    log = sorted(state["log"])
    assert all(sum(1 for ts in log if 0 <= ts - first < 86400) <= FAST.daily_cap for first in log)


def test_run_job_stops_immediately_when_instagram_blocks():
    fake = FakeInstagram(followers=[], following=[user(i, f"u{i}") for i in range(1, 6)])
    clock = FakeTime()
    state = make_job(fake, igc.MODE_UNFOLLOW, 5)
    posts = {"count": 0}

    def override(request):
        if request.method == "POST":
            posts["count"] += 1
            if posts["count"] == 3:
                return httpx.Response(400, json={"message": "feedback_required", "spam": True, "status": "fail"})
        return None

    fake.override = override
    run(igc.run_job(state, client_for(fake), FAST, sleep=clock.sleep, clock=clock.clock, rng=random.Random(2)))
    job = state["job"]
    assert job["status"] == igc.STATUS_BLOCKED and job["done"] == 2 and len(job["queue"]) == 3
    assert posts["count"] == 3  # لا محاولة بعد التحذير
    assert state["blocked_until"] == pytest.approx(clock.now + FAST.block_cooldown)
    assert "feedback_required" in state["blocked_reason"]


def test_run_job_stops_on_dead_session():
    fake = FakeInstagram(followers=[], following=[user(1, "a"), user(2, "b")])
    state = make_job(fake, igc.MODE_UNFOLLOW, 2)
    fake.override = lambda request: (
        httpx.Response(302, headers={"location": "https://www.instagram.com/accounts/login/"}) if request.method == "POST" else None
    )
    clock = FakeTime()
    run(igc.run_job(state, client_for(fake), FAST, sleep=clock.sleep, clock=clock.clock))
    assert state["job"]["status"] == igc.STATUS_SESSION and state["job"]["done"] == 0
    assert state["blocked_until"] == 0.0  # مشكلة الجلسة ليست تحذيراً ← لا تهدئة


def test_run_job_stops_after_consecutive_failures():
    fake = FakeInstagram(followers=[], following=[user(i, f"u{i}") for i in range(1, 7)])
    state = make_job(fake, igc.MODE_UNFOLLOW, 6)
    fake.override = lambda request: httpx.Response(500, text="oops") if request.method == "POST" else None
    clock = FakeTime()
    run(igc.run_job(state, client_for(fake), FAST, sleep=clock.sleep, clock=clock.clock, rng=random.Random(1)))
    job = state["job"]
    assert job["status"] == igc.STATUS_FAILED and job["done"] == 0
    assert job["failed"] == ["u1", "u2", "u3"] and len(job["queue"]) == 3  # توقف بعد 3 أخطاء متتالية
    assert [event["ok"] for event in job["events"]] == [False, False, False]


def test_run_job_resumes_from_saved_queue():
    """محاكاة إيقاف ثم إكمال: العملية تُستأنف من الطابور المحفوظ دون تكرار ما تم."""
    fake = FakeInstagram(followers=[], following=[user(i, f"u{i}") for i in range(1, 5)])
    state = make_job(fake, igc.MODE_UNFOLLOW, 4)
    clock = FakeTime()
    limits = igc.Limits(action_delay=(1.0, 1.0), burst_size=0, hourly_cap=0, daily_cap=0)

    async def interrupted():
        calls = {"n": 0}

        async def stop_after_two(seconds):
            calls["n"] += 1
            if calls["n"] == 2:
                raise asyncio.CancelledError
            await clock.sleep(seconds)

        with pytest.raises(asyncio.CancelledError):
            await igc.run_job(state, client_for(fake), limits, sleep=stop_after_two, clock=clock.clock)

    run(interrupted())
    job = state["job"]
    assert job["done"] == 2 and [t["username"] for t in job["queue"]] == ["u3", "u4"]

    before = len(clock.sleeps)
    run(igc.run_job(state, client_for(fake), limits, warmup=True, sleep=clock.sleep, clock=clock.clock))
    assert job["status"] == igc.STATUS_DONE and job["done"] == 4
    assert len(clock.sleeps) - before == 2  # فترة قبل أول عملية بعد الإكمال + فترة بين الحسابين
    assert fake.paths("POST") == [f"/api/v1/friendships/destroy/{i}/" for i in (1, 2, 3, 4)]


def test_register_block_cooldowns():
    state = igc.get_state({})
    limits = igc.Limits()
    igc.register_block(state, igc.ApiError("x"), limits, 100.0)
    assert state["blocked_until"] == 0.0
    igc.register_block(state, igc.ThrottledError("slow"), limits, 100.0)
    assert state["blocked_until"] == 100.0 + limits.throttle_cooldown
    igc.register_block(state, igc.BlockedError("stop"), limits, 100.0)
    assert state["blocked_until"] == 100.0 + limits.block_cooldown and state["blocked_reason"] == "stop"


def test_job_is_plain_json():
    fake = FakeInstagram(followers=[], following=[user(1, "a")])
    state = make_job(fake, igc.MODE_UNFOLLOW, 1)
    assert json.loads(json.dumps(state["job"])) == state["job"]


def test_demo_account_shape():
    fake = demo_instagram()
    followers = {u["pk"] for u in fake.lists["followers"]}
    following = {u["pk"] for u in fake.lists["following"]}
    assert len(followers) == 150 and len(following) == 90
    assert len(following - followers) == 42 and len(followers & following) == 48
