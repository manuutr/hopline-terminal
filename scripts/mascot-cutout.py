#!/usr/bin/env python3
"""
Split each mascot tile into a still background plate and a character layer, so the character can
move over its own background (renderer/src/features/ai/Mascot.tsx). Dev tool: the outputs are
committed; run it again only when the art changes.

    python3 scripts/mascot-cutout.py [--check DIR]

For each tile (assets/aira/*.webp, assets/avatars/*.webp):
  - the background is what a flood fill from the tile's edge reaches while staying near the edge
    colour (the tiles are flat pastel fills);
  - the plate is the tile with the character's area filled by diffusion from the background around
    it, so a character that moves a few pixels never uncovers a ghost of itself;
  - the character layer keeps the tile's pixels inside the mask, with a one-pixel soft edge whose
    colour has the background unmixed from it (no halo of the fill on a moved edge).
--check writes, per tile, the character offset by a few pixels over its plate at 120 px, to look at.
"""
import sys
from collections import deque
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent / 'apps/desktop/src/renderer/src/assets'
SETS = [('aira', ROOT / 'aira'), ('avatars', ROOT / 'avatars')]
# How far (RGB distance) a pixel may be from the edge colour and still be background, and how far
# from its neighbour (a gentle gradient is still background; a line is not).
NEAR_BG = 46.0
STEP = 14.0


def background(rgb: np.ndarray, alpha: np.ndarray) -> np.ndarray:
    h, w, _ = rgb.shape
    edge = np.zeros((h, w), bool)
    # Top and sides only: the characters are cropped at the bottom edge, where fur or feathers near
    # the fill colour would let the background eat into them.
    edge[:3, :] = edge[:, :3] = edge[:, -3:] = True
    # Rounded corners are transparent in the avatar tiles: the fill starts at opaque edge pixels.
    seeds = edge & (alpha > 250)
    ref = np.median(rgb[seeds], axis=0)
    dist = np.linalg.norm(rgb - ref, axis=2)
    bg = np.zeros((h, w), bool)
    q = deque()
    for y, x in zip(*np.nonzero(seeds & (dist < NEAR_BG))):
        bg[y, x] = True
        q.append((y, x))
    while q:
        y, x = q.popleft()
        for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            ny, nx = y + dy, x + dx
            if 0 <= ny < h and 0 <= nx < w and not bg[ny, nx] and alpha[ny, nx] > 250 and dist[ny, nx] < NEAR_BG:
                if np.linalg.norm(rgb[ny, nx] - rgb[y, x]) < STEP:
                    bg[ny, nx] = True
                    q.append((ny, nx))
    # Transparent corners count as background too (nothing to draw there).
    return bg | (alpha <= 250)


def plate(rgb: np.ndarray, bg: np.ndarray) -> np.ndarray:
    """The character's area filled by diffusion from the background around it."""
    out = rgb.copy()
    hole = ~bg & ~ring(bg.shape)
    # Start from the mean so the diffusion converges quickly.
    out[hole] = rgb[bg].mean(axis=0)
    for _ in range(400):
        avg = (np.roll(out, 1, 0) + np.roll(out, -1, 0) + np.roll(out, 1, 1) + np.roll(out, -1, 1)) / 4
        out[hole] = avg[hole]
    return out


RING = 3


def ring(shape) -> np.ndarray:
    r = np.zeros(shape, bool)
    r[:RING, :] = r[-RING:, :] = r[:, :RING] = r[:, -RING:] = True
    return r


def cutout(rgb: np.ndarray, bg: np.ndarray, fill: np.ndarray) -> np.ndarray:
    # The tile's outer ring never moves (some tiles have a thin frame there): it stays in the plate.
    fg = ~bg & ~ring(bg.shape)
    # A one-pixel soft edge: character pixels next to the background get an alpha from how far
    # their colour is from the fill behind them, and that fill is unmixed from their colour.
    neighbour_bg = np.zeros_like(bg)
    for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
        neighbour_bg |= np.roll(bg, (dy, dx), (0, 1))
    edge = fg & neighbour_bg
    a = fg.astype(float)
    d = np.linalg.norm(rgb - fill, axis=2)
    a[edge] = np.clip(d[edge] / (NEAR_BG * 1.6), 0.35, 1.0)
    colour = rgb.copy()
    m = edge
    colour[m] = np.clip((rgb[m] - (1 - a[m])[:, None] * fill[m]) / a[m][:, None], 0, 255)
    return np.dstack([colour, a * 255]).astype(np.uint8)


def main() -> None:
    check = Path(sys.argv[sys.argv.index('--check') + 1]) if '--check' in sys.argv else None
    if check:
        check.mkdir(parents=True, exist_ok=True)
    for name, folder in SETS:
        (folder / 'layers').mkdir(exist_ok=True)
        for src in sorted(folder.glob('*.webp')):
            im = Image.open(src).convert('RGBA')
            arr = np.asarray(im).astype(float)
            rgb, alpha = arr[..., :3], arr[..., 3]
            bg = background(rgb, alpha)
            fill = plate(rgb, bg)
            fg = cutout(rgb, bg, fill)
            base = np.dstack([fill, alpha]).astype(np.uint8)
            # The plate is a smooth fill: 96 px is plenty, drawn scaled up. Aira's poses share one
            # ground, so only the idle pose's plate is kept.
            if name == 'aira' and src.stem != 'idle':
                (folder / 'layers' / (src.stem + '-plate.webp')).unlink(missing_ok=True)
            else:
                Image.fromarray(base, 'RGBA').resize((96, 96), Image.LANCZOS).save(folder / 'layers' / (src.stem + '-plate.webp'), quality=85, method=6)
            Image.fromarray(fg, 'RGBA').save(folder / 'layers' / (src.stem + '-fg.webp'), quality=92, method=6)
            share = 100 * (~bg).mean()
            print(f'{name}/{src.stem}: character {share:.0f}% of the tile')
            if check:
                p = Image.fromarray(base, 'RGBA')
                f = Image.fromarray(fg, 'RGBA')
                sheet = Image.new('RGBA', (256 * 3, 256), (24, 24, 24, 255))
                sheet.alpha_composite(im, (0, 0))
                moved = p.copy()
                moved.alpha_composite(f.transform(f.size, Image.AFFINE, (1.04, 0.03, -8, 0, 1.04, -6)), (0, 0))
                sheet.alpha_composite(moved, (256, 0))
                checker = Image.new('RGBA', (256, 256), (255, 0, 255, 255))
                checker.alpha_composite(f)
                sheet.alpha_composite(checker, (512, 0))
                sheet.save(check / f'{name}-{src.stem}.png')


if __name__ == '__main__':
    main()
