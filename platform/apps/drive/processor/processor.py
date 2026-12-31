"""One-job, private preview worker. Run in a disposable networkless container.
The default loopback listener is for the local fixtures only.
"""

import contextlib
import itertools
import json
import math
import os
from pathlib import Path
import re
import resource
import shutil
import signal
import struct
import subprocess
import sys
import tempfile
from http.server import BaseHTTPRequestHandler, HTTPServer
from xml.etree import ElementTree
import zipfile
import zlib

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


def probe(directory, path, allowed):
    details = json.loads(run(directory, ["ffprobe", "-v", "error",
        "-protocol_whitelist", "file", "-format_whitelist", allowed, "-show_entries",
        "format=duration:stream=codec_type,width,height,duration",
        "-of", "json", str(path)], 5))
    streams = [s for s in details["streams"] if s["codec_type"] == "video"]
    require(streams and 0 < streams[0]["width"] * streams[0]["height"] <= 4096 * 3072)
    length = float(details["format"]["duration"])
    require(math.isfinite(length) and 0 < length <= 240)
    return length


def mobile(directory, source, compact=False):
    with source.open("rb") as stream:
        signature = stream.read(12)
    if signature.startswith(b"RIFF") and signature[8:] == b"AVI ":
        allowed = "avi"
    elif signature.startswith(b"\x1aE\xdf\xa3"):
        allowed = "matroska,webm"
    elif signature.startswith(b"OggS"):
        allowed = "ogg"
    elif signature[4:8] == b"ftyp":
        allowed = "mov"
    else:
        raise ValueError()
    length = probe(directory, source, allowed)
    result = directory / "small.mp4"
    # Fixed profiles only. File metadata and request values never become
    # codec flags. Even dimensions also cover portrait videos and odd crops.
    width, height, rate, peak, buffer, audio = (
        (426, 240, "165k", "215k", "430k", "48k") if compact
        else (854, 480, "520k", "640k", "1300k", "80k")
    )
    scale = (f"scale=w='min({width},iw)':h='min({height},ih)':"
             "force_original_aspect_ratio=decrease:force_divisible_by=2,fps=24,format=yuv420p")
    run(directory, ["ffmpeg", "-v", "error", "-nostdin", "-threads", "2",
        "-protocol_whitelist", "file", "-format_whitelist", allowed,
        "-i", str(source), "-map", "0:v:0", "-map", "0:a:0?",
        "-map_metadata", "-1", "-map_chapters", "-1", "-c:v", "libx264",
        "-threads", "2", "-preset", "veryfast", "-b:v", rate, "-maxrate", peak, "-bufsize", buffer,
        "-g", "48", "-vf", scale,
        "-c:a", "aac", "-b:a", audio, "-ac", "2", "-movflags", "+faststart", str(result)], 70)
    require(abs(probe(directory, result, "mov") - length) <= 0.6)
    return result, "video/mp4"


def unpack_row(encoded, expected):
    """One PSD PackBits scanline, including legal 0x80 padding."""
    row = bytearray()
    pos = 0
    while pos < len(encoded):
        cmd = encoded[pos]
        pos += 1
        if cmd < 128:
            count = cmd + 1
            require(pos + count <= len(encoded) and len(row) + count <= expected)
            row.extend(encoded[pos:pos + count])
            pos += count
        elif cmd > 128:
            count = 257 - cmd
            require(pos < len(encoded) and len(row) + count <= expected)
            row.extend(encoded[pos:pos + 1] * count)
            pos += 1
    require(len(row) == expected)
    return row


def psd_composite(source, output):
    """Read only the flattened RGB planes. No layer, mask or profile parser."""
    size = source.stat().st_size
    require(size <= 24 * MIB)
    with source.open("rb") as stream:
        def block(n):
            require(0 <= n <= size - stream.tell())
            data = stream.read(n)
            require(len(data) == n)
            return data

        magic, version, reserved, channels, height, width, depth, mode = struct.unpack(
            ">4sH6sHIIHH", block(26))
        require(magic == b"8BPS" and version == 1 and reserved == bytes(6))
        require(0 < width <= 30000 and 0 < height <= 30000 and width * height <= 32_000_000)
        require(channels in (3, 4) and depth in (8, 16) and mode == 3)
        for _ in range(3):  # Color mode data, resources, layers and masks
            length, = struct.unpack(">I", block(4))
            require(length <= size - stream.tell())
            stream.seek(length, 1)
        compression, = struct.unpack(">H", block(2))
        step = depth // 8
        stride = step * width
        lines = channels * height
        expected = lines * stride
        if compression == 0:
            require(size - stream.tell() == expected)
            rows = (block(stride) for _ in range(lines))
        elif compression == 1:
            lengths = struct.unpack(f">{lines}H", block(2 * lines))
            require(sum(lengths) == size - stream.tell())
            rows = (unpack_row(block(n), stride) for n in lengths)
        else:
            require(compression in (2, 3))
            decoder = zlib.decompressobj()
            raw = decoder.decompress(block(size - stream.tell()), expected + 1)
            require(decoder.eof and not decoder.unused_data and not decoder.unconsumed_tail)
            require(len(raw) == expected)
            rows = (raw[start:start + stride] for start in range(0, expected, stride))
        pixels = bytearray(3 * width * height)
        for i, row in enumerate(rows):
            channel, y = divmod(i, height)
            if channel >= 3:
                continue  # Auxiliary channel, possibly a mask
            if compression == 3:
                # ZIP prediction resets at each row and operates on whole samples.
                samples = row if step == 1 else (n for n, in struct.iter_unpack(">H", row))
                plane = bytes((n >> (depth - 8)) & 255 for n in itertools.accumulate(samples))
            else:
                plane = row[::step]
            start = y * width * 3 + channel
            pixels[start:start + width * 3:3] = plane
        require(stream.tell() == size)
    with output.open("xb") as image:
        image.write(f"P6\n{width} {height}\n255\n".encode("ascii"))
        image.write(pixels)


