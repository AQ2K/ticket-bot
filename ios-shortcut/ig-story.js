// السكربت الذي يشغّله اختصار «ستوري إنستا» داخل صفحة إنستقرام في سفاري.
// يرجّع سطراً لكل ملف، ثم سطر تشخيص يبدأ بـ @@:
//   in/out  مسجّل دخول أم لا (كعكة ds_user_id)
//   أرقام   حالات ردود الطلبات · h طُلبت الصفحة لمعرفة رقم الحساب · w طُلب ملف الحساب
//   nN      عدد عناصر الستوري · all لم يُعرف العنصر المفتوح فأُخذ الكل
//   dom     أُخذ من عناصر الصفحة · blob المقطع المعروض لا رابط مباشراً له
(async function () {
  var out = [], dbg = [], done = false;
  function finish() {
    if (done) return;
    done = true;
    completion(out.join("\n") + "\n@@" + dbg.join(",").replace(/http/g, "h_ttp"));
  }
  setTimeout(finish, 9000);
  try {
    if (!/(^|\.)instagram\.com$/.test(location.hostname)) { dbg.push("nohost"); finish(); return; }
    dbg.push(/ds_user_id=\d/.test(document.cookie) ? "in" : "out");
    var html = document.documentElement.innerHTML;
    var app = html.match(/"X-IG-App-ID":"(\d+)"/);
    var H = { "X-IG-App-ID": app ? app[1] : "1217981644879628", "X-Requested-With": "XMLHttpRequest" };
    var get = async function (u) {
      var r = await fetch(u, { headers: H, credentials: "include" });
      dbg.push(r.status);
      return await r.text();
    };
    var p = location.pathname, reel = "", pk = "";
    var m = p.match(/\/stories\/highlights\/(\d+)/);
    if (m) reel = "highlight:" + m[1];
    var s = p.match(/^\/s\/([A-Za-z0-9+\/=_-]+)/);
    if (!reel && s) {
      try {
        var hm = atob(s[1].replace(/-/g, "+").replace(/_/g, "/")).match(/^highlight:\d+/);
        if (hm) reel = hm[0];
      } catch (e) {}
    }
    var smi = (new URLSearchParams(location.search).get("story_media_id") || "").match(/^(\d+)_(\d+)/);
    if (smi) { pk = smi[1]; if (!reel) reel = smi[2]; }
    var u = p.match(/\/stories\/([^\/]+)\/?(\d+)?/);
    if (u && u[1] !== "highlights") {
      if (u[2]) pk = u[2];
      if (!reel) {
        var a = html.match(/StoriesPage_(\d+)/);
        if (!a) { try { dbg.push("h"); a = (await get(p)).match(/StoriesPage_(\d+)/); } catch (e) { dbg.push("eh"); } }
        if (!a) {
          try {
            dbg.push("w");
            var w = JSON.parse(await get("/api/v1/users/web_profile_info/?username=" + encodeURIComponent(u[1])));
            a = [0, String(w.data.user.id)];
          } catch (e) { dbg.push("ew"); }
        }
        if (a) reel = a[1];
      }
    }
    if (reel) {
      try {
        var t = await get("/api/v1/feed/reels_media/?reel_ids=" + encodeURIComponent(reel));
        var j = JSON.parse(t.replace(/"pk":(\d+)/g, "\"pk\":\"$1\""));
        var R = (j.reels && j.reels[reel]) || (j.reels_media && j.reels_media[0]) || {};
        var items = R.items || [];
        dbg.push("n" + items.length);
        var pick = items.filter(function (it) {
          return pk && (String(it.pk) === pk || String(it.id || "").split("_")[0] === pk);
        });
        if (!pick.length) { pick = items; if (pk && items.length) dbg.push("all"); }
        pick.slice(0, 30).forEach(function (it) {
          var v = it.video_versions && it.video_versions[0] && it.video_versions[0].url;
          var c = it.image_versions2 && it.image_versions2.candidates && it.image_versions2.candidates[0] && it.image_versions2.candidates[0].url;
          if (v || c) out.push(v || c);
        });
      } catch (e) { dbg.push("er:" + e); }
    } else dbg.push("noreel");
    if (!out.length) {
      try {
        var vid = document.querySelector("video");
        var src = vid ? (vid.currentSrc || vid.src || "") : "";
        var so = vid ? vid.querySelector("source") : null;
        if (!/^https?:/.test(src) && so && /^https?:/.test(so.src || "")) src = so.src;
        if (/^https?:/.test(src)) out.push(src);
        else if (vid) dbg.push("blob");
        else {
          var best = "", area = 0;
          document.querySelectorAll("img").forEach(function (i) {
            var x = i.currentSrc || i.src || "", ar = i.naturalWidth * i.naturalHeight;
            if (/cdninstagram|fbcdn/.test(x) && i.naturalWidth >= 400 && ar > area) { best = x; area = ar; }
          });
          if (best) out.push(best);
        }
        dbg.push("dom" + out.length);
      } catch (e) { dbg.push("ed"); }
    }
  } catch (e) { dbg.push("e:" + e); }
  finish();
})();
