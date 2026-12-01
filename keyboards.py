"""
⌨️ واجهة المستخدم — لوحات المفاتيح والنصوص العربية
==================================================
يحتوي على:
  • بيانات الأقسام (العنوان + رسالة طلب الإدخال)
  • جميع لوحات الأزرار (InlineKeyboardMarkup)
  • منشئ أزرار الروابط الديناميكية لنتائج البحث
  • نصوص الرسائل الثابتة (الترحيب، المساعدة، الأخطاء، الدليل...)
"""

from __future__ import annotations

from collections.abc import Callable, Iterable
from dataclasses import dataclass

from telegram import InlineKeyboardButton as Btn
from telegram import InlineKeyboardMarkup

from osint_tools import Action


@dataclass(frozen=True)
class Link:
    """رابط خارجي ثابت (يُستخدم في دليل المصادر فقط)."""

    label: str
    url: str

# ═══════════════════════════════════════════════════════════
# 🔖 بيانات الأزرار (callback_data)
# ═══════════════════════════════════════════════════════════

CB_CATEGORY = "cat"  # cat:<قسم>   ← فتح قسم بتعديل نفس الرسالة
CB_AGAIN = "again"  # again:<قسم> ← بحث جديد برسالة جديدة (للحفاظ على النتائج السابقة)
CB_BACK = "back:main"  # رجوع للقائمة بتعديل نفس الرسالة
CB_HOME_NEW = "home:new"  # فتح القائمة برسالة جديدة
CB_GUIDE = "menu:guide"  # دليل المصادر
CB_ADV = "menu:adv"  # قائمة البحث المتقدم (TikTok / Instagram / X)
CB_GUIDE_DORKS = "guide:dorks"  # ورقة أوامر Google Dorks
CB_ACTION = "a"  # a:<رمز>        ← تنفيذ إجراء تُعرض نتيجته داخل تيليجرام
CB_PAGE = "p"  # p:<رمز>:<صفحة> ← التنقل بين صفحات نتائج البحث
CB_CLEANER = "igc"  # igc:<إجراء>[:<قيمة>] ← تصفية متابعي Instagram (للمالك فقط)

# ═══════════════════════════════════════════════════════════
# 📂 الأقسام
# ═══════════════════════════════════════════════════════════

CATEGORIES: dict[str, dict[str, str]] = {
    "dorks": {
        "title": "🔎 Google Dorks — بحث داخل تيليجرام",
        "prompt": (
            "🔎 <b>Google Dorks — بحث متقدم داخل تيليجرام</b>\n\n"
            "✍️ أرسل أي هدف:\n"
            "• اسم أو كلمة، مثل: <code>شركة النور</code>\n"
            "• دومين، مثل: <code>example.com</code>\n"
            "• أو Dork جاهز، مثل: <code>site:gov.sa \"ميزانية\" filetype:pdf</code>\n\n"
            "وسأعرض لك قائمة خيارات بحث جاهزة — والنتائج تظهر هنا داخل تيليجرام 👇"
        ),
    },
    "media": {
        "title": "📥 تحميل مقاطع",
        "prompt": (
            "📥 <b>تحميل مقاطع — TikTok / Instagram / X</b>\n\n"
            "✍️ أرسل رابط المقطع أو المنشور، مثل:\n"
            "<code>https://www.tiktok.com/@user/video/123...</code>\n\n"
            "وسأرسل لك المقطع (أو الصور) هنا مع معلوماته: الناشر، المشاهدات، الإعجابات والتاريخ.\n"
            "💡 تقدر ترسل الرابط مباشرة في أي وقت بدون فتح القائمة."
        ),
    },
    "accounts": {
        "title": "📊 معلومات حساب",
        "prompt": (
            "📊 <b>معلومات حساب — TikTok / Instagram / X</b>\n\n"
            "✍️ أرسل اليوزر (مثل <code>khaby.lame</code>) أو رابط الحساب.\n\n"
            "سأعرض: الاسم، النبذة، المتابِعين، المتابَعين، عدد المنشورات، الإعجابات، التوثيق، "
            "تاريخ الإنشاء — مع صورة الحساب وآخر الفيديوهات داخل تيليجرام."
        ),
    },
    "adv_tiktok": {
        "title": "🎵 TikTok",
        "prompt": (
            "🕵️ <b>البحث المتقدم — 🎵 TikTok</b>\n\n"
            "✍️ أرسل <b>يوزر</b> (مثل <code>@khaby.lame</code>) أو <b>اسم</b> أو <b>كلمة / هاشتاق</b>.\n\n"
            "سأجهّز لك Google Dorks خاصة بـ TikTok (الحساب، الفيديوهات، الهاشتاقات، الأصوات...) "
            "والنتائج تظهر هنا داخل تيليجرام."
        ),
    },
    "adv_insta": {
        "title": "📸 Instagram",
        "prompt": (
            "🕵️ <b>البحث المتقدم — 📸 Instagram</b>\n\n"
            "✍️ أرسل <b>يوزر</b> (مثل <code>@instagram</code>) أو <b>اسم</b> أو <b>كلمة / هاشتاق</b>.\n\n"
            "سأجهّز لك Google Dorks خاصة بـ Instagram (الحساب، المنشورات، الريلز، الهاشتاقات، الأماكن...) "
            "والنتائج تظهر هنا داخل تيليجرام."
        ),
    },
    "adv_x": {
        "title": "𝕏 تويتر",
        "prompt": (
            "🕵️ <b>البحث المتقدم — 𝕏 تويتر</b>\n\n"
            "✍️ أرسل <b>يوزر</b> (مثل <code>@NASA</code>) أو <b>اسم</b> أو <b>كلمة / هاشتاق</b>.\n\n"
            "سأجهّز لك Google Dorks خاصة بـ X (الحساب، التغريدات، الإشارات، الهاشتاق...) "
            "والنتائج تظهر هنا داخل تيليجرام."
        ),
    },
    "acc_tiktok": {
        "title": "🎵 حساب TikTok",
        "prompt": "🎵 <b>معلومات حساب TikTok</b>\n\n✍️ أرسل اليوزر أو رابط الحساب، مثل: <code>khaby.lame</code>",
    },
    "acc_insta": {
        "title": "📸 حساب Instagram",
        "prompt": "📸 <b>معلومات حساب Instagram</b>\n\n✍️ أرسل اليوزر أو رابط الحساب، مثل: <code>instagram</code>",
    },
    "acc_x": {
        "title": "𝕏 حساب X",
        "prompt": "𝕏 <b>معلومات حساب X (تويتر)</b>\n\n✍️ أرسل اليوزر أو رابط الحساب، مثل: <code>NASA</code>",
    },
    "leaks": {
        "title": "🔓 تسريبات",
        "prompt": (
            "🔓 <b>فحص التسريبات</b>\n\n"
            "✍️ أرسل أحد التالي للكشف عمّا إذا كان ظهر في تسريبات معروفة:\n"
            "• 📧 بريد إلكتروني — <code>name@example.com</code>\n"
            "• 👤 اسم مستخدم — <code>john_doe</code>\n"
            "• 📞 رقم هاتف — <code>+966501234567</code>\n"
            "• 🌐 دومين — <code>example.com</code>\n\n"
            "سأعرض: التسريبات، تاريخها، وأنواع البيانات المكشوفة (بريد، هاتف، كلمة مرور...).\n"
            "🔒 <i>لا يتم عرض كلمات المرور نفسها — فقط حقيقة التسريب لحماية حسابك.</i>"
        ),
    },
    "social": {
        "title": "🕵️ بحث متقدم (X / Instagram / TikTok)",
        "prompt": (
            "🕵️ <b>بحث متقدم — X / Instagram / TikTok</b>\n\n"
            "✍️ أرسل <b>اسم المستخدم</b> (مثل <code>@username</code>) أو <b>الاسم الكامل</b> "
            "أو أي كلمة مفتاحية.\n\n"
            "سأجهّز لك روابط بحث مباشرة (Google Dorks) على المنصات الثلاث."
        ),
    },
    "domain": {
        "title": "🌐 دومين",
        "prompt": (
            "🌐 <b>فحص الدومين</b>\n\n"
            "✍️ أرسل اسم النطاق، مثل: <code>example.com</code>\n\n"
            "سأجلب سجلات DNS وبيانات التسجيل (RDAP / WHOIS) ومعلومات الاستضافة "
            "مع روابط أدوات الفحص."
        ),
    },
    "ip": {
        "title": "🌐 IP",
        "prompt": (
            "🌐 <b>فحص عنوان IP</b>\n\n"
            "✍️ أرسل عنوان IPv4 أو IPv6، مثل: <code>8.8.8.8</code>\n"
            "💡 يمكنك أيضاً إرسال اسم نطاق وسأحوّله إلى IP تلقائياً.\n\n"
            "سأجلب الموقع الجغرافي التقريبي، مزود الخدمة، ASN و Reverse DNS."
        ),
    },
    "phone": {
        "title": "📞 هاتف",
        "prompt": (
            "📞 <b>تحليل رقم الهاتف</b>\n\n"
            "✍️ أرسل الرقم بالصيغة الدولية مع رمز الدولة، مثل:\n"
            "<code>+966501234567</code> أو <code>00201001234567</code>\n\n"
            "سأعرض الدولة ونوع الرقم والمشغّل الأصلي مع روابط بحث علنية."
        ),
    },
    "user": {
        "title": "👤 يوزر",
        "prompt": (
            "👤 <b>البحث عن اسم مستخدم</b>\n\n"
            "✍️ أرسل اسم المستخدم بدون مسافات، مثل: <code>john_doe</code>\n\n"
            "سأفحص وجوده على عدة منصات تلقائياً مع روابط مباشرة لباقي المنصات."
        ),
    },
    "docs": {
        "title": "📁 سجلات",
        "prompt": (
            "📁 <b>سجلات — ملفات ووثائق منشورة علناً</b>\n\n"
            "✍️ أرسل <b>كلمة مفتاحية</b> أو اسماً أو موضوعاً للبحث عن الملفات المنشورة علناً "
            "(PDF / Word / Excel / PowerPoint).\n\n"
            "💡 لحصر البحث داخل موقع معيّن أرسل رابطه كاملاً، مثل: <code>https://example.com</code>\n"
            "🌐 <i>النتائج تفتح في Google بالمتصفح.</i>"
        ),
    },
    "email": {
        "title": "✉️ إيميل",
        "prompt": (
            "✉️ <b>فحص البريد الإلكتروني</b>\n\n"
            "✍️ أرسل البريد الإلكتروني، مثل: <code>name@example.com</code>\n\n"
            "سأفحص نوع المزود وسجلات MX وحماية SPF/DMARC وصورة Gravatar "
            "مع روابط فحص التسريبات العلنية."
        ),
    },
}

