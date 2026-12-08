"""يشغّل ملف الاختصار المبني (save-clip.unsigned.plist) إجراءً إجراءً على روابط حقيقية.

ليس إعادة كتابة للمنطق: يقرأ الإجراءات نفسها (التعابير، الروابط، الشروط، الحلقات) وينفّذها،
فيكشف أخطاء التعابير وربط المتغيّرات. لا يغني عن التجربة على الآيفون.

الاستخدام:
    python3 test_links.py اسم=<المنسوخ في الحافظة> ...
    python3 test_links.py "اسم=|<ما يُلصق في النافذة>"      (حافظة فارغة ثم لصق يدوي)
يحتاج curl و ffprobe.

ما لا نعرف سلوكه على الآيفون نجعله مفتاحاً، لنتأكد أن البدائل تعمل حين يفشل:
    SIM_SRC=13      أيّ طرق قراءة مصدر الصفحة تنجح (١ HTML-نص، ٢ HTML-متغيّر، ٣ إعادة التسمية، ٤ Base64).
                    الافتراضي: ولا واحدة (أسوأ حالة).
    SIM_EXPAND=0    «توسيع الرابط» لا يرجّع شيئاً.
    SIM_HEADERS=0   الترويسات المخصّصة تُهمَل.
    SIM_DENY=.jpg   أي رابط يحوي هذا النص يرجّع رسالة رفض (لاختبار بدائل الامتداد).
    SIM_MOCK=youtubei=/path/resp.json   أي طلب يحوي النص يُجاب من ملف JSON محلي (لخدمة تحجب خادم الاختبار).
    SIM_PLIST=whatsapp.unsigned.plist   اختصار آخر من هذا المجلد بدل «حفظ المقطع».
                    («ترجمة النص» تُحاكى بوسم اللغة فقط، و«فتح الرابط» يُسجَّل ولا يُفتح.)
    SIM_JS=page.json    صفحة سفاري وهمية لإجراء «تشغيل JavaScript على صفحة الويب» (يحتاج node):
                    {"url", "cookie", "html", "responses": {"<جزء من الرابط>": {"status", "body"}},
                     "video": "<src>", "imgs": [{"src", "w", "h"}]}  — انظر ig-story.sample.json
"""
import base64, html, json, os, plistlib, re, subprocess, sys, tempfile, time
from pathlib import Path

UA = "Shortcuts/3036.0.4.2 CFNetwork/1568.100.1 Darwin/24.0.0"
PLIST = Path(__file__).with_name(os.environ.get('SIM_PLIST', 'save-clip.unsigned.plist'))
ACTIONS = plistlib.loads(PLIST.read_bytes())['WFWorkflowActions']
SLOT = '\ufffc'  # موضع المتغيّر داخل النص
SRC_OK = set(os.environ.get('SIM_SRC', ''))
EXPAND_OK = os.environ.get('SIM_EXPAND', '1') != '0'
HEADERS_OK = os.environ.get('SIM_HEADERS', '1') != '0'
DENY = os.environ.get('SIM_DENY', '')
MOCK = dict(x.split('=', 1) for x in os.environ.get('SIM_MOCK', '').split(',') if '=' in x)
JS_PAGE = os.environ.get('SIM_JS', '')
TMP = Path(tempfile.mkdtemp(prefix='shortcut_test_'))

# صفحة سفاري وهمية: location و document و fetch من ملف الوصف، و completion يطبع الناتج
PAGE_HARNESS = r"""
const fs = require('fs');
const sc = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const js = fs.readFileSync(process.argv[3], 'utf8');
const u = new URL(sc.url);
const location = {href: u.href, hostname: u.hostname, pathname: u.pathname, search: u.search};
const img = i => ({src: i.src, currentSrc: i.src, naturalWidth: i.w, naturalHeight: i.h});
const video = sc.video === undefined ? null
  : {currentSrc: sc.video, src: sc.video, querySelector: () => (sc.source ? {src: sc.source} : null)};
const document = {
  cookie: sc.cookie || '',
  documentElement: {innerHTML: sc.html || ''},
  querySelector: q => (q === 'video' ? video : null),
  querySelectorAll: q => (q === 'img' ? (sc.imgs || []).map(img) : []),
};
const calls = [];
const fetch = async url => {
  calls.push(url);
  for (const key of Object.keys(sc.responses || {})) {
    if (!url.includes(key)) continue;
    const r = sc.responses[key];
    if (r.fail) throw new TypeError('Load failed');
    return {status: r.status || 200, text: async () => (typeof r.body === 'string' ? r.body : JSON.stringify(r.body))};
  }
  return {status: 404, text: async () => '<html>Page Not Found</html>'};
};
const completion = value => { console.log(JSON.stringify({value, calls})); process.exit(0); };
new Function('location', 'document', 'fetch', 'completion', js)(location, document, fetch, completion);
"""


