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

def pick(kind, key):
    return [p[key] for k, p in P if k == kind and key in p]

match_pats = pick('text.match', 'WFMatchTextPattern')
repl = [(p['WFReplaceTextFind'], p['WFReplaceTextReplace']) for k, p in P if k == 'text.replace']
urls = [p['WFURL']['Value']['string'] for k, p in P if k == 'downloadurl']
IG_CODE, IG_VIDEO, IS_PIN, PIN_VIDEO, IS_X = match_pats
TIKWM = next(u for u in urls if 'tikwm.com' in u)
IG_EMBED = next(u for u in urls if 'instagram.com/p/' in u)

def get(url, out=None):
    cmd = ['curl', '-sS', '-L', '-m', '120', '-A', UA, '-w', '\n%{http_code} %{content_type} %{size_download}']
    cmd += ['-o', out, url] if out else [url]
    r = subprocess.run(cmd, capture_output=True)
    body, _, meta = r.stdout.rpartition(b'\n')
    return body.decode('utf-8', 'ignore'), meta.decode()

def run(url, tag):
    if not url:
        return print(f'{tag}: ✗ لا يوجد رابط في الحافظة')
    direct = ''
    if 'tiktok.com' in url:
        for attempt in range(2):  # مثل الاختصار: محاولة ثانية بعد ثانيتين
            data = json.loads(get(TIKWM.replace('￼', url))[0]).get('data') or {}
            direct = data.get('hdplay') or data.get('play') or ''
            if direct:
                break
            time.sleep(2)
    if 'instagram.com' in url:
        m = re.search(IG_CODE, url)
        html = get(IG_EMBED.replace('￼', m.group(1)))[0]
        v = re.search(IG_VIDEO, html)
        direct = v.group(1) if v else ''
        for find, rep in repl[:3]:
            direct = re.sub(find, rep, direct)
    if re.search(IS_PIN, url):
        html = get(url)[0]
        v = re.search(PIN_VIDEO, html)
        direct = v.group(0) if v else ''
    if re.search(IS_X, url):
        direct = re.sub(repl[3][0], repl[3][1], url)
    if not direct:
        return print(f'{tag}: ✗ لا يوجد رابط مباشر')
    out = f'/tmp/shortcut_test_{tag}.mp4'
    _, meta = get(direct, out)
    probe = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'stream=codec_name,width,height', '-of', 'csv=p=0', out],
                           capture_output=True, text=True).stdout.split()
    print(f'{tag}: {meta} | {" + ".join(probe)}')

for tag, url in [a.split('=', 1) for a in sys.argv[1:]]:
    run(url, tag)
