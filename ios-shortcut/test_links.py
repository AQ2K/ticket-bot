"""يشغّل ملف الاختصار المبني (save-clip.unsigned.plist) إجراءً إجراءً على روابط حقيقية.

ليس إعادة كتابة للمنطق: يقرأ الإجراءات نفسها (التعابير، الروابط، الشروط، الحلقات) وينفّذها،
فيكشف أخطاء التعابير وربط المتغيّرات. لا يغني عن التجربة على الآيفون.

الاستخدام:
    python3 test_links.py اسم=<المنسوخ في الحافظة> ...
    python3 test_links.py "اسم=|<ما يُلصق في النافذة>"      (حافظة فارغة ثم لصق يدوي)
يحتاج curl و ffprobe.
"""
import json, plistlib, re, subprocess, sys, tempfile, time
from pathlib import Path

UA = "Shortcuts/3036.0.4.2 CFNetwork/1568.100.1 Darwin/24.0.0"
PLIST = Path(__file__).with_name('save-clip.unsigned.plist')
ACTIONS = plistlib.loads(PLIST.read_bytes())['WFWorkflowActions']
SLOT = '\ufffc'  # موضع المتغيّر داخل النص
TMP = Path(tempfile.mkdtemp(prefix='shortcut_test_'))


class File:
    def __init__(self, path, ctype, size):
        self.path, self.ctype, self.size = path, ctype, size


class Page(str):
    """ناتج «إحضار محتويات رابط» لصفحة HTML."""


class Stop(Exception):
    pass


def as_text(items):
    """كما تفعل «الاختصارات»: العناصر تُضمّ بسطر جديد، والقاموس يصير JSON (بشرطات مهرّبة)."""
    out = []
    for it in items:
        if isinstance(it, (dict, list)):
            out.append(json.dumps(it, ensure_ascii=False).replace('/', '\\/'))
        elif isinstance(it, File):
            out.append(it.path)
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

    # ── الشبكة ──
    def fetch(self, url):
        self.n += 1
        path = TMP / f'f{self.n}'
        r = subprocess.run(['curl', '-sS', '-L', '-m', '180', '-A', UA, '-o', str(path), '-w', '%{http_code}|%{content_type}', url],
                           capture_output=True, text=True)
        code, _, ctype = r.stdout.partition('|')
        if not path.exists():
            raise Stop(f'خطأ نظام: تعذّر إحضار {url[:60]} ({r.stderr.strip()[:60]})')
        if 'json' in ctype:
            return [json.loads(path.read_text('utf-8', 'ignore'))]
        if 'html' in ctype or ctype.startswith('text/'):
            return [Page(path.read_text('utf-8', 'ignore'))]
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
                out = self.fetch(self.text(p['WFURL']))
            elif kind == 'getvalueforkey':
                src = self.value(p['WFInput'])
                got = src[0].get(p['WFDictionaryKey']) if src and isinstance(src[0], dict) else None
                out = [] if got in (None, '', []) else (list(got) if isinstance(got, list) else [got])
            elif kind == 'gethtmlfromrichtext':
                out = [as_text(self.value(p['WFInput']))]
            elif kind == 'url.expand':
                r = subprocess.run(['curl', '-sS', '-L', '-m', '30', '-A', UA, '-o', '/dev/null', '-w', '%{url_effective}', self.text(p['URL'])],
                                   capture_output=True, text=True)
                out = [r.stdout or self.text(p['URL'])]
            elif kind == 'delay':
                time.sleep(float(p.get('WFDelayTime', 1)))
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
