#!/usr/bin/env python3
"""Builds docs/assets/hero.svg: the animated README hero.

Run: python3 docs/assets/make-hero.py <folder of frames>
The frames come from a free Pexels video (https://www.pexels.com/video/6953426/,
Pexels license: free to use and change). docs/assets/HERO.md has the ffmpeg commands.
GitHub shows README SVGs as images and loads no outside files, so every image is
embedded as a data URI.
"""
import base64, math, random, sys
from pathlib import Path

HERE = Path(__file__).parent
FR = Path(sys.argv[1]) if len(sys.argv) > 1 else HERE / "hero-frames"
W, H = 1200, 600
LOOP = 12.0

def img(name):
    return "data:image/jpeg;base64," + base64.b64encode((FR / name).read_bytes()).decode()

def png(path):
    return "data:image/png;base64," + base64.b64encode(Path(path).read_bytes()).decode()

def pct(x):
    return f"{max(0, min(100, x * 100)):.2f}%"

css = []

def appear(name, t, dy=6):
    """Hidden until t (part of the loop), a short fade up, hold, then a fade out at the end."""
    css.append(f"@keyframes {name} {{ 0%,{pct(t)} {{ opacity:0; transform:translateY({dy}px); }} "
               f"{pct(t + 0.03)},94% {{ opacity:1; transform:none; }} 100% {{ opacity:0; transform:none; }} }}"
               f" .{name} {{ animation-name:{name}; }}")

# ---------- Layout ----------
C1, C1W = 32, 400          # column 1: link, player, timeline
C2, C2W = 468, 300         # column 2: moment cards
C3, C3W = 804, 364         # column 3: clips
TOP = 112                  # step labels
PLAY0, PLAY1 = 0.08, 0.80  # the playhead crosses the timeline in this part of the loop

PY, PH = 188, 225          # player
TY, TH = PY + PH + 30, 40  # timeline (room above it for the score tags)

MOMENTS = [
    # (start, end on the timeline), score, time label, title, hook, thumbnail
    ((0.16, 0.27), 94, "4:12 – 4:52 · 40 s", "The first two seconds", "“Nobody waits for your intro…”", "thumb-7.jpg"),
    ((0.43, 0.53), 89, "11:05 – 11:38 · 33 s", "Why I post every day", "“Consistency beats talent…”", "thumb-17.jpg"),
    ((0.69, 0.79), 86, "18:40 – 19:21 · 41 s", "My worst stream ever", "“Zero viewers for two hours…”", "thumb-26.jpg"),
]

def found(end):
    return PLAY0 + end * (PLAY1 - PLAY0)

# ---------- Waveform ----------
random.seed(4)
N = 100
bw = C1W / N
wave = []
for i in range(N):
    v = 0.22 + 0.5 * abs(math.sin(i * 0.41)) * (0.55 + 0.45 * random.random())
    for (a, b), *_ in MOMENTS:
        if a <= i / N <= b:
            v = min(1.0, v + 0.38)
    h = max(3, v * (TH - 12))
    wave.append(f'<rect x="{C1 + i * bw + bw * .22:.1f}" y="{TY + TH / 2 - h / 2:.1f}" width="{bw * .56:.2f}" height="{h:.1f}" rx="1"/>')

