"""Optional fixtures. Run after office-fixtures.py with msoffcrypto-tool 5.4.2."""
from pathlib import Path
import sys
import msoffcrypto

folder = Path(sys.argv[1])
for name in ["Field report.docx", "Harbor.pptx", "Visitor totals.xlsx"]:
    with (folder / name).open("rb") as source, (folder / ("Protected " + name)).open("wb") as destination:
        msoffcrypto.OfficeFile(source).encrypt("correct fixture password", destination)
