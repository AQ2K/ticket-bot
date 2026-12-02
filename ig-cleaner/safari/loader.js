/*
 * 🔖 محمّل الإشارة المرجعية — قصير عمداً
 * =======================================
 * حقل عنوان الإشارة في سفاري لا يحتمل لصق كود الأداة كاملاً (عشرات آلاف الأحرف)، فتحمل الإشارة
 * هذا المحمّل الصغير فقط: أول مرة يعرض مربعاً تلصق فيه كود الأداة (dist/tool.txt) مرة واحدة،
 * يحفظه في localStorage لمتصفحك على instagram.com، ثم يشغّله. بعدها ضغطة الإشارة تشغّل الأداة مباشرة.
 * التشغيل عبر عنصر script بعنوان blob: لأن سياسة أمان Instagram تسمح به وتمنع eval.
 */
(() => {
  if (window.__igCleaner) {
    window.__igCleaner.show();
    return;
  }
  if (!/(^|\.)instagram\.com$/i.test(location.hostname)) {
    alert("افتح instagram.com في سفاري وسجّل الدخول، ثم اضغط الإشارة من هناك.");
    return;
  }
  const KEY = "igCleaner.code";
  const run = (code) => {
    const script = document.createElement("script");
    script.src = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
    script.onerror = () => alert("تعذّر تشغيل الكود هنا — استخدم طريقة الاختصارات.");
    document.documentElement.appendChild(script);
  };
  let saved = null;
  try {
    saved = localStorage.getItem(KEY);
  } catch (error) {
    saved = null;
  }
  if (saved) {
    run(saved);
    return;
  }
  if (document.getElementById("igc-paste")) return;
  const make = (tag, text, css) => {
    const node = document.createElement(tag);
    node.textContent = text;
    node.style.cssText = css;
    return node;
  };
  const button = "padding:14px;border:0;border-radius:10px;font:600 17px -apple-system,sans-serif;";
  const box = make("div", "", "position:fixed;inset:0;z-index:2147483647;background:#fff;color:#111;direction:rtl;display:flex;flex-direction:column;gap:12px;padding:max(20px,env(safe-area-inset-top)) 20px max(20px,env(safe-area-inset-bottom));font:16px -apple-system,sans-serif");
  box.id = "igc-paste";
  const area = make("textarea", "", "flex:1;min-height:0;direction:ltr;font:12px monospace;color:#111;background:#f3f3f3;border:1px solid #999;border-radius:8px;padding:8px");
  const go = make("button", "تشغيل", button + "background:#2f6fed;color:#fff");
  const cancel = make("button", "إلغاء", button + "background:#e6e6e6;color:#111");
  go.onclick = () => {
    const code = area.value.trim();
    if (!code.includes("__igCleaner")) {
      alert("هذا ليس كود الأداة — انسخه من زر «نسخ كود الأداة» ثم الصقه هنا.");
      return;
    }
    try {
      localStorage.setItem(KEY, code);
    } catch (error) {
      // التخزين معطّل (تصفح خاص) — نشغّل الآن وسيُطلب اللصق في المرة القادمة
    }
    box.remove();
    run(code);
  };
  cancel.onclick = () => box.remove();
  box.append(make("b", "الصق كود الأداة في المربع ثم اضغط «تشغيل» (مرة واحدة فقط):", ""), area, go, cancel);
  document.documentElement.appendChild(box);
})();
