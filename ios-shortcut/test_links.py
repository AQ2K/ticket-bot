"""يشغّل منطق الاختصار (نفس التعابير والروابط المأخوذة من save-clip.unsigned.plist) على روابط حقيقية.

الاستخدام:  python3 test_links.py tiktok=<رابط> instagram=<رابط> pinterest=<رابط> x=<رابط>
يحتاج curl و ffprobe.
"""
import json, plistlib, re, subprocess, sys, time
from pathlib import Path

UA = "Shortcuts/3036.0.4.2 CFNetwork/1568.100.1 Darwin/24.0.0"
PLIST = Path(__file__).with_name('save-clip.unsigned.plist')
acts = plistlib.loads(PLIST.read_bytes())['WFWorkflowActions']
P = [(a['WFWorkflowActionIdentifier'].split('actions.')[1], a['WFWorkflowActionParameters']) for a in acts]

patterns = [p['WFMatchTextPattern'] for k, p in P if k == 'text.match']
repl = [(p['WFReplaceTextFind'], p['WFReplaceTextReplace']) for k, p in P if k == 'text.replace']
urls = [p['WFURL']['Value']['string'] for k, p in P if k == 'downloadurl']


def pattern(marker):
    return next(x for x in patterns if marker in x)


TK_OK = next(x for x in patterns if x == 'https?://')
IG_CODE, IG_VIDEO = pattern('instagram'), pattern('video_url')
IS_PIN, PIN_VIDEO = pattern('pin\\.it'), pattern('pinimg')
IS_X = pattern('twitter')
FOUND = pattern('[^\\s')
IG_UNESCAPE = [r for r in repl if 'twitter' not in r[0]]
X_REWRITE = next(r for r in repl if 'twitter' in r[0])
TIKWM = next(u for u in urls if 'tikwm.com' in u)
IG_EMBED = next(u for u in urls if 'instagram.com/p/' in u)
SLOT = '￼'  # موضع المتغيّر داخل النص


def get(url, out=None):
    cmd = ['curl', '-sS', '-L', '-m', '120', '-A', UA, '-w', '\n%{http_code} %{content_type} %{size_download}']
    cmd += ['-o', out, url] if out else [url]
    r = subprocess.run(cmd, capture_output=True)
    body, _, meta = r.stdout.rpartition(b'\n')
    return body.decode('utf-8', 'ignore'), meta.decode()


def tiktok_candidates(url):
    data = json.loads(get(TIKWM.replace(SLOT, url))[0]).get('data') or {}
    return f"{data.get('hdplay') or ''} {data.get('play') or ''}"


def run(source, tag):
    """source = ما يصل للاختصار: نص المشاركة + الحافظة."""
    links = re.findall(r'https?://\S+', source)
    if not links:
        return print(f'{tag}: ← نافذة «الصق رابط المقطع هنا»')
    url, direct = links[0], '-'
    if 'tiktok.com' in url:
        direct = tiktok_candidates(url)
        if not re.search(TK_OK, direct):  # مثل الاختصار: محاولة ثانية بعد ثانيتين
            time.sleep(2)
            direct = tiktok_candidates(url)
    if 'instagram.com' in url:
        m = re.search(IG_CODE, url)
        html = get(IG_EMBED.replace(SLOT, m.group(1) if m else ''))[0]
        v = re.search(IG_VIDEO, html)
        direct = v.group(1) if v else ''
        for find, rep in IG_UNESCAPE:
            direct = re.sub(find, rep, direct)
    if re.search(IS_PIN, url):
        direct = '\n'.join(re.findall(PIN_VIDEO, get(url)[0]))
    if re.search(IS_X, url):
        direct = re.sub(X_REWRITE[0], X_REWRITE[1], url)
    found = re.search(FOUND, direct)
    if not found:
        return print(f'{tag}: ✗ إشعار «ما قدرت أطلع المقطع»')
    out = f'/tmp/shortcut_test_{tag}.mp4'
    _, meta = get(found.group(0), out)
    probe = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'stream=codec_name,width,height', '-of', 'csv=p=0', out],
                           capture_output=True, text=True).stdout.split()
    print(f'{tag}: {meta} | {" + ".join(probe)}')


for tag, source in [a.split('=', 1) for a in sys.argv[1:]]:
    run(source, tag)
