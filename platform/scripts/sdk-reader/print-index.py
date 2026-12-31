"""Read a locally rendered PDF and check every chapter destination before printing page numbers."""
from io import BytesIO
import json
import sys

from pypdf import PdfReader


def chapter_index(document, keys):
    count = len(document.pages)
    if not keys or len(set(keys)) != len(keys):
        raise ValueError("The print cover must have one link to each chapter")
    destinations = {
        name.removeprefix("/"): document.get_destination_page_number(destination) + 1
        for name, destination in document.named_destinations.items()
    }
    pages = [destinations[key] for key in keys]
    if pages != sorted(set(pages)) or pages[0] != 2 or pages[-1] > count:
        raise ValueError("Expected a single cover page and a new page for each chapter")
    chapters = [
        document.get_destination_page_number(item) + 1
        for item in document.outline if not isinstance(item, list)
    ]
    if chapters != [1, *pages]:
        raise ValueError("Printed headings and cover destinations differ")
    linked = set()
    for index, page in enumerate(document.pages):
        for link in page.get("/Annots", []):
            target = link.get_object().get("/Dest")
            if target is None:
                continue
            name = target.removeprefix("/")
            if name not in destinations or not 1 <= destinations[name] <= count:
                raise ValueError("Missing internal link destination")
            if index == 0:
                linked.add(name)
    if linked != set(keys):
        raise ValueError("Printed cover links differ from the source list")
    return {"pages": count, "chapters": pages}


if __name__ == "__main__":
    pdf = PdfReader(BytesIO(sys.stdin.buffer.read()))
    print(json.dumps(chapter_index(pdf, sys.argv[1:])))
