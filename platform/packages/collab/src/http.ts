import type { Principal } from "./rooms.js";
import { CollabError, type CollabServer } from "./server.js";

/**
 * The REST surface, as one fetch handler with no framework, so it runs in a
 * Worker, a Durable Object or Node. `principal` turns the request into a
 * verified principal (an Admetos access token through `admetosVerifier`, or
 * the header a fronting Worker set after verifying); null answers 401.
 *
 *   GET    /v1/rooms                          rooms you can read
 *   POST   /v1/rooms                          {id, permissions?, metadata?}
 *   GET    /v1/rooms/:room                    the room and your access
 *   PATCH  /v1/rooms/:room                    {permissions?, metadata?}
 *   DELETE /v1/rooms/:room
 *   POST   /v1/rooms/:room/token              {clientId} -> subscribe-only realtime token
 *   POST   /v1/rooms/:room/messages           a ClientMessage -> Reply
 *   GET    /v1/rooms/:room/document           the document as JSON
 *   GET    /v1/rooms/:room/inspect            presence, sequence, document
 *   GET    /v1/rooms/:room/threads[?resolved=]
 *   POST   /v1/rooms/:room/threads            {body, anchor?, metadata?}
 *   GET    /v1/threads/:thread
 *   PATCH  /v1/threads/:thread                {resolved?} | {subscribed?}
 *   DELETE /v1/threads/:thread
 *   POST   /v1/threads/:thread/comments       {body}
 *   PATCH  /v1/comments/:comment              {body}
 *   DELETE /v1/comments/:comment
 *   POST   /v1/comments/:comment/reactions    {emoji, on}
 *   GET    /v1/inbox[?limit=]                 {notifications, unread}
 *   POST   /v1/inbox/read                     {id | "all"}
 *   POST   /v1/inbox/token                    {clientId} -> subscribe-only token for your inbox channel
 *   GET    /v1/rooms/:room/versions
 *   POST   /v1/rooms/:room/versions           {label?}
 *   GET    /v1/rooms/:room/versions/:v        the version as JSON
 *   POST   /v1/rooms/:room/versions/:v/restore
 */
export function collabHandler(server: CollabServer, principal: (req: Request) => Promise<Principal | null>) {
  return async (req: Request): Promise<Response> => {
    try {
      const p = await principal(req);
      if (!p) return json({ error: { code: "unauthorized", message: "sign in" } }, 401);
      const url = new URL(req.url);
      const seg = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
      if (seg[0] !== "v1") return notFound();
      const body = async () => (req.method === "GET" || req.method === "DELETE" ? {} : ((await req.json().catch(() => ({}))) as Record<string, unknown>));
      const m = req.method;
      const [, a, id, b, sub, c] = seg;

      if (a === "rooms" && id === undefined) {
        if (m === "GET") return json({ rooms: await server.listRooms(p) });
        if (m === "POST") {
          const x = await body();
          return json(await server.createRoom(p, { id: String(x.id ?? ""), permissions: x.permissions, metadata: x.metadata }), 201);
        }
      }
      if (a === "rooms" && id !== undefined) {
        if (b === undefined) {
          if (m === "GET") return json(await server.getRoom(p, id));
          if (m === "PATCH") return json(await server.updateRoom(p, id, await body()));
          if (m === "DELETE") return (await server.deleteRoom(p, id), json({ ok: true }));
        }
        if (b === "token" && m === "POST") return json(await server.issueToken(p, id, String((await body()).clientId ?? p.id).slice(0, 128)));
        if (b === "messages" && m === "POST") return json(await server.message(p, id, await body()));
        if (b === "document" && m === "GET") return json(await server.documentJSON(p, id));
        if (b === "inspect" && m === "GET") return json(await server.inspect(p, id));
        if (b === "threads" && sub === undefined) {
          if (m === "GET") {
            const r = url.searchParams.get("resolved");
            return json({ threads: await server.listThreads(p, id, r === null ? {} : { resolved: r === "true" }) });
          }
          if (m === "POST") {
            const x = await body();
            return json(await server.createThread(p, id, { body: String(x.body ?? ""), ...(typeof x.anchor === "string" ? { anchor: x.anchor } : {}), metadata: x.metadata }), 201);
          }
        }
        if (b === "versions") {
          if (sub === undefined && m === "GET") return json({ versions: await server.listVersions(p, id) });
          if (sub === undefined && m === "POST") {
            const label = (await body()).label;
            return json(await server.createVersion(p, id, typeof label === "string" ? label : undefined), 201);
          }
          if (sub !== undefined && c === undefined && m === "GET") return json(await server.versionJSON(p, id, sub));
          if (sub !== undefined && c === "restore" && m === "POST") return json(await server.restoreVersion(p, id, sub));
        }
      }
      if (a === "threads" && id !== undefined) {
        if (b === undefined && m === "GET") return json(await server.getThread(p, id));
        if (b === undefined && m === "PATCH") {
          const x = await body();
          if (typeof x.resolved === "boolean") return json(await server.setResolved(p, id, x.resolved));
          if (typeof x.subscribed === "boolean") return json(await server.setSubscribed(p, id, x.subscribed));
          return json({ error: { code: "invalid", message: "send resolved or subscribed" } }, 400);
        }
        if (b === undefined && m === "DELETE") return (await server.deleteThread(p, id), json({ ok: true }));
        if (b === "comments" && m === "POST") return json(await server.addComment(p, id, String((await body()).body ?? "")), 201);
      }
      if (a === "comments" && id !== undefined) {
        if (b === undefined && m === "PATCH") return json(await server.editComment(p, id, String((await body()).body ?? "")));
        if (b === undefined && m === "DELETE") return (await server.deleteComment(p, id), json({ ok: true }));
        if (b === "reactions" && m === "POST") {
          const x = await body();
          return json(await server.react(p, id, String(x.emoji ?? ""), x.on !== false));
        }
      }
      if (a === "inbox") {
        if (id === undefined && m === "GET") {
          const limit = Number(url.searchParams.get("limit") ?? 50);
          const notifications = await server.inbox(p, Number.isFinite(limit) ? limit : 50);
          return json({ notifications, unread: notifications.filter((n) => n.readAt === undefined).length });
        }
        if (id === "token" && m === "POST") return json(await server.issueInboxToken(p, String((await body()).clientId ?? p.id).slice(0, 128)));
        if (id === "read" && m === "POST") {
          const x = await body();
          return (await server.markRead(p, typeof x.id === "string" ? x.id : "all"), json({ ok: true }));
        }
      }
      return notFound();
    } catch (err) {
      if (err instanceof CollabError) return json({ error: { code: err.code, message: err.message } }, err.status);
      return json({ error: { code: "internal", message: "something went wrong" } }, 500);
    }
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
}
function notFound() {
  return json({ error: { code: "not_found", message: "no such route" } }, 404);
}