# ═══════════════════════════════════════════════════════════
# 💬 النصوص الثابتة
# ═══════════════════════════════════════════════════════════

DISCLAIMER = "⚠️ <i>للاستخدام القانوني والأخلاقي فقط — يعتمد البوت حصراً على مصادر علنية.</i>"

SEARCHING_TEXT = "⏳ <b>جاري جمع المعلومات من المصادر العلنية...</b>\nقد يستغرق ذلك بضع ثوانٍ."

CHOOSE_FIRST_TEXT = "👇 اختر نوع البحث من القائمة أولاً، ثم أرسل الهدف المطلوب."

TEXT_ONLY_TEXT = "✍️ أرسل الهدف كنص فقط من فضلك (بدون صور أو ملفات)."

RETRY_HINT = "✍️ أرسل الهدف مرة أخرى بالصيغة الصحيحة، أو اضغط «🔙 رجوع»."

TIMEOUT_TEXT = (
    "⏱️ <b>انتهت مهلة البحث</b>\n\n"
    "بعض المصادر العلنية بطيئة حالياً. حاول مرة أخرى بعد قليل."
)

GENERIC_ERROR_TEXT = (
    "⚠️ <b>حدث خطأ غير متوقع</b>\n\n"
    "لم يتأثر البوت — حاول مرة أخرى، أو أرسل /start للعودة للقائمة الرئيسية."
)

BUTTONS_FALLBACK_NOTE = "\n\n⚠️ <i>تعذّر عرض أزرار هذه النتيجة.</i>"

ACTION_EXPIRED_TEXT = "⌛ انتهت صلاحية هذا الزر (أُعيد تشغيل البوت). ابحث من جديد من القائمة."

SUBDOMAINS_WAIT_TEXT = "🌿 <b>جاري جمع النطاقات الفرعية...</b>\nقد يستغرق ذلك حتى 30 ثانية."

URLSCAN_WAIT_TEXT = "🔬 <b>جاري جلب فحوصات urlscan.io...</b>"

DOWNLOAD_WAIT_TEXT = "📥 <b>جاري تحميل الملف وإرساله...</b>"

DOWNLOAD_FAILED_TEXT = "⚠️ تعذّر إرسال الملف داخل تيليجرام."

PHOTO_FAILED_TEXT = "⚠️ تعذّر إرسال الصورة حالياً."

WMN_BUSY_TEXT = "⏳ لديك فحص شامل قيد التنفيذ بالفعل — انتظر حتى ينتهي."

ACTION_ERROR_TEXT = "⚠️ تعذّر جلب النتائج حالياً — حاول مرة أخرى بعد قليل."

