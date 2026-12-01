"""اختبارات تصفية Instagram — كلها بمحاكاة (httpx.MockTransport)، لا يُرسل أي طلب حقيقي."""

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

SESSION = "111%3Aabcdef%3A7%3Axyz"
HOME_HTML = (
    '<html>["DTSGInitialData",[],{"token":"DTSG_TOKEN"},258]'
    '{"client_revision":1012345678}"csrf_token":"HTML_CSRF"</html>'
)
FAST = igc.Limits(
    action_delay=(1.0, 1.0), burst_size=(3, 3), burst_pause=(100.0, 100.0), hourly_cap=5, daily_cap=8,
    scan_delay=(1.0, 1.0), scan_burst_pause=(5.0, 5.0), scan_retry_pause=10.0, deep_delay=(1.0, 1.0),
)


def user(pk: int, username: str, **extra) -> dict:
    return {"pk": pk, "username": username, "full_name": extra.pop("full_name", "Some Name"),
            "profile_pic_url": "https://cdn/x.jpg", **extra}


class FakeInstagram:
    """خادم Instagram وهمي: قوائم متابعين/متابَعين مقسّمة لصفحات + نقاط الإلغاء والحذف."""

    def __init__(self, followers: list[dict], following: list[dict], page_size: int = 2) -> None:
        self.lists = {"followers": list(followers), "following": list(following)}
        self.page_size = page_size
        self.requests: list[httpx.Request] = []
        self.override = None  # دالة تُرجع ردّاً بديلاً (لمحاكاة الأخطاء)
        self.set_csrf_cookie = True
        self.destroy_reports_status = True

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.override:
            response = self.override(request)
            if response is not None:
                return response
        path = request.url.path
        if path == "/":
            headers = {"set-cookie": "csrftoken=COOKIE_CSRF; Domain=.instagram.com; Path=/"} if self.set_csrf_cookie else {}
            return httpx.Response(200, text=HOME_HTML, headers=headers)
        parts = path.strip("/").split("/")
        if path.startswith("/api/v1/friendships/111/"):
            kind = parts[4]
            query = request.url.params.get("query")
            items = self.lists[kind]
            if query is not None:
                return httpx.Response(200, json={"users": [u for u in items if u["username"] == query], "status": "ok"})
            start = int(request.url.params.get("max_id") or 0)
            chunk = items[start : start + self.page_size]
            body = {"users": chunk, "status": "ok"}
            if start + self.page_size < len(items):
                body["next_max_id"] = str(start + self.page_size)
            return httpx.Response(200, json=body)
        if path.startswith("/api/v1/friendships/destroy/"):
            target = int(parts[4])
            self.lists["following"] = [u for u in self.lists["following"] if u["pk"] != target]
            body = {"status": "ok"}
            if self.destroy_reports_status:
                body["friendship_status"] = {"following": False, "outgoing_request": False}
            return httpx.Response(200, json=body)
        if path.startswith("/api/v1/web/friendships/") and path.endswith("/remove_follower/"):
            target = int(parts[4])
            self.lists["followers"] = [u for u in self.lists["followers"] if u["pk"] != target]
            return httpx.Response(200, json={"status": "ok"})
        if path == "/api/v1/users/web_profile_info/":
            return httpx.Response(200, json={"data": {"user": {
                "edge_owner_to_timeline_media": {"count": 0}, "edge_followed_by": {"count": 3}, "edge_follow": {"count": 4000},
            }}, "status": "ok"})
        return httpx.Response(404, text="not found")

    def client(self) -> igc.InstagramClient:
        return igc.InstagramClient(SESSION, transport=httpx.MockTransport(self.handler))

    def paths(self, method: str) -> list[str]:
        return [r.url.path for r in self.requests if r.method == method]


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
    assert igc.viewer_id_from_session(SESSION) == "111"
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


def test_parse_api_response_ok_and_escaping():
    assert igc.parse_api_response(200, "", 'for (;;);{"status":"ok","users":[]}') == {"status": "ok", "users": []}
    with pytest.raises(igc.ApiError) as info:
        igc.parse_api_response(400, "", '{"message":"<b>bad</b>","status":"fail"}')
    assert "<b>" not in str(info.value) and "&lt;b&gt;" in str(info.value)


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


def test_estimate_seconds_respects_daily_cap():
    limits = igc.Limits()
    assert igc.estimate_seconds(0, limits) == 0
    assert igc.estimate_seconds(10, limits) == pytest.approx(10 * limits.seconds_per_action)
    assert igc.estimate_seconds(120, limits) < 86400
    assert igc.estimate_seconds(121, limits) > 86400
    assert limits.seconds_per_action >= 3600 / limits.hourly_cap


