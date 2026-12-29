"""Validate the generated PDF using a parser independent of the browser."""
from math import isclose
from pathlib import Path
import sys

from pypdf import PdfReader


def check(path):
    doc = PdfReader(path, strict=True)
    assert len(doc.pages) == 2
    assert doc.get_fields()["Researcher"]["/V"] == "A. Rivera"
    first, second = doc.pages
    assert list(second.cropbox) == [20, 60, 570, 800] and second.rotation == 90
    parts = [a.get_object() for page in doc.pages for a in page["/Annots"]]
    assert [v["/Subtype"] for v in parts] == ["/Widget", "/Highlight"] + ["/Ink"] * 5
    for part in parts[1:]:
        assert part["/AP"]["/N"].get_data()
        assert part["/F"] & 4  # Included in printed output.
        assert part["/Rect"] == part["/AP"]["/N"]["/BBox"]
    highlight = parts[1]
    assert len(highlight["/QuadPoints"]) == 8
    assert 0 < highlight["/CA"] < 1
    assert 49 < highlight["/Rect"][0] < 52
    assert 731 < highlight["/Rect"][1] < 734
    assert len(parts[2]["/InkList"][0]) == 4
    box = parts[3]["/InkList"][0]
    assert len(box) == 10 and box[:2] == box[-2:]
    assert len(parts[4]["/InkList"][0]) >= 8
    marker = parts[5]["/InkList"][0]
    # The second page has a nonzero origin, intrinsic rotation and an
    # additional quarter turn in the editor. Its mark stays in user space.
    assert isclose(marker[0], 570 - 550 * 0.2, abs_tol=2.5)
    assert isclose(marker[1], 60 + 740 * 0.19, abs_tol=2.5)
    assert isclose(marker[-2], 570 - 550 * 0.73, abs_tol=2.5)
    assert isclose(marker[-1], 60 + 740 * 0.26, abs_tol=2.5)
    assert 0 < parts[5]["/CA"] < 1
    assert "Wetland survey" in second.extract_text()
    print(path.name, "passed. Two pages, six portable annotations, usable appearances and intact form text.")


for name in sys.argv[1:]:
    check(Path(name))
if len(sys.argv) < 2:
    sys.exit("Provide one or more Annotated-*.pdf outputs from pdf-markup.mjs.")
