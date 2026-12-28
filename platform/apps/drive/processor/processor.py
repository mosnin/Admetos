"""One-job, private preview worker. Run in a disposable networkless container.
The default loopback listener is for the local fixtures only.
"""

import contextlib
import json
import math
import os
from pathlib import Path
import re
import resource
import shutil
import signal
import subprocess
import sys
import tempfile
from http.server import BaseHTTPRequestHandler, HTTPServer
from xml.etree import ElementTree
import zipfile

MIB = 1024**2
MAX_OUTPUT = 24 * MIB
OLE = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"


def require(condition):
    if not condition:
        raise ValueError("Unsupported input")


def limits():
    resource.setrlimit(resource.RLIMIT_CPU, (75, 75))
    resource.setrlimit(resource.RLIMIT_FSIZE, (100 * MIB, 100 * MIB))
    resource.setrlimit(resource.RLIMIT_NOFILE, (256, 256))
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_AS, (3 * 1024 * MIB, 3 * 1024 * MIB))


def run(directory, command, seconds):
    env = {
        "PATH": os.environ["PATH"],
        "LC_ALL": "C.UTF-8",
        "HOME": str(directory),
        "TMPDIR": str(directory),
        "SAL_USE_VCLPLUGIN": "svp",
        "SAL_DISABLE_OPENCL": "1",
        "OMP_THREAD_LIMIT": "2",
    }
    with tempfile.TemporaryFile(dir=directory) as output:
        process = subprocess.Popen(command, cwd=directory, stdin=subprocess.DEVNULL,
                                   stdout=output, stderr=subprocess.DEVNULL,
                                   env=env, start_new_session=True, preexec_fn=limits)
        try:
            require(process.wait(timeout=seconds) == 0)
            output.seek(0)
            return output.read(512 * 1024)
        finally:
            with contextlib.suppress(ProcessLookupError):
                os.killpg(process.pid, signal.SIGKILL)
            process.wait(timeout=2)


def check_archive(source, ext):
    with zipfile.ZipFile(source) as archive:
        names = archive.namelist()
        require(0 < len(names) <= 8000 and len(names) == len(set(names)))
        root = {"docx": "word/document.xml", "xlsx": "xl/workbook.xml",
                "pptx": "ppt/presentation.xml"}.get(ext, "content.xml")
        require(root in names)
        total = 0
        for entry in archive.infolist():
            name = entry.filename.lower()
            total += entry.file_size
            require(total < 96 * MIB and entry.file_size <= 24 * MIB)
            require(not entry.flag_bits & 1 and not name.startswith(("/", "\\")))
            require(".." not in name.split("/") and "\\" not in name and ":" not in name)
            require(not any(key in name for key in ("vbaproject", "activex", "/embeddings/",
                                                     "scripts/", "basic/", "externallinks/")))
            if name.endswith((".xml", ".rels")):
                xml = archive.read(entry)
                require(b"<!DOCTYPE" not in xml and b"<!ENTITY" not in xml)
                if name.endswith(".rels"):
                    for rel in ElementTree.fromstring(xml):
                        if rel.get("TargetMode", "").lower() == "external":
                            require(rel.get("Type", "").endswith("/hyperlink"))
                            require(rel.get("Target", "").startswith(("https://", "http://", "mailto:")))


def paper(directory, source, ext):
    require(ext in ("docx", "xlsx", "pptx", "ods", "odt", "odp", "doc", "xls", "ppt", "rtf"))
    with source.open("rb") as stream:
        header = stream.read(10)
    if ext in ("doc", "ppt", "xls"):
        require(header.startswith(OLE))
    elif ext == "rtf":
        require(header.startswith(b"{\\rtf"))
    else:
        check_archive(source, ext)
    path = directory / ("input." + ext)
    source.rename(path)
    profile = directory / "profile"
    (profile / "user").mkdir(parents=True)
    (profile / "user" / "registrymodifications.xcu").write_text(
        '<oor:items xmlns:oor="http://openoffice.org/2001/registry">'
        '<item oor:path="/org.openoffice.Office.Common/Security/Scripting">'
        '<prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop>'
        '<prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop>'
        '</item></oor:items>', encoding="utf-8")
    run(directory, ["soffice", "-env:UserInstallation=" + profile.as_uri(),
                    "--headless", "--nologo", "--norestore", "--nodefault", "--invisible",
                    "--convert-to", "pdf", "--outdir", str(directory), str(path)], 55)
    result = directory / "input.pdf"
    require(result.is_file() and not result.is_symlink())
    with result.open("rb") as stream:
        require(stream.read(5) == b"%PDF-")
    return result, "application/pdf"


