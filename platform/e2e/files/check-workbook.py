"""Check two actual XLSX downloads from workbook.mjs using an independent reader."""
from pathlib import Path
import sys
from zipfile import ZipFile
from openpyxl import load_workbook

for title, unit_cost in [("Admetos workbook", 35), ("Updated workbook", 40)]:
    path = Path(sys.argv[1]) / f"{title}.xlsx"
    with ZipFile(path) as parts:
        assert parts.testzip() is None
        assert "customXml/admetos-source.xml" in parts.namelist()
    book = load_workbook(path)
    assert book.sheetnames == ["Data", "Regions"]
    data = book["Data"]
    assert data["A1"].font.b and data["D1"].font.b
    assert data["A1"].fill.fgColor.rgb.lower() == "ffd7ede4"
    assert data["A1"].fill.patternType == "solid"
    assert data["D2"].value == unit_cost
    assert data["E2"].value == "=C2*D2"
    assert '$' in data["E2"].number_format
    assert len(data._charts) == 1
    assert data._charts[0].series[0].val.numRef.f == "'Data'!$C$2:$C$4"
    check, = data.data_validations.dataValidation
    assert check.type == "whole" and str(check.sqref) == "C2:C60"
    assert book["Regions"]["B2"].value == "=SUMIFS(Data!$C$2:$C$4,Data!$B$2:$B$4,$A2)"
    calc = load_workbook(path, data_only=True)
    assert calc["Data"]["E2"].value == 22 * unit_cost
    assert calc["Regions"]["B2"].value == 30
    assert calc["Regions"]["B3"].value == 12
    print(f"{title} verified including native chart, formula values, validation and styling.")
