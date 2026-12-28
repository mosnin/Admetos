"""Check actual Files outputs with independent Office/PDF file readers."""
from pathlib import Path
from zipfile import ZipFile
import sys
from docx import Document
from pptx import Presentation
from openpyxl import load_workbook
from pypdf import PdfReader

folder = Path(sys.argv[1]).resolve()


def verify_unmodified(name, changed):
    with ZipFile(folder / name) as before, ZipFile(folder / ("Saved " + name)) as after:
        assert set(before.namelist()) == set(after.namelist())
        assert after.testzip() is None
        for part in before.namelist():
            if part not in changed:
                assert before.read(part) == after.read(part), part


book_name = "Visitor totals.xlsx"
verify_unmodified(book_name, {"xl/workbook.xml", "xl/worksheets/sheet1.xml", "xl/worksheets/sheet2.xml"})
book = load_workbook(folder / ("Saved " + book_name))
assert book.sheetnames == ["Visitors", "Rates"]
sheet = book["Visitors"]
assert sheet["A2"].value == "Early April"
assert sheet["B2"].value == 108
assert sheet["B8"].value == "=SUM(B2:B7)"
assert sum(sheet.cell(row=n, column=2).value for n in range(2, 8)) == 1002
assert sheet["A1"].font.bold
assert len(sheet._charts) == 1
assert book["Rates"]["B2"].value == 24.85
assert book["Rates"]["B2"].number_format == "$#,##0.00"
assert book.calculation.fullCalcOnLoad

name = "Field report.docx"
verify_unmodified(name, {"word/document.xml"})
doc = Document(folder / ("Saved " + name))
assert doc.paragraphs[0].text == "Summer research report"
assert doc.paragraphs[1].runs[0].bold
assert len(doc.inline_shapes) == 1
assert doc.tables[0].cell(2, 1).text == "Sketching"

deck = "Harbor.pptx"
verify_unmodified(deck, {"ppt/slides/slide1.xml"})
slides = Presentation(folder / ("Saved " + deck)).slides
assert len(slides) == 2
assert slides[0].shapes.title.text == "Tour of the harbor"

pdf = PdfReader(folder / "Saved Registration.pdf")
fields = pdf.get_fields()
assert fields["name"]["/V"] == "Robin Turner"
assert fields["day"]["/V"] == "Tuesday"
assert fields["materials"]["/V"] == "/Yes"
print("Independent reopening, untouched parts, formulas, formats, pictures, table, slide and PDF answers passed")