MEDIA_WAIT_TEXT = "📥 <b>جاري تحميل المقطع...</b>\nقد يستغرق ذلك حتى دقيقة حسب حجم المقطع."

MEDIA_BUSY_TEXT = "⏳ لديك تحميل قيد التنفيذ بالفعل — انتظر حتى ينتهي."

MEDIA_SEND_FAILED_TEXT = "⚠️ تم التحميل لكن تعذّر إرسال المقطع داخل تيليجرام (قد يكون الحجم كبيراً)."

AUDIO_WAIT_TEXT = "🎵 <b>جاري استخراج الصوت بجودة عالية...</b>"

AUDIO_FAILED_TEXT = "⚠️ تعذّر إرسال الملف الصوتي حالياً."

TT_VIDEOS_WAIT_TEXT = "🎬 <b>جاري جلب آخر الفيديوهات...</b>"


def searching_web_text(title: str) -> str:
    return f"⏳ <b>جاري البحث:</b> {title}\nستظهر النتائج هنا خلال ثوانٍ..."


def wmn_progress_text(username: str, done: int, total: int) -> str:
    if not total:
        return f"🧭 <b>جاري تحضير الفحص الشامل لليوزر</b> <code>{username}</code>...\nيستغرق الفحص عادةً من 30 إلى 90 ثانية."
    percent = int(done * 100 / total)
    filled = percent // 10
    bar = "▓" * filled + "░" * (10 - filled)
    return (
        f"🧭 <b>جاري فحص اليوزر</b> <code>{username}</code> <b>في {total} موقع...</b>\n\n"
        f"{bar} {percent}%\n"
        f"تم فحص <b>{done}</b> من <b>{total}</b>"
    )

CANCELLED_TEXT = "❌ تم إلغاء العملية الحالية.\n\n👇 اختر نوع البحث من جديد:"

ADMIN_ONLY_TEXT = "⛔ هذا الأمر مخصص لمالك البوت فقط."

BROADCAST_USAGE_TEXT = (
    "📢 <b>طريقة استخدام الرسالة الجماعية:</b>\n\n"
    "• اكتب: <code>/broadcast نص الرسالة</code>\n"
    "• أو ردّ على أي رسالة (نص/صورة/ملف) بالأمر <code>/broadcast</code> لإعادة إرسالها كما هي."
)

GUIDE_TEXT = (
    "📚 <b>دليل المصادر — أدوات OSINT العلنية</b>\n\n"
    "مجموعة مختارة من أشهر المصادر المفتوحة المجانية:\n\n"
    "🧭 <b>أطر عمل وأدلة:</b> OSINT Framework، Bellingcat Toolkit، IntelTechniques، Awesome OSINT\n"
    "🔎 <b>قواعد Google Dorks:</b> Google Hacking Database (GHDB)\n"
    "🌐 <b>الدومينات و IP:</b> crt.sh، Shodan، VirusTotal، Wayback Machine\n"
    "👤 <b>الأشخاص واليوزرات:</b> WhatsMyName، Sherlock\n"
    "🔐 <b>التسريبات:</b> Have I Been Pwned\n\n"
    "📝 اضغط «ورقة أوامر Google Dorks» لتتعلّم أهم عوامل البحث المتقدم."
)

DORKS_CHEATSHEET_TEXT = (
    "📝 <b>ورقة أوامر Google Dorks</b>\n\n"
    "<code>site:</code> — حصر النتائج في موقع أو امتداد\n"
    "   مثال: <code>site:gov.sa \"تقرير\"</code>\n"
    "<code>filetype:</code> أو <code>ext:</code> — نوع الملف\n"
    "   مثال: <code>\"ميزانية\" filetype:pdf</code>\n"
    "<code>intitle:</code> — كلمة داخل عنوان الصفحة\n"
    "<code>inurl:</code> — كلمة داخل الرابط\n"
    "<code>intext:</code> — كلمة داخل محتوى الصفحة\n"
    "<code>\"...\"</code> — تطابق حرفي للعبارة\n"
    "<code>-</code> — استبعاد كلمة أو موقع، مثل: <code>-site:x.com</code>\n"
    "<code>OR</code> — أحد الشرطين، مثل: <code>(pdf OR docx)</code>\n"
    "<code>*</code> — حرف بدل لأي كلمة\n"
    "<code>before:</code> / <code>after:</code> — تقييد بالتاريخ، مثل: <code>after:2024-01-01</code>\n\n"
    "💡 <b>أمثلة مركّبة:</b>\n"
    "• <code>site:linkedin.com/in \"مهندس\" \"الرياض\"</code>\n"
    "• <code>\"اسم الشركة\" (filetype:xls OR filetype:xlsx)</code>\n"
    "• <code>site:*.example.com -site:www.example.com</code>\n\n"
    f"{DISCLAIMER}"
)


SEARCH_SETUP_HINT = (
    "\n\n🔧 <b>للمالك فقط:</b> نتائج Google داخل تيليجرام غير مفعّلة بعد — "
    "أضف مفتاح <code>SERPER_API_KEY</code> المجاني (التفاصيل في /help)."
)


def welcome_text(first_name: str, setup_hint: bool = False) -> str:
    """رسالة الترحيب في القائمة الرئيسية (الاسم يجب أن يكون مُهرَّباً مسبقاً)."""
    greeting = f"مرحباً <b>{first_name}</b> 👋\n" if first_name else "مرحباً 👋\n"
    return (
        "💎 <b>بوت OSINT الشامل - مصادر علنية فقط</b>\n"
        "━━━━━━━━━━━━━━━━━━━━\n\n"
        f"{greeting}"
        "أداة لجمع المعلومات من المصادر المفتوحة (OSINT) وبحث "
        "Google Dorks بضغطة زر — وكل النتائج تظهر هنا داخل تيليجرام.\n\n"
        "📥 <b>أرسل رابط أي مقطع أو صور</b> من TikTok أو Instagram أو X وسأحمّلها لك فوراً — بدون أي قائمة.\n"
        "⚡ <b>أو اكتب أمراً مباشرة</b>، مثل: <code>/tiktok khaby.lame</code> أو <code>/docs احمد محمد</code>\n"
        "(كل الأوامر في /help)\n\n"
        "👇 <b>اختر نوع البحث:</b>\n\n"
        f"{DISCLAIMER}"
        + (SEARCH_SETUP_HINT if setup_hint else "")
    )


