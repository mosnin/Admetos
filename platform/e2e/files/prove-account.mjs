// Optional and intentionally separate from all automatic test commands.
// The operator signs in twice through the normal site, in fresh windows.
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";
import { verifyTarget } from "../../apps/drive/scripts/files-health.mjs";
import { APP, check, checkScope, ProofError, proveStorage, signedContext } from "./storage-proof.mjs";
import { cloudReads, verifySamples } from "./storage-provider.mjs";

export function options(args, env) {
  const flags = args.filter((v) => v !== "--");
  check(
    flags.length === 2 && flags.includes("--production") && flags.includes("--add-private-samples"),
    "This command creates two files. Review docs/testing/files-proof.md and select --production --add-private-samples.",
  );
  const scope = { person: env.FILES_CHECK_PERSON_ID, workspace: env.FILES_CHECK_WORKSPACE_ID };
  checkScope(scope);
  check(
    !env.DEBUG && !env.PWDEBUG && !env.NODE_DEBUG && env.NODE_TLS_REJECT_UNAUTHORIZED !== "0",
    "Disable browser and Node debugging and enable TLS verification.",
  );
  return scope;
}
export function browserEnvironment(env) {
  // Never give the operator's API token or application secrets to Chromium.
  return Object.fromEntries(
    [
      "HOME",
      "TMPDIR",
      "TEMP",
      "TMP",
      "PATH",
      "USERPROFILE",
      "SYSTEMROOT",
      "WINDIR",
      "LOCALAPPDATA",
      "DISPLAY",
      "WAYLAND_DISPLAY",
      "XDG_RUNTIME_DIR",
      "XAUTHORITY",
      "LANG",
      "LC_ALL",
    ]
      .filter((k) => env[k])
      .map((k) => [k, env[k]]),
  );
}
async function gate() {
  const result = await verifyTarget({ stage: "production", deep: true });
  check(!result.issues.length, "Cloudflare inventory or aggregate reconciliation needs review. Run files:health.");
  return result.migrations;
}
async function run() {
  const scope = options(process.argv.slice(2), process.env);
  check(process.stdin.isTTY && process.stdout.isTTY, "Use a private interactive operator terminal.");
  const migrations = await gate();
  const reads = cloudReads(process.env);
  console.log("Verified Worker bindings, private bucket settings and", migrations, "migrations.");
  const browser = await chromium.launch({
    headless: false,
    chromiumSandbox: true,
    env: browserEnvironment(process.env),
    ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
  });
  try {
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    try {
      const login = async (n) => {
        const page = await browser.newPage({ acceptDownloads: false, serviceWorkers: "block" });
        await page.goto(APP + "/auth/login?return_to=%2Ffiles", { waitUntil: "domcontentloaded" });
        console.log("Window", n, "· Sign in through Admetos. Select the approved test team inside Files.");
        await prompt.question("Press Enter once the Files page is ready. ");
        await signedContext(page, scope);
        return page;
      };
      const first = await login(1);
      const second = await login(2);
      check(
        (await prompt.question("This adds two samples under Only me and may increase daily charges. Type ADD to continue. ")) === "ADD",
        "No samples requested.",
      );
      await gate();
      const evidence = await proveStorage(first, second, scope, (name) =>
        console.log("Review this private test folder after the run —", name),
      );
      await verifySamples(evidence, reads);
      await gate();
      console.log("Confirmed both signed-in downloads, video range, D1 versions, R2 digests, storage and reservations.");
      console.log(evidence.receipts.length, "private samples ·", evidence.size, "bytes. No files were deleted or shared.");
    } finally {
      prompt.close();
    }
  } finally {
    await browser.close();
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  run().catch((error) => {
    // Avoid paths, identifiers, user data or session details in diagnostics.
    console.error(
      error instanceof ProofError
        ? error.message
        : "Check paused. Verify files:health, operator permissions, local Chromium and the two independent logins.",
    );
    process.exitCode = 1;
  });