# ---------- Timeline highlights and cards ----------
marks, cards = [], []
for k, ((a, b), score, tl, title, hook, thumb) in enumerate(MOMENTS):
    t = found(b)
    appear(f"h{k}", t, 3)
    appear(f"k{k}", t + 0.02, 8)
    x1, x2 = C1 + a * C1W, C1 + b * C1W
    marks.append(f'''
    <g class="a h{k}">
      <rect x="{x1:.1f}" y="{TY + 3}" width="{x2 - x1:.1f}" height="{TH - 6}" rx="6" fill="#FFA800" fill-opacity=".2" stroke="#FFA800" stroke-width="1.5"/>
      <rect x="{(x1 + x2) / 2 - 15:.1f}" y="{TY - 22}" width="30" height="17" rx="8.5" fill="#FFA800"/>
      <text x="{(x1 + x2) / 2:.1f}" y="{TY - 10}" text-anchor="middle" class="tag">{score}</text>
    </g>''')
    y = TOP + 16 + k * 100
    cards.append(f'''
    <g class="a k{k}">
      <rect x="{C2}" y="{y}" width="{C2W}" height="88" rx="14" class="card"/>
      <clipPath id="th{k}"><rect x="{C2 + 10}" y="{y + 10}" width="112" height="68" rx="8"/></clipPath>
      <image x="{C2 + 10}" y="{y + 10}" width="112" height="68" preserveAspectRatio="xMidYMid slice" clip-path="url(#th{k})" href="{img(thumb)}"/>
      <rect x="{C2 + 14}" y="{y + 58}" width="34" height="16" rx="5" fill="#000" fill-opacity=".6"/>
      <text x="{C2 + 31}" y="{y + 70}" text-anchor="middle" class="dur">{tl.split("· ")[1]}</text>
      <text x="{C2 + 134}" y="{y + 27}" class="meta">{tl.split(" ·")[0]}</text>
      <text x="{C2 + 134}" y="{y + 48}" class="ctitle">{title}</text>
      <text x="{C2 + 134}" y="{y + 68}" class="hook">{hook}</text>
      <rect x="{C2 + C2W - 46}" y="{y + 13}" width="36" height="20" rx="10" fill="#FFA800"/>
      <text x="{C2 + C2W - 28}" y="{y + 27}" text-anchor="middle" class="tag">{score}</text>
    </g>''')

# ---------- Phones ----------
def phone(cx, cy, w, h, rot, frames, score, cap1, cap2, likes, cls, main=False, side=0):
    sw, sh = w - 10, h - 10
    imgs = "".join(
        f'<image class="{"fa" if i == 0 else "fb"}" x="{-sw / 2}" y="{-sh / 2}" width="{sw}" height="{sh}" preserveAspectRatio="xMidYMid slice" href="{img(f)}"/>'
        for i, f in enumerate(frames))
    fs = 17 if main else 13
    # The x and anchor of the captions: the centre for the front phone, the free side for a back phone.
    cx_cap, anchor = (0, "middle") if side == 0 else ((-sw / 2 + 10, "start") if side < 0 else (sw / 2 - 10, "end"))
    cy1 = sh / 2 - (96 if main else 70)
    if main:
        # Word by word: the word that is said now is yellow.
        w2a, w2b = cap2.split(" ", 1)
        line2 = (f'<text x="0" y="{cy1 + fs + 6}" text-anchor="middle" class="cap" style="font-size:{fs}px">'
                 f'<tspan class="wA">{w2a}</tspan> <tspan class="wB">{w2b}</tspan></text>')
    else:
        line2 = f'<text x="{cx_cap}" y="{cy1 + fs + 5}" text-anchor="{anchor}" class="cap hl" style="font-size:{fs}px">{cap2}</text>'
    ui = ""
    if main:
        ui = f'''
        <g transform="translate({sw / 2 - 24} {-20})">
          <path d="M2 5 C2 -1 10 -1 10 4 C10 -1 18 -1 18 5 C18 11 10 15 10 17 C10 15 2 11 2 5Z" fill="#fff"/>
          <text x="10" y="31" text-anchor="middle" class="tiny">{likes}</text>
          <rect x="3" y="42" width="14" height="11" rx="4" fill="#fff"/><path d="M6 53 l0 4 l4 -4z" fill="#fff"/>
          <text x="10" y="70" text-anchor="middle" class="tiny">1.4K</text>
          <path d="M4 86 l13 -6 l0 12 z" fill="#fff"/>
          <text x="10" y="106" text-anchor="middle" class="tiny">Share</text>
        </g>
        <text x="{-sw / 2 + 12}" y="{sh / 2 - 34}" class="handle">@yourchannel</text>
        <text x="{-sw / 2 + 12}" y="{sh / 2 - 19}" class="tiny" style="text-anchor:start">The first two seconds · #podcast</text>
        <rect x="{-sw / 2 + 12}" y="{sh / 2 - 9}" width="{sw - 24}" height="2.5" rx="1.25" fill="#fff" fill-opacity=".3"/>
        <rect class="prog" x="{-sw / 2 + 12}" y="{sh / 2 - 9}" width="{sw - 24}" height="2.5" rx="1.25" fill="#fff"/>'''
    return f'''
  <g transform="translate({cx} {cy}) rotate({rot})">
   <g class="a {cls}">
    <rect x="{-w / 2 + 3}" y="{-h / 2 + 12}" width="{w}" height="{h}" rx="{w * .14:.1f}" fill="#000" opacity=".3" filter="url(#soft)"/>
    <rect x="{-w / 2}" y="{-h / 2}" width="{w}" height="{h}" rx="{w * .14:.1f}" fill="#0b0b0c" stroke="#3a3a3f"/>
    <clipPath id="s{cls}"><rect x="{-sw / 2}" y="{-sh / 2}" width="{sw}" height="{sh}" rx="{w * .12:.1f}"/></clipPath>
    <g clip-path="url(#s{cls})">
      {imgs}
      <rect x="{-sw / 2}" y="{-sh / 2}" width="{sw}" height="{sh}" fill="url(#shade)"/>
      <rect x="{-sw / 2 + 10}" y="{-sh / 2 + 24}" width="{58 if main else 48}" height="{19 if main else 16}" rx="9" fill="#FFA800"/>
      <text x="{-sw / 2 + 10 + (29 if main else 24)}" y="{-sh / 2 + (37.5 if main else 35.5)}" text-anchor="middle" class="tag" style="font-size:{10 if main else 8.5}px">Score {score}</text>
      <text x="{cx_cap}" y="{cy1}" text-anchor="{anchor}" class="cap" style="font-size:{fs}px">{cap1}</text>
      {line2}
      {ui}
    </g>
    <rect x="{-w * .13:.1f}" y="{-h / 2 + 9}" width="{w * .26:.1f}" height="{h * .026:.1f}" rx="{h * .013:.1f}" fill="#0b0b0c"/>
   </g>
  </g>'''