def search_status_text(provider: str | None) -> str:
    """حالة البحث داخل تيليجرام (تظهر للمالك في /help)."""
    if provider:
        return f"\n<b>🔑 البحث داخل تيليجرام:</b> ✅ مفعّل ({provider})\n"
    return (
        "\n<b>🔑 البحث داخل تيليجرام:</b> ❌ غير مفعّل\n"
        "لتفعيله (مرة واحدة فقط، مجاناً):\n"
        "1️⃣ سجّل في <b>serper.dev</b> وانسخ <b>API Key</b> (2,500 بحث مجاناً بدون بطاقة)\n"
        "2️⃣ GitHub ← Settings ← Secrets and variables ← Actions ← New repository secret\n"
        "    الاسم: <code>SERPER_API_KEY</code> والقيمة: المفتاح\n"
        "3️⃣ تبويب Actions ← 🤖 تشغيل بوت OSINT ← <b>Run workflow</b>\n"
    )


def stories_status_text(enabled: bool) -> str:
    """حالة تحميل ستوريات Instagram (تظهر للمالك في /help)."""
    if enabled:
        return "\n<b>📖 ستوريات Instagram:</b> ✅ مفعّلة\n"
    return (
        "\n<b>📖 ستوريات Instagram:</b> ❌ غير مفعّلة (تحتاج جلسة دخول)\n"
        "لتفعيلها — يُفضّل من كمبيوتر وبحساب Instagram <b>ثانوي</b>:\n"
        "1️⃣ سجّل الدخول في instagram.com من المتصفح\n"
        "2️⃣ افتح أدوات المطوّر (F12) ← Application ← Cookies ← instagram.com وانسخ قيمة <code>sessionid</code>\n"
        "3️⃣ أضفها في GitHub ← Secrets باسم <code>INSTAGRAM_SESSIONID</code> ثم Run workflow\n"
    )


def help_text(is_admin: bool, search_provider: str | None = None, stories_enabled: bool = False) -> str:
    """رسالة المساعدة — تُظهر أوامر المالك له فقط."""
    text = (
        "ℹ️ <b>طريقة الاستخدام</b>\n\n"
        "1️⃣ أرسل /start لفتح القائمة الرئيسية.\n"
        "2️⃣ اختر نوع البحث (دومين، IP، هاتف، يوزر...).\n"
        "3️⃣ أرسل الهدف المطلوب (اسم، يوزر، رابط...).\n"
        "4️⃣ ستصلك النتيجة فوراً، وكل زر يعرض نتائجه هنا داخل تيليجرام.\n\n"
        "📥 <b>التحميل:</b> أرسل رابط أي مقطع أو صور من TikTok / Instagram / X مباشرة وسيصلك فوراً،\n"
        "وتحت كل مقطع زر 🎵 لتحميل الصوت MP3.\n\n"
        "<b>⚡ أوامر سريعة (اكتب الأمر ثم الهدف في نفس الرسالة):</b>\n"
        "/tiktok <code>يوزر</code> — معلومات حساب TikTok\n"
        "/insta <code>يوزر</code> — معلومات حساب Instagram\n"
        "/x <code>يوزر</code> — معلومات حساب X\n"
        "/account <code>يوزر</code> — الحساب على المنصات الثلاث معاً\n"
        "/dork <code>اسم أو دومين</code> — قائمة Google Dorks\n"
        "/docs <code>احمد محمد</code> — سجلات (ملفات ووثائق)\n"
        "/social <code>@username</code> — X و Instagram و TikTok\n"
        "/domain <code>example.com</code> — فحص دومين\n"
        "/ip <code>8.8.8.8</code> — فحص IP\n"
        "/phone <code>+966501234567</code> — تحليل رقم هاتف\n"
        "/user <code>john_doe</code> — فحص يوزر في +550 موقع\n"
        "/email <code>name@example.com</code> — فحص إيميل\n"
        "/leaks <code>إيميل/يوزر/هاتف/دومين</code> — فحص التسريبات\n"
        "💡 اكتب الأمر وحده (مثل /docs) وسأطلب منك الهدف.\n\n"
        "<b>📋 أوامر عامة:</b>\n"
        "/start — القائمة الرئيسية\n"
        "/help — المساعدة\n"
        "/cancel — إلغاء العملية الحالية\n"
    )
    if is_admin:
        text += (
            "\n<b>👑 أوامر المالك:</b>\n"
            "/stats — إحصائيات البوت\n"
            "/broadcast — إرسال رسالة جماعية لكل المستخدمين\n"
            "/clean — 🧹 تصفية متابعي حسابك على Instagram (للمالك فقط)\n"
            + search_status_text(search_provider)
            + stories_status_text(stories_enabled)
        )
    return text + f"\n{DISCLAIMER}"


def cooldown_text(remaining: float) -> str:
    return f"⏳ انتظر {max(1, round(remaining))} ثانية قبل البحث التالي."


def stats_text(users: int, stats: dict, uptime: str) -> str:
    """رسالة إحصائيات المالك."""
    by_category = stats.get("by_category", {})
    lines = [
        "📊 <b>إحصائيات البوت</b>",
        "",
        f"👥 عدد المستخدمين: <b>{users}</b>",
        f"🔎 إجمالي عمليات البحث: <b>{stats.get('total', 0)}</b>",
        f"⏱️ مدة التشغيل الحالية: <b>{uptime}</b>",
        "",
        "<b>📂 حسب القسم:</b>",
    ]
    for key, meta in CATEGORIES.items():
        lines.append(f"• {meta['title']}: <b>{by_category.get(key, 0)}</b>")
    return "\n".join(lines)


def broadcast_progress_text(done: int, total: int) -> str:
    return f"📢 جاري الإرسال... <b>{done}</b> / <b>{total}</b>"


def broadcast_done_text(sent: int, failed: int, removed: int) -> str:
    return (
        "✅ <b>اكتمل الإرسال الجماعي</b>\n\n"
        f"📨 تم الإرسال: <b>{sent}</b>\n"
        f"⚠️ فشل: <b>{failed}</b>\n"
        f"🚫 مستخدمون حظروا البوت (تم حذفهم): <b>{removed}</b>"
    )


# ═══════════════════════════════════════════════════════════
# ⌨️ لوحات الأزرار
# ═══════════════════════════════════════════════════════════


def _cat(key: str) -> Btn:
    """زر قسم من القائمة الرئيسية."""
    return Btn(CATEGORIES[key]["title"], callback_data=f"{CB_CATEGORY}:{key}")


def main_menu_keyboard(owner: bool = False) -> InlineKeyboardMarkup:
    """🏠 القائمة الرئيسية — زر تصفية المتابعين يظهر للمالك فقط."""
    rows = [
        [_cat("dorks")],
        [Btn("🕵️ البحث المتقدم", callback_data=CB_ADV), _cat("accounts")],
        [_cat("domain"), _cat("ip")],
        [_cat("phone"), _cat("user")],
        [_cat("docs"), _cat("email")],
        [_cat("leaks")],
    ]
    if owner:
        rows.append([Btn("🧹 تصفية متابعي Instagram", callback_data=f"{CB_CLEANER}:home")])
    return InlineKeyboardMarkup(rows)


