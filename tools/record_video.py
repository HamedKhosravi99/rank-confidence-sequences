"""Record the live leaderboard of the page as a short video (MP4) and an animated GIF.

Needs Google Chrome, and a Python with websocket-client, pillow and imageio-ffmpeg:
    python3 -m venv .venv && .venv/bin/pip install websocket-client pillow imageio-ffmpeg
Serve the page first (python3 -m http.server -d project_page 8765), then from the repository root:
    .venv/bin/python project_page/tools/record_video.py

Writes project_page/media/leaderboard.mp4 (for posts and talks) and leaderboard.gif (for
READMEs). Each frame is one look of the page's own replay (every 0.5% of MMLU), captured with
transitions off; the item order is fixed by the seed below so the video is reproducible.
"""

from __future__ import annotations

import base64
import io
import json
import subprocess
import tempfile
import time
import urllib.request
from pathlib import Path

import imageio_ffmpeg
import websocket
from PIL import Image

CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
URL = "http://127.0.0.1:8765/index.html"
OUT = Path(__file__).resolve().parents[1] / "media"
PORT, FPS, HOLD_START, HOLD_END, SEED = 9333, 15, 1.0, 3.0, 1


class CDP:
    def __init__(self, ws_url: str) -> None:
        self.ws, self.n = websocket.create_connection(ws_url, max_size=None), 0

    def __call__(self, method: str, **params):
        self.n += 1
        self.ws.send(json.dumps({"id": self.n, "method": method, "params": params}))
        while True:
            msg = json.loads(self.ws.recv())
            if msg.get("id") == self.n:
                if "error" in msg:
                    raise RuntimeError(msg["error"])
                return msg.get("result", {})

    def js(self, expr: str):
        r = self("Runtime.evaluate", expression=expr, returnByValue=True, awaitPromise=True)
        return r.get("result", {}).get("value")


def main() -> None:
    OUT.mkdir(exist_ok=True)
    profile = tempfile.mkdtemp()
    chrome = subprocess.Popen([CHROME, "--headless=new", f"--remote-debugging-port={PORT}", f"--user-data-dir={profile}",
                               "--hide-scrollbars", "--window-size=1300,1000", "about:blank"],
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        for _ in range(50):
            try:
                tabs = json.loads(urllib.request.urlopen(f"http://127.0.0.1:{PORT}/json").read())
                break
            except OSError:
                time.sleep(0.2)
        cdp = CDP(next(t for t in tabs if t["type"] == "page")["webSocketDebuggerUrl"])
        cdp("Emulation.setDeviceMetricsOverride", width=1300, height=1000, deviceScaleFactor=2, mobile=False)
        cdp("Emulation.setEmulatedMedia", features=[{"name": "prefers-reduced-motion", "value": "reduce"},
                                                    {"name": "prefers-color-scheme", "value": "light"}])
        cdp("Page.enable")
        cdp("Page.navigate", url=URL)
        for _ in range(100):
            if cdp.js("!!(window.rcsHero && rcsHero.count() > 1)"):
                break
            time.sleep(0.2)
        cdp.js(f"rcsHero.seed({SEED})")
        n = cdp.js("rcsHero.count()")
        cdp.js("document.fonts.ready.then(() => true)")
        box = cdp.js("(() => { const r = document.querySelector('.race').getBoundingClientRect(); "
                     "return {x: r.x, y: r.y + scrollY, width: r.width, height: r.height}; })()")
        frames = []
        for i in range(n):
            cdp.js(f"rcsHero.show({i})")
            shot = cdp("Page.captureScreenshot", format="png", captureBeyondViewport=True,
                       clip={"x": box["x"] - 12, "y": box["y"] - 12, "width": box["width"] + 24, "height": box["height"] + 24, "scale": 1})
            frames.append(Image.open(io.BytesIO(base64.b64decode(shot["data"]))).convert("RGB"))
        print(f"captured {len(frames)} frames at {frames[0].size}")
    finally:
        chrome.terminate()

    seq = [frames[0]] * int(HOLD_START * FPS) + frames + [frames[-1]] * int(HOLD_END * FPS)
    w, h = frames[0].size
    w, h = w - w % 16, h - h % 16
    writer = imageio_ffmpeg.write_frames(str(OUT / "leaderboard.mp4"), (w, h), fps=FPS, codec="libx264",
                                         pix_fmt_out="yuv420p", quality=None, bitrate=None,
                                         output_params=["-crf", "20", "-preset", "slow", "-movflags", "+faststart"])
    writer.send(None)
    for im in seq:
        writer.send(im.crop((0, 0, w, h)).tobytes())
    writer.close()
    keep = frames[::2] + ([frames[-1]] if (len(frames) - 1) % 2 else [])  # always end on the last look
    small = [im.resize((640, round(640 * im.height / im.width)), Image.LANCZOS) for im in keep]
    gif = [small[0]] * int(HOLD_START * FPS / 2) + small + [small[-1]] * int(HOLD_END * FPS / 2)
    # one palette for every frame, from a mosaic of early, middle and late frames
    picks = [small[i] for i in (0, len(small) // 4, len(small) // 2, len(small) - 1)]
    mosaic = Image.new("RGB", (picks[0].width * len(picks), picks[0].height))
    for i, im in enumerate(picks):
        mosaic.paste(im, (i * im.width, 0))
    palette = mosaic.quantize(colors=96, method=Image.MEDIANCUT)
    pal = [g.quantize(palette=palette, dither=Image.Dither.NONE) for g in gif]
    pal[0].save(OUT / "leaderboard.gif", save_all=True, append_images=pal[1:], duration=int(2000 / FPS), loop=0, optimize=True)
    for f in ("leaderboard.mp4", "leaderboard.gif"):
        print(f, f"{(OUT / f).stat().st_size / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
