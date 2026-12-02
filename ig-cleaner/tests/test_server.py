"""اختبارات السيرفر المحلي عبر HTTP حقيقي على منفذ مؤقت — و Instagram محاكاة."""

from __future__ import annotations

import contextlib
import http.client
import json
import re
import stat
import sys
import threading
import time
from pathlib import Path

import httpx
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import ig_cleaner as igc  # noqa: E402
import server as srv  # noqa: E402
from demo import DEMO_SESSION, FakeInstagram, user  # noqa: E402

QUICK = igc.Limits(action_delay=(0.01, 0.01), burst_size=0, hourly_cap=0, daily_cap=0)
SLOW = igc.Limits(action_delay=(30.0, 30.0), burst_size=0, hourly_cap=0, daily_cap=0)
QUICK_SCAN = igc.Limits(scan_delay=(0.0, 0.0), scan_burst_pause=(0.0, 0.0), scan_retry_pause=0.0)


class Running:
    """سيرفر يعمل على منفذ مؤقت + عميل HTTP يحمل رمز الصفحة."""

    def __init__(self, app: srv.CleanerApp, host: str = "127.0.0.1") -> None:
        self.app = app
        app.scan_limits = QUICK_SCAN
        self.server, self.url = srv.serve(app, host, 0)
        self.port = self.server.server_address[1]
        self.base = f"http://127.0.0.1:{self.port}"
        app.start()
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.http = httpx.Client(base_url=self.base, headers={"X-Token": app.token}, trust_env=False, timeout=10)

    def get(self, path: str) -> dict:
        response = self.http.get(path)
        assert response.status_code == 200, response.text
        return response.json()

    def post(self, path: str, body: dict | None = None, expect: int = 200) -> dict:
        response = self.http.post(path, json=body or {})
        assert response.status_code == expect, response.text
        return response.json()

    def state(self) -> dict:
        return self.get("/api/state")

    def wait(self, predicate, timeout: float = 5.0) -> dict:
        deadline = time.time() + timeout
        while True:
            state = self.state()
            if predicate(state):
                return state
            assert time.time() < deadline, f"timed out; last state: {state}"
            time.sleep(0.02)

    def scan(self) -> dict:
        self.post("/api/scan")
        return self.wait(lambda s: s["scan"]["status"] in ("done", "error"))

    def close(self) -> None:
        self.http.close()
        self.server.shutdown()
        self.server.server_close()
        self.app.stop()


@pytest.fixture
def launch(tmp_path, monkeypatch):
    """مصنع: launch(fake, limits=QUICK, session=True, host=..., data=...) ← Running."""
    started: list[Running] = []
    current = {"limits": QUICK}
    monkeypatch.setattr(igc.Limits, "from_settings", classmethod(lambda cls, settings: current["limits"]))
    monkeypatch.delenv("IG_CLEAN_SESSIONID", raising=False)

    def factory(fake: FakeInstagram, *, limits=QUICK, session=True, host="127.0.0.1", data: Path | None = None, demo=False) -> Running:
        current["limits"] = limits
        app = srv.CleanerApp(data or tmp_path, transport=httpx.MockTransport(fake.handler), demo_session=DEMO_SESSION if demo else "")
        running = Running(app, host)
        started.append(running)
        if session and not demo and not app.saved_session:
            running.post("/api/session", {"sessionid": DEMO_SESSION})
        return running

    factory.set_limits = lambda limits: current.update(limits=limits)
    yield factory
    for running in started:
        with contextlib.suppress(Exception):
            running.close()


def people(prefix: str, ids) -> list[dict]:
    return [user(i, f"{prefix}{i}") for i in ids]


# ── الحماية ──────────────────────────────────────────────────


def test_api_requires_page_token_and_same_origin(launch):
    run = launch(FakeInstagram([], []))
    plain = httpx.Client(base_url=run.base, trust_env=False)
    assert plain.get("/api/state").status_code == 403
    assert plain.get("/api/state", headers={"X-Token": "wrong"}).status_code == 403
    assert plain.post("/api/scan", json={}, headers={"X-Token": "wrong"}).status_code == 403
    token = {"X-Token": run.app.token}
    assert plain.post("/api/scan/cancel", json={}, headers={**token, "Origin": "http://evil.example"}).status_code == 403
    assert plain.post("/api/scan/cancel", json={}, headers={**token, "Origin": run.base}).status_code == 200
    # اسم نطاق آخر يشير إلى 127.0.0.1 (DNS rebinding) يُرفض حتى للصفحة نفسها
    assert plain.get("/", headers={"Host": f"evil.example:{run.port}"}).status_code == 403
    assert plain.get("/api/state", headers={**token, "Host": f"evil.example:{run.port}"}).status_code == 403
    assert plain.get("/", headers={"Host": f"localhost:{run.port}"}).status_code == 200


