#!/usr/bin/env python3
"""يحقن ig-story.js في ناتج بناء ig-story.cherri.

الاستخدام:  python3 inject_js.py <الملف المبني غير الموقّع> ig-story.unsigned.plist
"""
import plistlib
import sys
from pathlib import Path

MARK = 'IG_STORY_JS'
src, dst = sys.argv[1], sys.argv[2]
js = Path(__file__).with_name('ig-story.js').read_text(encoding='utf-8')
# التعليقات في أول الملف للقارئ فقط
js = '\n'.join(line for line in js.split('\n') if not line.startswith('//')).strip()

with open(src, 'rb') as f:
    shortcut = plistlib.load(f)
hits = 0
for action in shortcut['WFWorkflowActions']:
    params = action.get('WFWorkflowActionParameters', {})
    if params.get('WFJavaScript') == MARK:
        params['WFJavaScript'] = js
        hits += 1
if hits != 1:
    sys.exit(f'توقّعت علامة واحدة {MARK} ووجدت {hits}')
with open(dst, 'wb') as f:
    plistlib.dump(shortcut, f, fmt=plistlib.FMT_XML)
print(f'حُقن السكربت ({len(js)} حرفاً) في {dst}')
