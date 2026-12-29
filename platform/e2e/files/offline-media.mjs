// Synthetic images, sample silence and solid colors. No external media.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
import { silence, zip } from "./fixtures.mjs";
// 128x72, 6 fps, navy for one second then orange for two.
// ffmpeg -f lavfi -i "color=c=navy:s=128x72:d=3:r=6,drawbox=color=orange:t=fill:enable='gte(t,1)'" -an -c:v libx264 -pix_fmt yuv420p -g 6 -bf 0 -threads 1 -bsf:v filter_units=remove_types=6 -movflags faststart clip.mp4
const film = Buffer.from(
  "AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAN6bW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAC7gAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAqV0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAC7gAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAIAAAABIAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAu4AAAAAAABAAAAAAIdbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAAwAAAAkABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAAByG1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAYhzdGJsAAAAwHN0c2QAAAAAAAAAAQAAALBhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAIAASABIAAAASAAAAAAAAAABFUxhdmM2MS4xOS4xMDEgbGlieDI2NAAAAAAAAAAAAAAAGP//AAAANmF2Y0MBZAAK/+EAGWdkAAqssgQX8uAiAAADAAIAAAMAGB4kTJABAAZo68PLIsD9+PgAAAAAEHBhc3AAAAABAAAAAQAAABRidHJ0AAAAAAAABJIAAAAAAAAAGHN0dHMAAAAAAAAAAQAAABIAAAgAAAAAHHN0c3MAAAAAAAAAAwAAAAEAAAAHAAAADQAAABxzdHNjAAAAAAAAAAEAAAABAAAAEgAAAAEAAABcc3RzegAAAAAAAAAAAAAAEgAAADQAAAAQAAAAEwAAABQAAAAUAAAAEwAAADUAAAAQAAAAEwAAABQAAAAUAAAAFAAAADUAAAAQAAAAEwAAABMAAAATAAAAEwAAABRzdGNvAAAAAAAAAAEAAAOqAAAAYXVkdGEAAABZbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAbWRpcmFwcGwAAAAAAAAAAAAAAAAsaWxzdAAAACSpdG9vAAAAHGRhdGEAAAABAAAAAExhdmY2MS43LjEwMwAAAAhmcmVlAAABv21kYXQAAAAwZYiEBH/+5+P8Cm2u/3E0oGO1rW13Ki6NeHVxiFPV496VvShGB0NowomRTgACoAopAAAADEGaOxBH//61KoCUgAAAAA9Bmk8IZMphBH/+tSqAlIEAAAAQQZpyeEPJlMCCP/61KoCUgAAAABBBmpJ4Q8mUwII//rUqgJSBAAAAD0GasnhDyZTAgh/+qlUBKQAAADFliIIBP/7q4/zLKsTp2CGIJlOcTbldTT0hMRL3GW25gwi7pGeQD7hh2lmHbIAA14KTAAAADEGaOxBH//61KoCUgQAAAA9Bmk8IZMphBH/+tSqAlIAAAAAQQZpyeEPJlMCCP/61KoCUgAAAABBBmpJ4Q8mUwII//rUqgJSBAAAAEEGasnhDyZTAgj/+tSqAlIAAAAAxZYiEBP/+6uP8yyrE6dghiCZTnE25XU09ITES9xltuYMIu6RnkA+4YdpZh2yAANeCkgAAAAxBmjsQR//+tSqAlIEAAAAPQZpPCGTKYQR//rUqgJSBAAAAD0GacnhDyZTAgh/+qlUBKQAAAA9BmpJ4Q8mUwIIf/qpVASkAAAAPQZqyeEPJlMCH//6plgQc",
  "base64",
);
assert.match(origin, /^http:\/\/127\.0\.0\.1:[0-9]+$/);
assert.equal(await (await fetch(origin + "/api/test-only/ready")).text(), "files-loopback");
const engine = process.env.FILES_ENGINE ?? "chromium";
const owner = as("owner");
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const page = await browser.newPage({ viewport: { width: 1040, height: 760 }, reducedMotion: "reduce", acceptDownloads: true });
const errors = [],
  requests = [];
let local = false,
  step = "setup";
