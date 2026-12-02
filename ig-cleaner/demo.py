"""
🎭 Instagram وهمي — لتجربة الواجهة بدون حساب (‎python server.py --demo‎) وللاختبارات.
======================================================================================
يقلّد نقاط الاتصال التي يستخدمها ‎ig_cleaner.py‎: الصفحة الرئيسية، قائمتا المتابِعين
والمتابَعين بصفحات، إلغاء المتابعة، وحذف متابع. لا يُرسل أي طلب إلى الإنترنت.
"""

from __future__ import annotations

import random
from collections.abc import Callable

import httpx

DEMO_SESSION = "111%3Ademo%3A1%3Ademo"  # رقم الحساب الوهمي = 111

HOME_HTML = (
    '<html>["DTSGInitialData",[],{"token":"DTSG_TOKEN"},258]'
    '{"client_revision":1012345678}"csrf_token":"HTML_CSRF"</html>'
)


def user(pk: int, username: str, **extra) -> dict:
    """حساب بالشكل الذي تُرجعه قوائم Instagram."""
    return {
        "pk": pk,
        "username": username,
        "full_name": extra.pop("full_name", "Some Name"),
        "profile_pic_url": "https://cdn.example/x.jpg",
        **extra,
    }


class FakeInstagram:
    """خادم Instagram وهمي يُستخدم كـ ‎httpx.MockTransport(fake.handler)‎."""

    def __init__(self, followers: list[dict], following: list[dict], page_size: int = 2) -> None:
        self.lists = {"followers": list(followers), "following": list(following)}
        self.page_size = page_size
        self.requests: list[httpx.Request] = []
        self.override: Callable[[httpx.Request], httpx.Response | None] | None = None  # لمحاكاة الأخطاء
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
            items = self.lists[parts[4]]
            query = request.url.params.get("query")
            if query is not None:
                return httpx.Response(200, json={"users": [u for u in items if u["username"] == query], "status": "ok"})
            start = int(request.url.params.get("max_id") or 0)
            body: dict = {"users": items[start : start + self.page_size], "status": "ok"}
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
        return httpx.Response(404, text="not found")

    def paths(self, method: str) -> list[str]:
        return [r.url.path for r in self.requests if r.method == method]


_FIRST = ("ahmed", "sara", "khalid", "noura", "fahad", "maha", "omar", "reem", "yousef", "dana", "salem", "hind")
_LAST = ("ali", "alotaibi", "hassan", "alajmi", "saleh", "almutairi", "nasser", "alrashidi")
_NAMES = ("أحمد علي", "سارة", "خالد العتيبي", "نورة", "فهد", "مها حسن", "عمر", "ريم", "يوسف", "دانة", "سالم", "هند")


def demo_instagram(seed: int = 7) -> FakeInstagram:
    """حساب تجريبي: 150 متابِعاً و90 متابَعاً — بينهم أصدقاء متبادلون، مشاهير لا يتابعونك، وحسابات وهمية."""
    rng = random.Random(seed)

    def person(pk: int) -> dict:
        handle = f"{rng.choice(_FIRST)}.{rng.choice(_LAST)}{rng.choice(('', '', '_', '1', '99'))}{pk % 97}"
        return user(pk, handle, full_name=rng.choice(_NAMES), is_private=rng.random() < 0.3)

    def bot(pk: int) -> dict:
        return user(pk, f"user{rng.randrange(10**7, 10**8)}", full_name="", has_anonymous_profile_picture=True)

    mutual = [person(1000 + i) for i in range(48)]
    fans = [person(2000 + i) for i in range(62)]  # يتابعونك ولا تتابعهم
    bots = [bot(3000 + i) for i in range(40)]  # متابعون يبدون وهميين
    strangers = [person(4000 + i) for i in range(34)]  # تتابعهم ولا يتابعونك
    stars = [
        user(5000 + i, name, full_name=title, is_verified=True)
        for i, (name, title) in enumerate(
            (("daily.news", "أخبار اليوم"), ("football.zone", "عالم الكرة"), ("tech.arabia", "تقنية"),
             ("travel.gulf", "سفر"), ("food.station", "مطبخ"), ("cars.world", "سيارات"),
             ("design.hub", "تصميم"), ("space.facts", "فضاء"))
        )
    ]
    followers = mutual + fans + bots
    following = mutual + strangers + stars
    rng.shuffle(followers)
    rng.shuffle(following)
    return FakeInstagram(followers, following, page_size=25)