def test_fake_scoring_and_candidates():
    slim = igc.slim_user
    ghost = slim(user(1, "user83746251", full_name="", has_anonymous_profile_picture=True))
    real = slim(user(2, "ahmed.ali", full_name="Ahmed Ali"))
    nopic = slim(user(3, "sara_k", profile_pic_url="https://cdn/44884218_345707102882519_2446069589734326272_n.jpg"))
    friend = slim(user(4, "bot12345", full_name="", has_anonymous_profile_picture=True))
    star = slim(user(5, "x9999999", full_name="", has_anonymous_profile_picture=True, is_verified=True))
    kept = slim(user(6, "zzz000111", full_name="", has_anonymous_profile_picture=True))

    assert set(igc.fake_signals(ghost)) == {"nopic", "digits", "noname"} and igc.fake_score(igc.fake_signals(ghost)) == 4
    assert igc.fake_signals(real) == []
    assert igc.fake_signals(nopic) == ["nopic"]

    followers = {u["id"]: u for u in (ghost, real, nopic, friend, star, kept)}
    following = {friend["id"]: friend}
    found = igc.fake_candidates(followers, following, whitelist={kept["id"]})
    # نستثني: الحقيقي (درجة 0)، من أتابعه، الموثّق، والمستثنى — والترتيب بالدرجة
    assert [c["username"] for c in found] == ["user83746251", "sara_k"]
    assert igc.default_selection(igc.MODE_REMOVE, found) == {ghost["id"]}

    # الفحص الأدق: حساب ينشر ونسبته طبيعية تنزل درجته، والوهمي ترتفع
    found[1]["counts"] = {"posts": 12, "followers": 300, "following": 280}
    igc.rescore(found[1])
    assert found[1]["score"] == 0 and "active" in found[1]["signals"]
    found[0]["counts"] = {"posts": 0, "followers": 5, "following": 4200}
    igc.rescore(found[0])
    assert found[0]["score"] == 8


def test_unfollow_candidates_and_default_selection():
    a, b, c = (igc.slim_user(user(i, n)) for i, n in ((1, "a"), (2, "b"), (3, "c")))
    star = igc.slim_user(user(4, "nasa", is_verified=True))
    following = {u["id"]: u for u in (a, b, c, star)}
    followers = {a["id"]: a}
    found = igc.unfollow_candidates(followers, following, whitelist={c["id"]})
    assert [u["username"] for u in found] == ["b", "nasa"]
    # الحسابات الموثّقة (مشاهير/شركات) لا تُحدَّد تلقائياً
    assert igc.default_selection(igc.MODE_UNFOLLOW, found) == {b["id"]}


# ── العميل ───────────────────────────────────────────────────


def test_fetch_list_paginates_with_web_headers():
    fake = FakeInstagram(followers=[], following=[user(i, f"u{i}") for i in range(1, 6)])
    clock = FakeTime()

    async def scenario():
        client = fake.client()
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
    assert home.url.path == "/" and "sessionid=111%3Aabcdef%3A7%3Axyz" in home.headers["cookie"]
    assert first.headers["x-ig-app-id"] == "936619743392459"
    assert first.headers["x-csrftoken"] == "COOKIE_CSRF" and "csrftoken=COOKIE_CSRF" in first.headers["cookie"]
    assert first.url.params["search_surface"] == "follow_list_page"


def test_fetch_list_stops_at_max_list():
    fake = FakeInstagram(followers=[user(i, f"u{i}") for i in range(1, 9)], following=[])
    clock = FakeTime()

    async def scenario():
        client = fake.client()
        limits = igc.Limits(max_list=4, scan_delay=(1.0, 1.0))
        return await client.fetch_list("followers", limits, sleep=clock.sleep)

    users, complete = run(scenario())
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

    async def scenario():
        return await fake.client().fetch_list("followers", FAST, sleep=clock.sleep, rng=random.Random(1))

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
        run(fake.client().ensure_started())


def test_csrf_falls_back_to_html_token():
    fake = FakeInstagram([], [user(1, "a")])
    fake.set_csrf_cookie = False

    async def scenario():
        client = fake.client()
        await client.fetch_list("following", FAST)

    run(scenario())
    request = fake.requests[1]
    assert request.headers["x-csrftoken"] == "HTML_CSRF" and "csrftoken=HTML_CSRF" in request.headers["cookie"]


