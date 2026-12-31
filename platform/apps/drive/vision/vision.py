"""Private per-job recognition of common objects. No faces, names or text."""
import contextlib
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import math
import os
from pathlib import Path
import re
import resource
import signal
import subprocess
import sys
import tempfile

MIB = 1024 ** 2
FORMATS = {
    "video/mp4": "mov", "video/quicktime": "mov", "video/webm": "matroska,webm",
    "video/x-msvideo": "avi", "video/x-matroska": "matroska,webm",
    "image/png": "png_pipe", "image/jpeg": "jpeg_pipe", "image/webp": "webp_pipe",
}
SIZE = 640
MAX_FRAMES = 8
MAX_OBJECTS = 16


def require(condition):
    if not condition:
        raise ValueError("Recognition unavailable")


def run(args, deadline):
    # The process group is also killed on the overall job deadline.
    subprocess.run(args, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                   stderr=subprocess.DEVNULL, timeout=deadline, check=True)


def sample_times(content_type, options):
    run(["ffprobe", "-v", "error", *options, "-select_streams", "v:0",
         "-show_entries", "stream=width,height:format=duration", "-of", "json",
         "-o", "media.json", "input"], 5)
    require(Path("media.json").stat().st_size <= 8192)
    info = json.loads(Path("media.json").read_bytes())
    stream = info["streams"][0]
    video = content_type.startswith("video/")
    require(0 < stream["width"] * stream["height"] <= (4096 * 3072 if video else 50_000_000))
    if not video:
        return [0]
    seconds = float(info["format"]["duration"])
    require(math.isfinite(seconds) and 0 < seconds <= 240)
    count = min(MAX_FRAMES, math.ceil(seconds))
    return [int(seconds * 1000 * i / count) for i in range(count)]


def frame(np, options, at):
    seek = ["-ss", f"{at / 1000:.3f}"] if at else []
    run(["ffmpeg", "-nostdin", "-v", "error", "-filter_threads", "1", "-threads", "1",
         *options, *seek, "-i", "input", "-map", "0:v:0", "-frames:v", "1",
         "-an", "-sn", "-dn", "-map_metadata", "-1", "-map_chapters", "-1",
         "-vf", "scale=640:640:force_original_aspect_ratio=decrease:flags=bilinear,format=rgb24",
         "-threads", "1", "-y", "frame.ppm"], 6)
    # Interpret only bounded, decoded RGB pixels. The inference engine
    # never parses the source file or chooses a model or path from it.
    path = Path("frame.ppm")
    require(path.is_file() and not path.is_symlink() and path.stat().st_size <= 2 * MIB)
    data = path.read_bytes()
    path.unlink()
    header = re.match(rb"P6\n(\d{1,3}) (\d{1,3})\n255\n", data)
    require(header)
    w, h = map(int, header.groups())
    require(0 < w <= SIZE and 0 < h <= SIZE and len(data) == header.end() + w * h * 3)
    return np.frombuffer(data, dtype=np.uint8, offset=header.end()).reshape(h, w, 3)


def overlaps(candidate, prior):
    x, y, r, b = candidate
    size = (r - x) * (b - y)
    for a, c, d, e in prior:
        shared = max(0, min(r, d) - max(x, a)) * max(0, min(b, e) - max(y, c))
        if shared > .45 * (size + (d - a) * (e - c) - shared):
            return True
    return False


