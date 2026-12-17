"""Add the film's music: Erik Satie, Gymnopédie No. 1, played by Robin Alciatore (Musopen), public domain.

Downloads the recording from Wikimedia Commons into tools/tmp/film_music/, fits it to the film and adds
it to both versions:
- It keeps 0.6 s of the recording's leading silence, plays 4.5% slower so that the last chord reaches the
  end card, fades over the last 2.8 s, and is brought to -18 LUFS (one gain for the whole piece).
- media/film_hq.mp4, the 1080p master: the video is copied and the music added as 192 kbps AAC.
- media/film.mp4, the 720p web version: two passes, under 14 MB with the music as 96 kbps AAC.

Run it after make_film.py (which writes silent films), from the repository root:
    .venv/bin/python project_page/tools/film_music.py
"""

from __future__ import annotations

import json
import re
import subprocess
import urllib.request
from pathlib import Path

import imageio_ffmpeg

HERE = Path(__file__).resolve().parent
OUT = HERE.parent / "media"
TMP = HERE / "tmp" / "film_music"
SOURCE = "https://upload.wikimedia.org/wikipedia/commons/9/90/Erik_Satie_-_gymnopedies_-_la_1_ere._lent_et_douloureux.ogg"
FIT = "atrim=start=1.62,asetpts=PTS-STARTPTS,atempo=0.955"   # 2.22 s of silence -> 0.6 s; 4.5% slower
FF = imageio_ffmpeg.get_ffmpeg_exe()


def ff(*args) -> str:
    r = subprocess.run([FF, "-hide_banner", "-y", *map(str, args)], capture_output=True, text=True)
    if r.returncode:
        raise RuntimeError(r.stderr[-1500:])
    return r.stderr


def duration(path: Path) -> float:
    h, m, s = re.search(r"Duration: (\d+):(\d+):([\d.]+)", subprocess.run([FF, "-hide_banner", "-i", str(path)], capture_output=True, text=True).stderr).groups()
    return int(h) * 3600 + int(m) * 60 + float(s)


def loudness(path: Path, pre: str = "") -> dict:
    err = ff("-i", path, "-af", (pre + "," if pre else "") + "loudnorm=I=-18:TP=-1.5:LRA=11:print_format=json", "-f", "null", "-")
    return json.loads(re.search(r"\{[^{}]*\"input_i\"[^{}]*\}", err, re.S).group(0))


def main() -> None:
    TMP.mkdir(parents=True, exist_ok=True)
    src = TMP / "satie.ogg"
    if not src.exists():
        req = urllib.request.Request(SOURCE, headers={"User-Agent": "Mozilla/5.0 (project page build)"})
        src.write_bytes(urllib.request.urlopen(req).read())
    hq = OUT / "film_hq.mp4"
    T = round(duration(hq), 2)

    # the music, fitted to the film, as a lossless intermediate
    m = loudness(src, FIT)
    norm = (f"loudnorm=I=-18:TP=-1.5:LRA=11:measured_I={m['input_i']}:measured_TP={m['input_tp']}:measured_LRA={m['input_lra']}"
            f":measured_thresh={m['input_thresh']}:offset={m['target_offset']}:linear=true")
    wav = TMP / "film_music.wav"
    ff("-i", src, "-af", f"{FIT},{norm},apad,atrim=0:{T},afade=t=out:st={T - 2.8:.2f}:d=2.8", "-ar", 44100, "-ac", 2, "-c:a", "pcm_s16le", wav)

    # the master: same video, music added
    tmp_hq = TMP / "film_hq.mp4"
    ff("-i", hq, "-i", wav, "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", "-c:a", "aac_at", "-b:a", "192k",
       "-movflags", "+faststart", tmp_hq)
    tmp_hq.replace(hq)

    # the web version: 720p, two passes, the whole file under 14 MB
    rate = int(14.0e6 * 8 / T - 96_000 - 8_000)
    video = ["-map", "0:v:0", "-vf", "scale=1280:720:flags=lanczos", "-c:v", "libx264", "-b:v", rate, "-preset", "veryslow",
             "-profile:v", "high", "-pix_fmt", "yuv420p", "-passlogfile", TMP / "pass"]
    ff("-i", hq, *video, "-pass", 1, "-an", "-f", "mp4", "/dev/null")
    ff("-i", hq, "-i", wav, *video, "-pass", 2, "-map", "1:a:0", "-c:a", "aac_at", "-b:a", "96k", "-movflags", "+faststart",
       OUT / "film.mp4")

    for name in ("film_hq.mp4", "film.mp4"):
        p = OUT / name
        print(f"{name}: {p.stat().st_size / 1e6:.1f} MB, {duration(p):.2f} s, music at {float(loudness(p)['input_i']):.1f} LUFS")
    print(f"web video at {rate / 1000:.0f} kbps")


if __name__ == "__main__":
    main()