def test_page_embeds_token_with_strict_headers(launch):
    run = launch(FakeInstagram([], []))
    response = httpx.get(run.base + "/", trust_env=False)
    assert response.status_code == 200 and f'const TOKEN = "{run.app.token}"' in response.text
    assert "default-src 'none'" in response.headers["content-security-policy"]
    assert response.headers["x-frame-options"] == "DENY" and response.headers["cache-control"] == "no-store"
    assert "__TOKEN__" not in response.text


def test_bad_requests(launch):
    run = launch(FakeInstagram([], []))
    assert run.http.get("/api/nope").status_code == 404
    assert run.http.post("/api/nope", json={}).status_code == 404
    assert run.http.post("/api/start", content=b"not json", headers={"Content-Type": "application/json"}).status_code == 400
    assert run.http.post("/api/start", content=b"[1,2]").status_code == 400
    # طلب يعلن حجماً أكبر من المسموح يُرفض قبل قراءة أي شيء منه
    connection = http.client.HTTPConnection("127.0.0.1", run.port, timeout=5)
    connection.putrequest("POST", "/api/start")
    connection.putheader("X-Token", run.app.token)
    connection.putheader("Content-Length", str(srv.MAX_BODY + 1))
    connection.endheaders()
    assert connection.getresponse().status == 413
    connection.close()


def test_network_mode_needs_the_printed_key(launch):
    run = launch(FakeInstagram([], []), host="0.0.0.0", session=False)
    key = re.search(r"\?key=([\w-]+)$", run.url).group(1)
    plain = httpx.Client(base_url=run.base, trust_env=False)
    token = {"X-Token": run.app.token}
    assert plain.get("/").status_code == 403
    assert plain.get("/?key=wrong").status_code == 403
    assert plain.get("/api/state", headers=token).status_code == 403  # الرمز وحده لا يكفي بدون المفتاح
    granted = plain.get(f"/?key={key}")
    assert granted.status_code == 303 and "HttpOnly" in granted.headers["set-cookie"]
    assert plain.get("/").status_code == 200  # الكوكي حُفظ في العميل
    assert plain.get("/api/state", headers=token).status_code == 200


# ── الجلسة والإعدادات ────────────────────────────────────────


def test_session_is_validated_saved_locally_and_never_sent_back(launch, tmp_path):
    run = launch(FakeInstagram([], []), session=False)
    assert run.state()["session"] == {"present": False, "viewer": "", "saved": False}
    assert "sessionid" in run.post("/api/session", {"sessionid": "garbage"}, expect=400)["error"]
    assert run.post("/api/scan", expect=400)["error"].startswith("أضف جلسة")

    secret = "111%3ASECRETVALUE%3A7%3Axyz"
    state = run.post("/api/session", {"sessionid": f'  sessionid={secret}; path=/ '})  # لصق بصيغة الكوكي كاملة
    assert state["session"] == {"present": True, "viewer": "111", "saved": True}
    for text in (json.dumps(state), run.http.get("/api/lists").text, httpx.get(run.base + "/", trust_env=False).text):
        assert "SECRETVALUE" not in text
    saved = tmp_path / "state.json"
    assert json.loads(saved.read_text(encoding="utf-8"))["sessionid"] == secret
    assert stat.S_IMODE(saved.stat().st_mode) == 0o600

    assert run.post("/api/session", {"sessionid": ""})["session"]["present"] is False


def test_settings_are_clamped_and_persist(launch, tmp_path):
    fake = FakeInstagram([], [])
    run = launch(fake)
    state = run.post("/api/settings", {"delay": 5, "burst": 0, "hourly": 0, "daily": 0})
    assert state["settings"] == {"delay": 5, "burst": 0, "pause": 300, "hourly": 0, "daily": 0}
    assert run.post("/api/settings", {"delay": 1, "pause": 99999})["settings"]["delay"] == 3
    run.close()
    again = launch(fake)
    assert again.state()["settings"] == {"delay": 3, "burst": 0, "pause": 7200, "hourly": 0, "daily": 0}
    assert again.state()["session"]["present"] is True