page.setDefaultTimeout(17000);
page.on("pageerror", (e) => errors.push(e.message));
page.on("request", (r) => {
  const u = new URL(r.url());
  if (
    /^https?:$/.test(u.protocol) &&
    (u.origin !== origin || (local && /^\/(?:assets\/|api\/drive\/(?:calculation|files\/.*\/content))/.test(u.pathname)))
  )
    requests.push(u.pathname);
});
const btn = (name, scope = page) => scope.getByRole("button", { name, exact: true });
const click = (name, scope) => btn(name, scope).click();
const stage = page.locator(".files-offline-stage");
const open = async (name) => {
  step = "offline " + name;
  await page.locator(".files-offline-name").filter({ hasText: name }).click();
  await stage.waitFor();
};
const download = async (name, expected, scope) => {
  step = "download " + name;
  const [item] = await Promise.all([page.waitForEvent("download"), click("Download", scope)]);
  assert.equal(item.suggestedFilename(), name);
  assert.equal(await item.failure(), null);
  assert.deepEqual(await readFile(await item.path()), expected);
  await item.delete();
};
const picture = async (scope) => {
  const img = scope.locator("img");
  await img.waitFor();
  const size = await img.evaluate(async (n) => {
    await n.decode();
    return [n.naturalWidth, n.naturalHeight];
  });
  assert.deepEqual(size, [288, 160]);
};
const scenes = async (scope, mode) => {
  const target = scope.locator("video");
  await click("Scenes", scope);
  const tiles = scope.locator('.files-scenes canvas[data-ready="true"]');
  await tiles.nth(1).waitFor();
  const [blue, orange] = await tiles.evaluateAll((nodes) =>
    nodes.map((c) => Array.from(c.getContext("2d").getImageData(112, 63, 1, 1).data)),
  );
  assert(blue[0] < 25 && blue[1] < 25 && blue[2] > 100 && blue[3] === 255, mode + " blue scene " + blue);
  assert(orange[0] > 225 && orange[1] > 120 && orange[1] < 190 && orange[2] < 55 && orange[3] === 255, mode + " orange scene " + orange);
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/" + mode + "-media-" + engine + "-scenes.png" });
  await tiles.nth(0).click();
  await page.waitForFunction((el) => !el.seeking && el.currentTime < 0.01, await target.elementHandle());
  await tiles.nth(1).click();
  await page.waitForFunction((el) => !el.seeking && Math.abs(el.currentTime - 1.5) < 0.06, await target.elementHandle());
};
const play = async (scope, type) => {
  const el = scope.locator(type);
  await el.waitFor();
  const result = await el.evaluate(async (n) => {
    n.muted = true;
    n.preload = "auto";
    const event = (name) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Missing " + name + " · " + n.readyState + " · " + n.error?.code)), 7000);
        n.addEventListener(
          name,
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
        n.addEventListener(
          "error",
          () => {
            clearTimeout(timer);
            reject(new Error("Media error " + n.error?.code));
          },
          { once: true },
        );
      });
    if (n.readyState < 2) await event("loadeddata");
    await n.play();
    if (n.currentTime === 0) await event("timeupdate");
    n.pause();
    const seek = event("seeked");
    n.currentTime = 1.55;
    await seek;
    return { duration: n.duration, at: n.currentTime, kind: n.currentSrc.split(":")[0] };
  });
  assert.equal(result.duration, 3);
  assert(Math.abs(result.at - 1.55) < 0.3);
  assert(["blob", "data"].includes(result.kind));
  if (type === "video") {
    await page.waitForFunction(() => {
      const n = document.querySelector(".files-offline-stage video");
      if (!n || n.readyState < 2 || n.videoWidth !== 128 || n.videoHeight !== 72) return false;
      const ctx = document.createElement("canvas").getContext("2d");
      ctx.drawImage(n, 0, 0);
      const [r, g, b] = ctx.getImageData(64, 36, 1, 1).data;
      return r > 225 && g > 120 && g < 190 && b < 55;
    });
  }
};
try {
  const folder = await owner.post("/folders", { name: "Set " + randomUUID().slice(0, 8), space: "private" });
  const png = Buffer.from(
    await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 288;
      canvas.height = 160;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#078394";
      ctx.fillRect(0, 0, 288, 160);
      ctx.fillStyle = "#ffe174";
      ctx.beginPath();
      ctx.arc(210, 64, 28, 0, Math.PI * 2);
      ctx.fill();
      return canvas.toDataURL().split(",")[1];
    }),
    "base64",
  );
  const map = {
    "Bay.png": png,
    "Silence.wav": silence(3),
    "Color.mp4": film,
    "Flyer.pages": Buffer.from(await zip({ "index.xml": "test", "preview.png": png })),
  };
  const items = { ...map, "Set.zip": Buffer.from(await zip(map)) };
  for (const [name, bytes] of Object.entries(items)) await upload(name, bytes, { space: "private", folder: folder.id });
  const response = await page.goto(origin + "/files?folder=" + folder.id);
  const policy = response.headers()["content-security-policy"] ?? "";
  assert.match(policy, /media-src 'self' blob: data:;/);
  assert.match(policy, /script-src 'self';/);
  assert.match(policy, /connect-src 'self' https:\/\/realtime\.ably\.io;/);
  for (const name of Object.keys(items)) {
    step = "save " + name;
    await click("Actions for " + name);
    await page.getByRole("menuitem", { name: "Make available offline", exact: true }).click();
    await click("Save in this tab");
    await page.getByText("Available offline in this tab.", { exact: true }).waitFor();
    await click("Done");
  }
  local = true;
  await page.context().setOffline(true);
  await click("Open offline files");
  const check = async (name, scope) => {
    if (name.endsWith(".wav")) return play(scope, "audio");
    if (name.endsWith(".mp4")) return play(scope, "video");
    return picture(scope);
  };
  for (const name of Object.keys(map)) {
    await open(name);
    await check(name, stage);
    if (name === "Bay.png") {
      await download(name, png);
      step = "zoom and rotate";
      assert(await btn("Previous offline file").isDisabled());
      await click("Zoom in", stage);
      await btn("125% · Reset zoom", stage).waitFor();
      await click("Rotate", stage);
      await page.waitForFunction(() => document.querySelector(".files-offline-stage img")?.style.transform === "rotate(90deg)");
      await page.keyboard.press("ArrowRight");
      await page.getByRole("dialog", { name: "Silence.wav offline" }).waitFor();
      await stage.locator("audio").waitFor();
      await click("Next offline file");
      await page.getByRole("dialog", { name: "Color.mp4 offline" }).waitFor();
      await stage.locator("video").waitFor();
      await click("Previous offline file");
      await page.getByRole("dialog", { name: "Silence.wav offline" }).waitFor();
    } else if (name === "Color.mp4") {
      step = "playback controls";
      assert((await stage.locator("video").boundingBox()).width > 600);
      await stage.getByLabel("Playback speed").selectOption("1.5");
      await page.waitForFunction(() => document.querySelector(".files-offline-stage video")?.playbackRate === 1.5);
      await scenes(stage, "offline");
    }
    await click("Close offline preview");
  }
  await open("Set.zip");
  for (const [name, bytes] of Object.entries(map)) {
    step = "zip " + name;
    await click(name, stage);
    await check(name, stage.locator(".files-zip-content"));
    if (name === "Color.mp4") await download(name, bytes, stage);
    await click("‹ Back to ZIP", stage);
  }
  await click("Close offline preview");
  step = "online scenes";
  local = false;
  await page.context().setOffline(false);
  await page.goto(origin + "/files?folder=" + folder.id);
  await click("Color.mp4");
  const player = page.locator(".files-stage .files-player");
  await scenes(player, "online");
  await click("Close preview");
  assert.deepEqual(requests, []);
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "offline navigation, picture zoom, rotation, Apple thumbnail, WAV, MP4, scenes, speed, seek and decoded orange frame inside and outside ZIP, both byte-checked downloads, online and offline scene pixels, seeks and media policy passed.",
  );
} catch (error) {
  console.error(step, errors, requests, (await page.locator("body").innerText()).slice(-430));
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/offline-media-" + engine + "-failure.png" });
  throw error;
} finally {
  await browser.close();
}