ADV_MENU_TEXT = (
    "🕵️ <b>البحث المتقدم</b>\n\n"
    "اختر المنصة 👇\n"
    "لكل منصة قائمة Google Dorks خاصة بها، والنتائج تظهر هنا داخل تيليجرام."
)


def adv_menu_keyboard() -> InlineKeyboardMarkup:
    """🕵️ قائمة البحث المتقدم: TikTok / Instagram / تويتر."""
    return InlineKeyboardMarkup(
        [
            [_cat("adv_tiktok"), _cat("adv_insta"), _cat("adv_x")],
            [Btn("🔙 رجوع", callback_data=CB_BACK)],
        ]
    )


def back_keyboard() -> InlineKeyboardMarkup:
    """زر الرجوع أسفل رسالة طلب الإدخال."""
    return InlineKeyboardMarkup([[Btn("🔙 رجوع", callback_data=CB_BACK)]])


def home_keyboard() -> InlineKeyboardMarkup:
    """زر فتح القائمة الرئيسية برسالة جديدة."""
    return InlineKeyboardMarkup([[Btn("🏠 القائمة الرئيسية", callback_data=CB_HOME_NEW)]])


def _nav_row(category: str) -> list[Btn]:
    """صف التنقل أسفل النتائج: بحث جديد في نفس القسم + رجوع للقائمة."""
    return [
        Btn("🔁 بحث جديد", callback_data=f"{CB_AGAIN}:{category}"),
        Btn("🔙 رجوع", callback_data=CB_HOME_NEW),
    ]


def results_keyboard(
    actions: Iterable[Action],
    category: str,
    register: Callable[[Action], str],
    columns: int = 2,
) -> InlineKeyboardMarkup:
    """🔘 بناء أزرار التقرير: كل زر يعرض نتيجته داخل تيليجرام (عدا روابط التطبيقات) + صف التنقل.

    register: دالة تحفظ بيانات الإجراء وتُرجع رمزاً قصيراً (callback_data محدود بـ 64 بايت).
    الأزرار العادية تُرتَّب في أعمدة، والأزرار العريضة (wide) تأخذ سطراً كاملاً.
    """
    rows: list[list[Btn]] = []
    pending: list[Btn] = []
    for action in actions:
        if action.kind == "url":
            button = Btn(action.label, url=action.value)
        elif action.kind == "search" and "browser" in action.extra:
            # دورك يفتح Google في متصفح المستخدم مباشرة
            from osint_tools import google

            button = Btn(action.label, url=google(action.value))
        else:
            button = Btn(action.label, callback_data=f"{CB_ACTION}:{register(action)}")
        if action.wide:
            if pending:
                rows.append(pending)
                pending = []
            rows.append([button])
            continue
        pending.append(button)
        if len(pending) == columns:
            rows.append(pending)
            pending = []
    if pending:
        rows.append(pending)
    rows.append(_nav_row(category))
    return InlineKeyboardMarkup(rows)


def error_keyboard(category: str) -> InlineKeyboardMarkup:
    """لوحة تظهر عند الخطأ أو انتهاء المهلة: إعادة المحاولة + رجوع."""
    return InlineKeyboardMarkup([_nav_row(category)])


def open_link_keyboard(url: str) -> InlineKeyboardMarkup:
    """زر احتياطي لفتح رابط الملف عند تعذّر إرساله داخل تيليجرام."""
    return InlineKeyboardMarkup([[Btn("🌐 فتح رابط الملف", url=url)]])


def search_page_keyboard(
    token: str,
    page: int,
    pages: int,
    downloads: list[tuple[int, str]],
    fallback_url: str | None = None,
) -> InlineKeyboardMarkup | None:
    """أزرار صفحة نتائج البحث: تحميل الملفات + التنقل بين الصفحات + بحث Google احتياطي عند الفشل."""
    rows: list[list[Btn]] = []
    download_buttons = [Btn(f"📥 {number}", callback_data=f"{CB_ACTION}:{tok}") for number, tok in downloads]
    rows += [download_buttons[i : i + 5] for i in range(0, len(download_buttons), 5)]
    nav = []
    if page > 0:
        nav.append(Btn("➡️ السابق", callback_data=f"{CB_PAGE}:{token}:{page - 1}"))
    if page < pages - 1:
        nav.append(Btn("التالي ⬅️", callback_data=f"{CB_PAGE}:{token}:{page + 1}"))
    if nav:
        rows.append(nav)
    if fallback_url:
        rows.append([Btn("🌐 فتح البحث في Google", url=fallback_url)])
    return InlineKeyboardMarkup(rows) if rows else None


# روابط دليل المصادر
_GUIDE_LINKS: tuple[Link, ...] = (
    Link("🧭 OSINT Framework", "https://osintframework.com/"),
    Link("📖 Google Hacking DB", "https://www.exploit-db.com/google-hacking-database"),
    Link("🧰 Bellingcat Toolkit", "https://bellingcat.gitbook.io/toolkit"),
    Link("🗺️ IntelTechniques", "https://inteltechniques.com/tools/"),
    Link("⭐ Awesome OSINT", "https://github.com/jivoi/awesome-osint"),
    Link("🕰️ Wayback Machine", "https://web.archive.org/"),
    Link("📜 crt.sh", "https://crt.sh/"),
    Link("🛰️ Shodan", "https://www.shodan.io/"),
    Link("🧪 VirusTotal", "https://www.virustotal.com/"),
    Link("👤 WhatsMyName", "https://whatsmyname.app/"),
    Link("🐍 Sherlock", "https://github.com/sherlock-project/sherlock"),
    Link("🔐 Have I Been Pwned", "https://haveibeenpwned.com/"),
)


def guide_keyboard() -> InlineKeyboardMarkup:
    """📚 لوحة دليل المصادر."""
    rows = [
        [Btn(link.label, url=link.url) for link in _GUIDE_LINKS[i : i + 2]]
        for i in range(0, len(_GUIDE_LINKS), 2)
    ]
    rows.append([Btn("📝 ورقة أوامر Google Dorks", callback_data=CB_GUIDE_DORKS)])
    rows.append([Btn("🔙 رجوع", callback_data=CB_BACK)])
    return InlineKeyboardMarkup(rows)


def dorks_keyboard() -> InlineKeyboardMarkup:
    """لوحة صفحة ورقة الأوامر."""
    return InlineKeyboardMarkup(
        [
            [Btn("📚 دليل المصادر", callback_data=CB_GUIDE), Btn("🏠 القائمة الرئيسية", callback_data=CB_BACK)],
        ]
    )


