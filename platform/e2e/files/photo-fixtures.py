"""Generate local synthetic reader fixtures. Requires Pillow and pillow-heif."""
from pathlib import Path
import struct
import sys
from PIL import Image, ImageDraw, ImageFont
import pillow_heif

pillow_heif.register_heif_opener()
directory = Path(sys.argv[1]).resolve()
directory.mkdir(parents=True, exist_ok=True)
for ext, kind, ink in (("heic", "HEIF", "#22556a"), ("tiff", "TIFF", "#8b4336"), ("png", "PNG", "#434693")):
    image = Image.new("RGB", (1120, 672), "#fbf8f4")
    draw = ImageDraw.Draw(image)
    draw.rounded_rectangle([32, 32, 1088, 640], radius=15, fill=ink)
    font = ImageFont.truetype("DejaVuSans.ttf", 48)
    draw.text((94, 79), "Highland survey", font=font, fill="white")
    draw.text((94, 151), "Elevation in meters", font=ImageFont.truetype("DejaVuSans.ttf", 27), fill="#f9e8d2")
    for i, height in enumerate([154, 168, 206, 211, 224, 264, 301, 277]):
        x = 96 + i * 120
        draw.rounded_rectangle((x, 544 - height, x + 81, 544), radius=9, fill="#ffc499" if i == 6 else "#ceeae8")
        draw.text((x + 12, 559), str(height), font=ImageFont.truetype("DejaVuSans.ttf", 26), fill="white")
    file = directory / ("Elevation." + ext)
    if ext == "tiff":
        second = Image.new("RGB", (250, 370), "#7759eb")
        image.save(file, format=kind, save_all=True, append_images=[second], compression="tiff_lzw")
    else:
        image.save(file, format=kind, quality=90)
    assert Image.open(file).format == kind

# Photoshop composite with literal PackBits runs and a legal no-op at
# the end of every row, as written by some independent applications.
# Build the sample locally so no external document or font is requested by Files.
composite = directory / "Elevation.psd"
with composite.open("wb") as f:
    f.write(struct.pack(">4sH6xHIIHHIIIH", b"8BPS", 1, 3, image.height, image.width, 8, 3, 0, 0, 0, 1))
    length = image.width + (image.width + 127) // 128 + 1
    f.write(struct.pack(">H", length) * (3 * image.height))
    for channel in image.split():
        raw = channel.tobytes()
        for y in range(0, len(raw), image.width):
            row = raw[y:y + image.width]
            for offset in range(0, image.width, 128):
                group = row[offset:offset + 128]
                f.write(bytes((len(group) - 1,)) + group)
            f.write(b"\x80")
with Image.open(composite) as check:
    assert check.format == "PSD" and check.size == (1120, 672)
    assert check.getpixel((80, 100)) == (67, 70, 147)
