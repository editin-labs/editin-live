#!/usr/bin/env python3
"""Builds docs/assets/hero.svg: the animated README hero.

Run: python3 docs/assets/make-hero.py
The logo comes from docs/assets/editin-logo.png (embedded as a data URI, because
GitHub shows README SVGs as images and does not load outside files).
"""
import base64, math, random, subprocess, tempfile, os
from pathlib import Path

HERE = Path(__file__).parent
W, H = 1200, 540
LOOP = 12  # seconds

# The logo, made small.
with tempfile.TemporaryDirectory() as tmp:
    small = os.path.join(tmp, "logo.png")
    subprocess.run(["sips", "-Z", "96", str(HERE / "editin-logo.png"), "--out", small], check=True, capture_output=True)
    LOGO = base64.b64encode(Path(small).read_bytes()).decode()

# The player and the timeline.
PX, PY, PW, PH = 40, 96, 528, 297
TX, TY, TW, TH = PX, PY + PH + 22, PW, 44
# The three moments on the timeline (fractions of the track) and when each one is found (fraction of the loop).
PLAY_END = 0.75  # the playhead crosses the track in the first 75 % of the loop
MOMENTS = [(0.13, 0.22, "92"), (0.37, 0.45, "88"), (0.60, 0.68, "95")]
def found_at(end):
    return end * PLAY_END

# Waveform bars.
random.seed(7)
bars = []
n = 132
bw = TW / n
for i in range(n):
    x = TX + i * bw
    base = 0.25 + 0.55 * abs(math.sin(i * 0.37)) * (0.6 + 0.4 * random.random())
    for a, b, _ in MOMENTS:  # louder in the moments
        if a <= i / n <= b:
            base = min(1.0, base + 0.35)
    h = max(3, base * (TH - 12))
    bars.append((x + bw * 0.2, TY + TH / 2 - h / 2, bw * 0.6, h))

def pct(x):
    return f"{x * 100:.2f}%"

def fade_in_at(name, t, shift=8):
    """Keyframes: hidden until t (fraction of loop), then a short fade up, hold, fade out at the end."""
    a, b = pct(t), pct(min(t + 0.035, 0.9))
    return (f"@keyframes {name} {{ 0%,{a} {{ opacity:0; transform: translateY({shift}px); }} "
            f"{b},92% {{ opacity:1; transform: none; }} 100% {{ opacity:0; transform:none; }} }}")

def draw_at(name, t, length):
    a, b = pct(t), pct(t + 0.07)
    L = f"{length:.1f}"
    return (f"@keyframes {name} {{ 0%,{a} {{ stroke-dashoffset:{L}; }} {b},92% {{ stroke-dashoffset:0; opacity:.85; }} "
            f"100% {{ stroke-dashoffset:0; opacity:0; }} }} .flow.{name} {{ stroke-dasharray:{L}; stroke-dashoffset:{L}; }}")

def bezier_len(p0, p1, p2, p3, steps=200):
    """The length of a cubic curve, by small straight steps."""
    total, prev = 0.0, p0
    for k in range(1, steps + 1):
        u = k / steps
        x = (1-u)**3*p0[0] + 3*(1-u)**2*u*p1[0] + 3*(1-u)*u**2*p2[0] + u**3*p3[0]
        y = (1-u)**3*p0[1] + 3*(1-u)**2*u*p1[1] + 3*(1-u)*u**2*p2[1] + u**3*p3[1]
        total += math.hypot(x - prev[0], y - prev[1]); prev = (x, y)
    return total

css = []
phones = []
paths = []
hl = []

# Phones: centre x, centre y, rotation, scale, crop viewBox of the 160x90 scene, captions, platform, title, likes.
PHONES = [
    (722, 262, -7, 0.94, "54.7 0 50.6 90", ("chat called", "it first"), "YouTube Shorts", "0:28", "24.1K"),
    (900, 250, 0, 1.0, "61 12 39 69.3", ("this changed", "everything"), "TikTok", "0:42", "81.7K"),
    (1078, 262, 7, 0.94, "57 4 45 80", ("wait for", "the ending"), "Instagram Reels", "0:35", "12.9K"),
]
FW, FH = 168, 300  # phone size