def test_unfollow_sends_web_form_and_trusts_friendship_status():
    target = user(7, "target")
    fake = FakeInstagram(followers=[], following=[target])
    clock = FakeTime()
    run(fake.client().unfollow(igc.slim_user(target), sleep=clock.sleep))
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
        client = fake.client()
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

    def override(request):
        if request.method == "POST":
            return httpx.Response(200, json={"status": "ok"})  # لا يحذف شيئاً
        return None

    fake.override = override
    with pytest.raises(igc.ApiError):
        run(fake.client().remove_follower(igc.slim_user(person), sleep=FakeTime().sleep))


def test_unfollow_still_following_is_an_error():
    person = user(1, "sticky")
    fake = FakeInstagram(followers=[], following=[person])
    fake.override = lambda request: (
        httpx.Response(200, json={"status": "ok", "friendship_status": {"following": True}}) if request.method == "POST" else None
    )
    with pytest.raises(igc.ApiError):
        run(fake.client().unfollow(igc.slim_user(person), sleep=FakeTime().sleep))


# ── حلقة التنفيذ ─────────────────────────────────────────────


def make_job(fake: FakeInstagram, mode: str, count: int) -> tuple[dict, list[dict]]:
    kind = "following" if mode == igc.MODE_UNFOLLOW else "followers"
    targets = [igc.slim_user(u) for u in fake.lists[kind][:count]]
    state = igc.get_state({})
    state["job"] = igc.new_job(mode, targets, chat_id=1, now=0.0)
    return state, targets


def test_run_job_paces_and_respects_quota():
    fake = FakeInstagram(followers=[], following=[user(i, f"u{i}") for i in range(1, 8)])
    clock = FakeTime()
    state, _ = make_job(fake, igc.MODE_UNFOLLOW, 7)
    updates = []

    async def notify(job):
        updates.append((job["done"], job["wait_reason"]))

    async def scenario():
        await igc.run_job(state, fake.client(), FAST, notify=notify, sleep=clock.sleep, clock=clock.clock, rng=random.Random(3))

    run(scenario())
    job = state["job"]
    assert job["status"] == igc.STATUS_DONE and job["done"] == 7 and job["queue"] == [] and job["failed"] == []
    assert fake.lists["following"] == []
    assert len(fake.paths("POST")) == 7
    # استراحة طويلة بعد كل 3 عمليات، وانتظار الحد (5 في الساعة) بعد العملية الخامسة
    assert clock.sleeps.count(100.0) == 2
    assert (5, igc.WAIT_QUOTA) in updates and (3, igc.WAIT_BURST) in updates
    # لا تتجاوز العمليات الحد في أي ساعة
    log = sorted(state["log"])
    assert all(sum(1 for ts in log if 0 <= ts - start < 3600) <= FAST.hourly_cap for start in log)
    assert job["wait_until"] is None


def test_run_job_daily_cap_spreads_over_days():
    fake = FakeInstagram(followers=[user(i, f"f{i}") for i in range(1, 12)], following=[])
    clock = FakeTime()
    state, _ = make_job(fake, igc.MODE_REMOVE, 11)

    async def scenario():
        await igc.run_job(state, fake.client(), FAST, sleep=clock.sleep, clock=clock.clock, rng=random.Random(5))

    start = clock.now
    run(scenario())
    assert state["job"]["status"] == igc.STATUS_DONE and state["job"]["done"] == 11
    assert clock.now - start > 86400  # 11 عملية بحد 8 يومياً ← تمتد لليوم التالي
    log = sorted(state["log"])
    assert all(sum(1 for ts in log if 0 <= ts - first < 86400) <= FAST.daily_cap for first in log)


def test_run_job_stops_immediately_when_instagram_blocks():
    fake = FakeInstagram(followers=[], following=[user(i, f"u{i}") for i in range(1, 6)])
    clock = FakeTime()
    state, _ = make_job(fake, igc.MODE_UNFOLLOW, 5)
    posts = {"count": 0}

    def override(request):
        if request.method == "POST":
            posts["count"] += 1
            if posts["count"] == 3:
                return httpx.Response(400, json={"message": "feedback_required", "spam": True, "status": "fail"})
        return None

    fake.override = override

    async def scenario():
        await igc.run_job(state, fake.client(), FAST, sleep=clock.sleep, clock=clock.clock, rng=random.Random(2))

    run(scenario())
    job = state["job"]
    assert job["status"] == igc.STATUS_BLOCKED and job["done"] == 2 and len(job["queue"]) == 3
    assert posts["count"] == 3  # لا محاولة بعد التحذير
    assert state["blocked_until"] == pytest.approx(clock.now + FAST.block_cooldown)
    assert "feedback_required" in state["blocked_reason"]


