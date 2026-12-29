"""Offline, dependency-free tests for the isolated PSD composite reader."""
from pathlib import Path
import runpy
import struct
import tempfile
import unittest
import zlib

decode = runpy.run_path(str(Path(__file__).resolve().parents[2] /
                            "apps/drive/processor/processor.py"))["psd_composite"]


def sample(body, *, depth=8, compression=0, channels=3, mode=3, width=3, height=2,
           version=1, layers=b"not interpreted"):
    head = struct.pack(">4sH6xHIIHH", b"8BPS", version, channels, height, width, depth, mode)
    for skip in (b"", b"private metadata", layers):
        head += struct.pack(">I", len(skip)) + skip
    return head + struct.pack(">H", compression) + body


class Composites(unittest.TestCase):
    # Two scanlines on each plane, including a repeated value and negative deltas.
    colors = bytes([12, 33, 31, 7, 7, 7, 0, 120, 255, 1, 7, 13, 99, 84, 55, 200, 101, 2])
    bitmap = b"P6\n3 2\n255\n" + bytes(v for pixel in zip(colors[:6], colors[6:12], colors[12:]) for v in pixel)

    def check(self, file, valid=True):
        with tempfile.TemporaryDirectory() as tmp:
            source, output = Path(tmp) / "sample", Path(tmp) / "design.ppm"
            source.write_bytes(file)
            if valid:
                decode(source, output)
                self.assertEqual(output.read_bytes(), self.bitmap)
            else:
                with self.assertRaises(ValueError):
                    decode(source, output)
                self.assertFalse(output.exists())
            self.assertEqual(source.read_bytes(), file)

    def test_raw(self):
        self.check(sample(self.colors))
        self.check(sample(self.colors + b"unused", channels=4))
        self.check(sample(b"".join(bytes([x, 255]) for x in self.colors), depth=16))

    def test_packbits(self):
        rows = [b"\x02" + self.colors[i:i + 3] + b"\x80" for i in range(0, len(self.colors), 3)]
        rows[1] = b"\x80\xfe\x07\x80"
        pack = lambda: struct.pack(">6H", *map(len, rows)) + b"".join(rows)
        self.check(sample(pack(), compression=1))
        self.check(sample(pack()[:-1], compression=1), False)
        for bad in (b"\x80", b"\xfe", b"\xfd\x07", b"\x02ab", b"\x02abcd"):
            rows[-1] = bad
            self.check(sample(pack(), compression=1), False)

    def test_zip(self):
        for depth in (8, 16):
            unit = depth // 8
            samples = [v if unit == 1 else v * 256 + (i * 71 % 256)
                       for i, v in enumerate(self.colors)]
            for compression in (2, 3):
                raw = bytearray()
                for i, n in enumerate(samples):
                    prev = samples[i - 1] if i % 3 and compression == 3 else 0
                    raw.extend(((n - prev) % (1 << depth)).to_bytes(unit, "big"))
                blob = zlib.compress(raw)
                self.check(sample(blob, depth=depth, compression=compression))
                for bad in (blob[:-1], blob + b"extra", zlib.compress(raw[:-1]), zlib.compress(bytes(1 << 20))):
                    self.check(sample(bad, depth=depth, compression=compression), False)

    def test_boundaries(self):
        file = sample(self.colors)
        for prefix in range(0, len(file)):
            self.check(file[:prefix], False)
        self.check(file[:26] + b"\xff\xff\xff\xff" + file[30:], False)
        for options in (dict(width=0), dict(width=30001), dict(height=0), dict(version=2),
                        dict(width=6000, height=6000), dict(channels=5), dict(depth=32),
                        dict(mode=4), dict(compression=4)):
            self.check(sample(self.colors, **options), False)
        self.check(sample(self.colors + b"tail"), False)


if __name__ == "__main__":
    unittest.main()
