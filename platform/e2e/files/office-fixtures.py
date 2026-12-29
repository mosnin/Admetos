"""Optional integration fixtures. Only generated text, shapes and sample numbers.
Requires python-docx, python-pptx, Pillow, openpyxl, reportlab and ffmpeg.
"""
from pathlib import Path
import subprocess
import sys

from docx import Document
from docx.shared import Inches
from openpyxl import Workbook
from openpyxl.chart import BarChart, Reference
from openpyxl.styles import Font, PatternFill
from PIL import Image, ImageDraw, ImageFont
from pptx import Presentation
from pptx.util import Inches as SlideInches
from reportlab.pdfgen import canvas

folder = Path(sys.argv[1]).resolve()
folder.mkdir(exist_ok=True, parents=True)

png = folder / "Station receipt.png"
image = Image.new("RGB", (1120, 400), "white")
draw = ImageDraw.Draw(image)
for i, text in enumerate(("HARBOR RECORDS", "Workshop materials", "Reference HELIOTROPE", "Total     $86.00")):
    font = ImageFont.truetype("DejaVuSans.ttf", 46)
    draw.text((50, 48 + i * 80), text, fill="#173763", font=font)
image.save(png)
figure = folder / "Visitors.png"
chart = Image.new("RGB", (1100, 440), "#f1f4fc")
draw = ImageDraw.Draw(chart)
draw.text((48, 34), "Visitors in the last six months", fill="#1b2e55", font=font)
for i, n in enumerate([81, 146, 110, 183, 201, 254]):
    left = 60 + i * 168
    draw.rounded_rectangle((left, 390 - n, left + 105, 390), radius=10,
                           fill="#4e49be" if i == 5 else "#89a9f2")
chart.save(figure)

doc = Document()
doc.add_heading("Summer field report", 0)
doc.add_paragraph("The harbor opened to visitors in April.").runs[0].bold = True
doc.add_paragraph("Our field team recorded the following changes in attendance.")
doc.add_picture(str(figure), width=Inches(6.1))
doc.add_page_break()
doc.add_heading("Workshop schedule", 1)
table = doc.add_table(rows=3, cols=2)
table.style = "Table Grid"
for i, values in enumerate([("Day", "Workshop"), ("Monday", "Maps"), ("Tuesday", "Sketching")]):
    for j, value in enumerate(values):
        table.cell(i, j).text = value
doc.save(folder / "Field report.docx")

slides = Presentation()
for name, detail in [("At the harbor", "The last six months"), ("What changed?", "Attendance grew every month after June.")]:
    slide = slides.slides.add_slide(slides.slide_layouts[5])
    slide.shapes.title.text = name
    slide.shapes.add_textbox(SlideInches(1), SlideInches(1.6), SlideInches(8), SlideInches(1)).text_frame.text = detail
    slide.shapes.add_picture(str(figure), SlideInches(1), SlideInches(2.7), width=SlideInches(8))
slides.save(folder / "Harbor.pptx")

book = Workbook()
sheet = book.active
sheet.title = "Visitors"
sheet.append(["Month", "Visitors"])
for cell in sheet[1]:
    cell.font = Font(bold=True, color="FFFFFF")
    cell.fill = PatternFill("solid", fgColor="454BA7")
for row in (("April", 81), ("May", 146), ("June", 110), ("July", 183), ("August", 201), ("September", 254)):
    sheet.append(row)
sheet.append(["Total", "=SUM(B2:B7)"])
chart = BarChart()
chart.title = "Monthly visits"
chart.add_data(Reference(sheet, min_col=2, min_row=1, max_row=7), titles_from_data=True)
chart.set_categories(Reference(sheet, min_col=1, min_row=2, max_row=7))
sheet.add_chart(chart, "A11")
pricing = book.create_sheet("Rates")
pricing.append(["Rate", "USD"])
pricing.append(["Admission", 19.85])
pricing["B2"].number_format = "$#,##0.00"
pricing.column_dimensions["A"].width = 24
book.save(folder / "Visitor totals.xlsx")

pdf = canvas.Canvas(str(folder / "Registration.pdf"))
pdf.setTitle("Workshop registration")
pdf.setFont("Helvetica-Bold", 26)
pdf.drawString(50, 750, "Workshop registration")
pdf.setFont("Helvetica", 14)
pdf.drawString(50, 678, "Name")
pdf.acroForm.textfield(name="name", tooltip="Name", x=130, y=670, width=300, height=28)
pdf.drawString(50, 620, "Day")
pdf.acroForm.choice(name="day", tooltip="Day", x=130, y=612, width=200, height=28, options=["Monday", "Tuesday"], value="Monday")
pdf.drawString(80, 550, "Include materials")
pdf.acroForm.checkbox(name="materials", tooltip="Include materials", x=50, y=545, checked=False)
pdf.showPage()
pdf.save()

subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-threads", "2", "-f", "lavfi",
                "-i", "testsrc2=size=1280x720:rate=24:duration=7", "-c:v", "libx264",
                "-threads", "2", "-preset", "ultrafast", "-movflags", "+faststart",
                str(folder / "Reference.mp4")], check=True)

# A still with a low frame rate is already smaller than either 24 fps
# playback copy. Auto must not increase network usage for this one.
subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-threads", "2", "-f", "lavfi",
                "-i", "color=c=navy:size=320x180:rate=2:duration=4", "-c:v", "libx264",
                "-threads", "2", "-movflags", "+faststart", str(folder / "Still.mp4")], check=True)

# The receipt appears only after two seconds. A poster, caption-only reader
# or a seek to the start cannot answer the question in visual.mjs.
subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-threads", "2", "-loop", "1",
                "-framerate", "12", "-i", str(png), "-t", "6",
                "-vf", "pad=1280:720:80:160:white,drawbox=color=white:t=fill:enable='lt(t,2)',format=yuv420p",
                "-c:v", "libx264", "-threads", "2", "-preset", "ultrafast",
                "-movflags", "+faststart", str(folder / "Receipt.mp4")], check=True)
