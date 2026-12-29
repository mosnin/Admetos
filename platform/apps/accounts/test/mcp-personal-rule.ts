import { expect } from "vitest";
import type { Browser } from "./helpers.js";

/** Submit both pages as the administrator. No direct policy writes. */
export async function personalRule(browser: Browser, revision: number, overrides: Record<string, string> = {}) {
  const route = "/mcp-clients";
  const base = {
    org: "acme", list: "connected", revision: String(revision), action: "settings",
    oauth: "all", oauthTickets: "on", ticketPolicy: "1", dpop: "off",
    agents: "on", agentPolicy: "1", specialists: "on", keys: "once", ...overrides,
  };
  const response = await browser.post(route, { ...base, intent: "preview" });
  expect(response.status).toBe(200);
  const html = await response.text();
  const confirmation = /name="confirmation" value="(v3\.[0-9]+\.[^"]+)"/.exec(html)?.[1];
  expect(confirmation).toBeTruthy();
  const save = () => browser.post(route, { ...base, intent: "save", confirmation: confirmation! });
  const commit = async () => {
    const result = await save();
    expect(result.status).toBe(200);
    expect(await result.text()).toContain("Workspace client rules saved");
  };
  return { html, commit, save };
}
