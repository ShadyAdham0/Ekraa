"""Generates the Ekraa logo: logo.svg, logo.png, ekraa.ico  (python tools/make_logo.py)"""
from PIL import Image, ImageDraw
import os
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
G1, G2, GOLD = (30, 168, 128), (10, 84, 64), (240, 193, 83)
BARS = [(68, 34), (98, 66), (128, 98), (158, 66), (188, 34)]  # (x centre, height) in a 256 box, centred at y=190

SVG = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1ea880"/><stop offset="1" stop-color="#0a5440"/></linearGradient>
<mask id="m"><rect width="256" height="256" fill="#fff"/><circle cx="170" cy="74" r="40" fill="#000"/></mask></defs>
<rect width="256" height="256" rx="58" fill="url(#g)"/>
<circle cx="150" cy="82" r="46" fill="#f0c153" mask="url(#m)"/>
{''.join(f'<rect x="{x - 8}" y="{190 - h / 2}" width="16" height="{h}" rx="8" fill="#fff"/>' for x, h in BARS)}
</svg>'''
open(os.path.join(OUT, 'logo.svg'), 'w').write(SVG)

S = 8; N = 256 * S  # supersampled render
def sc(v): return int(v * S)
bg = Image.new('RGBA', (N, N))
px = bg.load()
for y in range(N):  # diagonal gradient
    for x in range(0, N):
        t = (x + y) / (2 * N)
        px[x, y] = tuple(int(G1[i] + (G2[i] - G1[i]) * t) for i in range(3)) + (255,)
d = ImageDraw.Draw(bg)
cres = Image.new('RGBA', (N, N), (0, 0, 0, 0)); cd = ImageDraw.Draw(cres)
cd.ellipse([sc(150 - 46), sc(82 - 46), sc(150 + 46), sc(82 + 46)], fill=GOLD + (255,))
cd.ellipse([sc(170 - 40), sc(74 - 40), sc(170 + 40), sc(74 + 40)], fill=(0, 0, 0, 0))
bg.alpha_composite(cres)
for x, h in BARS:
    d.rounded_rectangle([sc(x - 8), sc(190 - h / 2), sc(x + 8), sc(190 + h / 2)], radius=sc(8), fill=(255, 255, 255, 255))
mask = Image.new('L', (N, N), 0); ImageDraw.Draw(mask).rounded_rectangle([0, 0, N - 1, N - 1], radius=sc(58), fill=255)
bg.putalpha(mask)
big = bg.resize((512, 512), Image.LANCZOS); big.save(os.path.join(OUT, 'logo.png'))
bg.resize((256, 256), Image.LANCZOS).save(os.path.join(OUT, 'ekraa.ico'), sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
print('ok')
