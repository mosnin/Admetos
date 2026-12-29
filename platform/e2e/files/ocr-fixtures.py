"""Create synthetic OCR probes. No file body contains real account data."""
from pathlib import Path
import sys

from PIL import Image, ImageDraw, ImageFont
from reportlab.pdfgen import canvas

folder = Path(sys.argv[1])
folder.mkdir(exist_ok=True, parents=True)
photo = ImageFont.truetype("DejaVuSans.ttf", 42)
title = ImageFont.truetype("DejaVuSans.ttf", 58)
lines = ["The field team visited the northern harbour.",
         "Wetlands provide shelter during migration.",
         "We measured rainfall near the outer island.",
         "Records cover spring through late autumn.",
         "Next observation is scheduled for Friday."]


def page(name):
    image = Image.new("RGB", (1140, 724), "white")
    draw = ImageDraw.Draw(image)
    draw.text((60, 55), name + " sightings", font=title, fill="#143151")
    for n, row in enumerate(lines):
        draw.text((60, 175 + n * 88), row, font=photo, fill="#142136")
    return image


def scanned_pdf(path, hybrid=False):
    pdf = canvas.Canvas(str(folder / path), pagesize=(570, 362), pageCompression=1)
    if hybrid:
        pdf.setFont("Helvetica", 32)
        pdf.drawString(30, 300, "Birdwatchers report")
    # The first page can be blank, but must not shift the index.
    pdf.showPage()
    for name, angle in [("Kingfisher", 90), ("Cormorant", 180),
                        ("Sandpiper", 270), ("Turnstone", 0)]:
        pdf.saveState()
        if angle % 180:
            pdf.setPageSize((362, 570))
            pdf.translate(181, 285)
        else:
            pdf.setPageSize((570, 362))
            pdf.translate(285, 181)
        pdf.rotate(angle)
        pdf.drawInlineImage(page(name), -285, -181, 570, 362)
        pdf.restoreState()
        pdf.showPage()
    pdf.save()


scanned_pdf("Wetlands.pdf")
scanned_pdf("Mixed.pdf", hybrid=True)
page("Wagtail").transpose(Image.Transpose.ROTATE_90).save(folder / "Coast.png")
