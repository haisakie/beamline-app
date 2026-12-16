"""Draws the Roku app's home tiles, icons and Watch Together reaction pictures.
Run from the repo root:  python3 roku/art/make_art.py
Emoji pictures come from Noto Color Emoji (SIL Open Font License)."""
import os
from PIL import Image, ImageDraw, ImageFont

OUT = os.path.join(os.path.dirname(__file__), '..', 'images')
S = 4  # supersampling
DUSK = (30, 26, 43, 255)
RAISED = (42, 36, 64, 255)
LINE = (54, 47, 77, 255)
LAV = (176, 124, 232, 255)
LAV_HI = (201, 163, 242, 255)
TEXT = (238, 234, 246, 255)
EMOJI_FONT = '/usr/share/fonts/truetype/noto/NotoColorEmoji.ttf'


def canvas(w, h):
    return Image.new('RGBA', (w * S, h * S), (0, 0, 0, 0))


def done(im, w, h, name):
    im.resize((w, h), Image.LANCZOS).save(os.path.join(OUT, name))


def rounded(w, h, r, fill, outline=None, width=0, name=None):
    im = canvas(w, h)
    ImageDraw.Draw(im).rounded_rectangle([0, 0, w * S - 1, h * S - 1], radius=r * S, fill=fill,
                                         outline=outline, width=width * S)
    done(im, w, h, name)


def ring(w, h, r, color, width, name):
    im = canvas(w, h)
    ImageDraw.Draw(im).rounded_rectangle([width * S / 2, width * S / 2, w * S - width * S / 2, h * S - width * S / 2],
                                         radius=r * S, outline=color, width=width * S)
    done(im, w, h, name)


def icon(name, draw_fn, size=88):
    im = canvas(size, size)
    draw_fn(ImageDraw.Draw(im), size * S)
    done(im, size, size, name)


def globe(d, n):
    w = int(n * 0.07)
    c = n / 2; r = n * 0.40
    d.ellipse([c - r, c - r, c + r, c + r], outline=TEXT, width=w)
    d.line([c - r, c, c + r, c], fill=TEXT, width=w)
    d.ellipse([c - r * 0.45, c - r, c + r * 0.45, c + r], outline=TEXT, width=w)


def people(d, n):
    w = int(n * 0.07)
    for cx, col in ((n * 0.36, TEXT), (n * 0.66, LAV_HI)):
        d.ellipse([cx - n * 0.13, n * 0.18, cx + n * 0.13, n * 0.44], outline=col, width=w)
        d.arc([cx - n * 0.24, n * 0.52, cx + n * 0.24, n * 1.0], 200, 340, fill=col, width=w)


def phone(d, n):
    w = int(n * 0.07)
    d.rounded_rectangle([n * 0.30, n * 0.12, n * 0.70, n * 0.88], radius=n * 0.08, outline=TEXT, width=w)
    d.line([n * 0.44, n * 0.78, n * 0.56, n * 0.78], fill=TEXT, width=w)


def chat(d, n):
    w = int(n * 0.07)
    d.rounded_rectangle([n * 0.16, n * 0.2, n * 0.84, n * 0.66], radius=n * 0.12, outline=TEXT, width=w)
    d.polygon([(n * 0.32, n * 0.64), (n * 0.30, n * 0.82), (n * 0.48, n * 0.66)], fill=TEXT)


def cc(d, n):
    w = int(n * 0.07)
    d.rounded_rectangle([n * 0.14, n * 0.24, n * 0.86, n * 0.76], radius=n * 0.1, outline=TEXT, width=w)
    font = ImageFont.truetype(os.path.join(OUT, '..', 'fonts', 'DMSans-Bold.ttf'), int(n * 0.3))
    d.text((n / 2, n / 2), 'CC', font=font, fill=TEXT, anchor='mm')


def emoji(ch, name, size=96):
    font = ImageFont.truetype(EMOJI_FONT, 109)   # the only size this colour font has
    im = Image.new('RGBA', (136, 128), (0, 0, 0, 0))
    ImageDraw.Draw(im).text((68, 64), ch, font=font, embedded_color=True, anchor='mm')
    im = im.crop(im.getbbox())
    im.thumbnail((size, size), Image.LANCZOS)
    out = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    out.paste(im, ((size - im.width) // 2, (size - im.height) // 2), im)
    out.save(os.path.join(OUT, name))


if __name__ == '__main__':
    # Home tiles: 420x250 cards with a 6 px lavender focus ring around them.
    rounded(420, 250, 28, DUSK, LINE, 2, 'tile.png')
    ring(432, 262, 34, LAV, 6, 'tile_focus.png')
    rounded(420, 330, 28, DUSK, LINE, 2, 'tile_tall.png')
    ring(432, 342, 34, LAV, 6, 'tile_tall_focus.png')
    rounded(372, 210, 18, RAISED, None, 0, 'thumb_empty.png')
    # Watch Together panels and the reaction bar
    rounded(820, 640, 32, (30, 26, 43, 235), LINE, 2, 'panel.png')
    rounded(760, 120, 26, (21, 18, 31, 225), None, 0, 'bubble.png')
    rounded(124, 124, 26, (30, 26, 43, 235), None, 0, 'bar_item.png')
    ring(124, 124, 26, LAV, 5, 'bar_focus.png')
    rounded(1160, 172, 40, (21, 18, 31, 225), None, 0, 'bar.png')
    rounded(640, 84, 42, (42, 36, 64, 255), LAV, 2, 'button.png')
    rounded(640, 84, 42, LAV, None, 0, 'button_focus.png')
    icon('ic_globe.png', globe)
    icon('ic_people.png', people)
    icon('ic_phone.png', phone)
    icon('ic_chat.png', chat, 72)
    icon('ic_cc.png', cc, 72)
    for i, ch in enumerate(['😂', '❤️', '😮', '😭', '🔥', '👏']):
        emoji(ch, f'react{i}.png')
    for name, col in (('dot_on.png', (111, 211, 160, 255)), ('dot_off.png', (111, 104, 135, 255))):
        im = canvas(18, 18); ImageDraw.Draw(im).ellipse([0, 0, 18 * S - 1, 18 * S - 1], fill=col); done(im, 18, 18, name)
    print('ok')