appear("pm", found(MOMENTS[0][0][1]) + 0.06, 10)
appear("pb1", found(MOMENTS[1][0][1]) + 0.06, 10)
appear("pb2", found(MOMENTS[2][0][1]) + 0.06, 10)

PCX = C3 + C3W / 2
phones = (
    phone(PCX - 108, TOP + 212, 150, 268, -7, ["back-2.jpg"], 89, "post", "daily", "", "pb1", side=-1)
    + phone(PCX + 108, TOP + 212, 150, 268, 7, ["back-1.jpg"], 86, "zero", "viewers", "", "pb2", side=1)
    + phone(PCX, TOP + 196, 196, 350, 0, ["phone-a.jpg", "phone-b.jpg"], 94, "nobody waits", "for intros", "38.2K", "pm", main=True)
)

LOGO = png(HERE / "editin-logo.png")

svg = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}" role="img" aria-labelledby="t d">
  <title id="t">editin-live turns a live stream into short vertical clips while you are still live</title>
  <desc id="d">Step 1: paste a live stream link; the stream plays and its timeline shows the best moments light up with a score. Step 2: the moments arrive as cards with a thumbnail, time, title and hook. Step 3: each moment becomes a 9:16 clip with word captions, ready for TikTok, YouTube Shorts and Instagram Reels.</desc>
  <defs>
    <linearGradient id="shade" x1="0" y1="0" x2="0" y2="1"><stop offset=".4" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".72"/></linearGradient>
    <linearGradient id="ptop" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity=".45"/><stop offset=".3" stop-color="#000" stop-opacity="0"/><stop offset=".7" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".6"/></linearGradient>
    <filter id="soft" x="-25%" y="-25%" width="150%" height="150%"><feGaussianBlur stdDeviation="9"/></filter>
    <clipPath id="player"><rect x="{C1}" y="{PY}" width="{C1W}" height="{PH}" rx="12"/></clipPath>
  </defs>
  <style>
    :root {{ --bg:#ffffff; --card:#f7f7f8; --line:#e6e6e9; --fg:#0a0a0a; --mute:#6b6b73; --btn:#0a0a0a; --btnt:#fff; --wave:#d4d4d8; }}
    @media (prefers-color-scheme: dark) {{
      :root {{ --bg:#0d1117; --card:#161b22; --line:#2b3138; --fg:#f0f6fc; --mute:#8b949e; --btn:#f0f6fc; --btnt:#0d1117; --wave:#3a414a; }}
    }}
    text {{ font-family: ui-sans-serif, -apple-system, "Segoe UI", Inter, Helvetica, Arial, sans-serif; fill: var(--fg); }}
    .bg {{ fill: var(--bg); stroke: var(--line); }}
    .card {{ fill: var(--card); stroke: var(--line); }}
    .brand {{ font-size: 22px; font-weight: 600; letter-spacing: -.01em; }}
    .sub {{ font-size: 13px; fill: var(--mute); }}
    .pill {{ font-size: 12px; }}
    .step {{ font-size: 13px; fill: var(--mute); }}
    .step tspan {{ font-weight: 600; fill: var(--fg); }}
    .note {{ font-size: 11.5px; fill: var(--mute); }}
    .meta {{ font-size: 11px; fill: var(--mute); }}
    .ctitle {{ font-size: 14.5px; font-weight: 600; }}
    .hook {{ font-size: 11px; fill: var(--mute); }}
    .tag {{ font-size: 10.5px; font-weight: 700; fill: #111; }}
    .dur {{ font-size: 9.5px; fill: #fff; }}
    .url {{ font-size: 12.5px; }}
    .btn {{ fill: var(--btn); }} .btnt {{ fill: var(--btnt); font-size: 12px; font-weight: 600; }}
    .ov {{ fill: #fff; font-size: 11px; font-weight: 600; }}
    .cap {{ font-weight: 800; fill: #fff; paint-order: stroke; stroke: #000; stroke-width: 4px; stroke-linejoin: round; }}
    .cap.hl {{ fill: #FACC15; }}
    .tiny {{ font-size: 8.5px; fill: #fff; }}
    .handle {{ font-size: 11px; font-weight: 700; fill: #fff; }}
    .chip {{ fill: var(--card); stroke: var(--line); }} .chipt {{ font-size: 11.5px; }}
    .wave rect {{ fill: var(--wave); }}
    .arrow {{ stroke: var(--mute); stroke-opacity: .5; stroke-width: 1.5; fill: none; }}

    .live {{ animation: pulse 1.6s ease-in-out infinite; }}
    @keyframes pulse {{ 0%,100% {{ opacity:1; }} 50% {{ opacity:.4; }} }}
    /* The stream: three real frames that fade into each other. */
    .pf0 {{ opacity: 1; }}
    .pf1 {{ opacity: 0; animation: pfa {LOOP}s linear infinite; }} .pf2 {{ opacity: 0; animation: pfb {LOOP}s linear infinite; }}
    @keyframes pfa {{ 0%,30% {{ opacity:0; }} 34%,63% {{ opacity:1; }} 67%,100% {{ opacity:0; }} }}
    @keyframes pfb {{ 0%,63% {{ opacity:0; }} 67%,96% {{ opacity:1; }} 100% {{ opacity:0; }} }}
    .fb {{ animation: fb 3s ease-in-out infinite alternate; opacity: 0; }}
    @keyframes fb {{ 0%,40% {{ opacity:0; }} 60%,100% {{ opacity:1; }} }}
    .wA {{ animation: wA 1.8s steps(1) infinite; }} .wB {{ animation: wB 1.8s steps(1) infinite; }}
    @keyframes wA {{ 0% {{ fill:#FACC15; }} 50% {{ fill:#fff; }} }}
    @keyframes wB {{ 0% {{ fill:#fff; }} 50% {{ fill:#FACC15; }} }}
    .prog {{ transform-box: fill-box; transform-origin: left center; animation: prog 6s linear infinite; }}
    @keyframes prog {{ 0% {{ transform: scaleX(0); }} 100% {{ transform: scaleX(1); }} }}
    .played {{ fill: #FFA800; transform-box: fill-box; transform-origin: left center; animation: play {LOOP}s linear infinite; }}
    .head {{ animation: head {LOOP}s linear infinite; }}
    @keyframes play {{ 0%,{pct(PLAY0)} {{ transform: scaleX(0); }} {pct(PLAY1)},100% {{ transform: scaleX(1); }} }}
    @keyframes head {{ 0%,{pct(PLAY0)} {{ transform: translateX(0); }} {pct(PLAY1)},100% {{ transform: translateX({C1W}px); }} }}
    .press {{ animation: press {LOOP}s infinite; opacity: 0; }}
    @keyframes press {{ 0%,4% {{ opacity:0; }} 5%,7% {{ opacity:1; }} 9%,100% {{ opacity:0; }} }}
    .a {{ opacity: 0; transform-box: fill-box; animation-duration: {LOOP}s; animation-iteration-count: infinite; animation-timing-function: cubic-bezier(.2,.7,.2,1); }}
    {chr(10).join("    " + c for c in css)}
    @media (prefers-reduced-motion: reduce) {{
      .a, .played, .head, .live, .wA, .wB, .prog {{ animation: none !important; opacity: 1; transform: none; }}
      .head {{ transform: translateX({C1W}px); }}
      .fb, .press {{ animation: none; opacity: 0; }}
      .pf1, .pf2 {{ animation: none; opacity: 0; }}
      .wA {{ fill: #FACC15; }}
    }}
  </style>

  <rect x=".5" y=".5" width="{W - 1}" height="{H - 1}" rx="20" class="bg"/>

  <!-- Header -->
  <image x="32" y="28" width="40" height="40" href="{LOGO}"/>
  <text x="84" y="47" class="brand">editin-live</text>
  <text x="84" y="65" class="sub">Live stream in. Short clips out. Free and open source.</text>
  <g transform="translate({W - 32} 34)">
    <rect x="-506" y="0" width="152" height="28" rx="14" class="chip"/><text x="-430" y="18.5" text-anchor="middle" class="pill">First moment in ~20 s</text>
    <rect x="-344" y="0" width="160" height="28" rx="14" class="chip"/><text x="-264" y="18.5" text-anchor="middle" class="pill">$0 with local models</text>
    <rect x="-174" y="0" width="174" height="28" rx="14" class="chip"/><text x="-87" y="18.5" text-anchor="middle" class="pill">MCP for Claude &amp; Cursor</text>
  </g>

  <!-- 1. The live stream -->
  <text x="{C1}" y="{TOP}" class="step"><tspan>1</tspan>  Paste a live stream link</text>
  <rect x="{C1}" y="{TOP + 16}" width="{C1W}" height="44" rx="22" class="card"/>
  <circle class="live" cx="{C1 + 22}" cy="{TOP + 38}" r="4" fill="#ef4444"/>
  <text x="{C1 + 34}" y="{TOP + 42.5}" class="url">youtube.com/live/podcast-ep-42</text>
  <rect x="{C1 + C1W - 92}" y="{TOP + 22}" width="86" height="32" rx="16" class="btn"/>
  <text x="{C1 + C1W - 49}" y="{TOP + 42.5}" text-anchor="middle" class="btnt">Find clips</text>
  <rect class="press" x="{C1 + C1W - 92}" y="{TOP + 22}" width="86" height="32" rx="16" fill="#FFA800" fill-opacity=".35"/>

  <g clip-path="url(#player)">
    <image class="pf pf0" x="{C1}" y="{PY}" width="{C1W}" height="{PH}" preserveAspectRatio="xMidYMid slice" href="{img("player-2.jpg")}"/>
    <image class="pf pf1" x="{C1}" y="{PY}" width="{C1W}" height="{PH}" preserveAspectRatio="xMidYMid slice" href="{img("player-12.jpg")}"/>
    <image class="pf pf2" x="{C1}" y="{PY}" width="{C1W}" height="{PH}" preserveAspectRatio="xMidYMid slice" href="{img("player-22.jpg")}"/>
    <rect x="{C1}" y="{PY}" width="{C1W}" height="{PH}" fill="url(#ptop)"/>
  </g>
  <rect x="{C1}" y="{PY}" width="{C1W}" height="{PH}" rx="12" fill="none" stroke="var(--line)"/>
  <rect x="{C1 + 12}" y="{PY + 12}" width="48" height="20" rx="5" fill="#ef4444"/>
  <circle class="live" cx="{C1 + 23}" cy="{PY + 22}" r="3.2" fill="#fff"/>
  <text x="{C1 + 30}" y="{PY + 26}" class="ov">LIVE</text>
  <rect x="{C1 + 66}" y="{PY + 12}" width="96" height="20" rx="5" fill="#000" fill-opacity=".5"/>
  <text x="{C1 + 114}" y="{PY + 26}" text-anchor="middle" class="ov" style="font-weight:500">3.2K watching</text>
  <text x="{C1 + 14}" y="{PY + PH - 14}" class="ov">Ep. 42 · How to grow on short video</text>

  <rect x="{C1}" y="{TY}" width="{C1W}" height="{TH}" rx="10" class="card"/>
  <g class="wave">{"".join(wave)}</g>
  <rect class="played" x="{C1}" y="{TY + TH - 3}" width="{C1W}" height="3" rx="1.5"/>
  {"".join(marks)}
  <g class="head"><rect x="{C1 - 1}" y="{TY - 4}" width="2" height="{TH + 8}" rx="1" fill="var(--fg)"/></g>
  <text x="{C1}" y="{TY + TH + 24}" class="note">Reads the last 15 minutes first, then follows the stream.</text>
  <text x="{C1}" y="{TY + TH + 40}" class="note">Works with YouTube Live, Twitch, VODs and podcasts.</text>

  <path class="arrow" d="M{C1 + C1W + 10} {TOP + 38} h16 m-5 -5 l5 5 l-5 5"/>

  <!-- 2. The moments -->
  <text x="{C2}" y="{TOP}" class="step"><tspan>2</tspan>  The best moments arrive</text>
  {"".join(cards)}
  <text x="{C2}" y="{TOP + 330}" class="note">Each moment has a hook, a full thought and a payoff.</text>
  <text x="{C2}" y="{TOP + 346}" class="note">About 20 seconds to the first one. More while you stream.</text>

  <path class="arrow" d="M{C2 + C2W + 10} {TOP + 38} h16 m-5 -5 l5 5 l-5 5"/>

  <!-- 3. The clips -->
  <text x="{C3}" y="{TOP}" class="step"><tspan>3</tspan>  Clips, ready to post</text>
  {phones}
  <g transform="translate({PCX} {TOP + 404})">
    <rect x="-176" y="0" width="92" height="26" rx="13" class="chip"/><text x="-130" y="17" text-anchor="middle" class="chipt">9:16 MP4</text>
    <rect x="-76" y="0" width="122" height="26" rx="13" class="chip"/><text x="-15" y="17" text-anchor="middle" class="chipt">Word captions</text>
    <rect x="54" y="0" width="122" height="26" rx="13" class="chip"/><text x="115" y="17" text-anchor="middle" class="chipt">SRT subtitles</text>
    <text x="0" y="48" text-anchor="middle" class="note">For TikTok, YouTube Shorts and Instagram Reels.</text>
  </g>
</svg>
'''

(HERE / "hero.svg").write_text(svg)
print(f"hero.svg: {len(svg) / 1024:.0f} KB")
