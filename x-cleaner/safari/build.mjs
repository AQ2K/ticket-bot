#!/usr/bin/env node
// 🔧 بناء ملفي التثبيت:
//   dist/tool.txt        ← كود الأداة كاملاً (من x-cleaner.js): يُلصق في إجراء «تشغيل JavaScript على صفحة ويب»
//                          في تطبيق الاختصارات، أو في مربع المحمّل، أو في Console المتصفح
//   dist/bookmarklet.txt ← عنوان «javascript:» قصير (من loader.js) يُلصق في عنوان إشارة مرجعية في سفاري
// التشغيل:  npm install terser && node build.mjs     (terser للتصغير فقط — لا يدخل في الناتج شيء غير كود الأداة)
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const { minify } = createRequire(import.meta.url)("terser");

const here = dirname(fileURLToPath(import.meta.url));
const options = { compress: { passes: 2 }, mangle: true, format: { comments: false, ascii_only: false } };
const source = readFileSync(join(here, "x-cleaner.js"), "utf8");
const { code } = await minify(source, options);
const loader = (await minify(readFileSync(join(here, "loader.js"), "utf8"), options)).code;

// في عنوان javascript: نرمّز ما قد يفسده المتصفح فقط (% # والمسافات وما شابه)، ونترك العربية كما هي ليبقى العنوان قصيراً
const SAFE = /[A-Za-z0-9\-_.!~*'();\/?:@&=+$,\[\]]/;
const encode = (text) => [...text].map((ch) => (ch.charCodeAt(0) > 127 || SAFE.test(ch) ? ch : encodeURIComponent(ch))).join("");

const bookmarklet = "javascript:" + encode(loader + ";void 0");
// كود الأداة يُحقن في الصفحة كعنصر script بعنوان blob: (مسموح في سياسة أمان Instagram) بدل أن يعمل مباشرة:
// تطبيق الاختصارات يشغّل الكود في سياق خاص به ينتهي عند completion()، وطلبات الشبكة منه تُرفض بعدها.
// إن مُنع الحقن نشغّله في مكانه كما كان. خارج الاختصارات completion غير موجودة فيُتجاوز سطرها.
// سياسة أمان X تمنع blob: و eval، فلا نحقن الكود كسكربت blob (كما في انستقرام). بدلاً من ذلك:
// • عبر الاختصارات: ينفّذه WebKit مباشرة (سكربت المستخدم لا يخضع لـ CSP الصفحة)، فنتركه كما هو.
// • عبر الإشارة المرجعية: يحفظه المحمّل ويحقنه كسكربت inline يحمل nonce الصفحة (loader.js).
const tool = code + '\ntypeof completion==="function"&&completion();\n';

mkdirSync(join(here, "dist"), { recursive: true });
writeFileSync(join(here, "dist", "bookmarklet.txt"), bookmarklet + "\n");
writeFileSync(join(here, "dist", "tool.txt"), tool);
console.log(`tool: source ${source.length} chars → ${tool.length} · bookmarklet (loader): ${bookmarklet.length} chars`);