def run_page_js(code):
    if not JS_PAGE:
        raise Stop('خطأ نظام: «تشغيل JavaScript على صفحة الويب» يحتاج صفحة سفاري (SIM_JS)')
    (TMP / 'harness.js').write_text(PAGE_HARNESS, encoding='utf-8')
    (TMP / 'page.js').write_text(code, encoding='utf-8')
    r = subprocess.run(['node', str(TMP / 'harness.js'), JS_PAGE, str(TMP / 'page.js')], capture_output=True, text=True, timeout=30)
    if r.returncode or not r.stdout.strip():
        raise Stop('خطأ نظام: السكربت لم يكتمل — ' + (r.stderr.strip().split('\n')[-1] if r.stderr else 'بلا ناتج'))
    got = json.loads(r.stdout)
    print('      طلبات السكربت:', ' | '.join(got['calls']) or '—')
    return got['value']


class File:
    def __init__(self, path, ctype, size):
        self.path, self.ctype, self.size = path, ctype, size


class Page(str):
    """ناتج «إحضار محتويات رابط» لصفحة HTML: إذا حُوِّل إلى نص يعطي النص الظاهر لا المصدر."""

    def rendered(self):
        text = re.sub(r'(?is)<(script|style)\b.*?</\1>', ' ', self)
        return ' '.join(html.unescape(re.sub(r'<[^>]+>', ' ', text)).split())


class Stop(Exception):
    pass


def as_text(items):
    """كما تفعل «الاختصارات»: العناصر تُضمّ بسطر جديد، والقاموس يصير JSON (بشرطات مهرّبة)."""
    out = []
    for it in items:
        if isinstance(it, (dict, list)):
            out.append(json.dumps(it, ensure_ascii=False).replace('/', '\\/'))
        elif isinstance(it, File):
            out.append('')  # الصورة/الفيديو لا نصّ له
        elif isinstance(it, Page):
            out.append(it.rendered())
        else:
            out.append(str(it))
    return '\n'.join(out)