for i, ((a, b, score), ph) in enumerate(zip(MOMENTS, PHONES)):
    t_found = found_at(b)
    t_phone = t_found + 0.08
    css.append(fade_in_at(f"h{i}", t_found, 4))
    css.append(fade_in_at(f"f{i}", t_phone, 10))
    x1 = TX + a * TW
    x2 = TX + b * TW
    hl.append(f'''
  <g class="a h{i}">
    <rect x="{x1:.1f}" y="{TY + 3}" width="{x2 - x1:.1f}" height="{TH - 6}" rx="6" fill="#FFA800" fill-opacity=".22" stroke="#FFA800" stroke-width="1.5"/>
    <rect x="{(x1 + x2) / 2 - 17:.1f}" y="{TY - 24}" width="34" height="18" rx="9" fill="#FFA800"/>
    <text x="{(x1 + x2) / 2:.1f}" y="{TY - 11}" text-anchor="middle" class="tag">{score}</text>
  </g>''')
    cx, cy, rot, sc, vb, (l1, l2), plat, dur, likes = ph
    # A curve from the moment to the bottom of its phone.
    sx, sy = (x1 + x2) / 2, TY + TH
    ex, ey = cx, cy + FH * sc / 2 + 44
    css.append(draw_at(f"p{i}", t_found + 0.01, bezier_len((sx, sy), (sx, sy + 34), (ex, ey + 34), (ex, ey))))
    paths.append(f'<path class="flow p{i}" d="M{sx:.1f} {sy:.1f} C{sx:.1f} {sy + 34:.1f}, {ex:.1f} {ey + 34:.1f}, {ex:.1f} {ey:.1f}"/>')
    paths.append(f'<circle class="a f{i}" cx="{ex:.1f}" cy="{ey:.1f}" r="3.5" fill="#FFA800"/>')
    sw, shh = FW - 12, FH - 12
    w1a, w1b = l2.split(" ", 1) if " " in l2 else (l2, "")
    phones.append(f'''
  <g transform="translate({cx} {cy}) rotate({rot}) scale({sc})">
   <g class="a f{i}">
    <rect x="{-FW / 2 + 4}" y="{-FH / 2 + 10}" width="{FW}" height="{FH}" rx="26" fill="#000" opacity=".45" filter="url(#soft)"/>
    <rect x="{-FW / 2}" y="{-FH / 2}" width="{FW}" height="{FH}" rx="26" fill="#0a0a0a" stroke="#2a2a2e"/>
    <g clip-path="url(#screen)">
      <svg x="{-sw / 2}" y="{-shh / 2}" width="{sw}" height="{shh}" viewBox="{vb}" preserveAspectRatio="xMidYMid slice"><use href="#scene" xlink:href="#scene" width="160" height="90"/></svg>
      <rect x="{-sw / 2}" y="{-shh / 2}" width="{sw}" height="{shh}" fill="url(#shade)"/>
      <rect x="{-sw / 2 + 10}" y="{-shh / 2 + 12}" width="62" height="20" rx="10" fill="#FFA800"/>
      <text x="{-sw / 2 + 41}" y="{-shh / 2 + 26}" text-anchor="middle" class="tag">Score {score}</text>
      <text x="-6" y="72" text-anchor="middle" class="cap">{l1}</text>
      <text x="-6" y="96" text-anchor="middle" class="cap hl">{l2}</text>
      <g class="side" transform="translate({sw / 2 - 20} -14)">
        <path d="M0 4 C0 -2 8 -2 8 3 C8 -2 16 -2 16 4 C16 10 8 14 8 16 C8 14 0 10 0 4Z" fill="#fff"/>
        <text x="8" y="30" text-anchor="middle" class="tiny">{likes}</text>
        <rect x="1" y="40" width="14" height="11" rx="4" fill="#fff"/><path d="M4 51 l0 4 l4 -4z" fill="#fff"/>
        <text x="8" y="68" text-anchor="middle" class="tiny">1.2K</text>
        <path d="M2 86 l12 -6 l0 12 z" fill="#fff"/>
      </g>
      <text x="{-sw / 2 + 12}" y="{shh / 2 - 30}" class="handle">@yourchannel</text>
      <text x="{-sw / 2 + 12}" y="{shh / 2 - 14}" class="tiny" style="text-anchor:start">#live #clips · {dur}</text>
    </g>
    <rect x="-22" y="{-FH / 2 + 10}" width="44" height="10" rx="5" fill="#0a0a0a"/>
    <text x="0" y="{FH / 2 + 26}" text-anchor="middle" class="plat">{plat}</text>
   </g>
  </g>''')

