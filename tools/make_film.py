"""Make the page's film: a slow guided tour with a moving camera, spotlights and short captions.

Outputs media/film_hq.mp4 (1920x1080, 30 fps, for posts and talks), media/film.mp4 (1280x720,
two passes, under 14 MB, for the web page) and the poster media/film_poster.jpg. Both films come out
silent; tools/film_music.py then adds the music to both.

How it works. The page is captured at 4K (a 1600x900 viewport at device scale 2.4). Each video
frame is a crop of that capture, so the camera can zoom into a part of the page and the text
stays sharp. A spotlight dims everything but the part being discussed, and a caption names the
section and says what it shows, in a few words. The caption sits at the bottom of the frame,
or at the top when the bottom one would cover the part in the spotlight. Static moments reuse
one capture; animations (the live leaderboard, the side-by-side run, the explainer, the tool's
replay) are captured state by state.

Needs Google Chrome and a Python with websocket-client, pillow and imageio-ffmpeg. Serve the page
first (python3 -m http.server -d project_page 8765), then from the repository root:
    .venv/bin/python project_page/tools/make_film.py
Add --dry to count the film's length and print each section's start without opening Chrome, or
--measure to also drive the page and report any caption that would cover a spotlight, without
recording.
"""

from __future__ import annotations

import base64
import io
import json
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

import imageio_ffmpeg
import websocket
from PIL import Image, ImageDraw, ImageFont

CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
URL = "http://127.0.0.1:8765/index.html"
HERE = Path(__file__).resolve().parent
OUT = HERE.parent / "media"
FONTS = HERE / ".fonts"
FONT_URLS = {
    "RedHatDisplay-Bold.ttf": "https://fonts.gstatic.com/s/redhatdisplay/v21/8vIf7wUr0m80wwYf0QCXZzYzUoTK8RZQvRd-D1NYbouRQk8z_Q.ttf",
    "RedHatDisplay-ExtraBold.ttf": "https://fonts.gstatic.com/s/redhatdisplay/v21/8vIf7wUr0m80wwYf0QCXZzYzUoTK8RZQvRd-D1NYbuyRQk8z_Q.ttf",
}
VW, VH, DSF = 1600, 900, 2.4      # CSS viewport and device scale of the capture (3840 x 2160)
OW, OH, FPS, PORT = 1920, 1080, 30, 9339
BLUE, INK = (31, 95, 214), (17, 24, 39)
PACE = 0.82                        # scales every hold and animation (about 3 minutes in all)
DRY = "--dry" in sys.argv          # count frames only: no browser, no video
MEASURE = "--measure" in sys.argv  # drive the page and check the framing, but record nothing
NOIMG = DRY or MEASURE

CARD_CSS = """
(() => {
  const st = document.createElement('style');
  st.textContent = `
    #filmcard{position:fixed;inset:0;background:#fff;z-index:60;display:none;align-items:center;justify-content:center;text-align:center}
    #filmcard .fc{max-width:1200px;padding:0 60px}
    #filmcard img{width:340px;margin-bottom:30px}
    #filmcard h1{font:800 84px/1.04 "Red Hat Display",system-ui,sans-serif;color:#111827;margin:0}
    #filmcard .sub{font:500 36px/1.3 "Red Hat Text",system-ui,sans-serif;color:#4b5563;margin:20px 0 0}
    #filmcard .by{font:500 28px/1.45 "Red Hat Text",system-ui,sans-serif;color:#111827;margin:30px 0 0}
    #filmcard .q{font:800 58px/1.15 "Red Hat Display",system-ui,sans-serif;color:#111827;margin:0}
    #filmcard .q em{font-style:normal;color:#1f5fd6}
    #filmcard .url{font:500 25px/1.4 "Red Hat Text",system-ui,sans-serif;color:#1f5fd6;margin:26px 0 0}`;
  document.head.appendChild(st);
  document.body.insertAdjacentHTML('beforeend', '<div id="filmcard"></div>');
  return true;
})()
"""


def font(name: str, size: int) -> ImageFont.FreeTypeFont:
    FONTS.mkdir(exist_ok=True)
    path = FONTS / name
    if not path.exists():
        try:
            path.write_bytes(urllib.request.urlopen(urllib.request.Request(FONT_URLS[name], headers={"User-Agent": "Mozilla/5.0"})).read())
        except OSError:
            return ImageFont.truetype("/System/Library/Fonts/Helvetica.ttc", size)
    return ImageFont.truetype(str(path), size)


