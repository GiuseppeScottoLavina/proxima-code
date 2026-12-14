#!/usr/bin/env python3
"""Compare the screenshots of this round with the ones of the commit before.

The point is not the number of pixels that moved but where they moved: a menu
that gained a column of rows differs inside the popup, a bar that kept its
words differs along the bottom of the panel.
"""
from PIL import Image, ImageChops
import sys
import pathlib

new, base = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
for path in sorted(new.rglob('*.png')):
    other = base / path.relative_to(new)
    if not other.exists():
        print(f'{path.relative_to(new)}: no base image')
        continue
    a, b = Image.open(path).convert('RGB'), Image.open(other).convert('RGB')
    if a.size != b.size:
        print(f'{path.relative_to(new)}: size {a.size} vs {b.size}')
        continue
    diff = ImageChops.difference(a, b)
    box = diff.getbbox()
    changed = sum(1 for p in diff.getdata() if p != (0, 0, 0))
    scale = ' (scale 2)' if box else ''
    where = f'{box[0] // 2},{box[1] // 2} -> {box[2] // 2},{box[3] // 2} css' if box else 'identical'
    print(f'{path.relative_to(new)}: {changed:>8} px differ, area {where}{scale}')
