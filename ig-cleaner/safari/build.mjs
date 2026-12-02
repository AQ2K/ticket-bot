#!/usr/bin/env node
// 🔧 بناء نسختي التثبيت من ig-cleaner.js:
//   dist/bookmarklet.txt ← عنوان «javascript:» يُلصق في عنوان إشارة مرجعية في سفاري
//   dist/shortcut.txt    ← كود لإجراء «تشغيل JavaScript على صفحة ويب» في تطبيق الاختصارات
// التشغيل:  npm install terser && node build.mjs     (terser للتصغير فقط — لا يدخل في الناتج شيء غير كود الأداة)
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const { minify } = createRequire(import.meta.url)("terser");

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, "ig-cleaner.js"), "utf8");
const { code } = await minify(source, { compress: { passes: 2 }, mangle: true, format: { comments: false, ascii_only: false } });

// في عنوان javascript: نرمّز ما قد يفسده المتصفح فقط (% # والمسافات وما شابه)، ونترك العربية كما هي ليبقى العنوان قصيراً
const SAFE = /[A-Za-z0-9\-_.!~*'();\/?:@&=+$,\[\]]/;
const encode = (text) => [...text].map((ch) => (ch.charCodeAt(0) > 127 || SAFE.test(ch) ? ch : encodeURIComponent(ch))).join("");

const bookmarklet = "javascript:" + encode(code + ";void 0");
const shortcut = code + "\ncompletion();\n";

mkdirSync(join(here, "dist"), { recursive: true });
writeFileSync(join(here, "dist", "bookmarklet.txt"), bookmarklet + "\n");
writeFileSync(join(here, "dist", "shortcut.txt"), shortcut);
console.log(`source ${source.length} chars → minified ${code.length} → bookmarklet ${bookmarklet.length} chars`);