def raster(directory, source, ext, *, photo=False):
    """One re-encoded frame. Never pass source pixels or metadata through as-is."""
    require(source.stat().st_size <= (24 if photo else 20) * MIB)
    if photo:
        require(ext in ("tiff", "avif", "heic", "psd"))
    side = 4096 if photo else 512
    result = directory / "cover.webp"
    if ext == "psd":
        run(directory, [sys.executable, "-I", str(Path(__file__).resolve()), "--psd"], 14)
        source = directory / "design.ppm"
        require(source.is_file() and not source.is_symlink() and source.stat().st_size <= 100 * MIB)
        allowed = "ppm_pipe"
    elif ext in ("pdf", "docx", "xlsx", "pptx", "ods", "odt", "odp"):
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
                   "avi": "avi", "mkv": "matroska,webm",
                   "ogg": "ogg", "png": "png_pipe", "jpeg": "jpeg_pipe",
                   "webp": "webp_pipe", "gif": "gif", "heic": "mov",
                   "avif": "mov", "tiff": "tiff_pipe"}.get(ext)
        require(allowed)
        details = json.loads(run(directory, ["ffprobe", "-v", "error",
            "-protocol_whitelist", "file", "-format_whitelist", allowed,
            "-select_streams", "v:0", "-show_entries", "stream=width,height,codec_name:stream_group=type",
            "-of", "json", str(source)], 5))
        info = details["streams"][0]
        require(0 < info["width"] <= 32768 and 0 < info["height"] <= 32768)
        require(info["width"] * info["height"] <= 50_000_000)
        if ext in ("tiff", "avif", "heic"):
            require(info["codec_name"] == {"tiff": "tiff", "avif": "av1", "heic": "hevc"}[ext])
            # Never misrepresent the first tile of a tiled HEIF as a whole image.
            require(not details.get("stream_groups"))
    run(directory, ["ffmpeg", "-v", "error", "-nostdin", "-threads", "2",
        "-protocol_whitelist", "file", "-format_whitelist", allowed,
        "-i", str(source), "-map", "0:v:0", "-frames:v", "1", "-an", "-sn", "-dn",
        "-map_metadata", "-1", "-map_chapters", "-1", "-c:v", "libwebp",
        "-quality", "88" if photo else "78", "-threads", "2", "-vf",
        f"scale=w='min(iw,{side})':h='min(ih,{side})':force_original_aspect_ratio=decrease,format=yuv420p",
        str(result)], 12)
    require(result.is_file() and not result.is_symlink() and
            result.stat().st_size <= (8 * MIB if photo else 512 * 1024))
    with result.open("rb") as stream:
        header = stream.read(16)
    require(header[:4] == b"RIFF" and header[8:] == b"WEBPVP8 ")
    return result, "image/webp"


def read_regions(directory, image, index):
    """Only return bounded, line-level OCR. The TSV never leaves the job."""
    data = run(directory, ["tesseract", str(image), "stdout", "-l", "eng",
                          "--psm", "11", "tsv"], 6).decode("utf-8", "replace")
    rows = data.splitlines()
    require(len(rows) > 1)
    page = rows[1].split("\t")
    width, height = int(page[8]), int(page[9])
    require(page[0] == "1" and 0 < width <= 1920 and 0 < height <= 1920)
    grouped = {}
    for row in rows[2:]:
        fields = row.split("\t", 11)
        if len(fields) != 12 or fields[0] != "5":
            continue
        word = "".join(c for c in fields[11] if c.isprintable()).strip()
        if not word or float(fields[10]) < 25:
            continue
        x, y, w, h = map(int, fields[6:10])
        if not (0 <= x < x+w <= width and 0 <= y < y+h <= height):
            continue
        key = tuple(fields[1:5])
        result = grouped.setdefault(key, [width, height, 0, 0, []])
        result[0] = min(result[0], x)
        result[1] = min(result[1], y)
        result[2] = max(result[2], x+w)
        result[3] = max(result[3], y+h)
        result[4].append(word)
    for x, y, end_x, end_y, words in grouped.values():
        x1, y1 = x * 10000 // width, y * 10000 // height
        x2 = math.ceil(end_x * 10000 / width)
        y2 = math.ceil(end_y * 10000 / height)
        yield {"text": " ".join(words)[:360], "sample": index,
               "area": {"x": x1, "y": y1, "width": x2 - x1, "height": y2 - y1}}