def probe(directory, path):
    details = json.loads(run(directory, ["ffprobe", "-v", "error",
        "-protocol_whitelist", "file", "-show_entries",
        "format=duration:stream=codec_type,width,height,duration",
        "-of", "json", str(path)], 5))
    streams = [s for s in details["streams"] if s["codec_type"] == "video"]
    require(streams and 0 < streams[0]["width"] * streams[0]["height"] <= 4096 * 3072)
    length = float(details["format"]["duration"])
    require(math.isfinite(length) and 0 < length <= 240)
    return length


def mobile(directory, source):
    with source.open("rb") as stream:
        signature = stream.read(12)
    require(signature[4:8] == b"ftyp" or signature.startswith((b"\x1aE\xdf\xa3", b"OggS"))
            or (signature.startswith(b"RIFF") and signature[8:] == b"AVI "))
    length = probe(directory, source)
    result = directory / "small.mp4"
    run(directory, ["ffmpeg", "-v", "error", "-nostdin", "-threads", "2",
        "-protocol_whitelist", "file", "-i", str(source), "-map", "0:v:0", "-map", "0:a:0?",
        "-map_metadata", "-1", "-map_chapters", "-1", "-c:v", "libx264",
        "-threads", "2", "-preset", "veryfast", "-b:v", "520k", "-maxrate", "640k", "-bufsize", "1300k",
        "-vf", "scale=w='min(854,iw)':h='min(480,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,fps=24,format=yuv420p",
        "-c:a", "aac", "-b:a", "80k", "-ac", "2", "-movflags", "+faststart", str(result)], 70)
    require(abs(probe(directory, result) - length) <= 0.6)
    return result, "video/mp4"


def poster(directory, source, ext):
    """Render one inert, metadata-free image. Never emit a source frame as-is."""
    require(source.stat().st_size <= 20 * MIB)
    result = directory / "cover.webp"
    if ext in ("pdf", "docx", "xlsx", "pptx", "ods", "odt", "odp"):
        if ext != "pdf":
            source, _ = paper(directory, source, ext)
        with source.open("rb") as stream:
            require(stream.read(5) == b"%PDF-")
        run(directory, ["pdftoppm", "-f", "1", "-l", "1", "-singlefile",
                        "-scale-to", "512", str(source), "first"], 16)
        source = directory / "first.ppm"
        require(source.is_file() and not source.is_symlink() and source.stat().st_size <= MIB)
        allowed = "ppm_pipe"
    else:
        allowed = {"mp4": "mov", "mov": "mov", "webm": "matroska,webm",
                   "ogg": "ogg", "png": "png_pipe", "jpeg": "jpeg_pipe",
                   "webp": "webp_pipe", "gif": "gif"}.get(ext)
        require(allowed)
        details = json.loads(run(directory, ["ffprobe", "-v", "error",
            "-protocol_whitelist", "file", "-format_whitelist", allowed,
            "-select_streams", "v:0", "-show_entries", "stream=width,height",
            "-of", "json", str(source)], 5))
        info = details["streams"][0]
        require(0 < info["width"] * info["height"] <= 50_000_000)
    run(directory, ["ffmpeg", "-v", "error", "-nostdin", "-threads", "2",
        "-protocol_whitelist", "file", "-format_whitelist", allowed,
        "-i", str(source), "-map", "0:v:0", "-frames:v", "1", "-an", "-sn", "-dn",
        "-map_metadata", "-1", "-map_chapters", "-1", "-c:v", "libwebp",
        "-quality", "78", "-threads", "2", "-vf",
        "scale=w='min(iw,512)':h='min(ih,512)':force_original_aspect_ratio=decrease,format=yuv420p",
        str(result)], 12)
    require(result.is_file() and not result.is_symlink() and result.stat().st_size <= 512 * 1024)
    with result.open("rb") as stream:
        header = stream.read(16)
    require(header[:4] == b"RIFF" and header[8:] == b"WEBPVP8 ")
    return result, "image/webp"