# ═══════════════════════════════════════════════════════════
# 🧹 تصفية متابعي Instagram (للمالك فقط)
# ═══════════════════════════════════════════════════════════

CLEANER_PAGE_SIZE = 8

CLEANER_MODES: dict[str, dict[str, str]] = {
    "unfollow": {
        "button": "🚫 من لا يتابعني",
        "title": "🚫 حسابات تتابعها ولا تتابعك",
        "verb": "إلغاء متابعة",
        "selected": "المحدَّد لإلغاء المتابعة",
        "running": "جاري إلغاء المتابعة",
        "empty": "🎉 كل من تتابعهم يتابعونك — لا يوجد ما يُلغى.",
    },
    "remove": {
        "button": "👻 المتابعون الوهميون",
        "title": "👻 متابعون مشتبه بأنهم وهميون",
        "verb": "حذف",
        "selected": "المحدَّد للحذف",
        "running": "جاري حذف المتابعين",
        "empty": "🎉 لم أجد متابعين مشتبهاً بهم.",
    },
}

CLEANER_SIGNALS = {
    "nopic": "بدون صورة",
    "digits": "يوزر عشوائي",
    "noname": "بدون اسم",
    "noposts": "بدون منشورات",
    "massfollow": "يتابع الآلاف",
    "active": "ينشر",
}

CLEANER_RISK_NOTE = (
    "⚠️ <i>الأتمتة مخالفة لشروط Instagram — حدود الحماية تقلّل خطر التقييد أو الحظر ولا تلغيه.</i>"
)

CLEANER_EXPIRED_TEXT = "⌛ انتهت صلاحية القائمة (أُعيد تشغيل البوت أو بدأ التنفيذ) — أعد الفحص."
CLEANER_SCAN_BUSY_TEXT = "⏳ يوجد فحص جارٍ بالفعل — انتظر حتى ينتهي أو ألغِه."
CLEANER_JOB_BUSY_TEXT = "⚙️ توجد عملية تصفية جارية — أوقفها أولاً من «📊 العملية الجارية»."
CLEANER_NOTHING_SELECTED_TEXT = "☝️ حدّد حساباً واحداً على الأقل."
CLEANER_CANCELLED_TEXT = "❌ <b>أُلغي الفحص.</b>"
CLEANER_DONE_PING_TEXT = "🔔 انتهت عملية التصفية — التفاصيل في الرسالة أعلاه."
CLEANER_UNEXPECTED_TEXT = "خطأ غير متوقع — راجع سجلات البوت."

CLEANER_INCOMPLETE_UNFOLLOW_TEXT = (
    "⚠️ قائمة متابعيك أكبر من الحد الذي يقرؤه البوت، فلا يمكن معرفة من لا يتابعك بدقة.\n"
    "لن أعرض قائمة ناقصة حتى لا تُلغى متابعة حسابات تتابعك فعلاً."
)
CLEANER_EMPTY_FOLLOWERS_TEXT = (
    "⚠️ <b>قائمة متابعيك رجعت فارغة</b> — غالباً خلل من Instagram وليست الحقيقة.\n"
    "لم أحدّد أي حساب تلقائياً: تأكد من صفحتك قبل أن تحدّد شيئاً."
)
CLEANER_INCOMPLETE_REMOVE_TEXT = "ℹ️ قائمة متابعيك طويلة جداً — فُحص أحدث جزء منها فقط."
CLEANER_INCOMPLETE_FOLLOWING_TEXT = (
    "⚠️ تعذّرت قراءة قائمة من تتابعهم كاملة، فلا يمكن استثناء أصدقائك بدقة — أعد المحاولة لاحقاً."
)


def _igc(action: str, value: object = None) -> str:
    return f"{CB_CLEANER}:{action}" if value is None else f"{CB_CLEANER}:{action}:{value}"


def cleaner_cooldown_alert(remaining: str) -> str:
    return f"⛔ فترة تهدئة إجبارية بعد تحذير Instagram — الباقي: {remaining}."


def cleaner_setup_text() -> str:
    """شاشة التصفية قبل إضافة جلسة الحساب."""
    return (
        "🧹 <b>تصفية متابعي Instagram</b>\n"
        "━━━━━━━━━━━━━━━━━━━━\n\n"
        "🔐 <b>لم تُضف جلسة حسابك بعد.</b> لتفعيل الميزة (مرة واحدة):\n"
        "1️⃣ من كمبيوتر: سجّل الدخول في instagram.com بالحساب الذي تريد تصفيته\n"
        "2️⃣ افتح أدوات المطوّر (F12) ← Application ← Cookies ← instagram.com وانسخ قيمة <code>sessionid</code>\n"
        "3️⃣ GitHub ← Settings ← Secrets and variables ← Actions ← New repository secret\n"
        "    الاسم: <code>IG_CLEAN_SESSIONID</code> والقيمة: الكوكي\n"
        "4️⃣ تبويب Actions ← 🤖 تشغيل بوت OSINT ← <b>Run workflow</b>\n\n"
        "<b>اقرأ قبل التفعيل:</b>\n"
        "• هذه الجلسة تعطي تحكماً كاملاً بحسابك — لا تضعها إلا كسرّ (Secret) ولا تشاركها مع أحد.\n"
        "• البوت يعمل من خوادم GitHub، وقد يُبطل Instagram الجلسة أو يطلب تحققاً عند استخدامها من خادم.\n"
        "• لا تسجّل الخروج من المتصفح الذي نسخت منه الكوكي (تسجيل الخروج يُبطلها).\n\n"
        f"{CLEANER_RISK_NOTE}"
    )


def cleaner_job_summary(job: dict) -> str:
    """سطر مختصر عن آخر عملية (في الشاشة الرئيسية للتصفية)."""
    verb = CLEANER_MODES[job["mode"]]["verb"]
    state = {
        "running": "⚙️ عملية جارية",
        "done": "✅ آخر عملية اكتملت",
        "stopped": "⏹ آخر عملية أُوقفت",
        "blocked": "⛔ آخر عملية أوقفها Instagram",
        "session": "🔐 آخر عملية توقفت (الجلسة)",
        "failed": "⚠️ آخر عملية توقفت (أخطاء)",
    }[job["status"]]
    return f"{state}: {verb} — <b>{job['done']:,}</b> / <b>{job['total']:,}</b>"


