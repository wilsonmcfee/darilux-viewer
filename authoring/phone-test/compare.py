"""Builds results/compare.html, one file with every picture in it, from what shoot.js took.
   sam2env/Scripts/python.exe authoring/phone-test/compare.py"""
import base64, io, os, re
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
PICS, SPLATS = os.path.join(HERE, 'results', 'pictures'), os.path.join(HERE, '..', '..', 'public', 'splats')
LIVE = {'a': 'studio-a/combined-v2/studio-a-mobile.sog', 'b': 'studio-b/combined-v2/studio-b-mobile.sog', 'c': 'studio-c/control/combined-v2/studio-c-mobile.sog',
        'd': 'studio-d/combined-v3/studio-d-mobile.sog', 'e': 'studio-e/combined-v3/studio-e-mobile.sog'}
COUNT = {'a': 693468, 'b': 699015, 'c': 693182, 'd': 702997, 'e': 704893}
NAME = {'pmc-mains': 'PMC mains', 'pmc-monitors': 'PMC monitors', 'dolby-atmos-monitors': 'Dolby Atmos monitors', 'boston-upright': 'Boston Upright', 'room': 'Room and console'}
FIRST = ['room', 'monitors', 'pmc-mains', 'pmc-monitors', 'dolby-atmos-monitors', 'outboard']      # what a room is judged by


def pic(name):
    im = Image.open(os.path.join(PICS, name)).convert('RGB').resize((720, 1558), Image.LANCZOS)
    out = io.BytesIO()
    im.save(out, 'WEBP', quality=84, method=6)
    return 'data:image/webp;base64,' + base64.b64encode(out.getvalue()).decode()


def figure(a, b, title, la, lb):
    return f'<figure><div class="pair"><div class="one a"><img loading="lazy" alt="{title}, {la}" src="{pic(a)}"><i>{la}</i></div><div class="one b"><img loading="lazy" alt="{title}, {lb}" src="{pic(b)}"><i>{lb}</i></div></div><figcaption>{title}</figcaption></figure>'


mb = lambda f: os.path.getsize(os.path.join(SPLATS, f)) / 1e6
rows, rooms = '', ''
for r in 'abcde':
    x, y = mb(LIVE[r]), mb(f'studio-{r}/ultralight-v1/studio-{r}-ultralight.sog')
    rows += f'<tr><th>Studio {r.upper()}</th><td>{x:.1f} MB</td><td>{y:.1f} MB</td><td>{round(100 - 100 * y / x)}% smaller</td><td>{COUNT[r] // 1000}K</td></tr>'
    ids = [re.match(r'(.-\d+-(.+))-1m\.jpg', f).groups() for f in os.listdir(PICS) if re.match(rf'{r}-\d+-.+-1m\.jpg', f)]
    ids.sort(key=lambda i: (FIRST.index(i[1]) if i[1] in FIRST else 99, i[0]))
    note = '<p class="note">Studio C’s Ultralight was trained on the photos before sharpening, so it is the softest of the five.</p>' if r == 'c' else ''
    rooms += f'<section><h2>Studio {r.upper()}</h2>{note}<div class="grid">' + ''.join(figure(f'{i}-1m.jpg', f'{i}-ultralight.jpg', NAME.get(n, n.replace('-', ' ').capitalize()), '1M', 'Ultralight') for i, n in ids) + '</div></section>'
colour = ''.join(figure(f'b-{i}-stepping.jpg', f'b-{i}-1m.jpg', t, 'Live setting', 'New') for i, t in (('3-outboard', 'Studio B, Outboard'), ('2-hazelrigg', 'Studio B, Hazelrigg'), ('5-wurli', 'Studio B, Wurli')))

page = f'''<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Phone models compared</title><style>
:root{{color-scheme:dark}} *{{box-sizing:border-box}} body{{margin:0;background:#14100c;color:#efeae2;font:400 15px/1.55 system-ui,sans-serif}}
main{{max-width:1500px;margin:auto;padding:20px 16px 60px}} h1{{font-size:24px;margin:8px 0 6px;font-weight:600}} h2{{font-size:19px;margin:36px 0 10px;font-weight:600}} p{{max-width:70ch;margin:0 0 12px;color:#cfc7bb}}
table{{border-collapse:collapse;margin:14px 0 6px;font-variant-numeric:tabular-nums;font-size:14px}} th,td{{text-align:left;padding:6px 16px 6px 0;border-bottom:1px solid #3a332b;font-weight:400}} .table{{overflow-x:auto}}
.bar{{position:sticky;top:0;z-index:2;background:#14100cf2;padding:10px 0;display:flex;gap:8px}} .bar button{{flex:0 1 150px;min-height:44px;border-radius:10px;border:1px solid #6b6053;background:none;color:inherit;font:inherit}} .bar button[aria-pressed=true]{{background:#b8392e;border-color:#b8392e;color:#fff}}
.grid{{display:grid;gap:18px;grid-template-columns:repeat(auto-fill,minmax(min(100%,300px),1fr))}} [data-show=both] .grid{{grid-template-columns:repeat(auto-fill,minmax(min(100%,560px),1fr))}}
figure{{margin:0}} figcaption{{padding:7px 2px;color:#cfc7bb}} .pair{{position:relative;display:grid;gap:4px;cursor:pointer}} .one{{position:relative}} img{{display:block;width:100%;height:auto;border-radius:8px;background:#241e18}}
i{{position:absolute;left:10px;top:10px;font-style:normal;font-size:13px;background:#14100cd9;padding:4px 10px;border-radius:99px}}
.pair>*{{grid-area:1/1}} [data-show=both] .pair{{grid-template-columns:1fr 1fr}} [data-show=both] .pair>*{{grid-area:auto}}
[data-show=a] .pair:not(.flip) .b,[data-show=b] .pair.flip .b{{visibility:hidden}} [data-show=a] .pair.flip .a,[data-show=b] .pair:not(.flip) .a{{visibility:hidden}}
</style></head><body data-show="a"><main><h1>Phone models compared</h1>
<p>The model phones load today (1M) against the Ultralight, at the same hero points, with the same looks, at a phone’s size. Tap a picture to flip it to the other version.</p>
<div class="table"><table><tr><th></th><th>1M (live)</th><th>Ultralight</th><th>Download</th><th>Ultralight splats</th></tr>{rows}</table></div>
<div class="bar"><button data-to="a">First</button><button data-to="b">Second</button><button data-to="both">Side by side</button></div>
{rooms}
<section><h2>Colour, once the camera has parked</h2><p>Same model, same point, same look. First: today’s phone setting, which leaves the colour from an earlier spot in the room. Second: the new gliding colour, which always ends right.</p><div class="grid">{colour}</div></section>
</main><script>
const paint=()=>document.querySelectorAll('.bar button').forEach(b=>b.setAttribute('aria-pressed',b.dataset.to===document.body.dataset.show));
document.querySelector('.bar').onclick=e=>{{const t=e.target.dataset.to;if(!t)return;document.body.dataset.show=t;document.querySelectorAll('.flip').forEach(p=>p.classList.remove('flip'));paint()}};
document.querySelector('main').addEventListener('click',e=>e.target.closest('.pair')?.classList.toggle('flip'));
if(innerWidth>900)document.body.dataset.show='both';paint();
</script></body></html>'''
page = page.replace('data-to="a">First', 'data-to="a">1M').replace('data-to="b">Second', 'data-to="b">Ultralight')
with open(os.path.join(HERE, 'results', 'compare.html'), 'w', encoding='utf8', newline='\n') as f:
    f.write(page)
print(f'{len(page) / 1e6:.1f} MB')
