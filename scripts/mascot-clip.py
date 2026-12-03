#!/usr/bin/env python3
"""
Turn a generated mascot clip (Higgsfield, image-to-video from the pose tile) into the looping
animated WebP the app plays (renderer/src/assets/aira/clips/<pose>.webp). Dev tool: the outputs are
committed; run it again only when a clip is regenerated.

    python3 scripts/mascot-clip.py CLIP.mp4 POSE [--ffmpeg PATH] [--max-drift N] [--wrap] [--out-dir DIR] [--until SECONDS --pingpong]

- Frames are read with ffmpeg, then resampled to 12 fps and 256 px.
- A stretch where the character drifts off the tile (a head turn, a redraw) is cut: frames whose
  difference from the first frame passes --max-drift are dropped, so what is left is the original
  pose and small, faithful motion around it.
- --wrap keeps the on-model stretch that runs through the loop point instead (the clip ends on
  its first frame): from after the last drift to the end, then the start up to the first drift.
  For a clip where bridging the cut would ghost.
- --until keeps only the first SECONDS of the clip, and --pingpong plays that stretch forward then
  back (for a clip that goes off-model later on).
- Each cut is bridged by two blended frames, and the loop is closed with a short cross-fade from
  the last kept frame back to the first.
"""
import glob
import os
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent / 'apps/desktop/src/renderer/src/assets/aira/clips'
FPS_IN = 24
FPS_OUT = 12
SIZE = 256


def arg(name: str, default: str) -> str:
    return sys.argv[sys.argv.index(name) + 1] if name in sys.argv else default


def main() -> None:
    clip, pose = sys.argv[1], sys.argv[2]
    ffmpeg = arg('--ffmpeg', 'ffmpeg')
    max_drift = float(arg('--max-drift', '6'))
    with tempfile.TemporaryDirectory() as tmp:
        env = {**os.environ, 'LD_LIBRARY_PATH': str(Path(ffmpeg).parent)}
        subprocess.run([ffmpeg, '-v', 'error', '-i', clip, f'{tmp}/%04d.png'], check=True, env=env)
        frames = [Image.open(f).convert('RGB') for f in sorted(glob.glob(f'{tmp}/*.png'))]
    step = FPS_IN // FPS_OUT
    frames = [f.resize((SIZE, SIZE), Image.LANCZOS) for f in frames[::step]]
    if '--until' in sys.argv:
        frames = frames[: int(float(arg('--until', '0')) * FPS_OUT)]
    if '--pingpong' in sys.argv:
        frames = frames + frames[-2:0:-1]
    small = [np.asarray(f.convert('L').resize((64, 64)), float) for f in frames]
    drift = [float(np.abs(s - small[0]).mean()) for s in small]
    # Where a stretch was cut, two in-between frames blend across the gap, so the cut is not a pop.
    if '--wrap' in sys.argv:
        off = [i for i, d in enumerate(drift) if d > max_drift]
        if off:
            order = list(range(off[-1] + 1, len(frames))) + list(range(0, off[0]))
            frames, drift = [frames[i] for i in order], [0.0] * len(order)
    keep: list[Image.Image] = []
    gap = False
    for f, d in zip(frames, drift):
        if d > max_drift:
            gap = bool(keep)
            continue
        if gap:
            keep += [Image.blend(keep[-1], f, t) for t in (1 / 3, 2 / 3)]
            gap = False
        keep.append(f)
    print(f'{pose}: {len(frames)} frames, kept {len(keep)} (max drift {max(drift):.1f}, cut above {max_drift})')
    # Close the loop: blend the last few frames toward the first.
    n = min(4, len(keep) // 4)
    for i in range(n):
        t = (i + 1) / (n + 1)
        keep[-n + i] = Image.blend(keep[-n + i], keep[0], t)
    root = Path(arg('--out-dir', str(ROOT)))
    root.mkdir(parents=True, exist_ok=True)
    out = root / f'{pose}.webp'
    keep[0].save(out, save_all=True, append_images=keep[1:], duration=1000 // FPS_OUT, loop=0, quality=80, method=6)
    print(f'{out.name}: {out.stat().st_size // 1024} KB, {len(keep) / FPS_OUT:.1f} s')


if __name__ == '__main__':
    main()