def cleaner_home_text(
    *, hour_used: int, hour_cap: int, day_used: int, day_cap: int, whitelist: int, job_line: str, cooldown: str, reason: str
) -> str:
    """الشاشة الرئيسية للتصفية (cooldown = المدة الباقية من التهدئة كنص، أو فارغ)."""
    lines = [
        "🧹 <b>تصفية متابعي Instagram</b>",
        "━━━━━━━━━━━━━━━━━━━━",
        "",
        "🔐 الجلسة: ✅ مضافة",
        f"📊 العمليات: آخر ساعة <b>{hour_used}/{hour_cap}</b> · آخر 24 ساعة <b>{day_used}/{day_cap}</b>",
        f"⭐ الاستثناءات الدائمة: <b>{whitelist:,}</b>",
    ]
    if job_line:
        lines.append(job_line)
    if cooldown:
        lines += ["", f"⛔ <b>فترة تهدئة إجبارية</b> — الباقي: <b>{cooldown}</b>", f"<i>{reason}</i>"]
    lines += [
        "",
        "اختر نوع التصفية 👇",
        "سأعرض لك القائمة أولاً، وأنت تحدّد من يُشمل قبل أي تنفيذ.",
    ]
    return "\n".join(lines)


def cleaner_home_keyboard(*, has_job: bool, whitelist: int) -> InlineKeyboardMarkup:
    rows = [
        [
            Btn(CLEANER_MODES["unfollow"]["button"], callback_data=_igc("scan", "unfollow")),
            Btn(CLEANER_MODES["remove"]["button"], callback_data=_igc("scan", "remove")),
        ]
    ]
    if has_job:
        rows.append([Btn("📊 العملية الجارية / الأخيرة", callback_data=_igc("status"))])
    rows.append([Btn("🛡️ حدود الحماية", callback_data=_igc("limits"))])
    if whitelist:
        rows.append([Btn(f"🗑 مسح الاستثناءات ({whitelist:,})", callback_data=_igc("wlclear"))])
    rows.append([Btn("🔙 رجوع", callback_data=CB_BACK)])
    return InlineKeyboardMarkup(rows)


def cleaner_back_keyboard() -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup([[Btn("🧹 رجوع للتصفية", callback_data=_igc("home"))]])


def cleaner_cancel_keyboard() -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup([[Btn("❌ إلغاء الفحص", callback_data=_igc("cancel"))]])


def cleaner_scan_text(following: int, followers: int) -> str:
    return (
        "🔎 <b>جاري قراءة قوائم حسابك...</b>\n\n"
        f"👤 تتابعهم: <b>{following:,}</b>\n"
        f"👥 متابعوك: <b>{followers:,}</b>\n\n"
        "⏳ القراءة متمهّلة عمداً حمايةً للحساب — قد تستغرق عدة دقائق."
    )


def cleaner_deep_text(done: int, total: int) -> str:
    return (
        "🔬 <b>جاري الفحص الأدق...</b>\n\n"
        f"تم فحص <b>{done}</b> / <b>{total}</b> حساب (منشوراته وعدد من يتابعهم).\n\n"
        "⏳ طلب واحد لكل حساب بتأخير عشوائي — حمايةً للحساب."
    )


def cleaner_error_text(error: str, cooldown: str = "") -> str:
    """فشل الفحص. error نص HTML جاهز من ‎ig_cleaner‎."""
    text = f"⚠️ <b>توقف الفحص</b>\n\n{error}"
    if cooldown:
        text += f"\n\n⛔ لن يبدأ أي فحص أو تنفيذ جديد قبل انتهاء فترة التهدئة: <b>{cooldown}</b>."
    return text