# Chat lines in the player.
CHAT = [("mia_k", "CLIP THAT", "#f472b6", 0.10), ("dev0ps", "no way that worked", "#60a5fa", 0.28), ("sam", "chat called it", "#34d399", 0.46), ("jo", "W stream", "#fbbf24", 0.62)]
chat = []
for j, (who, msg, col, t) in enumerate(CHAT):
    css.append(fade_in_at(f"c{j}", t, 6))
    y = PY + 150 + j * 30
    chat.append(f'<g class="a c{j}"><text x="{PX + PW - 150}" y="{y}" class="chat"><tspan fill="{col}" font-weight="600">{who}</tspan> {msg}</text></g>')

bars_svg = "\n    ".join(f'<rect x="{x:.1f}" y="{y:.1f}" width="{w:.2f}" height="{h:.1f}" rx="1"/>' for x, y, w, h in bars)

svg = f'''<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 {W} {H}" width="{W}" height="{H}" role="img" aria-labelledby="t d">
  <title id="t">editin-live turns a live stream into short vertical clips while you are still live</title>
  <desc id="d">A live stream plays with chat. On its timeline, the best moments light up with a score. Each moment becomes a 9:16 clip with word captions for YouTube Shorts, TikTok and Instagram Reels.</desc>
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#101014"/><stop offset="1" stop-color="#0a0a0c"/></linearGradient>
    <radialGradient id="glow" cx=".72" cy=".45" r=".55"><stop offset="0" stop-color="#FFA800" stop-opacity=".16"/><stop offset="1" stop-color="#FFA800" stop-opacity="0"/></radialGradient>
    <linearGradient id="room" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2e1065"/><stop offset=".55" stop-color="#1e1b4b"/><stop offset="1" stop-color="#0c4a6e"/></linearGradient>
    <linearGradient id="shade" x1="0" y1="0" x2="0" y2="1"><stop offset=".45" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".7"/></linearGradient>
    <linearGradient id="hoodie" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFB733"/><stop offset="1" stop-color="#E08E00"/></linearGradient>
    <filter id="soft" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="10"/></filter>
    <filter id="neon" x="-50%" y="-200%" width="200%" height="500%"><feGaussianBlur stdDeviation="1.6"/></filter>
    <clipPath id="player"><rect x="{PX}" y="{PY}" width="{PW}" height="{PH}" rx="14"/></clipPath>
    <clipPath id="screen"><rect x="{-(FW - 12) / 2}" y="{-(FH - 12) / 2}" width="{FW - 12}" height="{FH - 12}" rx="21"/></clipPath>
    <!-- The stream scene, 160 x 90. The phones show 9:16 crops of it, the same as the real tool. -->
    <symbol id="scene" viewBox="0 0 160 90" overflow="hidden">
      <rect width="160" height="90" fill="url(#room)"/>
      <rect x="8" y="10" width="34" height="22" rx="2" fill="#0f172a" opacity=".7"/>
      <rect x="10" y="12" width="30" height="18" rx="1.5" fill="#38bdf8" opacity=".25"/>
      <rect x="112" y="16" width="38" height="2.2" rx="1" fill="#1f1147"/>
      <rect x="114" y="9" width="5" height="7" rx="1" fill="#f472b6"/><rect x="121" y="11" width="4" height="5" rx="1" fill="#a78bfa"/>
      <rect x="127" y="8" width="6" height="8" rx="1" fill="#34d399"/><rect x="136" y="12" width="5" height="4" rx="1" fill="#fbbf24"/>
      <rect x="0" y="4" width="160" height="1.6" fill="#FFA800" filter="url(#neon)"/>
      <rect x="0" y="4" width="160" height=".8" fill="#FFD27A"/>
      <circle cx="80" cy="44" r="30" fill="#a78bfa" opacity=".18"/>
      <path d="M54 90 C54 70 64 62 80 62 C96 62 106 70 106 90Z" fill="url(#hoodie)"/>
      <path d="M72 62 L80 72 L88 62" fill="none" stroke="#B87400" stroke-width="1.6"/>
      <rect x="76" y="54" width="8" height="9" fill="#e0a87a"/>
      <circle cx="80" cy="44" r="13" fill="#f2c094"/>
      <path d="M67 43 C66 30 76 27 82 28 C90 29 95 34 93 43 C90 37 84 35 78 36 C73 37 69 39 67 43Z" fill="#3b2416"/>
      <circle cx="75.5" cy="45" r="1.3" fill="#1c1917"/><circle cx="84.5" cy="45" r="1.3" fill="#1c1917"/>
      <path d="M75 50.5 Q80 54.5 85 50.5" fill="none" stroke="#7c2d12" stroke-width="1.3" stroke-linecap="round"/>
      <path d="M65 45 C65 27 95 27 95 45" fill="none" stroke="#111827" stroke-width="2.6"/>
      <rect x="62" y="41" width="6" height="10" rx="2.5" fill="#111827"/><rect x="92" y="41" width="6" height="10" rx="2.5" fill="#111827"/>
      <path d="M95 49 C100 54 98 58 90 58" fill="none" stroke="#111827" stroke-width="1.4"/>
      <rect x="86" y="56" width="5" height="4" rx="2" fill="#374151"/>
      <rect x="0" y="80" width="160" height="10" fill="#0b1020"/>
      <rect x="20" y="78" width="34" height="3" rx="1.5" fill="#1f2937"/>
    </symbol>
  </defs>
  <style>
    text {{ font-family: ui-sans-serif, -apple-system, "Segoe UI", Inter, Helvetica, Arial, sans-serif; }}
    .title {{ font-size: 22px; font-weight: 600; fill: #f4f1ea; letter-spacing: -.01em; }}
    .sub {{ font-size: 13px; fill: #a1a1aa; }}
    .pill {{ font-size: 12px; fill: #e4e4e7; }}
    .pillbg {{ fill: #18181b; stroke: #27272a; }}
    .tag {{ font-size: 10.5px; font-weight: 700; fill: #111; }}
    .cap {{ font-size: 18px; font-weight: 800; fill: #fff; paint-order: stroke; stroke: #000; stroke-width: 4px; stroke-linejoin: round; }}
    .cap.hl {{ fill: #FACC15; }}
    .tiny {{ font-size: 9px; fill: #fff; }}
    .handle {{ font-size: 11px; font-weight: 600; fill: #fff; }}
    .plat {{ font-size: 12px; fill: #a1a1aa; }}
    .chat {{ font-size: 12px; fill: #f4f4f5; }}
    .label {{ font-size: 12px; fill: #71717a; }}
    .live {{ animation: pulse 1.6s ease-in-out infinite; }}
    .wave rect {{ fill: #3f3f46; }}
    .played {{ fill: #FFA800; opacity: .9; transform-box: fill-box; transform-origin: left center; animation: play {LOOP}s linear infinite; }}
    .head {{ animation: head {LOOP}s linear infinite; }}
    .flow {{ fill: none; stroke: #FFA800; stroke-width: 1.6; opacity: .85; }}
    .a {{ opacity: 0; transform-box: fill-box; animation-duration: {LOOP}s; animation-iteration-count: infinite; animation-timing-function: cubic-bezier(.2,.7,.2,1); }}
    .flow.p0 {{ animation: p0 {LOOP}s infinite; }} .flow.p1 {{ animation: p1 {LOOP}s infinite; }} .flow.p2 {{ animation: p2 {LOOP}s infinite; }}
    .h0 {{ animation-name: h0; }} .h1 {{ animation-name: h1; }} .h2 {{ animation-name: h2; }}
    .f0 {{ animation-name: f0; }} .f1 {{ animation-name: f1; }} .f2 {{ animation-name: f2; }}
    .c0 {{ animation-name: c0; }} .c1 {{ animation-name: c1; }} .c2 {{ animation-name: c2; }} .c3 {{ animation-name: c3; }}
    @keyframes pulse {{ 0%,100% {{ opacity: 1; }} 50% {{ opacity: .45; }} }}
    @keyframes play {{ 0% {{ transform: scaleX(0); }} {pct(PLAY_END)},100% {{ transform: scaleX(1); }} }}
    @keyframes head {{ 0% {{ transform: translateX(0); }} {pct(PLAY_END)},100% {{ transform: translateX({TW}px); }} }}
    {chr(10).join("    " + c for c in css)}
    @media (prefers-reduced-motion: reduce) {{
      .a, .flow, .played, .head, .live {{ animation: none !important; opacity: 1; transform: none; stroke-dashoffset: 0; }}
      .head {{ transform: translateX({TW}px); }}
    }}
  </style>

  <rect width="{W}" height="{H}" rx="20" fill="url(#bg)"/>
  <rect width="{W}" height="{H}" rx="20" fill="url(#glow)"/>

  <!-- Header -->
  <image x="40" y="28" width="40" height="40" href="data:image/png;base64,{LOGO}" xlink:href="data:image/png;base64,{LOGO}"/>
  <text x="92" y="47" class="title">editin-live</text>
  <text x="92" y="65" class="sub">Live stream in. Short clips out. Free and open source.</text>
  <g transform="translate({W - 40} 36)">
    <rect x="-496" y="0" width="150" height="28" rx="14" class="pillbg"/><text x="-421" y="18.5" text-anchor="middle" class="pill">First moment in ~20 s</text>
    <rect x="-336" y="0" width="160" height="28" rx="14" class="pillbg"/><text x="-256" y="18.5" text-anchor="middle" class="pill">$0 with local models</text>
    <rect x="-166" y="0" width="166" height="28" rx="14" class="pillbg"/><text x="-83" y="18.5" text-anchor="middle" class="pill">MCP for Claude &amp; Cursor</text>
  </g>

  <!-- The live stream -->
  <g clip-path="url(#player)">
    <svg x="{PX}" y="{PY}" width="{PW}" height="{PH}" viewBox="0 0 160 90" preserveAspectRatio="xMidYMid slice"><use href="#scene" xlink:href="#scene" width="160" height="90"/></svg>
    <rect x="{PX + PW - 166}" y="{PY}" width="166" height="{PH}" fill="#000" opacity=".35"/>
    <text x="{PX + PW - 150}" y="{PY + 122}" class="label" style="fill:#d4d4d8">Live chat</text>
    {chr(10).join("    " + c for c in chat)}
  </g>
  <rect x="{PX}" y="{PY}" width="{PW}" height="{PH}" rx="14" fill="none" stroke="#27272a"/>
  <rect x="{PX + 14}" y="{PY + 14}" width="50" height="22" rx="6" fill="#ef4444"/>
  <circle class="live" cx="{PX + 26}" cy="{PY + 25}" r="3.5" fill="#fff"/>
  <text x="{PX + 34}" y="{PY + 29.5}" style="font-size:11.5px;font-weight:700;fill:#fff">LIVE</text>
  <rect x="{PX + 70}" y="{PY + 14}" width="104" height="22" rx="6" fill="#000" opacity=".55"/>
  <text x="{PX + 122}" y="{PY + 29.5}" text-anchor="middle" style="font-size:11.5px;fill:#fff">12.4K watching</text>

  <!-- The timeline: the moments light up when the playhead passes them -->
  <rect x="{TX}" y="{TY}" width="{TW}" height="{TH}" rx="10" fill="#141417" stroke="#27272a"/>
  <g class="wave">
    {bars_svg}
  </g>
  <rect class="played" x="{TX}" y="{TY + TH - 3}" width="{TW}" height="3" rx="1.5"/>
  {"".join(hl)}
  <g class="head"><rect x="{TX - 1}" y="{TY - 4}" width="2" height="{TH + 8}" rx="1" fill="#fff"/></g>
  <text x="{TX}" y="{H - 18}" class="label">The best moments light up while you stream, each with a score.</text>

  <!-- From each moment to its clip -->
  {chr(10).join("  " + p for p in paths)}

  <!-- The clips -->
  {"".join(phones)}
</svg>
'''

(HERE / "hero.svg").write_text(svg)
print(f"hero.svg: {len(svg) / 1024:.1f} KB")