class Run:
    def __init__(self, shared, clipboard, typed):
        self.vars, self.outputs, self.saved, self.notes = {}, {}, [], []
        self.shared, self.clipboard, self.typed = shared, clipboard, typed
        self.n = 0

    # ── قراءة القيم ──
    def ref(self, v):
        kind = v.get('Type')
        if kind == 'ActionOutput':
            return self.outputs.get(v['OutputUUID'], [])
        if kind == 'Variable':
            return self.vars.get(v['VariableName'], [])
        if kind == 'ExtensionInput':
            return [self.shared] if self.shared else []
        if kind == 'Clipboard':
            return [self.clipboard] if self.clipboard else []
        raise ValueError(f'نوع متغيّر غير معروف: {kind}')

    def value(self, param):
        """قيمة مُدخل: نص ثابت، حقل نص فيه متغيّرات، أو متغيّر مباشر."""
        if not isinstance(param, dict):
            return [param]
        kind, val = param.get('WFSerializationType'), param.get('Value', {})
        if kind == 'WFTextTokenAttachment':
            return self.ref(val)
        if kind == 'WFTextTokenString':
            text, atts = val['string'], val.get('attachmentsByRange', {})
            if text == SLOT and len(atts) == 1:  # متغيّر واحد فقط ← يمرّ بنوعه
                return self.ref(next(iter(atts.values())))
            for rng in sorted(atts, key=lambda r: -int(r.strip('{}').split(',')[0])):
                pos = int(rng.strip('{}').split(',')[0])
                text = text[:pos] + as_text(self.ref(atts[rng])) + text[pos + 1:]
            return [text]
        raise ValueError(f'ترميز غير معروف: {kind}')

    def text(self, param):
        return as_text(self.value(param))

    def fields(self, state):
        """قاموس «الاختصارات» (WFDictionaryFieldValue) إلى قاموس عادي."""
        out = {}
        for it in state['Value']['WFDictionaryFieldValueItems']:
            kind, val = it['WFItemType'], it['WFValue']
            if kind == 1:
                out[self.text(it['WFKey'])] = self.fields(val['Value'])
            elif kind == 4:
                out[self.text(it['WFKey'])] = bool(val['Value'])
            elif kind == 3:
                out[self.text(it['WFKey'])] = float(self.text(val)) if '.' in self.text(val) else int(self.text(val))
            else:
                out[self.text(it['WFKey'])] = self.text(val)
        return out

    # ── الشبكة ──
    def fetch(self, url, headers=(), body=None):
        if DENY and DENY in url:
            return ['<?xml version="1.0"?><Error><Code>AccessDenied</Code><Message>Access Denied</Message></Error>']
        for needle, mock in MOCK.items():
            if needle in url:
                return [json.loads(Path(mock).read_text('utf-8'))]
        self.n += 1
        path = TMP / f'f{self.n}'
        extra = [x for k, v in headers for x in ('-H', f'{k}: {v}')] if HEADERS_OK else []
        if body is not None:
            extra += ['-X', 'POST', '-H', 'Content-Type: application/json', '--data-binary', json.dumps(body)]
        r = subprocess.run(['curl', '-sS', '-L', '--compressed', '-m', '180', '-A', UA, *extra, '-o', str(path),
                            '-w', '%{http_code}|%{content_type}', url], capture_output=True, text=True)
        code, _, ctype = r.stdout.partition('|')
        if not path.exists():
            raise Stop(f'خطأ نظام: تعذّر إحضار {url[:60]} ({r.stderr.strip()[:60]})')
        if 'json' in ctype:
            return [json.loads(path.read_text('utf-8', 'ignore'))]
        if 'html' in ctype:
            return [Page(path.read_text('utf-8', 'ignore'))]
        if 'xml' in ctype or ctype.startswith('text/'):
            return [path.read_text('utf-8', 'ignore')]
        return [File(str(path), ctype, path.stat().st_size)]

    # ── التنفيذ ──
    def run(self):
        try:
            self.block(0, len(ACTIONS))
        except Stop as stop:
            if stop.args:
                self.notes.append(stop.args[0])
        return self

    def group_end(self, start, mode):
        gid = ACTIONS[start]['WFWorkflowActionParameters']['GroupingIdentifier']
        for j in range(start + 1, len(ACTIONS)):
            p = ACTIONS[j]['WFWorkflowActionParameters']
            if p.get('GroupingIdentifier') == gid and p.get('WFControlFlowMode') == mode:
                return j
        return None

    def block(self, i, end):
        while i < end:
            a = ACTIONS[i]
            kind, p = a['WFWorkflowActionIdentifier'].split('actions.')[1], a['WFWorkflowActionParameters']
            out = None
            if kind == 'conditional' and p.get('WFControlFlowMode') == 0:
                stop, other = self.group_end(i, 2), self.group_end(i, 1)
                items = self.ref(p['WFInput']['Variable']['Value'])
                cond = p['WFCondition']
                ok = {100: bool(items), 101: not items}.get(cond)
                if cond == 99:
                    ok = p['WFConditionalActionString'] in as_text(items)
                if ok is None:
                    raise ValueError(f'شرط غير مدعوم: {cond}')
                if ok:
                    self.block(i + 1, other if other is not None else stop)
                elif other is not None:
                    self.block(other + 1, stop)
                i = stop + 1
                continue
            if kind == 'repeat.each' and p.get('WFControlFlowMode') == 0:
                stop = self.group_end(i, 2)
                for item in list(self.value(p['WFInput'])):
                    self.vars['Repeat Item'] = [item]
                    self.block(i + 1, stop)
                i = stop + 1
                continue
            if kind in ('conditional', 'repeat.each', 'nothing'):
                pass
            elif kind == 'gettext':
                out = [self.text(p['WFTextActionText'])]  # نص فارغ = عنصر (له قيمة)
            elif kind == 'setvariable':
                self.vars[p['WFVariableName']] = list(self.value(p['WFInput']))
            elif kind == 'text.match':
                out = [m.group(0) for m in re.finditer(self.text(p['WFMatchTextPattern']), self.text(p['text']))]
            elif kind == 'text.replace':
                src, find, rep = self.text(p['WFInput']), self.text(p['WFReplaceTextFind']), self.text(p['WFReplaceTextReplace'])
                if p.get('WFReplaceTextRegularExpression'):
                    out = [re.sub(find, re.sub(r'\$(\d)', r'\\g<\1>', rep), src)]
                else:
                    out = [src.replace(find, rep)]
            elif kind == 'ask':
                if self.typed is None:
                    raise Stop(f'← نافذة «{p["WFAskActionPrompt"]}» (أُلغيت)')
                self.notes.append('← نافذة اللصق')
                out = [self.typed]
            elif kind == 'notification':
                self.notes.append('إشعار: ' + self.text(p['WFNotificationActionBody']))
            elif kind == 'exit':
                raise Stop()
            elif kind == 'getitemfromlist':
                out = self.value(p['WFInput'])[:1]
            elif kind == 'downloadurl':
                items = p.get('WFHTTPHeaders', {}).get('Value', {}).get('WFDictionaryFieldValueItems', [])
                body = self.fields(p['WFJSONValues']) if p.get('WFHTTPBodyType') == 'JSON' else None
                out = self.fetch(self.text(p['WFURL']), [(self.text(h['WFKey']), self.text(h['WFValue'])) for h in items], body)
            elif kind == 'getvalueforkey':
                src = self.value(p['WFInput'])
                got = src[0].get(p['WFDictionaryKey']) if src and isinstance(src[0], dict) else None
                out = [] if got in (None, '', []) else (list(got) if isinstance(got, list) else [got])
            elif kind == 'gethtmlfromrichtext':
                src = self.value(p['WFInput'])
                way = '1' if p['WFInput']['WFSerializationType'] == 'WFTextTokenString' else '2'
                if way in SRC_OK and src and isinstance(src[0], Page):
                    out = [str(src[0])]
                else:  # HTML مُعاد توليده من النص الظاهر
                    out = ['<html><body><p>' + html.escape(as_text(src)) + '</p></body></html>']
            elif kind == 'setitemname':
                src = self.value(p['WFInput'])
                out = [str(src[0])] if '3' in SRC_OK and src and isinstance(src[0], Page) else src
            elif kind == 'base64encode':
                src = self.value(p['WFInput'])
                if p.get('WFEncodeMode') == 'Decode':
                    raw = base64.b64decode(as_text(src)).decode('utf-8', 'ignore')
                    out = [raw if '4' in SRC_OK else Page(raw)]
                else:
                    data = Path(src[0].path).read_bytes() if src and isinstance(src[0], File) else str(src[0] if src else '').encode()
                    out = [base64.b64encode(data).decode()]
            elif kind == 'count':
                out = [len(as_text(self.value(p['Input'])))]
            elif kind == 'url.expand':
                if EXPAND_OK:
                    r = subprocess.run(['curl', '-sS', '-L', '-m', '30', '-A', UA, '-o', '/dev/null', '-w', '%{url_effective}',
                                        as_text(self.value(p['URL']))], capture_output=True, text=True)
                    out = [r.stdout or as_text(self.value(p['URL']))]
                else:
                    out = []
            elif kind == 'delay':
                time.sleep(float(p.get('WFDelayTime', 1)))
            elif kind == 'text.translate':
                out = [f"[→{p['WFSelectedLanguage']}] " + self.text(p['WFInputText'])]
            elif kind == 'setclipboard':
                self.notes.append('حافظة: ' + as_text(self.value(p['WFInput'])))
            elif kind == 'alert':
                self.notes.append(f"تنبيه «{self.text(p['WFAlertActionTitle'])}»: " + self.text(p['WFAlertActionMessage']))
            elif kind == 'runjavascriptonwebpage':
                out = [run_page_js(p['WFJavaScript'])]
            elif kind == 'openurl':
                self.notes.append('فتح: ' + self.text(p['WFInput']))
            elif kind == 'savetocameraroll':
                for item in self.value(p['WFInput']):
                    if not isinstance(item, File) or not (item.ctype.startswith('video/') or item.ctype.startswith('image/')):
                        raise Stop(f'خطأ نظام: الحفظ في الصور لملف ليس صورة/فيديو ({getattr(item, "ctype", type(item).__name__)})')
                    self.saved.append(item)
            else:
                raise ValueError(f'إجراء غير مدعوم في المحاكي: {kind}')
            if out is not None and 'UUID' in p:
                self.outputs[p['UUID']] = out
            i += 1


def describe(f):
    dims = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,width,height',
                           '-of', 'csv=p=0', f.path], capture_output=True, text=True).stdout.strip().replace(',', ' ', 1).replace(',', '×')
    return f'{f.ctype} {f.size // 1024}KB {dims}'


for arg in sys.argv[1:]:
    tag, _, spec = arg.partition('=')
    clipboard, sep, typed = spec.partition('|')
    r = Run('', clipboard.strip(), typed.strip() if sep else None).run()
    print(f'● {tag}: {len(r.saved)} ملف محفوظ' + (' — ' + ' / '.join(r.notes) if r.notes else ''))
    for f in r.saved:
        print('     ', describe(f))
    time.sleep(1.5)  # حدّ خدمة TikTok المجانية: طلب واحد في الثانية