def test_run_job_stops_on_dead_session():
    fake = FakeInstagram(followers=[], following=[user(1, "a"), user(2, "b")])
    state, _ = make_job(fake, igc.MODE_UNFOLLOW, 2)
    fake.override = lambda request: (
        httpx.Response(302, headers={"location": "https://www.instagram.com/accounts/login/"}) if request.method == "POST" else None
    )
    clock = FakeTime()
    run(igc.run_job(state, fake.client(), FAST, sleep=clock.sleep, clock=clock.clock))
    assert state["job"]["status"] == igc.STATUS_SESSION and state["job"]["done"] == 0
    assert state["blocked_until"] == 0.0  # مشكلة الجلسة ليست تحذيراً ← لا تهدئة


def test_run_job_stops_after_consecutive_failures():
    fake = FakeInstagram(followers=[], following=[user(i, f"u{i}") for i in range(1, 7)])
    state, _ = make_job(fake, igc.MODE_UNFOLLOW, 6)
    fake.override = lambda request: httpx.Response(500, text="oops") if request.method == "POST" else None
    clock = FakeTime()
    run(igc.run_job(state, fake.client(), FAST, sleep=clock.sleep, clock=clock.clock, rng=random.Random(1)))
    job = state["job"]
    assert job["status"] == igc.STATUS_FAILED and job["done"] == 0
    assert job["failed"] == ["u1", "u2", "u3"] and len(job["queue"]) == 3  # توقف بعد 3 أخطاء متتالية


def test_run_job_resumes_from_saved_queue():
    """محاكاة إعادة تشغيل البوت: العملية تُستأنف من الطابور المحفوظ دون تكرار ما تم."""
    fake = FakeInstagram(followers=[], following=[user(i, f"u{i}") for i in range(1, 5)])
    state, _ = make_job(fake, igc.MODE_UNFOLLOW, 4)
    clock = FakeTime()
    limits = igc.Limits(action_delay=(1.0, 1.0), burst_size=(50, 50), hourly_cap=50, daily_cap=50)

    async def interrupted():
        calls = {"n": 0}

        async def stop_after_two(seconds):
            calls["n"] += 1
            if calls["n"] == 2:
                raise asyncio.CancelledError
            await clock.sleep(seconds)

        with pytest.raises(asyncio.CancelledError):
            await igc.run_job(state, fake.client(), limits, sleep=stop_after_two, clock=clock.clock)

    run(interrupted())
    job = state["job"]
    assert job["status"] == igc.STATUS_RUNNING and job["done"] == 2 and [t["username"] for t in job["queue"]] == ["u3", "u4"]

    run(igc.run_job(state, fake.client(), limits, warmup=True, sleep=clock.sleep, clock=clock.clock))
    assert job["status"] == igc.STATUS_DONE and job["done"] == 4
    posted = [p for p in fake.paths("POST")]
    assert posted == [f"/api/v1/friendships/destroy/{i}/" for i in (1, 2, 3, 4)]


def test_deep_check_rescores_top_candidates():
    people = [user(i, f"user{i}0000", full_name="", has_anonymous_profile_picture=True) for i in range(1, 5)]
    fake = FakeInstagram(followers=people, following=[])
    candidates = igc.fake_candidates({str(p["pk"]): igc.slim_user(p) for p in people}, {}, set())
    clock = FakeTime()
    limits = igc.Limits(deep_limit=2, deep_delay=(1.0, 1.0))

    async def scenario():
        client = fake.client()
        await client.ensure_started()
        return await igc.deep_check(client, candidates, limits, sleep=clock.sleep)

    assert run(scenario()) == 2
    assert [c.get("counts") is not None for c in candidates] == [True, True, False, False]
    assert candidates[0]["score"] == 8 and {"noposts", "massfollow"} <= set(candidates[0]["signals"])
    assert clock.sleeps == [1.0]


def test_register_block_cooldowns():
    state = igc.get_state({})
    limits = igc.Limits()
    igc.register_block(state, igc.ApiError("x"), limits, 100.0)
    assert state["blocked_until"] == 0.0
    igc.register_block(state, igc.ThrottledError("slow"), limits, 100.0)
    assert state["blocked_until"] == 100.0 + limits.throttle_cooldown
    igc.register_block(state, igc.BlockedError("stop"), limits, 100.0)
    assert state["blocked_until"] == 100.0 + limits.block_cooldown and state["blocked_reason"] == "stop"


def test_state_survives_pickle():
    import pickle

    fake = FakeInstagram(followers=[], following=[user(1, "a")])
    state, _ = make_job(fake, igc.MODE_UNFOLLOW, 1)
    state["whitelist"].add("5")
    assert pickle.loads(pickle.dumps(state)) == state
    assert json.dumps(state["job"])  # أنواع بسيطة فقط