def ease(u: float) -> float:
    return u * u * (3 - 2 * u)


def lerp(a, b, u):
    return tuple(x + (y - x) * u for x, y in zip(a, b))


class Film:
    def __init__(self) -> None:
        self.n = 0
        self.frames = 0
        self.img: Image.Image | None = None
        self.cam = (0.0, 0.0, float(VW))   # x, y, width of the camera in CSS px of the viewport (16:9)
        self.spot = None                   # spotlight rectangle (x, y, w, h) in CSS px, or None
        self.spot_a = 0.0
        self.sec, self.cap, self.cap_a, self.top = "", "", 0.0, False
        self.last: Image.Image | None = None
        self.marks: list[tuple[str, float]] = []
        self.covered: list[tuple[float, str, float]] = []
        self.f_cap, self.f_sec = font("RedHatDisplay-Bold.ttf", 46), font("RedHatDisplay-ExtraBold.ttf", 26)
        if DRY:
            return
        self.chrome = subprocess.Popen([CHROME, "--headless=new", f"--remote-debugging-port={PORT}", f"--user-data-dir={tempfile.mkdtemp()}",
                                        "--hide-scrollbars", f"--window-size={VW},{VH}", "about:blank"],
                                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(50):
            try:
                tabs = json.loads(urllib.request.urlopen(f"http://127.0.0.1:{PORT}/json").read())
                break
            except OSError:
                time.sleep(0.2)
        self.ws = websocket.create_connection(next(t for t in tabs if t["type"] == "page")["webSocketDebuggerUrl"], max_size=None)
        if MEASURE:
            return
        self.writer = imageio_ffmpeg.write_frames(
            str(OUT / "film_hq.mp4"), (OW, OH), fps=FPS, codec="libx264", pix_fmt_out="yuv420p", quality=None, bitrate=None,
            macro_block_size=8, output_params=["-crf", "18", "-preset", "slow", "-profile:v", "high", "-tune", "stillimage", "-movflags", "+faststart"])
        self.writer.send(None)

    # -- browser
    def call(self, method: str, **params):
        if DRY:
            return {}
        self.n += 1
        self.ws.send(json.dumps({"id": self.n, "method": method, "params": params}))
        while True:
            msg = json.loads(self.ws.recv())
            if msg.get("id") == self.n:
                if "error" in msg:
                    raise RuntimeError(msg["error"])
                return msg.get("result", {})

    def js(self, expr: str):
        if DRY:
            return 1
        return self.call("Runtime.evaluate", expression=expr, returnByValue=True, awaitPromise=True).get("result", {}).get("value")

    def wait(self, expr: str, timeout: float = 150) -> None:
        if DRY:
            return
        end = time.time() + timeout
        while not self.js(expr):
            if time.time() > end:
                raise TimeoutError(expr)
            time.sleep(0.25)

    def snap(self) -> None:
        if NOIMG:
            return
        data = self.call("Page.captureScreenshot", format="png")["data"]
        self.img = Image.open(io.BytesIO(base64.b64decode(data))).convert("RGB")

    def scroll(self, selector: str, top: int = 70) -> None:
        """Scroll so that the element's top sits ``top`` CSS px below the viewport's top."""
        self.js(f"(() => {{ const e = document.querySelector({json.dumps(selector)}); const y = e.getBoundingClientRect().top + scrollY - {top};"
                f" window.scrollTo({{top: Math.max(0, Math.min(y, document.documentElement.scrollHeight - innerHeight)), behavior: 'instant'}}); }})()")
        if not DRY:
            time.sleep(0.25)

    def rect(self, *selectors: str, pad: float = 10):
        """Union of the elements' boxes in viewport CSS px; 'sel@card' takes the enclosing card."""
        if DRY:
            return (100.0, 100.0, 600.0, 300.0)
        r = self.js("(() => { const rs = " + json.dumps(list(selectors)) + ".map(s => { const [q, up] = s.split('@'); let e = document.querySelector(q);"
                    " if (up) e = e.closest('.' + up); return e.getBoundingClientRect(); });"
                    " const x0 = Math.min(...rs.map(r => r.left)), y0 = Math.min(...rs.map(r => r.top)), x1 = Math.max(...rs.map(r => r.right)), y1 = Math.max(...rs.map(r => r.bottom));"
                    " return [x0, y0, x1 - x0, y1 - y0]; })()")
        x, y, w, h = r
        x0, y0 = max(0, x - pad), max(0, y - pad)
        x1, y1 = min(VW, x + w + pad), min(VH, y + h + pad)
        return (x0, y0, x1 - x0, y1 - y0)

    def bullets(self, *selectors: str):
        """Like rect, for list items: widened to the left so that the bullets sit inside the spotlight."""
        x, y, w, h = self.rect(*selectors)
        return (x - 24, y, w + 24, h)

    # -- camera
    @staticmethod
    def fit(r, zmax: float = 2.2, room: float = 1.12):
        """A 16:9 camera that shows rectangle r with some room, zooming in at most ``zmax`` times, and
        leaves the bottom of the frame for the caption."""
        x, y, w, h = r
        cw = min(VW, max(VW / zmax, w * room, h * room * 16 / 9 * 1.18))
        ch = cw * 9 / 16
        cx = x + w / 2
        cy = y + h / 2 + 0.09 * ch
        x0 = min(max(0, cx - cw / 2), VW - cw)
        y0 = min(max(0, cy - ch / 2), VH - ch)
        return (x0, y0, cw)

    def render(self, cam, spot, spot_a, sec, cap, cap_a, top: bool = False) -> Image.Image | None:
        if NOIMG:
            return None
        x0, y0, cw = cam
        ch = cw * 9 / 16
        box = tuple(round(v * DSF) for v in (x0, y0, x0 + cw, y0 + ch))
        im = self.img.crop(box).resize((OW, OH), Image.LANCZOS).convert("RGBA")
        s = OW / cw
        if spot is not None and spot_a > 0.01:
            sx, sy, sw, sh = spot
            r = ((sx - x0) * s, (sy - y0) * s, (sx - x0 + sw) * s, (sy - y0 + sh) * s)
            shade = Image.new("RGBA", (OW, OH), (10, 14, 25, round(118 * spot_a)))
            ImageDraw.Draw(shade).rounded_rectangle(r, radius=16, fill=(0, 0, 0, 0))
            im = Image.alpha_composite(im, shade)
            d = ImageDraw.Draw(im)
            d.rounded_rectangle(r, radius=16, outline=BLUE + (round(255 * spot_a),), width=5)
        if cap and cap_a > 0.01:
            im = self.caption_box(im, sec, cap, cap_a, top)
        return im.convert("RGB")

    def cap_lines(self, sec, cap):
        """The caption's lines and its box's width and height in output px."""
        words, lines, cur = cap.split(), [], ""
        for wd in words:  # wrap at 1300 px
            t = (cur + " " + wd).strip()
            if self.f_cap.getlength(t) > 1300 and cur:
                lines.append(cur)
                cur = wd
            else:
                cur = t
        lines.append(cur)
        tw = max(self.f_cap.getlength(t) for t in lines + ([sec] if sec else []))
        return lines, tw + 2 * 26 + 8, len(lines) * 58 + 2 * 26 - 6 + (36 if sec else 0)

    def cap_box(self, sec, cap, top):
        _, bw, bh = self.cap_lines(sec, cap)
        bx, by = (OW - bw) / 2, (44 if top else OH - 56 - bh)
        return (bx, by, bx + bw, by + bh)

    @staticmethod
    def spot_out(cam, spot):
        x0, y0, cw = cam
        s = OW / cw
        sx, sy, sw, sh = spot
        return ((sx - x0) * s, (sy - y0) * s, (sx - x0 + sw) * s, (sy - y0 + sh) * s)

    @staticmethod
    def hit(a, b, m: float = 14) -> float:
        """Area of rectangle a covered by rectangle b grown by m px on every side."""
        w = min(a[2], b[2] + m) - max(a[0], b[0] - m)
        h = min(a[3], b[3] + m) - max(a[1], b[1] - m)
        return max(0.0, w) * max(0.0, h)

    def place(self, cam, spot, sec, cap) -> bool:
        """True puts the caption at the top: when the bottom one would cover the spotlight and the top one covers less."""
        if spot is None or not cap:
            return False
        r = self.spot_out(cam, spot)
        lo, hi = self.hit(r, self.cap_box(sec, cap, False)), self.hit(r, self.cap_box(sec, cap, True))
        return lo > 0 and hi < lo

    def note_cover(self) -> None:
        """Record a held caption that still covers part of the spotlight."""
        if self.spot is None or not self.cap:
            return
        r = self.spot_out(self.cam, self.spot)
        if MEASURE:
            print(f"  {self.frames / FPS:6.1f} s  zoom {VW / self.cam[2]:.2f}  spot y {r[1]:5.0f}-{r[3]:5.0f}  caption {'top   ' if self.top else 'bottom'}  {self.cap}")
        a = self.hit(r, self.cap_box(self.sec, self.cap, self.top), m=0)
        if a > 0:
            self.covered.append((self.frames / FPS, self.cap, a / max(1.0, (r[2] - r[0]) * (r[3] - r[1]))))

    def mark(self, name: str) -> None:
        self.marks.append((name, self.frames / FPS))

    def caption_box(self, im, sec, cap, a, top=False):
        lines, bw, bh = self.cap_lines(sec, cap)
        lh, pad = 58, 26
        bx, by = (OW - bw) / 2, (44 if top else OH - 56 - bh)
        layer = Image.new("RGBA", (OW, OH), (0, 0, 0, 0))
        d = ImageDraw.Draw(layer)
        d.rounded_rectangle((bx, by, bx + bw, by + bh), radius=18, fill=INK + (round(236 * a),))
        y = by + pad - 4
        if sec:
            d.text((OW / 2, y), sec, font=self.f_sec, fill=(158, 193, 255, round(255 * a)), anchor="mt")
            y += 36
        for t in lines:
            d.text((OW / 2, y), t, font=self.f_cap, fill=(255, 255, 255, round(255 * a)), anchor="mt")
            y += lh
        return Image.alpha_composite(im, layer)

    def put(self, im: Image.Image | None, n: int = 1) -> None:
        if not NOIMG:
            b = im.tobytes()
            for _ in range(n):
                self.writer.send(b)
        self.frames += n
        self.last = im
        if self.frames % 900 < n and not NOIMG:
            print(f"  {self.frames / FPS:6.1f} s", flush=True)

    # -- moves
    def go(self, cam=None, spot="keep", sec=None, cap=None, move: float = 0.9, hold: float = 3.0, top: bool | None = None) -> None:
        """Move the camera and the spotlight, change the caption, all on the current capture, then hold.
        The caption goes where it covers the spotlight least, unless ``top`` says where."""
        cam0, spot0, a0 = self.cam, self.spot, self.spot_a
        cam1 = cam if cam is not None else cam0
        spot1 = spot0 if spot == "keep" else spot
        sec1 = self.sec if sec is None else sec
        cap1 = self.cap if cap is None else cap
        top1 = self.place(cam1, spot1, sec1, cap1) if top is None else top
        new_cap = (cap1, sec1, top1) != (self.cap, self.sec, self.top)
        n = max(1, round(move * FPS))
        for k in range(1, n + 1):
            u = ease(k / n)
            c = lerp(cam0, cam1, u)
            if spot0 is not None and spot1 is not None:
                sr, sa = lerp(spot0, spot1, u), 1.0 if a0 > 0.99 else a0 + (1 - a0) * u
            elif spot1 is not None:
                sr, sa = spot1, u
            elif spot0 is not None:
                sr, sa = spot0, a0 * (1 - u)
            else:
                sr, sa = None, 0.0
            if new_cap:  # fade the old caption out, then the new one in
                if k <= n / 2:
                    s_, t_, ca, tp = self.sec, self.cap, self.cap_a * (1 - 2 * k / n), self.top
                else:
                    s_, t_, ca, tp = sec1, cap1, 2 * k / n - 1, top1
            else:
                s_, t_, ca, tp = sec1, cap1, self.cap_a, top1
            self.put(self.render(c, sr, sa, s_, t_, ca, tp))
        self.cam, self.spot, self.spot_a = cam1, spot1, (1.0 if spot1 is not None else 0.0)
        self.sec, self.cap, self.cap_a, self.top = sec1, cap1, (1.0 if cap1 else 0.0), top1
        self.note_cover()
        if hold > 0:
            self.put(self.render(self.cam, self.spot, self.spot_a, self.sec, self.cap, self.cap_a, self.top), round(hold * PACE * FPS))

    def cut(self, setup, cam=None, spot=None, sec=None, cap=None, fade: float = 0.6, hold: float = 3.0) -> None:
        """Change the page (scroll, click), capture it, and crossfade to the new view."""
        setup()
        self.snap()
        if cam is not None:
            self.cam = cam
        self.spot, self.spot_a = spot, (1.0 if spot is not None else 0.0)
        if sec is not None:
            self.sec = sec
        if cap is not None:
            self.cap, self.cap_a = cap, (1.0 if cap else 0.0)
        self.top = self.place(self.cam, self.spot, self.sec, self.cap)
        self.note_cover()
        new = self.render(self.cam, self.spot, self.spot_a, self.sec, self.cap, self.cap_a, self.top)
        if NOIMG and self.frames:
            self.put(None, max(1, round(fade * FPS)))
        elif self.last is not None:
            n = max(1, round(fade * FPS))
            for k in range(1, n + 1):
                self.put(Image.blend(self.last, new, ease(k / n)))
        self.put(new, max(1, round(hold * PACE * FPS)))

    def animate(self, seconds: float, step, states: int = 15) -> None:
        """Run an animation on the page: ``step(k, n)`` sets state k of n, captured ``states`` times a second."""
        n = max(2, round(seconds * PACE * states))
        rep = round(FPS / states)
        for k in range(n):
            if not DRY:
                step(k, n)
            self.snap()
            self.put(self.render(self.cam, self.spot, self.spot_a, self.sec, self.cap, self.cap_a, self.top), rep)

    def close(self) -> None:
        if DRY:
            return
        if not MEASURE:
            self.writer.close()
        self.chrome.terminate()


def main() -> None:
    OUT.mkdir(exist_ok=True)
    f = Film()
    FULL = (0.0, 0.0, float(VW))
    try:
        f.call("Emulation.setDeviceMetricsOverride", width=VW, height=VH, deviceScaleFactor=DSF, mobile=False)
        f.call("Emulation.setEmulatedMedia", features=[{"name": "prefers-reduced-motion", "value": "reduce"},
                                                       {"name": "prefers-color-scheme", "value": "light"}])
        f.call("Page.navigate", url=URL)
        f.wait("!!(window.rcsHero && rcsHero.count() > 1 && window.rcsDuel && window.rcsExplain)")
        f.wait("[...document.querySelectorAll('.gcard .gn')].length === 5 && [...document.querySelectorAll('.gcard .gn')].every(e => e.textContent !== '…')")
        f.wait("document.fonts.status === 'loaded' && document.querySelectorAll('.katex').length >= 7")
        f.js(CARD_CSS)
        f.js("rcsHero.seed(1); rcsDuel.build(4); document.getElementById('peekRun').click()")
        time.sleep(0.8)
        card = lambda html: (lambda: (f.js(f"(() => {{ const c = document.getElementById('filmcard'); c.innerHTML = {json.dumps(html)}; c.style.display = 'flex'; }})()"), time.sleep(0.4)))
        nocard = lambda: f.js("document.getElementById('filmcard').style.display = 'none'")

        # title and question
        f.mark("title")
        card('<div class="fc"><img src="img/gt-logo.svg" alt=""><h1>Rank Confidence Sequences</h1>'
             '<p class="sub">Anytime-Valid Leaderboards</p><p class="by">Hamed Khosravi · Prof. Xiaoming Huo</p></div>')()
        f.snap()
        poster = f.render(FULL, None, 0, "", "", 0)
        f.put(poster, 4 * FPS)
        f.cut(card('<div class="fc"><p class="q">Which LLM is really the best,<br>and can you know <em>before the evaluation ends</em>?</p></div>'),
              cam=FULL, hold=4.5)

        # the live leaderboard
        f.mark("leaderboard")
        def hero():
            nocard()
            f.js("window.scrollTo({top: 0, behavior: 'instant'}); rcsHero.show(0)")
            time.sleep(0.3)
        f.cut(hero, cam=FULL, hold=1.2)
        rows = f.rect("#raceTicks", "#raceRows")
        f.go(cam=f.fit(f.rect(".race", pad=4), zmax=1.6), spot=rows, sec="The leaderboard", cap="Each bar: the ranks the data certify.", move=1.2, hold=3.0)
        n = f.js("rcsHero.count()")
        f.animate(5.5, lambda k, m: f.js(f"rcsHero.show({round(k * (n // 2) / (m - 1))})"))
        f.go(cam=f.fit(rows), cap="The bars narrow as questions come in.", move=0.9, hold=0)
        f.animate(5.5, lambda k, m: f.js(f"rcsHero.show({n // 2 + round(k * (n - 1 - n // 2) / (m - 1))})"))
        r = f.rect(".counts")
        f.go(cam=f.fit(r, zmax=1.8), spot=r, cap="Zero wrong statements in this run.", move=1.1, hold=3.6)

        # the problem: one sentence at a time
        f.mark("problem")
        f.cut(lambda: f.scroll("#problem .pts", 130), cam=FULL, spot=None, sec="The problem", cap="", hold=0.6)
        r = f.bullets(".pts > li:nth-child(2) > ul > li:nth-child(2)")
        f.go(cam=f.fit(r), spot=r, cap="People check the ranking as results come in.", move=1.1, hold=3.6)
        r = f.bullets(".pts > li:nth-child(3) > ul > li:nth-child(2)")
        f.go(cam=f.fit(r), spot=r, cap="Today's intervals then err in up to 51% of runs.", move=1.0, hold=4.2)
        r = f.bullets(".pts > li:nth-child(4) > ul > li:nth-child(1)", ".pts > li:nth-child(4) > ul > li:nth-child(2)")
        f.go(cam=f.fit(r), spot=r, cap="Ours hold at every look.", move=1.0, hold=3.8)
        f.cut(lambda: (f.scroll("#duel", 80), f.js("rcsDuel.show(40)")), cam=FULL, spot=None, cap="Same run, two methods.", hold=0.2)
        f.go(cam=f.fit(f.rect("#duel", pad=4), zmax=1.4), move=0.9, hold=2.2)
        r = f.rect("#dFixed")
        f.go(cam=f.fit(r), spot=r, cap="Fixed-sample intervals: false claims in red.", move=0.9, hold=0)
        f.animate(8.0, lambda k, m: f.js(f"rcsDuel.show({40 + round(k * 85 / (m - 1))})"))
        r = f.rect("#dOurs")
        f.go(cam=f.fit(r), spot=r, cap="Ours: correct at every look.", move=1.0, hold=0)
        f.animate(4.0, lambda k, m: f.js(f"rcsDuel.show({125 + round(k * 45 / (m - 1))})"))
        f.wait("!document.getElementById('peekRun').disabled", 180)
        f.cut(lambda: f.scroll("#problem .two", 80), cam=FULL, spot=None, cap="", hold=0.3)
        r = f.rect("#peekChart@card")
        f.go(cam=f.fit(r), spot=r, cap="Over 5,000 runs: up to 51% wrong, ours 1.6%.", move=1.1, hold=5.0)
        r = f.rect("#wafZ@card")
        f.go(cam=f.fit(r), spot=r, cap="Rerun it in your browser.", move=1.0, hold=3.5)

        # how it works
        f.mark("how it works")
        f.cut(lambda: (f.scroll("#how .xctrl", 80), f.js("rcsExplain.reset(0, 11)")), cam=FULL, spot=None, sec="How it works", cap="", hold=0.3)
        r = f.rect("#xSliders")
        f.go(cam=f.fit(f.rect("#how .xctrl", "#how .steps", pad=4), zmax=1.3), spot=r, cap="Three models answer questions.", move=1.0, hold=3.0)
        for i, text in enumerate(["Step 1: bet on every pair.", "Step 2: rule out orderings.", "Step 3: report what all agree on."], start=1):
            r = f.rect(f".steps .card:nth-child({i})")
            f.go(cam=f.fit(r), spot=r, cap=text, move=0.8, hold=0)
            f.animate(3.3, lambda k, m: f.js("rcsExplain.step(2)"))
        f.cut(lambda: f.scroll("#math", 64), cam=FULL, spot=None, cap="", hold=0.3)
        r = f.rect(".formulas")
        f.go(cam=f.fit(r, zmax=1.4), spot=r, cap="The same three steps, as formulas.", move=1.0, hold=3.8)
        f.cut(lambda: f.scroll("#contributions", 80), cam=FULL, spot=None, cap="", hold=0.3)
        r = f.rect(".contribs")
        f.go(cam=f.fit(r), spot=r, cap="What the paper proves.", move=1.0, hold=4.5)

        # results
        f.mark("results")
        f.cut(lambda: f.scroll("#results .two", 80), cam=FULL, spot=None, sec="Results", cap="", hold=0.3)
        r = f.rect("#rScale@card")
        f.go(cam=f.fit(r), spot=r, cap="Real leaderboards: no wrong statements.", move=1.1, hold=4.5)
        r = f.rect("#rCost@card")
        f.go(cam=f.fit(r), spot=r, cap="6.2% of MMLU settles the top 3 of 395 LLMs.", move=1.0, hold=4.8)

        # gallery
        f.mark("gallery")
        f.cut(lambda: f.scroll("#gCards", 80), cam=FULL, spot=None, sec="Gallery", cap="", hold=0.3)
        r = f.rect("#gCards")
        f.go(cam=f.fit(r), spot=r, cap="68 LLMs from HELM, five benchmarks.", move=1.1, hold=4.0)
        r = f.rect("#gBest")
        f.go(cam=f.fit(r), spot=r, cap="These could still be the best.", move=1.0, hold=4.0)
        r = f.rect("#gOrgs")
        f.go(cam=f.fit(r), spot=r, cap="Colored by developer.", move=1.0, hold=3.5)
        def openai():
            f.js("document.querySelector('#gOrgs [data-org=\"OpenAI\"]').click()")
            time.sleep(0.4)
        f.cut(openai, hold=0)
        r = f.rect("#gOrgs", "#gList")
        f.go(cam=f.fit(r), spot=r, cap="Filter by developer.", move=0.9, hold=3.8)
        def allorgs():
            f.js("document.querySelector('#gOrgs [data-org=\"\"]').click()")
            time.sleep(0.3)
        f.cut(allorgs, hold=0)
        r = f.rect("#gSearch")
        f.go(cam=f.fit(f.rect("#gSearch", "#gList", pad=4)), spot=r, cap="Or search for a model.", move=0.9, hold=0.6, top=True)
        for k in range(1, 7):
            f.js(f"(() => {{ const s = document.getElementById('gSearch'); s.value = {json.dumps('claude'[:k])}; s.dispatchEvent(new Event('input')); }})()")
            f.snap()
            f.put(f.render(f.cam, f.spot, f.spot_a, f.sec, f.cap, f.cap_a, f.top), 6)
        f.go(spot=f.rect("#gSearch", "#gList"), move=0.7, hold=3.0)
        f.js("(() => { const s = document.getElementById('gSearch'); s.value = ''; s.dispatchEvent(new Event('input')); })()")

        # the tool
        f.mark("try it")
        def own():
            f.scroll("#tool .tool", 80)
            f.js("(() => { const d = document.getElementById('tData'); d.value = 'own'; document.getElementById('tOwn').hidden = false; })()")
            time.sleep(0.3)
        f.cut(own, cam=FULL, spot=None, sec="Try it", cap="", hold=0.3)
        r = f.rect("#tDrop")
        f.go(cam=f.fit(r), spot=r, cap="Upload your scores.", move=1.1, hold=3.2)
        f.go(cap="Excel, CSV, Markdown or evaluation logs.", move=0.6, hold=3.6)
        def example():
            f.js("(() => { const d = document.getElementById('tData'); d.value = 'mmlu_hero'; document.getElementById('tOwn').hidden = true; })()")
            time.sleep(0.3)
        f.cut(example, hold=0)
        r = f.rect("label[for=tK]", "#tRetire@chk")
        f.go(cam=f.fit(r), spot=r, cap="Ask: is a model in the top k?", move=0.9, hold=3.6)
        r = f.rect("#tFind", "#tChips")
        f.go(cam=f.fit(r), spot=r, cap="Certified ranks, top-k status and tiers.", move=1.1, hold=4.2)
        looks = f.js("+document.getElementById('tScrub').max")
        f.cut(lambda: f.scroll(".scrub", 84), cam=FULL, spot=None, cap="", hold=0.2)
        r = f.rect(".scrub", "#tCurve", "#tHeat")
        f.go(cam=f.fit(r), spot=r, cap="Replay any look.", move=0.9, hold=0.3)
        f.animate(4.5, lambda k, m: f.js(f"(() => {{ const s = document.getElementById('tScrub'); s.value = {round(k * looks / (m - 1))}; s.dispatchEvent(new Event('input')); }})()"))
        f.cut(lambda: f.scroll(".tablebox", 80), cam=FULL, spot=None, cap="", hold=0.2)
        r = f.rect(".tablebox")
        f.go(cam=f.fit(r), spot=r, cap="The certified leaderboard.", move=1.0, hold=3.6)
        f.cut(lambda: f.scroll("#tPair", 80), cam=FULL, spot=None, cap="", hold=0.2)
        r = f.rect("#tPair")
        f.go(cam=f.fit(r), spot=r, cap="Compare any two models.", move=1.0, hold=3.8)
        f.cut(lambda: f.scroll("#uSeg", 64), cam=FULL, spot=None, cap="", hold=0.2)
        r = f.rect("#uFigView")
        f.go(cam=f.fit(r), spot=r, cap="Export the figure.", move=1.0, hold=3.0)
        def tab(name):
            return lambda: (f.js(f"document.querySelector('#uSeg [data-u={name}]').click()"), time.sleep(0.3), f.scroll("#tUse", 80))
        f.cut(tab("methods"), hold=0)
        r = f.rect("#uText")
        f.go(cam=f.fit(r), spot=r, cap="Copy a methods paragraph.", move=0.8, hold=3.4)
        f.cut(tab("badge"), hold=0)
        r = f.rect("#uBadgeView", "#uModel")
        f.go(cam=f.fit(r), spot=r, cap="Or a badge for your model.", move=0.9, hold=3.4)

        # python, FAQ, cite
        f.mark("python, faq, cite")
        f.cut(lambda: f.scroll("#python .two", 80), cam=FULL, spot=None, sec="Python", cap="", hold=0.2)
        r = f.rect("#pyInstall@code", "#pyUse@code")
        f.go(cam=f.fit(r), spot=r, cap="Or use the Python package.", move=1.0, hold=4.0)
        def faq():
            f.scroll("#faq", 80)
            f.js("document.querySelector('#faq summary').click()")
            time.sleep(0.3)
        f.cut(faq, cam=FULL, spot=None, sec="FAQ", cap="", hold=0.2)
        r = f.rect("#faq details")
        f.go(cam=f.fit(r), spot=r, cap="Common questions, answered.", move=1.0, hold=3.8)
        f.cut(lambda: f.scroll("#cite", 80), cam=FULL, spot=None, sec="Cite", cap="", hold=0.2)
        r = f.rect("#bib@code")
        f.go(cam=f.fit(r), spot=r, cap="Cite the paper.", move=1.0, hold=3.2)

        # end card
        f.mark("end card")
        f.cut(card('<div class="fc"><h1>Rank Confidence Sequences</h1><p class="sub">Anytime-Valid Leaderboards</p>'
                   '<p class="by">Hamed Khosravi · Prof. Xiaoming Huo<br>Georgia Institute of Technology</p>'
                   '<p class="url">github.com/HamedKhosravi99/rank-confidence-sequences-supplement</p></div>'),
              cam=FULL, spot=None, sec="", cap="", hold=5.0)
    finally:
        f.close()
    f.mark("end")
    print("sections:", ", ".join(f"{name} {t:.1f} s" for name, t in f.marks))
    for t, cap, frac in f.covered:
        print(f"  caption covers {frac:.0%} of the spotlight at {t:.1f} s: {cap}")
    if NOIMG:
        print(f"{f.frames} frames, {f.frames / FPS:.1f} s ({'dry run' if DRY else 'measured, not recorded'})")
        return
    poster.save(OUT / "film_poster.jpg", quality=90)
    # the web version: 1280 x 720 in two passes, under 14 MB
    ff, seconds = imageio_ffmpeg.get_ffmpeg_exe(), f.frames / FPS
    rate = f"{int(13.4e6 * 8 / seconds / 1000)}k"
    log = str(Path(tempfile.mkdtemp()) / "pass")
    common = ["-i", str(OUT / "film_hq.mp4"), "-vf", "scale=1280:720:flags=lanczos", "-c:v", "libx264", "-b:v", rate, "-preset", "slow",
              "-profile:v", "high", "-pix_fmt", "yuv420p", "-an", "-passlogfile", log]
    subprocess.run([ff, "-y", "-loglevel", "error", *common, "-pass", "1", "-f", "mp4", "/dev/null"], check=True)
    subprocess.run([ff, "-y", "-loglevel", "error", *common, "-pass", "2", "-movflags", "+faststart", str(OUT / "film.mp4")], check=True)
    for name in ("film_hq.mp4", "film.mp4"):
        print(f"{name}: {(OUT / name).stat().st_size / 1e6:.1f} MB")
    print(f"{f.frames} frames, {seconds:.1f} s")


if __name__ == "__main__":
    sys.exit(main())
