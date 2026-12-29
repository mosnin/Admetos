"""Exercise the native receiver on the actual local Accounts -> Events -> removed app path.

Use the pinned, synthetic integration fixture. Observe the final HTTP bytes at its
in-memory fetch boundary. No checkout or library file is modified. The receiver
gets transient inputs on stdin. Only the success label is returned.
"""
from pathlib import Path
import argparse
import hashlib
import os
import shutil
import subprocess
import tempfile

PIN = "a7518c5c307cc4b991931b82f9a07e020c4cc91a91b365402764f42fa8fec79c"
TEST = "sends the removed app its own installation.removed once, then nothing"
LOCATION = "apps/accounts/test/installations.test.ts"
SAMPLE = r"""
    const { spawnSync } = await import("node:child_process");
    const delivery = b.posts[0]!;
    const binding = sub.json as { id: string; secret: string };
    const payload = JSON.stringify({
      expected: binding.id, secret: binding.secret,
      org: acme.id, generation: 1, installation: installationId,
      eventId: JSON.parse(delivery.body).id, raw: delivery.body,
      type: delivery.headers.get("content-type"),
      subscription: delivery.headers.get("admetos-subscription"),
      signature: delivery.headers.get("admetos-signature"),
      now: Math.floor(Date.now()/1000),
    });
    const proof = spawnSync("/native-check", ["event"], {
      input: payload, encoding: "utf8", stdio: ["pipe","pipe","pipe"], maxBuffer: 8192, timeout: 60000,
    });
    expect(proof.status).toBe(0);
    expect(proof.stdout).toBe("removal matched\n");
    expect(proof.stderr).toBe("");
    console.info("__NATIVE_DELIVERY_MATCH__");
"""


def augment(raw):
    if hashlib.sha256(raw).hexdigest() != PIN:
        raise ValueError("Review the revised bus fixture and refresh its pin")
    text = raw.decode()
    changes = [
        ("const posts: { url: string; body: string }[] = [];",
         "const posts: { url: string; body: string; headers: Headers }[] = [];"),
        ("posts.push({ url: String(input), body: String(init?.body) });",
         "posts.push({ url: String(input), body: String(init?.body), headers: new Headers(init?.headers) });"),
    ]
    marker = "    // The subscription and its sealed secret are gone with it."
    for original, edited in changes + [(marker, SAMPLE + marker)]:
        if text.count(original) != 1:
            raise ValueError("Unexpected bus fixture layout")
        text = text.replace(original, edited)
    return text


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("platform", type=Path)
    cli.add_argument("binary", type=Path)
    a = cli.parse_args()
    platform = a.platform.resolve(strict=True)
    binary = a.binary.resolve(strict=True)
    node = Path(shutil.which("node")).resolve(strict=True)
    src = augment((platform / LOCATION).read_bytes())
    if not os.access(binary, os.X_OK):
        raise ValueError("Build the native-check example first")
    with tempfile.TemporaryDirectory() as sandbox:
        mod = Path(sandbox) / "installations.test.ts"
        mod.write_text(src)
        command = [
            "bwrap", "--unshare-all", "--new-session", "--die-with-parent", "--clearenv",
            "--cap-drop", "ALL", "--ro-bind", "/usr", "/usr", "--symlink", "usr/lib", "/lib",
            "--symlink", "usr/lib64", "/lib64", "--symlink", "usr/bin", "/bin",
            "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp", "--tmpfs", "/home",
            "--dir", "/etc", "--ro-bind", "/etc/ld.so.cache", "/etc/ld.so.cache",
            "--ro-bind", node, "/node", "--ro-bind", binary, "/native-check",
            "--ro-bind", platform, "/runner", "--ro-bind", mod, "/runner/" + LOCATION,
            "--setenv", "PATH", "/:/usr/bin:/bin", "--setenv", "HOME", "/home",
            "--setenv", "TMPDIR", "/tmp", "--setenv", "LC_ALL", "C.UTF-8",
            "--setenv", "CI", "1", "--setenv", "NO_COLOR", "1", "--setenv", "DO_NOT_TRACK", "1",
            "--chdir", "/runner/apps/accounts", "/node", "/runner/node_modules/vitest/vitest.mjs",
            "run", "test/installations.test.ts", "--configLoader", "native",
            "--no-file-parallelism", "--maxWorkers=1", "--no-cache", "--testTimeout", "180000",
            "-t", TEST,
        ]
        result = subprocess.run(command, capture_output=True, timeout=720)
        if result.returncode or result.stdout.count(b"__NATIVE_DELIVERY_MATCH__") != 1:
            print("Local bus fixture did not confirm the original delivery")
            for line in (result.stdout + result.stderr).decode(errors="replace").splitlines():
                if "test/installations.test.ts:" in line:
                    print("Check the instrumented test at", line.split("test/installations.test.ts:")[-1][:9])
            raise SystemExit(1)
        print("One signed Accounts removal matched the local Events delivery and native receiver")


if __name__ == "__main__":
    main()
