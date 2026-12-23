"""生成三端统一的 eToe 图标：绿色圆角方块 + 白色对勾。"""
from pathlib import Path

from PIL import Image, ImageDraw

GREEN = (31, 111, 92, 255)   # #1F6F5C，和网页主色一致
WHITE = (255, 255, 255, 255)
RES = Path(__file__).resolve().parent.parent / "apps" / "web" / "android" / "app" / "src" / "main" / "res"
OUT = Path(__file__).resolve().parent.parent / "apps" / "windows"

# 对勾的三个点（单位坐标，0~1）；整体略微上移，视觉更居中
CHECK = [(0.27, 0.50), (0.44, 0.67), (0.75, 0.31)]


def draw_check(draw: ImageDraw.ImageDraw, size: int, scale: float, offset=(0.0, 0.0)):
    """在指定画布上画一条白色对勾，scale 控制占画布的比例。"""
    w = max(2, round(size * 0.105 * scale))
    cx = size / 2
    cy = size / 2
    pts = [
        (cx + (x - 0.5) * size * scale + offset[0] * size,
         cy + (y - 0.5) * size * scale + offset[1] * size)
        for x, y in CHECK
    ]
    draw.line(pts, fill=WHITE, width=w, joint="curve")
    # 圆头：两端补圆，避免线端是直角
    r = w / 2
    for p in (pts[0], pts[-1]):
        draw.ellipse([p[0] - r, p[1] - r, p[0] + r, p[1] + r], fill=WHITE)


def rounded(size: int, radius_ratio=0.23) -> Image.Image:
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    r = round(size * radius_ratio)
    d.rounded_rectangle([0, 0, size - 1, size - 1], radius=r, fill=GREEN)
    draw_check(d, size, scale=0.64)
    return img


def circular(size: int) -> Image.Image:
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.ellipse([0, 0, size - 1, size - 1], fill=GREEN)
    draw_check(d, size, scale=0.58)
    return img


def foreground(size: int) -> Image.Image:
    """自适应图标前景：透明底，对勾落在 66/108 的安全区内。"""
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    draw_check(d, size, scale=0.46)
    return img


SIZES = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}
FG_SIZES = {"mdpi": 108, "hdpi": 162, "xhdpi": 216, "xxhdpi": 324, "xxxhdpi": 432}

for bucket, s in SIZES.items():
    d = RES / f"mipmap-{bucket}"
    d.mkdir(parents=True, exist_ok=True)
    rounded(s).save(d / "ic_launcher.png")
    circular(s).save(d / "ic_launcher_round.png")

for bucket, s in FG_SIZES.items():
    d = RES / f"mipmap-{bucket}"
    d.mkdir(parents=True, exist_ok=True)
    foreground(s).save(d / "ic_launcher_foreground.png")

# Windows 托盘/可执行文件图标
master = rounded(256)
master.save(OUT / "app.ico", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
master.resize((256, 256), Image.LANCZOS).save(OUT / "app.png")

print("android: ", sorted(p.name for p in RES.glob("mipmap-*/*.png"))[:4], "...")
print("windows: app.ico", (OUT / "app.ico").stat().st_size, "bytes")
