"""Private one-job container. The binding supplies only media, length and language."""
import array
import contextlib
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
import re
import resource
import signal
import subprocess
import tempfile
import wave


MIB = 1024 * 1024
MAX_INPUT = 128 * MIB
MAX_JSON = 256 * 1024
RATE = 16000
LANGUAGES = {"en", "es", "fr", "de", "pt", "it", "nl", "ja", "ko", "zh", "hi", "ar", "ru", "pl", "tr", "uk", "sv"}
TYPES = {"audio/wav", "audio/x-wav", "audio/mpeg", "audio/mp4", "audio/ogg", "audio/flac",
         "audio/aac", "video/mp4", "video/webm", "video/quicktime", "video/ogg",
         "video/x-msvideo", "video/x-matroska"}


def require(condition):
    if not condition:
        raise ValueError("Speech unavailable")


def limits():
    resource.setrlimit(resource.RLIMIT_CPU, (128, 128))
    resource.setrlimit(resource.RLIMIT_FSIZE, (10 * MIB, 10 * MIB))
    resource.setrlimit(resource.RLIMIT_AS, (2 * 1024 * MIB, 2 * 1024 * MIB))
    resource.setrlimit(resource.RLIMIT_NOFILE, (96, 96))
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))


def run(directory, args, timeout):
    env = {"PATH": os.environ["PATH"], "HOME": str(directory), "TMPDIR": str(directory), "LC_ALL": "C.UTF-8"}
    proc = subprocess.Popen(args, cwd=directory, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL, preexec_fn=limits, start_new_session=True)
    try:
        require(proc.wait(timeout=timeout) == 0)
    finally:
        with contextlib.suppress(ProcessLookupError):
            os.killpg(proc.pid, signal.SIGKILL)
        proc.wait(timeout=2)


def transcribe(directory, language):
    require(language in LANGUAGES)
    run(directory, ["ffmpeg", "-nostdin", "-v", "error", "-xerror", "-threads", "2", "-protocol_whitelist", "file",
                    "-format_whitelist", "wav,mp3,flac,aac,ogg,mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi",
                    "-i", "source", "-map", "0:a:0", "-map_metadata", "-1", "-vn", "-sn", "-dn", "-t", "241",
                    "-ac", "1", "-ar", str(RATE), "-c:a", "pcm_s16le", "recording.wav"], 14)
    with wave.open(str(directory / "recording.wav")) as wav:
        frames = wav.getnframes()
        require(RATE // 2 <= frames <= 240 * RATE)
        duration = frames * 1000 // RATE
        # Exclude silent inputs before inference. Silence can elicit invented speech.
        heard = False
        for _ in range(0, frames, RATE):
            samples = array.array("h", wav.readframes(RATE))
            if samples and max(samples) - min(samples) > 100:
                heard = True
                break
        require(heard)
    run(directory, ["whisper-cli", "-m", "/runner/model.bin", "-l", language, "-t", "2", "-p", "1", "-bs", "1",
                    "-bo", "1", "-nf", "-np", "-ng", "-ml", "84", "-sow", "-oj", "-of", "captions", "recording.wav"], 68)
    path = directory / "captions.json"
    require(0 < path.stat().st_size <= 2 * MIB)
    segments = json.loads(path.read_text(encoding="utf-8"))["transcription"]
    require(isinstance(segments, list) and len(segments) <= 1600)
    cues = []
    for segment in segments:
        offsets = segment["offsets"]
        start = max(0, int(offsets["from"]), cues[-1]["end"] if cues else 0)
        end = min(duration, int(offsets["to"]))
        text = " ".join(segment["text"].split()).replace("-->", "→")
        text = re.sub(r"[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]", "", text)
        if not text or start >= end or text == "[BLANK_AUDIO]":
            continue
        require(len(text) <= 1000)
        cues.append({"start": start, "end": end, "text": text})
    body = json.dumps(cues, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    require(cues and len(body) <= MAX_JSON)
    return body


class Job(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, status, body=b""):
        self.send_response(status)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self.reply(200 if self.path == "/health" else 404)

    def do_POST(self):
        try:
            self.connection.settimeout(24)
            language = self.headers.get("X-Files-Language")
            require(self.path == "/transcribe" and language in LANGUAGES)
            require(self.headers.get_content_type() in TYPES and not self.headers.get("Transfer-Encoding"))
            length = int(self.headers["Content-Length"])
            require(0 < length <= MAX_INPUT and int(self.headers["X-Files-Length"]) == length)
            with tempfile.TemporaryDirectory(prefix="job-") as name:
                directory = Path(name)
                with (directory / "source").open("xb") as output:
                    while length:
                        chunk = self.rfile.read(min(MIB, length))
                        require(chunk)
                        output.write(chunk)
                        length -= len(chunk)
                body = transcribe(directory, language)
        except Exception:
            return self.reply(422)
        self.reply(200, body)


if __name__ == "__main__":
    HTTPServer(("0.0.0.0", 8080), Job).serve_forever()
