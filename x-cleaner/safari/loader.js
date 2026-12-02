/*
 * 🔖 محمّل الإشارة المرجعية لـ X — قصير عمداً
 * ===========================================
 * حقل عنوان الإشارة في المتصفح لا يحتمل لصق كود الأداة كاملاً، فتحمل الإشارة هذا المحمّل الصغير فقط:
 * أول مرة يعرض مربعاً تلصق فيه كود الأداة (dist/tool.txt) مرة واحدة، يحفظه في localStorage على x.com، ثم يشغّله.
 *
 * سياسة أمان X تمنع eval و blob: للسكربتات، لكنها تسمح بسكربت يحمل «nonce» الصفحة. فنقرأ الـ nonce من
 * سكربتات الصفحة ونضعه على سكربتنا الداخلي ليُسمح به. (الإشارة المرجعية تعمل في عالم الصفحة فيُقرأ الـ nonce.)
 */
(() => {
  if (window.__xCleaner) {
    window.__xCleaner.show();
    return;
  }
  if (!/(^|\.)(x|twitter)\.com$/i.test(location.hostname)) {
    alert("افتح x.com في المتصفح وسجّل الدخول، ثم شغّل الأداة من هناك.");
    return;
  }
  const KEY = "xCleaner.code";
  const run = (code) => {
    // nonce الصفحة محجوب كخاصية content، لكنه يُقرأ من خاصية IDL ‎.nonce‎ لسكربتات نفس الأصل
    let nonce = "";
    try {
      for (const node of document.querySelectorAll("script")) {
        if (node.nonce) {
          nonce = node.nonce;
          break;
        }
      }
    } catch (error) {
      nonce = "";
    }
    const script = document.createElement("script");
    if (nonce) script.setAttribute("nonce", nonce);
    script.textContent = code;
    (document.head || document.documentElement).appendChild(script);
    script.remove();
    // سكربت inline لا يطلق onerror؛ نتأكد بعد لحظة أن الأداة اشتغلت فعلاً
    setTimeout(() => {
      if (!window.__xCleaner && !document.getElementById("ig-cleaner-root")) {
        alert("تعذّر تشغيل الكود هنا (سياسة أمان X) — استخدم طريقة الاختصارات.");
      }
    }, 500);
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
  const go = make("button", "تشغيل", button + "background:#1d9bf0;color:#fff");
  const cancel = make("button", "إلغاء", button + "background:#e6e6e6;color:#111");
  go.onclick = () => {
    const code = area.value.trim();
    if (!code.includes("__xCleaner")) {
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
