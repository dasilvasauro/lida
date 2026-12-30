"""Gera os PNGs exclusivos do Lida Launcher usando apenas a stdlib do Python (zlib + struct).
Supersampling 2x para bordas suaves e renderização determinística sem Pillow/Playwright.
"""
import math
import struct
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ICONS = ROOT / "icons"
RES = ROOT / "android" / "app" / "src" / "launcher" / "res"
DENS = {"mdpi": 1, "hdpi": 1.5, "xhdpi": 2, "xxhdpi": 3, "xxxhdpi": 4}


def clamp(v, lo=0.0, hi=1.0):
    return lo if v < lo else hi if v > hi else v


def lerp(a, b, t):
    return a + (b - a) * t


def dist_segment(px, py, ax, ay, bx, by):
    vx, vy = bx - ax, by - ay
    wx, wy = px - ax, py - ay
    c1 = vx * wx + vy * wy
    if c1 <= 0:
        return math.hypot(px - ax, py - ay)
    c2 = vx * vx + vy * vy
    if c2 <= c1:
        return math.hypot(px - bx, py - by)
    t = c1 / c2
    return math.hypot(px - (ax + t * vx), py - (ay + t * vy))


def sdf_round_rect(px, py, cx, cy, hw, hh, r):
    dx = abs(px - cx) - (hw - r)
    dy = abs(py - cy) - (hh - r)
    return math.hypot(max(dx, 0.0), max(dy, 0.0)) + min(max(dx, dy), 0.0) - r


def mix_rgba(dst, src):
    sr, sg, sb, sa = src
    dr, dg, db, da = dst
    oa = sa + da * (1.0 - sa)
    if oa <= 1e-6:
        return (0.0, 0.0, 0.0, 0.0)
    return (
        (sr * sa + dr * da * (1.0 - sa)) / oa,
        (sg * sa + dg * da * (1.0 - sa)) / oa,
        (sb * sa + db * da * (1.0 - sa)) / oa,
        oa,
    )


def sample_bg(nx, ny):
    t = clamp((nx + ny) * 0.5)
    if t < 0.55:
        k = t / 0.55
        r = lerp(0x17, 0x0D, k) / 255.0
        g = lerp(0x1E, 0x12, k) / 255.0
        b = lerp(0x38, 0x24, k) / 255.0
    else:
        k = (t - 0.55) / 0.45
        r = lerp(0x0D, 0x06, k) / 255.0
        g = lerp(0x12, 0x08, k) / 255.0
        b = lerp(0x24, 0x11, k) / 255.0
    col = (r, g, b, 1.0)
    d1 = clamp(1.0 - math.hypot(nx - 0.5, ny - 0.38) / 0.56)
    col = mix_rgba(col, (0x7C / 255.0, 0x8C / 255.0, 0xFF / 255.0, (d1 * d1) * 0.36))
    d2 = clamp(1.0 - math.hypot(nx - 0.5, ny - 0.82) / 0.50)
    col = mix_rgba(col, (0x38 / 255.0, 0xBD / 255.0, 0xF8 / 255.0, (d2 * d2) * 0.28))
    return col


def sample_fg(nx, ny, scale=1.0):
    px = (nx - 0.5) / scale + 0.5
    py = (ny - 0.5) / scale + 0.5
    col = (0.0, 0.0, 0.0, 0.0)

    # Delta (triangle outline with rounded joins)
    ax, ay = 0.50, 0.22
    bx, by = 0.68, 0.64
    cx, cy = 0.32, 0.64
    d = min(
        dist_segment(px, py, ax, ay, bx, by),
        dist_segment(px, py, bx, by, cx, cy),
        dist_segment(px, py, cx, cy, ax, ay),
    )
    # Soft glow
    if d < 0.11:
        g_a = clamp(1.0 - d / 0.11)
        col = mix_rgba(col, (0x93 / 255.0, 0xC5 / 255.0, 0xFD / 255.0, (g_a ** 2.2) * 0.40))
    # Crisp luminous stroke
    stroke_r = 0.0275
    aa = clamp((stroke_r + 0.004 - d) / 0.008)
    if aa > 0:
        gt = clamp((py - ay) / (by - ay))
        if gt < 0.55:
            k = gt / 0.55
            sr = lerp(1.0, 0xDC / 255.0, k)
            sg = lerp(1.0, 0xE8 / 255.0, k)
            sb = lerp(1.0, 1.0, k)
        else:
            k = (gt - 0.55) / 0.45
            sr = lerp(0xDC / 255.0, 0x7D / 255.0, k)
            sg = lerp(0xE8 / 255.0, 0xD3 / 255.0, k)
            sb = lerp(1.0, 0xFC / 255.0, k)
        col = mix_rgba(col, (sr, sg, sb, aa))

    # Minimalist dock bar below delta
    dock_d = sdf_round_rect(px, py, 0.50, 0.76, 0.21, 0.032, 0.032)
    dock_fill = clamp((0.004 - dock_d) / 0.008)
    if dock_fill > 0:
        col = mix_rgba(col, (0x38 / 255.0, 0xBD / 255.0, 0xF8 / 255.0, dock_fill * 0.22))
    dock_ring = clamp((0.0055 - abs(dock_d)) / 0.0055)
    if dock_ring > 0:
        col = mix_rgba(col, (0xBA / 255.0, 0xE6 / 255.0, 0xFD / 255.0, dock_ring * 0.55))

    # Indicator dots inside dock
    c1 = clamp((0.014 + 0.003 - math.hypot(px - 0.398, py - 0.76)) / 0.006)
    if c1 > 0:
        col = mix_rgba(col, (0xE0 / 255.0, 0xF2 / 255.0, 0xFE / 255.0, c1))
    pill_d = sdf_round_rect(px, py, 0.50, 0.76, 0.044, 0.014, 0.014)
    p_a = clamp((0.003 - pill_d) / 0.006)
    if p_a > 0:
        col = mix_rgba(col, (1.0, 1.0, 1.0, p_a))
    c3 = clamp((0.014 + 0.003 - math.hypot(px - 0.602, py - 0.76)) / 0.006)
    if c3 > 0:
        col = mix_rgba(col, (0x7D / 255.0, 0xD3 / 255.0, 0xFC / 255.0, c3))

    return col


