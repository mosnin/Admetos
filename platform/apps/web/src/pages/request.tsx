// Screen: a file request's link (/r/<token>, ADR 0053 decision 18). Whoever holds it, signed in or not, sees
// the folder's name and the maker's note, drops files in, and sees what they sent. Nothing else in the
// folder is shown, because Drive tells the holder nothing else. Uploads go through the same resumable
// client as the Drive page, with the request's own routes. An edit link (ADR 0053 decision 24) opens here too:
// its heading is the file's name, and what is sent becomes the file's new version.
import { useEffect, useRef, useState } from "react";
import { useParams } from "react-router";
import { ClientError } from "../client/port";
import { Upload, Folder } from "../apollo";
import { BrandLogo } from "../components/brand-logo";
import { Section, TickMeter } from "../components/data";
import { Load } from "../components/load";
import { Button, Empty, ERROR_COPY } from "../components/ui";
import { useClient, useResource } from "../lib/data";
import { bytes } from "../lib/format";
import { uploadToRequest } from "../lib/upload";

interface Row {
  key: string;
  file: File;
  sent: number;
  state: "sending" | "sent" | "blocked" | "failed";
  error?: string;
  handle?: string;
}

const failure = (e: unknown) =>
  e instanceof ClientError && e.code === "not_found"
    ? "This link no longer works."
    : e instanceof ClientError && e.code === "full"
      ? "This link takes no more files."
      : e instanceof ClientError && e.code === "too_large"
        ? ERROR_COPY.too_large
        : "This file did not send. Try again.";

export function RequestPage() {
  const token = useParams().token ?? "";
  const client = useClient();
  const request = useResource(`request:${token}`, (c) => c.fileRequest(token));
  const [rows, setRows] = useState<Row[]>([]);
  const [dragging, setDragging] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const folder = request.status === "ready" ? request.data.folder : null;
  useEffect(() => {
    document.title = folder ? `${folder} · Admetos` : "Admetos";
  }, [folder]);

  const patch = (key: string, p: Partial<Row>) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...p } : r)));
  const run = (row: Row) => {
    patch(row.key, { state: "sending", error: undefined });
    uploadToRequest(client, token, row.file, {
      handle: row.handle,
      onHandle: (handle) => patch(row.key, { handle }),
      onProgress: (sent) => patch(row.key, { sent }),
    }).then(
      (r) =>
        patch(row.key, {
          state: r.blocked ? "blocked" : "sent",
          sent: row.file.size,
        }),
      (e: unknown) => {
        // A handle Drive no longer knows cannot resume: the next try begins again.
        const gone =
          e instanceof ClientError &&
          (e.code === "not_found" || e.code === "conflict");
        patch(row.key, {
          state: "failed",
          error: failure(e),
          ...(gone ? { handle: undefined } : {}),
        });
      },
    );
  };
  const add = (list: FileList | null) => {
    if (!list?.length) return;
    const fresh = [...list].map(
      (file, i): Row => ({
        key: `${Date.now()}-${i}-${file.name}`,
        file,
        sent: 0,
        state: "sending",
      }),
    );
    setRows((rs) => [...rs, ...fresh]);
    for (const row of fresh) run(row);
  };

  return (
    <main
      className="mx-auto flex min-h-svh w-full max-w-xl flex-col gap-6 px-5 py-12"
      onDragOver={(e) => {
        if (!folder || !e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => e.currentTarget === e.target && setDragging(false)}
      onDrop={(e) => {
        if (!folder) return;
        e.preventDefault();
        setDragging(false);
        add(e.dataTransfer.files);
      }}
    >
      <header className="flex items-center gap-2 text-[17px] font-semibold tracking-tight">
        <BrandLogo brand="admetos" size={28} /> Admetos Drive
      </header>
      {request.status === "error" && request.error.code === "not_found" ? (
        <Empty title="This link no longer works" />
      ) : (
        <Load r={request} rows={3}>
          {(r) => (
            <>
              <div className="flex flex-col gap-1.5">
                <span className="flex items-center gap-1.5 text-[13px] text-muted-foreground"><Folder size={15}/>{r.edit ? "New version" : "File request"}</span>
                <h1 className="text-[28px] font-medium leading-tight tracking-tight wrap-anywhere">{r.folder}</h1>
                {r.note ? (
                  <p className="text-[0.8125rem] text-muted-foreground">
                    {r.note}
                  </p>
                ) : null}
              </div>
              <div
                className="flex flex-col items-center gap-3 rounded-[14px] border border-dashed border-border bg-card px-6 py-10 text-center data-[active]:border-accent data-[active]:bg-accent/5"
                data-active={dragging || undefined}
              >
                <Upload size={27} className="mb-2 text-muted-foreground"/>
                <Button
                  variant="primary"
                  onClick={() => picker.current?.click()}
                >
                  {r.edit ? "Choose a new version" : "Choose files"}
                </Button>
                <span className="t-meta text-faint">
                  {dragging ? "Drop to send" : "or drop them here"}
                </span>
                <p className="max-w-[36ch] text-[13px] text-muted-foreground">
                  {r.edit ? "Uploading replaces the current version of this file." : "Your files will send immediately. This link only lets you upload."}
                </p>
                <input
                  ref={picker}
                  type="file"
                  multiple={!r.edit}
                  hidden
                  onChange={(e) => (
                    add(e.currentTarget.files),
                    (e.currentTarget.value = "")
                  )}
                />
              </div>
              {rows.length ? (
                <Section title="Transfers" meta={rows.filter(row=>row.state==="sent").length + " of " + rows.length + " sent"} flush>
                  <ul className="divide-y divide-border">
                    {rows.map((row) => (
                      <li
                        key={row.key}
                        className="flex items-center gap-3 px-6 py-2.5 max-sm:px-4"
                      >
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[0.8125rem]">
                            {row.file.name}
                          </span>
                          <span
                            className={`t-meta block ${row.state === "failed" || row.state === "blocked" ? "text-destructive" : "text-faint"}`}
                            role={row.state === "failed" || row.state === "blocked" ? "alert" : row.state === "sent" ? "status" : undefined}
                          >
                            {row.state === "failed"
                              ? row.error
                              : row.state === "blocked"
                                ? "Refused by the virus scan"
                                : row.state === "sent"
                                  ? `Sent · ${bytes(row.file.size) || "0 B"}`
                                  : `${bytes(row.sent) || "0 B"} of ${bytes(row.file.size) || "0 B"}`}
                          </span>
                        </span>
                        {row.state === "sending" ? (
                          <span className="w-32 max-sm:w-20">
                            <TickMeter
                              value={row.sent}
                              max={Math.max(1, row.file.size)}
                              ticks={16}
                              label={`${row.file.name}: ${bytes(row.sent) || "0 B"} sent`}
                              tone="accent"
                            />
                          </span>
                        ) : null}
                        {row.state === "failed" ? (
                          <Button size="sm" onClick={() => run(row)}>
                            Retry
                          </Button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </Section>
              ) : null}
            </>
          )}
        </Load>
      )}
    </main>
  );
}
