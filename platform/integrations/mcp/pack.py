"""Build deterministic upload archives using only Python's standard library."""

import argparse
import hashlib
import json
from io import BytesIO
from pathlib import Path, PurePosixPath
import zipfile


PLUGINS = ("portable", "chatgpt", "claude", "cursor", "grok-cli", "grok-build", "gemini")


def checked_files(source: Path):
    # Refuse additional files (including local .env and dotfiles), symlinks,
    # edited contents, and repo traversal. The checksums detect drift after
    # generation. The source bundle still needs a trusted delivery channel.
    if source.is_symlink() or not source.is_dir():
        raise ValueError("Expected a generated bundle")
    checksum = source / "SHA256SUMS"
    if checksum.is_symlink():
        raise ValueError("Expected a generated bundle")
    wanted = {}
    for line in checksum.read_text(encoding="utf8").splitlines():
        digest, name = line.split("  ", 1)
        path = PurePosixPath(name)
        if path.is_absolute() or ".." in path.parts or str(path) != name or "\\" in name or name in wanted:
            raise ValueError("Invalid bundle path")
        wanted[name] = digest
    files = {}
    for path in source.rglob("*"):
        if path.is_symlink():
            raise ValueError("Symlinks are not allowed")
        if path.is_dir():
            continue
        name = path.relative_to(source).as_posix()
        if name != "SHA256SUMS":
            if not path.is_file() or name not in wanted:
                raise ValueError("Unexpected file in client bundle")
            data = path.read_bytes()
            if hashlib.sha256(data).hexdigest() != wanted[name]:
                raise ValueError("Modified client bundle")
            files[name] = data
    if set(files) != set(wanted):
        raise ValueError("Missing client bundle file")
    version = json.loads(files["inventory.json"])["version"]
    if not version or any(c not in "0123456789." for c in version):
        raise ValueError("Unexpected version")
    return files, version


def archive_bytes(files: dict[str, bytes], client: str) -> bytes:
    """Match the browser byte for byte. Use stored entries so the result
    is independent of the platform, time zone and compressor version."""
    if client not in (*PLUGINS, "kit"):
        raise ValueError("Unexpected client")
    output = BytesIO()
    with zipfile.ZipFile(output, "w", allowZip64=False) as bundle:
        for key, data in sorted(files.items()):
            if client != "kit" and not key.startswith(client + "/"):
                continue
            name = key if client == "kit" else key[len(client) + 1:]
            if not name.isascii() or any(p in ("", ".", "..") for p in name.split("/")) or "\\" in name:
                raise ValueError("Unexpected package path")
            item = zipfile.ZipInfo(name, date_time=(2026, 1, 1, 0, 0, 0))
            item.create_system = 3
            item.create_version = 30
            item.extract_version = 10
            item.external_attr = 0o100644 << 16
            bundle.writestr(item, data, compress_type=zipfile.ZIP_STORED)
    return output.getvalue()


def package(source: Path, destination: Path, *, kit: bool = False):
    files, version = checked_files(source)
    if kit:
        files["SHA256SUMS"] = (source / "SHA256SUMS").read_bytes()
    destination.mkdir(parents=True, exist_ok=False, mode=0o700)
    hashes = []
    stem = "admetos-tickets" if json.loads(files["inventory.json"]).get("profile") == "ticketed" else "admetos"
    for plugin in ((*PLUGINS, "kit") if kit else PLUGINS):
        archive = destination / f"{stem}-{plugin}-{version}.zip"
        with archive.open("xb") as out:
            out.write(archive_bytes(files, plugin))
        with zipfile.ZipFile(archive) as bundle:
            if bundle.testzip() or "README.md" not in bundle.namelist() or not any(n.endswith("SKILL.md") for n in bundle.namelist()):
                raise ValueError("Incomplete archive")
        hashes.append(hashlib.sha256(archive.read_bytes()).hexdigest() + "  " + archive.name)
    (destination / "SHA256SUMS").write_text("\n".join(hashes) + "\n", encoding="utf8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path)
    parser.add_argument("--kit", action="store_true", help="Also build the complete installation kit")
    args = parser.parse_args()
    package(args.source, args.destination, kit=args.kit)