def _cleaner_pages(total: int) -> int:
    return max(1, -(-total // CLEANER_PAGE_SIZE))


def _cleaner_entry(number: int, item: dict, selected: bool) -> str:
    """سطر حساب في القائمة: رقم، علامة التحديد، رابط الحساب، الاسم، وأسباب الاشتباه."""
    username = item["username"]
    line = f'{number}. {"✅" if selected else "⬜"} <a href="https://www.instagram.com/{username}/">@{username}</a>'
    if item.get("verified"):
        line += " ☑️ موثّق"
    name = item.get("name") or ""
    if name:
        short = name if len(name) <= 24 else name[:23] + "…"
        line += f" — {short.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')}"
    signals = list(item.get("signals", ()))
    counts = item.get("counts")
    numbers = ""
    if counts and counts.get("following") is not None and counts.get("followers") is not None:
        numbers = f"يتابع {counts['following']:,} ومتابعوه {counts['followers']:,}"
        signals = [signal for signal in signals if signal != "massfollow"]  # الأرقام نفسها تغني عن الوصف
    details = [CLEANER_SIGNALS[signal] for signal in signals] + ([numbers] if numbers else [])
    if details:
        line += f"\n     <i>{' · '.join(details)}</i>"
    return line


def cleaner_scan_summary(following: int, followers: int) -> str:
    """ما قرأه الفحص فعلياً — ليقارنه المالك بأرقام صفحته قبل التنفيذ."""
    return (
        f"📊 قرأت من حسابك: تتابع <b>{following:,}</b> · يتابعك <b>{followers:,}</b>\n"
        "<i>إن اختلف الرقمان كثيراً عن صفحتك فالقراءة ناقصة — لا تنفّذ.</i>"
    )


def cleaner_list_text(
    mode: str, candidates: list[dict], selected: set[str], page: int, note: str = "", summary: str = ""
) -> str:
    """صفحة من قائمة المرشّحين. المالك يضغط رقم الحساب لتحديده أو إلغاء تحديده."""
    meta = CLEANER_MODES[mode]
    if not candidates:
        return "\n\n".join(part for part in (f"<b>{meta['title']}</b>", note or meta["empty"], summary) if part)
    pages = _cleaner_pages(len(candidates))
    page = min(max(page, 0), pages - 1)
    start = page * CLEANER_PAGE_SIZE
    lines = [
        f"<b>{meta['title']}</b> — <b>{len(candidates):,}</b> حساب",
        f"☑️ {meta['selected']}: <b>{len(selected):,}</b> · صفحة {page + 1}/{pages}",
        "",
    ]
    if summary:
        lines += [summary, ""]
    for offset, item in enumerate(candidates[start : start + CLEANER_PAGE_SIZE]):
        lines.append(_cleaner_entry(start + offset + 1, item, item["id"] in selected))
    lines += ["", "👇 اضغط رقم الحساب لتحديده أو إلغاء تحديده، واضغط اسمه لفتح صفحته."]
    if mode == "remove":
        lines.append("ℹ️ <i>التصنيف تقديري — راجع القائمة قبل التنفيذ.</i>")
    if note:
        lines += ["", note]
    return "\n".join(lines)


def cleaner_list_keyboard(
    mode: str, candidates: list[dict], selected: set[str], page: int, *, deep: int = 0
) -> InlineKeyboardMarkup:
    """أزرار القائمة: أرقام التحديد، التنقل، تحديد/إلغاء الكل، الفحص الأدق، والمتابعة للتأكيد."""
    if not candidates:
        return cleaner_back_keyboard()
    pages = _cleaner_pages(len(candidates))
    page = min(max(page, 0), pages - 1)
    start = page * CLEANER_PAGE_SIZE
    toggles = [
        Btn(f'{"✅" if item["id"] in selected else "⬜"} {start + offset + 1}', callback_data=_igc("t", start + offset))
        for offset, item in enumerate(candidates[start : start + CLEANER_PAGE_SIZE])
    ]
    rows = [toggles[i : i + 4] for i in range(0, len(toggles), 4)]
    if pages > 1:
        rows.append(
            [
                Btn("◀️ السابق", callback_data=_igc("pg", (page - 1) % pages)),
                Btn(f"{page + 1}/{pages}", callback_data=_igc("pg", page)),
                Btn("التالي ▶️", callback_data=_igc("pg", (page + 1) % pages)),
            ]
        )
    rows.append(
        [
            Btn("☑️ تحديد الكل", callback_data=_igc("all", page)),
            Btn("⬜ إلغاء الكل", callback_data=_igc("none", page)),
        ]
    )
    if mode == "remove" and deep:
        rows.append([Btn(f"🔬 فحص أدق لأعلى {deep} حساب", callback_data=_igc("deep"))])
    rows.append([Btn(f"▶️ متابعة — {CLEANER_MODES[mode]['verb']} {len(selected):,} حساب", callback_data=_igc("confirm"))])
    rows.append([Btn("🧹 رجوع للتصفية", callback_data=_igc("home"))])
    return InlineKeyboardMarkup(rows)


def cleaner_limits_lines(
    *, delay: tuple[float, float], burst: tuple[int, int], pause: tuple[float, float], hourly: int, daily: int
) -> list[str]:
    return [
        f"• تأخير عشوائي <b>{delay[0]:g}–{delay[1]:g}</b> ثانية بين كل عمليتين.",
        f"• استراحة <b>{pause[0] / 60:g}–{pause[1] / 60:g}</b> دقائق بعد كل <b>{burst[0]}–{burst[1]}</b> عملية.",
        f"• حد أقصى <b>{hourly}</b> عملية في الساعة و<b>{daily}</b> عملية كل 24 ساعة.",
        "• توقف فوري عند أي تحذير من Instagram، ثم تهدئة إجبارية 24 ساعة.",
    ]


def cleaner_limits_text(**limits: object) -> str:
    return "\n".join(
        [
            "🛡️ <b>حدود الحماية</b>",
            "",
            "• طلب واحد فقط في كل لحظة — لا طلبات متزامنة.",
            *cleaner_limits_lines(**limits),
            "• ما يزيد عن الحد اليومي يُستكمل تلقائياً في الأيام التالية.",
            "• أول عمليتين يُتأكد منهما فعلياً من القائمة قبل المتابعة.",
            "• إذا أُعيد تشغيل البوت تُستأنف العملية من حيث توقفت.",
            "",
            "🔧 لتعديل الحدود: القيم <code>IG_CLEAN_*</code> في <code>config.py</code> (تخفيضها يزيد الأمان).",
            "",
            CLEANER_RISK_NOTE,
        ]
    )


def cleaner_confirm_text(mode: str, count: int, eta: str, **limits: object) -> str:
    verb = CLEANER_MODES[mode]["verb"]
    extra = "\n↩️ الحذف لا يُبلَّغ به صاحب الحساب، لكنه لا يُتراجع عنه إلا إذا تابعك من جديد." if mode == "remove" else ""
    return "\n".join(
        [
            "⚠️ <b>تأكيد التنفيذ</b>",
            "",
            f"سيتم <b>{verb} {count:,} حساب</b> تلقائياً.{extra}",
            f"⏱️ المدة التقريبية: <b>{eta}</b> — ويمكنك الإيقاف في أي لحظة.",
            "",
            "🛡️ <b>الحماية أثناء التنفيذ:</b>",
            *cleaner_limits_lines(**limits),
            "",
            CLEANER_RISK_NOTE,
        ]
    )


def cleaner_confirm_keyboard(unselected: int) -> InlineKeyboardMarkup:
    rows = [[Btn("✅ ابدأ التنفيذ", callback_data=_igc("go"))]]
    if unselected:
        rows.append([Btn(f"⭐ استثناء غير المحدَّدين دائماً ({unselected:,})", callback_data=_igc("wl"))])
    rows.append([Btn("🔙 رجوع للقائمة", callback_data=_igc("pg", 0))])
    return InlineKeyboardMarkup(rows)


def cleaner_job_text(job: dict, wait: str = "", cooldown: str = "") -> str:
    """حالة عملية التصفية. wait = المدة الباقية من الاستراحة الحالية كنص (إن وُجدت)."""
    meta = CLEANER_MODES[job["mode"]]
    title = {
        "running": f"⚙️ <b>{meta['running']}...</b>",
        "done": "✅ <b>اكتملت التصفية</b>",
        "stopped": "⏹ <b>أُوقفت العملية</b>",
        "blocked": "⛔ <b>توقفت العملية — Instagram طلب التهدئة</b>",
        "session": "🔐 <b>توقفت العملية — مشكلة في الجلسة</b>",
        "failed": "⚠️ <b>توقفت العملية — أخطاء متتالية</b>",
    }[job["status"]]
    lines = [
        title,
        "",
        f"✅ تم {meta['verb']}: <b>{job['done']:,}</b> / <b>{job['total']:,}</b>",
    ]
    if job["failed"]:
        lines.append(f"❌ لم تتأكد: <b>{len(job['failed'])}</b>")
    remaining = len(job["queue"])
    if remaining and job["status"] != "running":
        lines.append(f"⏭️ لم يُنفَّذ: <b>{remaining:,}</b>")
    if job["last"]:
        lines.append(f"🕒 آخر حساب: @{job['last']}")
    if job["status"] == "running" and wait:
        reason = "بلغت الحد المسموح" if job["wait_reason"] == "quota" else "استراحة حماية"
        lines += ["", f"⏸️ {reason} — الاستئناف تلقائياً بعد <b>{wait}</b>."]
    if job["error"] and job["status"] != "done":
        lines += ["", f"<i>{job['error']}</i>"]
    if cooldown and job["status"] == "blocked":
        lines += ["", f"⛔ لن يبدأ أي تنفيذ جديد قبل انتهاء فترة التهدئة: <b>{cooldown}</b>."]
    return "\n".join(lines)


def cleaner_job_keyboard(active: bool) -> InlineKeyboardMarkup:
    if active:
        return InlineKeyboardMarkup(
            [
                [Btn("🔄 تحديث", callback_data=_igc("status")), Btn("⏹ إيقاف", callback_data=_igc("stop"))],
                [Btn("🧹 رجوع للتصفية", callback_data=_igc("home"))],
            ]
        )
    return cleaner_back_keyboard()
