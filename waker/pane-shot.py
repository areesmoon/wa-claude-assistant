#!/usr/bin/env python3
"""Render isi pane tmux (teks) jadi PNG: python3 pane-shot.py <sesi> <out.png>"""
import os, subprocess, sys
from PIL import Image, ImageDraw, ImageFont
sess, out = sys.argv[1], sys.argv[2]
txt = subprocess.run([os.environ.get('TMUX_BIN') or 'tmux', 'capture-pane', '-p', '-t', f'={sess}:'], capture_output=True, encoding='utf-8', errors='replace').stdout
lines = txt.rstrip('\n').split('\n')
while lines and not lines[-1].strip(): lines.pop()
lines = [l.replace('❯', '>').replace('⏵', '>') for l in lines[-45:]] or ['(kosong)']
font = None
for f in ('/usr/share/fonts/dejavu-sans-mono-fonts/DejaVuSansMono.ttf', '/usr/share/fonts/dejavu-sans-fonts/DejaVuSansMono.ttf',
          '/usr/share/fonts/liberation-mono/LiberationMono-Regular.ttf', 'C:/Windows/Fonts/consola.ttf'):
    try: font = ImageFont.truetype(f, 16); break
    except OSError: pass
font = font or ImageFont.load_default()
cw = font.getbbox('M')[2]; lh = 21
w = min(1600, max(400, 24 + cw * max(len(l) for l in lines))); h = 24 + lh * len(lines)
im = Image.new('RGB', (w, h), '#0f172a'); d = ImageDraw.Draw(im)
for i, l in enumerate(lines): d.text((12, 12 + i * lh), l, font=font, fill='#e2e8f0')
im.save(out)
