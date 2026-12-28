"""Validate editable PowerPoint downloads with an independent reader."""
from pathlib import Path
import sys
from xml.etree import ElementTree
from zipfile import ZipFile
from pptx import Presentation
from pptx.enum.shapes import MSO_SHAPE_TYPE

for title, peak in [("Admetos deck", "81"), ("Updated deck", "86")]:
    path = Path(sys.argv[1]) / (title + ".pptx")
    with ZipFile(path) as archive:
        assert archive.testzip() is None
        for member in archive.namelist():
            if member.endswith((".xml", ".rels")):
                ElementTree.fromstring(archive.read(member))
        assert b"Survey counts across four trails" in archive.read("ppt/slides/slide3.xml")
        assert b"customXml" in archive.read("ppt/_rels/presentation.xml.rels")
    doc = Presentation(path)
    assert len(doc.slides) == 3
    assert abs(doc.slide_width / doc.slide_height - 16/9) < 0.001
    cover, second, last = doc.slides
    text = lambda s: " ".join(shape.text for shape in s.shapes if shape.has_text_frame)
    assert "North Shore" in text(cover)
    assert "April & May" in text(cover)
    assert peak in text(second)
    assert "Visits by trail" in text(last)
    assert "count station" in second.notes_slide.notes_text_frame.text
    pictures = [shape for shape in last.shapes if shape.shape_type == MSO_SHAPE_TYPE.PICTURE]
    assert len(pictures) == 1 and pictures[0].image.size == (960, 360)
    assert len(cover.shapes) >= 6
    print(f"{title} verified including editable objects, speaker notes and named picture.")
