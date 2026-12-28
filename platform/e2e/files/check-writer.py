"""Verify Files document downloads outside the Files editor with python-docx."""
from pathlib import Path
import sys
from zipfile import ZipFile
from xml.etree import ElementTree
from docx import Document
from docx.opc.constants import RELATIONSHIP_TYPE as RT

for title, suffix in [("Admetos document", ""), ("Updated document", " · Final")]:
    path = Path(sys.argv[1]) / (title + ".docx")
    with ZipFile(path) as archive:
        assert archive.testzip() is None
        for part in archive.namelist():
            if part.endswith((".xml", ".rels")):
                ElementTree.fromstring(archive.read(part))
        assert b'<w:br w:type="page"/>' in archive.read("word/document.xml")
        assert b'<w:numPr>' in archive.read("word/document.xml")
        assert b'Daily trail visits' in archive.read("word/document.xml")
    doc = Document(path)
    assert doc.paragraphs[0].text == "North Shore field report" + suffix
    assert doc.paragraphs[0].style.name == "Heading 1"
    assert any(p.text == "Observations" and p.style.name == "Heading 2" for p in doc.paragraphs)
    assert any(r.bold and r.text == "81 visitors" for p in doc.paragraphs for r in p.runs)
    assert len(doc.tables) == len(doc.inline_shapes) == 1
    assert doc.tables[0].cell(2, 2).text.strip() == "Keep current hours"
    assert len(doc.tables[0].rows) == len(doc.tables[0].columns) == 3
    links = [r.target_ref for r in doc.part.rels.values() if r.reltype == RT.HYPERLINK]
    assert len(links) == 2 and any("/files?workspace=org_studio" in u for u in links)
    assert "https://example.invalid/field?site=sea&view=1" in links
    print(f"{title} verified including styles, table, breaks, images, links and numbering.")