def dominant_color(cv, np, crop):
    # Report a box color only if it clearly dominates the middle.
    # It is never equated with the intrinsic color of the object.
    h, w = crop.shape[:2]
    center = crop[h//4:h-h//4, w//4:w-w//4]
    hsv = cv.cvtColor(center, cv.COLOR_RGB2HSV)
    hue, sat, light = (hsv[:, :, i] for i in range(3))
    groups = np.digitize(hue, (9, 20, 35, 85, 101, 131, 154, 173))
    groups[groups == 8] = 0
    groups[sat < 48] = 8
    groups[(sat < 38) & (light > 216)] = 9
    groups[light < 48] = 10
    counts = np.bincount(groups.ravel(), minlength=11)
    index = int(counts.argmax())
    return {"color": index} if counts[index] > .52 * groups.size else {}


def detect(cv, np, model, grid, strides, image, sample):
    height, width = image.shape[:2]
    pixels = np.full((SIZE, SIZE, 3), 114, dtype=np.uint8)
    pixels[:height, :width] = image
    model.setInput(cv.dnn.blobFromImage(pixels))
    rows = model.forward()[0]
    require(rows.shape == (8400, 85) and np.isfinite(rows).all())
    labels = np.argmax(rows[:, 5:], axis=1)
    scores = rows[:, 4] * rows[np.arange(len(rows)), 5 + labels]
    hits = []
    prior = {}
    for index in np.argsort(-scores)[:512]:
        score = float(scores[index])
        if score < .5:
            break
        label = int(labels[index])
        # Ignore the person category. Never classify or name individuals.
        if label == 0:
            continue
        x, y, w, h = rows[index, :4]
        step = strides[index]
        cx, cy = (grid[index] + [x, y]) * step
        dx, dy = math.exp(float(w)) * step / 2, math.exp(float(h)) * step / 2
        box = (max(0, int(cx - dx)), max(0, int(cy - dy)),
               min(width, math.ceil(cx + dx)), min(height, math.ceil(cy + dy)))
        x, y, r, b = box
        same = prior.setdefault(label, [])
        if r - x < 6 or b - y < 6 or overlaps(box, same):
            continue
        if len(hits) == MAX_OBJECTS:
            return hits, True
        same.append(box)
        left, top = x * 10000 // width, y * 10000 // height
        area = {"x": left, "y": top, "width": math.ceil(r * 10000 / width) - left,
                "height": math.ceil(b * 10000 / height) - top}
        hits.append({"label": label, "score": min(99, int(100 * score)),
                     "sample": sample, "area": area, **dominant_color(cv, np, image[y:b, x:r])})
    return hits, False


def recognize(content_type):
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_CPU, (85, 85))
    resource.setrlimit(resource.RLIMIT_NOFILE, (96, 96))
    resource.setrlimit(resource.RLIMIT_FSIZE, (2 * MIB, 2 * MIB))
    resource.setrlimit(resource.RLIMIT_AS, (2400 * MIB, 2400 * MIB))
    options = ["-protocol_whitelist", "file", "-format_whitelist", FORMATS[content_type]]
    times = sample_times(content_type, options)
    import cv2 as cv
    import numpy as np
    cv.setNumThreads(2)
    model = cv.dnn.readNetFromONNX("/runner/model.onnx")
    cells = [(x, y, step) for step in (8, 16, 32) for y in range(SIZE // step) for x in range(SIZE // step)]
    grid = np.array([c[:2] for c in cells])
    steps = [c[2] for c in cells]
    result = {"samples": times, "objects": [], "truncated": False}
    for index, t in enumerate(times):
        boxes, more = detect(cv, np, model, grid, steps, frame(np, options, t), index)
        result["objects"].extend(boxes)
        result["truncated"] |= more
    Path("result.json").write_text(json.dumps(result, allow_nan=False), encoding="utf-8")


def inspect(directory, content_type):
    task = subprocess.Popen([sys.executable, "-I", "/runner/vision.py", "--detect", content_type],
                            cwd=directory, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL, start_new_session=True)
    try:
        require(task.wait(timeout=78) == 0)
    finally:
        with contextlib.suppress(ProcessLookupError):
            os.killpg(task.pid, signal.SIGKILL)
        task.wait(timeout=2)
    path = directory / "result.json"
    require(path.is_file() and not path.is_symlink() and 0 < path.stat().st_size <= 40 * 1024)
    return path.read_bytes()


class Job(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, status, data=b""):
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        self.reply(200 if self.path == "/health" else 404)

    def do_POST(self):
        try:
            require(self.path == "/objects")
            content_type = self.headers.get_content_type()
            require(content_type in FORMATS and not self.headers.get("Transfer-Encoding"))
            length = int(self.headers["Content-Length"])
            require(length == int(self.headers["x-files-length"]))
            require(0 < length <= (128 if content_type.startswith("video/") else 24) * MIB)
            self.connection.settimeout(14)
            with tempfile.TemporaryDirectory() as root:
                path = Path(root)
                with (path / "input").open("xb") as dest:
                    while length:
                        part = self.rfile.read(min(MIB, length))
                        require(part)
                        dest.write(part)
                        length -= len(part)
                output = inspect(path, content_type)
        except Exception:
            return self.reply(422)
        self.reply(200, output)


if __name__ == "__main__":
    if sys.argv[1:] == ["--container"]:
        HTTPServer(("0.0.0.0", 8080), Job).serve_forever()
    elif len(sys.argv) == 3 and sys.argv[1] == "--detect":
        recognize(sys.argv[2])