def visual(directory, source, content_type):
    """Static images, or at most six sampled frames. No audio or text query."""
    allowed = {"video/mp4": "mov", "video/quicktime": "mov", "video/webm": "matroska,webm",
               "video/x-msvideo": "avi", "video/x-matroska": "matroska,webm",
               "image/png": "png_pipe", "image/jpeg": "jpeg_pipe", "image/webp": "webp_pipe"}.get(content_type)
    require(allowed)
    options = ["-protocol_whitelist", "file", "-format_whitelist", allowed]
    info = json.loads(run(directory, ["ffprobe", "-v", "error", *options, "-select_streams", "v:0",
                      "-show_entries", "stream=width,height:format=duration",
                      "-of", "json", str(source)], 5))
    stream = info["streams"][0]
    video = content_type.startswith("video/")
    require(0 < stream["width"] * stream["height"] <= (4096 * 3072 if video else 50_000_000))
    times = [0]
    if video:
        length = float(info["format"]["duration"])
        require(math.isfinite(length) and 0 < length <= 240)
        count = min(6, max(1, math.ceil(length)))
        times = [int(length * 1000 * n / count) for n in range(count)]
    else:
        require(source.stat().st_size <= 24 * MIB)
    payload = {"samples": times, "lines": [], "truncated": False}
    characters = 0
    for index, time_ms in enumerate(times):
        image = directory / f"sample-{index}.pgm"
        seek = ["-ss", f"{time_ms / 1000:.3f}"] if time_ms else []
        run(directory, ["ffmpeg", "-v", "error", "-nostdin", "-threads", "2", *options,
            *seek, "-i", str(source), "-map", "0:v:0", "-frames:v", "1", "-an", "-sn", "-dn",
            "-map_metadata", "-1", "-map_chapters", "-1", "-threads", "2",
            "-vf", "scale=w='min(iw,1920)':h='min(ih,1920)':force_original_aspect_ratio=decrease,format=gray",
            str(image)], 6)
        require(image.is_file() and not image.is_symlink() and image.stat().st_size <= 4 * MIB)
        for line in read_regions(directory, image, index):
            characters += len(line["text"])
            if characters > 20000 or len(payload["lines"]) >= 320:
                payload["truncated"] = True
                break
            payload["lines"].append(line)
    out = directory / "regions.json"
    out.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    require(out.stat().st_size <= 160 * 1024)
    return out, "application/json"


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
    # Page segmentation with orientation detection handles sheets scanned
    # sideways or upside down, without changing the stored user document.
    pages = [run(directory, ["tesseract", str(image), "stdout", "-l", "eng", "--psm", "1"], 8).decode("utf-8", "replace")
             for image in images[:8]]
    out = directory / "text.txt"
    out.write_text(("\f".join(text.strip() for text in pages)[:256 * 1024] or " "), encoding="utf-8")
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
    run(directory, ["tesseract", str(manifest), "recognized", "-l", "eng", "--psm", "1", "--dpi", "200", "pdf"], 53)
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
                require(self.path in ("/render", "/text", "/searchable", "/visual"))
                length = int(self.headers["Content-Length"])
                kind = self.headers.get("X-Files-Format", "") if self.path == "/render" else self.path[1:]
                require(not self.headers.get("Transfer-Encoding"))
                require(0 < length <= (128 if kind in ("mobile", "compact", "visual") else 24) * MIB)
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
                elif kind in ("poster", "photo"):
                    result, mime = raster(directory, source, self.headers.get("X-Files-Extension"), photo=kind == "photo")
                elif kind in ("mobile", "compact") and self.path == "/render":
                    result, mime = mobile(directory, source, compact=kind == "compact")
                elif kind == "searchable" and self.path == "/searchable":
                    require(length <= 12 * MIB and self.headers.get_content_type() == "application/pdf")
                    result, mime = searchable(directory, source)
                elif kind == "visual" and self.path == "/visual":
                    result, mime = visual(directory, source, self.headers.get_content_type())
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
    if sys.argv[1:] == ["--psd"]:
        psd_composite(Path("source"), Path("design.ppm"))
        sys.exit(0)
    address = ("0.0.0.0", 8080) if sys.argv[1:] == ["--container"] else ("127.0.0.1", 8796)
    with HTTPServer(address, Handler) as server:
        server.serve_forever()