def recognize(directory, source, content_type):
    if content_type == "application/pdf":
        with source.open("rb") as stream:
            require(stream.read(5) == b"%PDF-")
        run(directory, ["pdftoppm", "-f", "1", "-l", "8", "-scale-to", "1850",
                        "-gray", str(source), "page"], 25)
        images = sorted(directory.glob("page-*.pgm"))
    else:
        require(content_type in ("image/png", "image/jpeg", "image/tiff", "image/webp", "image/bmp"))
        images = [source]
    require(images)
    pages = [run(directory, ["tesseract", str(image), "stdout", "-l", "eng"], 8).decode("utf-8", "replace")
             for image in images[:8]]
    out = directory / "text.txt"
    out.write_text(("\n".join(pages).strip()[:256 * 1024] or " "), encoding="utf-8")
    return out, "text/plain; charset=utf-8"


def searchable(directory, source):
    """Flatten the input before recognition. Return only pages produced from
    raster image data, with a selectable OCR text layer and no source links."""
    with source.open("rb") as stream:
        require(stream.read(5) == b"%PDF-")
    info = run(directory, ["pdfinfo", str(source)], 5)
    match = re.search(rb"(?m)^Pages:\s+(\d+)\s*$", info)
    require(match is not None)
    pages = int(match.group(1))
    require(1 <= pages <= 8)
    run(directory, ["pdftoppm", "-f", "1", "-l", "8", "-scale-to", "2050", "-jpeg",
                    "-jpegopt", "quality=88", str(source), "page"], 22)
    images = sorted(directory.glob("page-*.jpg"))
    require(len(images) == pages)
    manifest = directory / "pages.txt"
    manifest.write_text("".join(str(image) + "\n" for image in images), encoding="utf-8")
    run(directory, ["tesseract", str(manifest), "recognized", "-l", "eng", "--dpi", "200", "pdf"], 53)
    out = directory / "recognized.pdf"
    require(out.stat().st_size < 12 * MIB)
    info = run(directory, ["pdfinfo", str(out)], 5)
    require(int(re.search(rb"(?m)^Pages:\s+(\d+)\s*$", info).group(1)) == pages)
    require(run(directory, ["pdftotext", str(out), "-"], 4).strip())
    return out, "application/pdf"


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, status):
        self.send_response(status)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        self.reply(204 if self.path == "/health" else 404)

    def do_POST(self):
        self.connection.settimeout(30)
        with tempfile.TemporaryDirectory(prefix="job-") as tmp:
            directory = Path(tmp)
            source = directory / "source"
            try:
                require(self.path in ("/render", "/text", "/searchable"))
                length = int(self.headers["Content-Length"])
                kind = self.headers.get("X-Files-Format", "") if self.path == "/render" else self.path[1:]
                require(not self.headers.get("Transfer-Encoding"))
                require(0 < length <= (128 if kind == "mobile" else 24) * MIB)
                require(int(self.headers.get("X-Files-Length", length)) == length)
                with source.open("xb") as target:
                    remaining = length
                    while remaining:
                        chunk = self.rfile.read(min(remaining, MIB))
                        require(chunk)
                        target.write(chunk)
                        remaining -= len(chunk)
                if kind == "paper":
                    result, mime = paper(directory, source, self.headers.get("X-Files-Extension"))
                elif kind == "poster":
                    result, mime = poster(directory, source, self.headers.get("X-Files-Extension"))
                elif kind == "mobile":
                    result, mime = mobile(directory, source)
                elif kind == "searchable" and self.path == "/searchable":
                    require(length <= 12 * MIB and self.headers.get_content_type() == "application/pdf")
                    result, mime = searchable(directory, source)
                elif kind == "text" and self.path == "/text":
                    result, mime = recognize(directory, source, self.headers.get_content_type())
                else:
                    raise ValueError()
                size = result.stat().st_size
                require(0 < size <= MAX_OUTPUT)
            except Exception:
                self.reply(422)
                return
            self.send_response(200)
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(size))
            self.send_header("X-Files-Length", str(size))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            with result.open("rb") as stream:
                shutil.copyfileobj(stream, self.wfile, 128 * 1024)


if __name__ == "__main__":
    address = ("0.0.0.0", 8080) if sys.argv[1:] == ["--container"] else ("127.0.0.1", 8796)
    with HTTPServer(address, Handler) as server:
        server.serve_forever()