def render_png(size, path, mode="full", shape="square"):
    rows = bytearray()
    for y in range(size):
        rows.append(0)
        ny = (y + 0.5) / size
        for x in range(size):
            nx = (x + 0.5) / size
            if mode == "bg":
                col = sample_bg(nx, ny)
            elif mode == "fg":
                col = sample_fg(nx, ny, scale=0.72)
            else:
                mask = 1.0
                if shape == "rounded":
                    d = sdf_round_rect(nx, ny, 0.5, 0.5, 0.5, 0.5, 0.223)
                    mask = clamp((0.006 - d) / 0.012)
                elif shape == "round":
                    d = math.hypot(nx - 0.5, ny - 0.5) - 0.5
                    mask = clamp((0.006 - d) / 0.012)
                if mask <= 0:
                    col = (0.0, 0.0, 0.0, 0.0)
                else:
                    bg = sample_bg(nx, ny)
                    fg = sample_fg(nx, ny, scale=0.92 if shape == "full" else 1.0)
                    col = mix_rgba(bg, fg)
                    col = (col[0], col[1], col[2], col[3] * mask)
            rows.extend((
                int(clamp(col[0]) * 255 + 0.5),
                int(clamp(col[1]) * 255 + 0.5),
                int(clamp(col[2]) * 255 + 0.5),
                int(clamp(col[3]) * 255 + 0.5),
            ))

    def chunk(tag, data):
        return struct.pack("!I", len(data)) + tag + data + struct.pack("!I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack("!IIBBBBB", size, size, 8, 6, 0, 0, 0)
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(bytes(rows), 9)) + chunk(b"IEND", b"")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(png)


def main():
    render_png(192, ICONS / "launcher-192x192.png", mode="full", shape="rounded")
    render_png(512, ICONS / "launcher-512x512.png", mode="full", shape="rounded")
    render_png(512, ICONS / "launcher-maskable-512x512.png", mode="full", shape="square")

    for d, k in DENS.items():
        folder = RES / f"mipmap-{d}"
        n = round(48 * k)
        a = round(108 * k)
        render_png(n, folder / "ic_launcher.png", mode="full", shape="rounded")
        render_png(n, folder / "ic_launcher_round.png", mode="full", shape="round")
        render_png(a, folder / "ic_launcher_background.png", mode="bg", shape="square")
        render_png(a, folder / "ic_launcher_foreground.png", mode="fg", shape="square")

    mono_dir = RES / "drawable"
    mono_dir.mkdir(parents=True, exist_ok=True)
    (mono_dir / "ic_launcher_monochrome.xml").write_text(
        '''<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
    <path
        android:strokeColor="#FFFFFFFF"
        android:strokeWidth="5.2"
        android:strokeLineJoin="round"
        android:fillColor="#00000000"
        android:pathData="M54,28 L69.5,64 L38.5,64 Z" />
    <path
        android:fillColor="#FFFFFFFF"
        android:pathData="M35,73 L73,73 A3.5,3.5 0 0,1 73,80 L35,80 A3.5,3.5 0 0,1 35,73 Z" />
</vector>
''',
        encoding="utf-8",
    )
    print("Ícones do Lida Launcher gerados com sucesso.")


if __name__ == "__main__":
    main()