def test_demo_mode_has_no_real_session(launch):
    run = launch(FakeInstagram([], []), demo=True)
    assert run.state()["demo"] is True and run.state()["session"]["present"] is True
    assert run.post("/api/session", {"sessionid": DEMO_SESSION}, expect=400)


# ── الفحص والتنفيذ ───────────────────────────────────────────


def test_scan_lists_and_unfollow_flow(launch):
    following = people("u", range(1, 9)) + [user(50, "star", is_verified=True)]
    followers = people("u", (1, 2)) + [user(90, "user55512399", full_name="", has_anonymous_profile_picture=True)]
    fake = FakeInstagram(followers, following)
    run = launch(fake)
    assert run.post("/api/start", {"mode": "unfollow", "ids": ["3"]}, expect=400)["error"] == "افحص الحساب أولاً."

    state = run.scan()
    assert state["scan"]["status"] == "done" and (state["scan"]["following"], state["scan"]["followers"]) == (9, 3)
    lists = run.get("/api/lists")
    assert [u["username"] for u in lists["following"]] == [f"u{i}" for i in range(1, 9)] + ["star"]
    ghost = next(u for u in lists["followers"] if u["id"] == "90")
    assert ghost["suspect"] is True and set(ghost["signals"]) == {"nopic", "digits", "noname"}
    assert next(u for u in lists["followers"] if u["id"] == "1")["suspect"] is False

    run.post("/api/whitelist", {"id": "5", "on": True})
    assert run.post("/api/start", {"mode": "nope", "ids": ["3"]}, expect=400)
    assert "لم تحدد" in run.post("/api/start", {"mode": "unfollow", "ids": ["90", "5", "777"]}, expect=400)["error"]

    # المحمي (5)، من ليس في قائمة المتابَعين (90)، والمعرّف المجهول والمكرر — كلها تُتجاهل
    started = run.post("/api/start", {"mode": "unfollow", "ids": ["3", "4", "5", "6", "90", "777", "3"]})
    assert started["job"]["total"] == 3 and started["job"]["status"] == "running"
    done = run.wait(lambda s: s["job"]["status"] != "running")
    assert done["job"]["status"] == "done" and done["job"]["done"] == 3 and done["job"]["remaining"] == 0
    assert [e["u"] for e in done["job"]["events"]] == ["u3", "u4", "u6"]
    assert sorted(u["username"] for u in fake.lists["following"]) == ["star", "u1", "u2", "u5", "u7", "u8"]
    assert done["version"] > state["version"] and done["scan"]["following"] == 6
    assert sorted(u["id"] for u in run.get("/api/lists")["following"]) == ["1", "2", "5", "50", "7", "8"]
    assert done["quota"] == {"hour": 3, "day": 3}
    assert run.post("/api/dismiss")["job"] is None


def test_remove_followers_flow(launch):
    fake = FakeInstagram(people("f", range(1, 6)), people("f", (1,)))
    run = launch(fake)
    run.scan()
    run.post("/api/start", {"mode": "remove", "ids": ["2", "3", "4", "5"]})
    done = run.wait(lambda s: s["job"]["status"] != "running")
    assert done["job"]["status"] == "done" and done["job"]["done"] == 4
    assert [u["username"] for u in fake.lists["followers"]] == ["f1"]
    assert fake.paths("POST") == [f"/api/v1/web/friendships/{i}/remove_follower/" for i in (2, 3, 4, 5)]


def test_stop_then_resume(launch):
    fake = FakeInstagram([user(99, "fan")], people("u", range(1, 6)))
    run = launch(fake, limits=SLOW)
    run.scan()
    run.post("/api/start", {"mode": "unfollow", "ids": ["1", "2", "3", "4", "5"]})
    waiting = run.wait(lambda s: s["job"]["done"] == 1 and s["job"]["wait_reason"] == "delay")
    assert 0 < waiting["job"]["wait_until"] - waiting["now"] <= 30
    # أثناء التنفيذ: لا فحص، لا تنفيذ ثانٍ، لا تغيير للسرعة أو الجلسة
    for path, body in (("/api/scan", {}), ("/api/start", {"mode": "unfollow", "ids": ["2"]}),
                       ("/api/settings", {"delay": 3}), ("/api/session", {"sessionid": DEMO_SESSION}), ("/api/dismiss", {})):
        run.post(path, body, expect=409)

    stopped = run.post("/api/stop")
    assert stopped["job"]["status"] == "stopped" and stopped["job"]["remaining"] == 4 and stopped["job"]["wait_until"] is None
    assert len(fake.paths("POST")) == 1

    launch.set_limits(QUICK)
    run.post("/api/resume")
    done = run.wait(lambda s: s["job"]["status"] != "running")
    assert done["job"]["status"] == "done" and done["job"]["done"] == 5 and fake.lists["following"] == []
    assert run.post("/api/resume", expect=400)["error"] == "لا توجد عملية يمكن إكمالها."


