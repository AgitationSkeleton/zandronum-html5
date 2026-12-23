"""The app icons (the installed web app, iOS's Home Screen, the Android app): Freedoom's status-bar
face (icons/favicon.png, tools/make_favicon.py; BSD) on black, pixel-sharp, in the sizes the
manifest and index.html name.

    python tools/make_app_icons.py
    ... tools/make_app_icons.py --android [RES]   the Android app's launcher icons and splash screens,
                                                 redrawn at the sizes RES (default
                                                 mobile/android/app/src/main/res) already has
"""
import glob
import sys
import os
from PIL import Image

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))


def icon(face, size, fill):
    """face scaled by a whole number to cover `fill` of the square, centred on black."""
    out = Image.new('RGBA', (size, size), (0, 0, 0, 255))
    box = face.getbbox() or (0, 0, face.width, face.height)
    f = face.crop(box)
    k = max(1, int(size * fill / max(f.width, f.height)))
    f = f.resize((f.width * k, f.height * k), Image.NEAREST)
    out.alpha_composite(f, ((size - f.width) // 2, (size - f.height) // 2))
    return out


def android(face, res):
    """Every launcher icon and splash screen in res, redrawn at its own size: the face on black
    (an adaptive icon's foreground keeps it inside the middle two thirds, its safe zone)."""
    for path in sorted(glob.glob(os.path.join(res, 'mipmap-*', '*.png')) + glob.glob(os.path.join(res, 'drawable*', 'splash.png'))):
        w, h = Image.open(path).size
        name = os.path.basename(path)
        if name == 'splash.png':
            out = Image.new('RGBA', (w, h), (0, 0, 0, 255))
            out.alpha_composite(icon(face, min(w, h) // 2, 0.9), ((w - min(w, h) // 2) // 2, (h - min(w, h) // 2) // 2))
        elif name == 'ic_launcher_foreground.png':
            out = Image.new('RGBA', (w, h), (0, 0, 0, 0))
            f = icon(face, int(w * 0.6), 0.9)
            out.alpha_composite(f, ((w - f.width) // 2, (h - f.height) // 2))
        else:
            out = icon(face, w, 0.8)
            if 'round' in name:
                mask = Image.new('L', (w, h), 0)
                from PIL import ImageDraw
                ImageDraw.Draw(mask).ellipse((0, 0, w - 1, h - 1), fill=255)
                out.putalpha(mask)
        out.save(path, optimize=True)
        print(os.path.relpath(path, ROOT))


def main():
    face = Image.open(os.path.join(ROOT, 'icons', 'favicon.png')).convert('RGBA')
    if '--android' in sys.argv:
        rest = [a for a in sys.argv[1:] if a != '--android']
        android(face, rest[0] if rest else os.path.join(ROOT, 'mobile', 'android', 'app', 'src', 'main', 'res'))
        return
    for name, size, fill in (('icon-192.png', 192, 0.8), ('icon-512.png', 512, 0.8),
                             ('icon-maskable-512.png', 512, 0.6), ('apple-touch-icon.png', 180, 0.8)):
        icon(face, size, fill).convert('RGB').save(os.path.join(ROOT, 'icons', name), optimize=True)
        print('icons/' + name)


if __name__ == '__main__':
    main()
