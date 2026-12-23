"""icons/favicon.png: Freedoom's status-bar face (STFST01 in wads/freedoom2.wad, BSD licence), the
page's icon until src/shell/favicon.js draws the one for the game (Doomguy with the Doom 1 look).

    python tools/make_favicon.py
"""
import os, struct
from PIL import Image

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))


def lump(wad, name):
    n, d = struct.unpack('<ii', wad[4:12])
    for i in range(n):
        p, s, nm = struct.unpack('<ii8s', wad[d + 16 * i:d + 16 * i + 16])
        if nm.rstrip(b'\0').decode('latin1') == name:
            return wad[p:p + s]
    raise SystemExit(f'{name} not found')


def main():
    wad = open(os.path.join(ROOT, 'wads', 'freedoom2.wad'), 'rb').read()
    pal = lump(wad, 'PLAYPAL')[:768]
    patch = lump(wad, 'STFST01')
    w, h = struct.unpack('<hh', patch[:4])
    img = Image.new('RGBA', (w, h))
    for x in range(w):
        col = struct.unpack('<i', patch[8 + 4 * x:12 + 4 * x])[0]
        while patch[col] != 0xFF:
            top, n = patch[col], patch[col + 1]
            for k in range(n):
                c = patch[col + 3 + k]
                img.putpixel((x, top + k), (pal[3 * c], pal[3 * c + 1], pal[3 * c + 2], 255))
            col += n + 4
    k = max(1, 64 // max(w, h))
    big = img.resize((w * k, h * k), Image.NEAREST)
    out = Image.new('RGBA', (64, 64))
    out.alpha_composite(big, ((64 - big.width) // 2, (64 - big.height) // 2))
    out.save(os.path.join(ROOT, 'icons', 'favicon.png'))
    print('icons/favicon.png', out.size)


if __name__ == '__main__':
    main()
