// Node's fetch changes Sec-Fetch-Mode to cors even on a top-level
// navigation, switching OAuth to JSON responses. The loopback TLS socket
// copies the browser's actual mode before forwarding the local request.
interface Services {
  WEB: Fetcher;
  ACCOUNTS: Fetcher;
  DRIVE: Fetcher;
  RELAY_KEY: string;
}
export default {
  async fetch(req: Request, env: Services) {
    if (req.headers.get("x-local-socket") !== env.RELAY_KEY) return new Response(null, { status: 404 });
    const origin = new URL(req.url).origin;
    const site =
      origin === "https://app.admetos.org"
        ? env.WEB
        : origin === "https://accounts.admetos.org"
          ? env.ACCOUNTS
          : origin === "https://drive.admetos.org"
            ? env.DRIVE
            : null;
    if (!site) return new Response(null, { status: 404 });
    const headers = new Headers(req.headers);
    const mode = headers.get("x-local-mode");
    if (mode) headers.set("sec-fetch-mode", mode);
    else headers.delete("sec-fetch-mode");
    headers.delete("x-local-mode");
    headers.delete("x-local-socket");
    return site.fetch(new Request(req, { headers, redirect: "manual" }));
  },
} satisfies ExportedHandler<Services>;