def test_block_stops_job_and_starts_cooldown(launch):
    fake = FakeInstagram([user(99, "fan")], people("u", range(1, 6)))
    run = launch(fake)
    run.scan()
    posts = {"n": 0}

    def override(request):
        if request.method == "POST":
            posts["n"] += 1
            if posts["n"] == 2:
                return httpx.Response(429, json={"message": "rate limited"})
        return None

    fake.override = override
    run.post("/api/start", {"mode": "unfollow", "ids": ["1", "2", "3", "4"]})
    blocked = run.wait(lambda s: s["job"]["status"] != "running")
    assert blocked["job"]["status"] == "blocked" and blocked["job"]["done"] == 1 and blocked["job"]["remaining"] == 3
    assert blocked["cooldown"]["until"] > blocked["now"] + 23 * 3600 and "rate limited" in blocked["cooldown"]["reason"]
    assert posts["n"] == 2
    for path, body in (("/api/scan", {}), ("/api/resume", {}), ("/api/start", {"mode": "unfollow", "ids": ["3"]})):
        assert "تهدئة" in run.post(path, body, expect=409)["error"]
    assert posts["n"] == 2  # لا طلب واحد إلى Instagram خلال التهدئة


def test_scan_error_is_reported(launch):
    fake = FakeInstagram([], people("u", range(1, 4)))
    fake.override = lambda request: (
        httpx.Response(302, headers={"location": "https://www.instagram.com/accounts/login/"}) if "friendships" in request.url.path else None
    )
    run = launch(fake)
    state = run.scan()
    assert state["scan"]["status"] == "error" and "جلسة" in state["scan"]["error"]
    assert state["cooldown"]["until"] == 0  # جلسة منتهية ليست تحذيراً


# ── الحفظ بين مرات التشغيل ───────────────────────────────────


def test_job_survives_shutdown_and_waits_for_the_user(launch, tmp_path):
    fake = FakeInstagram([user(99, "fan")], people("u", range(1, 5)))
    run = launch(fake, limits=SLOW)
    run.scan()
    run.post("/api/start", {"mode": "unfollow", "ids": ["1", "2", "3", "4"]})
    run.wait(lambda s: s["job"]["done"] == 1)
    run.close()  # إغلاق السيرفر أثناء التنفيذ

    saved = json.loads((tmp_path / "state.json").read_text(encoding="utf-8"))
    assert saved["job"]["status"] == "stopped" and [t["id"] for t in saved["job"]["queue"]] == ["2", "3", "4"]
    assert len(saved["log"]) == 1

    launch.set_limits(QUICK)
    again = launch(fake)
    state = again.state()
    # لا يكمل من تلقاء نفسه بعد إعادة التشغيل
    assert state["job"]["status"] == "stopped" and state["job"]["remaining"] == 3 and state["quota"]["hour"] == 1
    time.sleep(0.1)
    assert len(fake.paths("POST")) == 1
    again.post("/api/resume")
    done = again.wait(lambda s: s["job"]["status"] != "running")
    assert done["job"]["done"] == 4 and fake.lists["following"] == []


def test_running_job_in_file_loads_as_stopped(tmp_path):
    job = igc.new_job(igc.MODE_UNFOLLOW, [{"id": "1", "username": "a"}], 0.0)
    job["wait_until"], job["wait_reason"] = 123.0, "delay"
    (tmp_path / "state.json").write_text(json.dumps({"sessionid": DEMO_SESSION, "job": job, "whitelist": ["9"]}), encoding="utf-8")
    app = srv.CleanerApp(tmp_path)
    loaded = app.state["job"]
    assert loaded["status"] == igc.STATUS_STOPPED and loaded["wait_until"] is None and loaded["queue"] == job["queue"]
    assert app.state["whitelist"] == {"9"} and app.saved_session == DEMO_SESSION


def test_corrupt_state_file_starts_fresh(tmp_path):
    (tmp_path / "state.json").write_text("{not json", encoding="utf-8")
    app = srv.CleanerApp(tmp_path)
    assert app.saved_session == "" and app.settings == igc.default_settings() and app.state["job"] is None
    assert (tmp_path / "state.bad.json").is_file()
