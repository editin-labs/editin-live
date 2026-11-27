#!/usr/bin/env python3
"""Builds docs/assets/hero.svg: the animated README hero.

Run: python3 docs/assets/make-hero.py docs/assets/hero-frames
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

C1, C1W = 32, 400   # 1: the raw stream
C2, C2W = 468, 300  # 2: the cuts
C3, C3W = 804, 364  # 3: the edited video
TOP = 112
PY, PH = 188, 225
SCAN0, SCAN1 = 0.06, 0.58  # the playhead scans the raw timeline in this part of the loop

# ---------- Column 2: the raw timeline and its cuts ----------
TLX, TLY, TLW, TLH = C2 + 14, TOP + 52, C2W - 28, 56
ZONES = [
    ("dead", 0.00, 0.07), ("pause", 0.15, 0.19), ("um", 0.26, 0.275), ("pause", 0.33, 0.37),
    ("pause", 0.45, 0.48), ("retake", 0.55, 0.64), ("um", 0.71, 0.725), ("pause", 0.80, 0.84), ("pause", 0.92, 0.95),
]
COLORS = {"dead": "#ef4444", "pause": "#ef4444", "um": "#f59e0b", "retake": "#a855f7"}
random.seed(9)
N = 96
bw = TLW / N
bars = []
for i in range(N):
    f = i / N
    v = 0.3 + 0.6 * abs(math.sin(i * 0.53)) * (0.5 + 0.5 * random.random())
    for kind, a, b in ZONES:
        if a <= f < b and kind in ("dead", "pause"):
            v = 0.06  # silence
    h = max(2, v * (TLH - 14))
    bars.append(f'<rect x="{TLX + i * bw + bw * .2:.1f}" y="{TLY + TLH / 2 - h / 2:.1f}" width="{bw * .6:.2f}" height="{h:.1f}" rx="1"/>')

zones_svg = []
for k, (kind, a, b) in enumerate(ZONES):
    t = SCAN0 + b * (SCAN1 - SCAN0)
    appear(f"z{k}", t, 0)
    x1, x2 = TLX + a * TLW, TLX + b * TLW
    col = COLORS[kind]
    zones_svg.append(f'<rect class="a z{k}" x="{x1:.1f}" y="{TLY + 4}" width="{max(3, x2 - x1):.1f}" height="{TLH - 8}" rx="3" fill="{col}" fill-opacity=".18" stroke="{col}" stroke-opacity=".7"/>')

ROWS = [
    ("#ef4444", "Dead air at the start", "22 s", 0.07),
    ("#ef4444", "70 long pauses", "1:36", 0.19),
    ("#f59e0b", "“Um”, “uh” and repeats", "6", 0.275),
    ("#a855f7", "2 retakes, kept the best try", "15 s", 0.64),
    ("#ef4444", "Setup talk: “can you hear me?”", "9 s", 0.84),
]
rows_svg = []
for k, (col, label, val, at) in enumerate(ROWS):
    t = SCAN0 + at * (SCAN1 - SCAN0) + 0.01
    appear(f"r{k}", t, 6)
    y = TOP + 136 + k * 38
    rows_svg.append(f'''
    <g class="a r{k}">
      <rect x="{C2}" y="{y}" width="{C2W}" height="32" rx="10" class="card"/>
      <rect x="{C2 + 12}" y="{y + 11}" width="10" height="10" rx="3" fill="{col}"/>
      <text x="{C2 + 32}" y="{y + 20.5}" class="row">{label}</text>
      <text x="{C2 + C2W - 12}" y="{y + 20.5}" text-anchor="end" class="rowv">{val}</text>
    </g>''')
appear("tot", SCAN1 + 0.01, 6)

# ---------- Column 3: the edited video ----------
EX, EY, EW, EH = C3, TOP + 16, C3W, 205
T_EDIT = SCAN1 + 0.05
appear("ed", T_EDIT, 10)
CHAPTERS = [("0:00", "Starting the stream"), ("0:52", "Fixing monetization settings"), ("2:00", "Setting donation goals"), ("3:50", "Shoutout to Taylor"), ("5:23", "New camera and merch")]
ch_svg = []
for k, (ts, title) in enumerate(CHAPTERS):
    appear(f"c{k}", T_EDIT + 0.05 + k * 0.025, 4)
    y = EY + EH + 62 + k * 22
    ch_svg.append(f'<g class="a c{k}"><text x="{EX + 14}" y="{y}" class="ts">{ts}</text><text x="{EX + 58}" y="{y}" class="cht">{title}</text></g>')
ticks = "".join(f'<rect x="{EX + 12 + (EW - 24) * p:.1f}" y="{EY + EH - 14}" width="2" height="6" rx="1" fill="#fff"/>' for p in (0, .14, .33, .63, .88))

LOGO = png(HERE / "editin-logo.png")

svg = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}" role="img" aria-labelledby="t d">
  <title id="t">editin-live: go live, get an edited video back</title>
  <desc id="d">Step 1: a person goes live and talks to a camera. Step 2: while the stream runs, on the live timeline, the dead air, long pauses, filler words and a retake are marked, and the list of cuts takes 8 minutes down to 6 minutes 21 seconds. Step 3: about a minute after the stream ends, the edited 16:9 video with burned-in captions, chapter marks and a chapter list.</desc>
  <defs>
    <linearGradient id="ptop" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity=".45"/><stop offset=".3" stop-color="#000" stop-opacity="0"/><stop offset=".65" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".65"/></linearGradient>
    <clipPath id="player"><rect x="{C1}" y="{PY}" width="{C1W}" height="{PH}" rx="12"/></clipPath>
    <clipPath id="edited"><rect x="{EX}" y="{EY}" width="{EW}" height="{EH}" rx="12"/></clipPath>
  </defs>
  <style>
    :root {{ --bg:#ffffff; --card:#f7f7f8; --line:#e6e6e9; --fg:#0a0a0a; --mute:#6b6b73; --btn:#0a0a0a; --btnt:#fff; --wave:#c9c9cf; }}
    @media (prefers-color-scheme: dark) {{
      :root {{ --bg:#0d1117; --card:#161b22; --line:#2b3138; --fg:#f0f6fc; --mute:#8b949e; --btn:#f0f6fc; --btnt:#0d1117; --wave:#454c56; }}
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
    .row {{ font-size: 12px; }} .rowv {{ font-size: 12px; font-weight: 600; }}
    .big {{ font-size: 22px; font-weight: 600; letter-spacing: -.01em; }}
    .ts {{ font-size: 12px; font-weight: 600; fill: #E09400; }} .cht {{ font-size: 12.5px; }}
    .url {{ font-size: 12.5px; }}
    .btn {{ fill: var(--btn); }} .btnt {{ fill: var(--btnt); font-size: 12px; font-weight: 600; }}
    .ov {{ fill: #fff; font-size: 11px; font-weight: 600; }}
    .cap {{ font-size: 16px; font-weight: 700; fill: #fff; paint-order: stroke; stroke: #000; stroke-width: 3.5px; stroke-linejoin: round; }}
    .chip {{ fill: var(--card); stroke: var(--line); }} .chipt {{ font-size: 11.5px; }}
    .wave rect {{ fill: var(--wave); }}
    .arrow {{ stroke: var(--mute); stroke-opacity: .5; stroke-width: 1.5; fill: none; }}

    .live {{ animation: pulse 1.6s ease-in-out infinite; }}
    @keyframes pulse {{ 0%,100% {{ opacity:1; }} 50% {{ opacity:.4; }} }}
    .pf0 {{ opacity: 1; }}
    .pf1 {{ opacity: 0; animation: pfa {LOOP}s linear infinite; }} .pf2 {{ opacity: 0; animation: pfb {LOOP}s linear infinite; }}
    @keyframes pfa {{ 0%,30% {{ opacity:0; }} 34%,63% {{ opacity:1; }} 67%,100% {{ opacity:0; }} }}
    @keyframes pfb {{ 0%,63% {{ opacity:0; }} 67%,96% {{ opacity:1; }} 100% {{ opacity:0; }} }}
    .w1, .w2, .w3 {{ fill: #fff; }}
    .w1 {{ animation: w1 2.4s steps(1) infinite; }} .w2 {{ animation: w2 2.4s steps(1) infinite; }} .w3 {{ animation: w3 2.4s steps(1) infinite; }}
    @keyframes w1 {{ 0% {{ fill:#FFD60A; }} 33% {{ fill:#fff; }} }}
    @keyframes w2 {{ 0% {{ fill:#fff; }} 33% {{ fill:#FFD60A; }} 66% {{ fill:#fff; }} }}
    @keyframes w3 {{ 0% {{ fill:#fff; }} 66% {{ fill:#FFD60A; }} }}
    .head {{ animation: head {LOOP}s linear infinite; }}
    @keyframes head {{ 0%,{pct(SCAN0)} {{ transform: translateX(0); opacity:1; }} {pct(SCAN1)} {{ transform: translateX({TLW}px); opacity:1; }} {pct(SCAN1 + .02)},100% {{ transform: translateX({TLW}px); opacity:0; }} }}
    .prog {{ transform-box: fill-box; transform-origin: left center; animation: prog {LOOP}s linear infinite; }}
    @keyframes prog {{ 0%,{pct(T_EDIT)} {{ transform: scaleX(0); }} 100% {{ transform: scaleX(1); }} }}
    .press {{ animation: press {LOOP}s infinite; opacity: 0; }}
    @keyframes press {{ 0%,2% {{ opacity:0; }} 3%,5% {{ opacity:1; }} 7%,100% {{ opacity:0; }} }}
    .a {{ opacity: 0; transform-box: fill-box; animation-duration: {LOOP}s; animation-iteration-count: infinite; animation-timing-function: cubic-bezier(.2,.7,.2,1); }}
    {chr(10).join("    " + c for c in css)}
    @media (prefers-reduced-motion: reduce) {{
      .a, .live, .w1, .w2, .w3 {{ animation: none !important; opacity: 1; transform: none; }}
      .head, .press {{ animation: none; opacity: 0; }}
      .prog {{ animation: none; transform: scaleX(.42); }}
      .pf1, .pf2 {{ animation: none; opacity: 0; }}
      .w2 {{ fill: #FFD60A; }}
    }}
  </style>

  <rect x=".5" y=".5" width="{W - 1}" height="{H - 1}" rx="20" class="bg"/>

  <!-- Header -->
  <image x="32" y="28" width="40" height="40" href="{LOGO}"/>
  <text x="84" y="47" class="brand">editin-live</text>
  <text x="84" y="65" class="sub">Go live. Get an edited video back. Free and open source.</text>
  <g transform="translate({W - 32} 34)">
    <rect x="-506" y="0" width="152" height="28" rx="14" class="chip"/><text x="-430" y="18.5" text-anchor="middle" class="pill">Edits while you stream</text>
    <rect x="-344" y="0" width="160" height="28" rx="14" class="chip"/><text x="-264" y="18.5" text-anchor="middle" class="pill">No AI for the cuts</text>
    <rect x="-174" y="0" width="174" height="28" rx="14" class="chip"/><text x="-87" y="18.5" text-anchor="middle" class="pill">MCP for Claude &amp; Cursor</text>
  </g>

  <!-- 1. Raw footage -->
  <text x="{C1}" y="{TOP}" class="step"><tspan>1</tspan>  Go live on YouTube or Twitch</text>
  <rect x="{C1}" y="{TOP + 16}" width="{C1W}" height="44" rx="22" class="card"/>
  <circle class="live" cx="{C1 + 22}" cy="{TOP + 38}" r="4" fill="#ef4444"/>
  <text x="{C1 + 34}" y="{TOP + 42.5}" class="url">youtube.com/live/podcast-ep-42</text>
  <rect x="{C1 + C1W - 92}" y="{TOP + 22}" width="86" height="32" rx="16" class="btn"/>
  <text x="{C1 + C1W - 49}" y="{TOP + 42.5}" text-anchor="middle" class="btnt">Edit live</text>
  <rect class="press" x="{C1 + C1W - 92}" y="{TOP + 22}" width="86" height="32" rx="16" fill="#FFA800" fill-opacity=".35"/>

  <g clip-path="url(#player)">
    <image class="pf0" x="{C1}" y="{PY}" width="{C1W}" height="{PH}" preserveAspectRatio="xMidYMid slice" href="{img("player-2.jpg")}"/>
    <image class="pf1" x="{C1}" y="{PY}" width="{C1W}" height="{PH}" preserveAspectRatio="xMidYMid slice" href="{img("player-12.jpg")}"/>
    <image class="pf2" x="{C1}" y="{PY}" width="{C1W}" height="{PH}" preserveAspectRatio="xMidYMid slice" href="{img("player-22.jpg")}"/>
    <rect x="{C1}" y="{PY}" width="{C1W}" height="{PH}" fill="url(#ptop)"/>
  </g>
  <rect x="{C1}" y="{PY}" width="{C1W}" height="{PH}" rx="12" fill="none" stroke="var(--line)"/>
  <rect x="{C1 + 12}" y="{PY + 12}" width="48" height="20" rx="5" fill="#ef4444"/>
  <circle class="live" cx="{C1 + 23}" cy="{PY + 22}" r="3.2" fill="#fff"/>
  <text x="{C1 + 30}" y="{PY + 26}" class="ov">LIVE</text>
  <rect x="{C1 + C1W - 92}" y="{PY + 12}" width="80" height="20" rx="5" fill="#000" fill-opacity=".5"/>
  <text x="{C1 + C1W - 52}" y="{PY + 26}" text-anchor="middle" class="ov" style="font-weight:500">8:00 recorded</text>
  <text x="{C1 + 14}" y="{PY + PH - 14}" class="ov">Ep. 42 · Live from the studio</text>
  <text x="{C1}" y="{PY + PH + 26}" class="note">It records and transcribes every minute while you talk.</text>
  <text x="{C1}" y="{PY + PH + 42}" class="note">Start late on YouTube: it reads the stream from the start.</text>

  <path class="arrow" d="M{C1 + C1W + 10} {TOP + 38} h16 m-5 -5 l5 5 l-5 5"/>

  <!-- 2. The cuts -->
  <text x="{C2}" y="{TOP}" class="step"><tspan>2</tspan>  It edits while you stream</text>
  <rect x="{C2}" y="{TOP + 16}" width="{C2W}" height="110" rx="14" class="card"/>
  <text x="{C2 + 14}" y="{TOP + 40}" class="note">Live timeline</text>
  <g transform="translate({C2 + C2W - 14} {TOP + 31})">
    <rect x="-176" y="0" width="10" height="10" rx="3" fill="#ef4444"/><text x="-162" y="9" class="note" style="font-size:10.5px">Silence</text>
    <rect x="-110" y="0" width="10" height="10" rx="3" fill="#f59e0b"/><text x="-96" y="9" class="note" style="font-size:10.5px">Um</text>
    <rect x="-66" y="0" width="10" height="10" rx="3" fill="#a855f7"/><text x="-52" y="9" class="note" style="font-size:10.5px">Retake</text>
  </g>
  <g class="wave">{"".join(bars)}</g>
  {"".join(zones_svg)}
  <g class="head"><rect x="{TLX - 1}" y="{TLY - 2}" width="2" height="{TLH + 4}" rx="1" fill="var(--fg)"/></g>
  {"".join(rows_svg)}
  <g class="a tot">
    <text x="{C2}" y="{TOP + 354}" class="big">8:00 <tspan style="fill:var(--mute);font-weight:400">→</tspan> 6:21</text>
    <text x="{C2 + 124}" y="{TOP + 353}" class="note">21% shorter · 78 cuts</text>
  </g>

  <path class="arrow" d="M{C2 + C2W + 10} {TOP + 38} h16 m-5 -5 l5 5 l-5 5"/>

  <!-- 3. The edited video -->
  <text x="{C3}" y="{TOP}" class="step"><tspan>3</tspan>  Ready a minute after you end</text>
  <g class="a ed">
    <g clip-path="url(#edited)">
      <image x="{EX}" y="{EY}" width="{EW}" height="{EH}" preserveAspectRatio="xMidYMid slice" href="{img("player-12.jpg")}"/>
      <rect x="{EX}" y="{EY}" width="{EW}" height="{EH}" fill="url(#ptop)"/>
      <text x="{EX + EW / 2}" y="{EY + EH - 30}" text-anchor="middle" class="cap"><tspan class="w1">post</tspan> <tspan class="w2">every</tspan> <tspan class="w3">single day</tspan></text>
      <rect x="{EX + 12}" y="{EY + EH - 11}" width="{EW - 24}" height="3" rx="1.5" fill="#fff" fill-opacity=".3"/>
      <rect class="prog" x="{EX + 12}" y="{EY + EH - 11}" width="{EW - 24}" height="3" rx="1.5" fill="#FFA800"/>
      {ticks}
    </g>
    <rect x="{EX}" y="{EY}" width="{EW}" height="{EH}" rx="12" fill="none" stroke="var(--line)"/>
    <rect x="{EX + 12}" y="{EY + 12}" width="82" height="20" rx="5" fill="#FFA800"/>
    <text x="{EX + 53}" y="{EY + 26}" text-anchor="middle" style="font-size:11px;font-weight:700;fill:#111">Edited · 6:21</text>
    <rect x="{EX}" y="{EY + EH + 12}" width="{EW}" height="{34 + 22 * len(CHAPTERS)}" rx="14" class="card"/>
    <text x="{EX + 14}" y="{EY + EH + 36}" class="note">Chapters</text>
  </g>
  {"".join(ch_svg)}
  <g transform="translate({EX} {H - 50})">
    <rect x="0" y="0" width="108" height="26" rx="13" class="chip"/><text x="54" y="17" text-anchor="middle" class="chipt">Same-size MP4</text>
    <rect x="116" y="0" width="120" height="26" rx="13" class="chip"/><text x="176" y="17" text-anchor="middle" class="chipt">Burned captions</text>
    <rect x="244" y="0" width="54" height="26" rx="13" class="chip"/><text x="271" y="17" text-anchor="middle" class="chipt">SRT</text>
    <rect x="306" y="0" width="58" height="26" rx="13" class="chip"/><text x="335" y="17" text-anchor="middle" class="chipt">JSON</text>
  </g>
</svg>
'''

(HERE / "hero.svg").write_text(svg)
print(f"hero.svg: {len(svg) / 1024:.0f} KB")
