import { useState, useRef } from "react";
import { Input, Button, Select, Modal } from "../../../components/ui";
import { cleanHref, validPicture, table, paper } from "./model";
import { ChooseFromFiles } from "../embedded";
import { useClient } from "../../../lib/data";
import { useShell } from "../../../shell";
import { linkPath, type Attachment } from "../attachments";
import { insert, setLinks, removeLink } from "./editing";
import type { Command, EditorState } from "prosemirror-state";

export type Adding = "link" | "file" | "photo" | "table";
type Props = { kind: Adding; state: EditorState; finish: (command?: Command) => void };
async function preparePicture(file: File) {
  if (!/^image\/(?:png|jpeg|webp)$/.test(file.type) || file.size > 12 * 1024 * 1024) throw Error();
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    if (bitmap.width * bitmap.height > 44_000_000) throw Error();
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) throw Error();
    for (let edge = 1500; edge >= 420; edge = Math.floor(edge * 0.74)) {
      const ratio = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.floor(bitmap.width * ratio));
      canvas.height = Math.max(1, Math.floor(bitmap.height * ratio));
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const data = canvas.toDataURL("image/png");
      if (validPicture(data)) return data;
    }
    throw Error();
  } finally {
    bitmap.close();
  }
}
export function AddToDocument({ kind, state, finish }: Props) {
  const { viewer } = useShell(),
    client = useClient();
  const selection = state.selection;
  const [label, type] = useState(() => state.doc.textBetween(selection.from, selection.to, " ").slice(0, 350));
  const [url, href] = useState("");
  const [rows, height] = useState(3),
    [cols, width] = useState(3);
  const [src, photo] = useState(""),
    [alt, describe] = useState(""),
    [percent, size] = useState(75);
  const [error, fail] = useState(""),
    [busy, wait] = useState(false);
  const [links, show] = useState<Attachment[]>();
  const generation = useRef(0);
  const checked = cleanHref(url.trim());
  const close = () => {
    if (!busy) finish();
  };
  async function picture(file?: File) {
    if (!file) return;
    const n = ++generation.current;
    wait(true);
    fail("");
    photo("");
    try {
      const data = await preparePicture(file);
      if (generation.current === n) photo(data);
    } catch {
      if (generation.current === n) fail("Choose a PNG, JPEG or WebP up to 12 MiB. Try a smaller picture if this one won’t open.");
    } finally {
      if (generation.current === n) wait(false);
    }
  }
  async function references() {
    if (!viewer || !links?.length || busy) return;
    fail("");
    wait(true);
    try {
      const result = await Promise.all(
        links.map(async ({ item, pin }) => {
          const now = await client.driveFile(item.id);
          if (
            now.external ||
            now.item.trashedAt ||
            now.item.name !== item.name ||
            now.item.versionId !== item.versionId ||
            !now.item.versionId ||
            now.delivery?.denied.includes("copy")
          )
            throw Error();
          return {
            label: item.name,
            href: linkPath({ id: item.id, workspace: viewer.workspace.id, ...(pin ? { version: now.item.versionId } : {}) }),
          };
        }),
      );
      finish(setLinks(result));
    } catch {
      fail("A file changed or copying is restricted. Choose the link again.");
      wait(false);
    }
  }
  if (kind === "file" && !links) return <ChooseFromFiles picked={[]} onClose={close} action="Review" onChoose={show} />;
  const valid =
    kind === "link"
      ? !!checked
      : kind === "photo"
        ? !!src && !!alt.trim()
        : kind === "table"
          ? Number.isInteger(rows) && Number.isInteger(cols) && rows >= 1 && rows <= 100 && cols >= 1 && cols <= 16
          : true;
  const add = () => {
    if (!valid || busy) return;
    if (kind === "link") finish(setLinks([{ href: checked!, label: label.trim() || checked! }]));
    if (kind === "table") finish(insert(table(rows, cols)));
    if (kind === "photo") finish(insert(paper.node("figure", { src, alt: alt.trim(), size: percent })));
    if (kind === "file") void references();
  };
  const title = { link: "Insert link", table: "Insert table", photo: "Insert picture", file: "Link to Files" }[kind];
  return (
    <Modal
      open
      title={title}
      onClose={close}
      footer={
        <>
          {kind === "link" && (
            <Button variant="ghost" onClick={() => finish(removeLink)}>
              Remove link
            </Button>
          )}
          <Button disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button loading={busy} variant="primary" disabled={busy || !valid} onClick={add}>
            {title}
          </Button>
        </>
      }
    >
      <div
        className="writer-form"
        onKeyDown={(e) => {
          if (e.key === "Enter" && e.target instanceof HTMLInputElement && e.target.type !== "file") {
            e.preventDefault();
            add();
          }
        }}
      >
        {kind === "link" && (
          <>
            <label>
              Text
              <Input value={label} onChange={(e) => type(e.target.value)} maxLength={350} />
            </label>
            <label>
              Web address
              <Input
                autoFocus
                placeholder="https://"
                value={url}
                onChange={(e) => href(e.target.value)}
                maxLength={1800}
                aria-invalid={!!url && !checked}
              />
            </label>
            <p>Use a public HTTPS address. Everyone with the document can see this link.</p>
          </>
        )}
        {kind === "table" && (
          <>
            <label>
              Rows
              <Input autoFocus type="number" min={1} max={100} value={rows || ""} onChange={(e) => height(Number(e.target.value))} />
            </label>
            <label>
              Columns
              <Input type="number" min={1} max={16} value={cols || ""} onChange={(e) => width(Number(e.target.value))} />
            </label>
            <p>The first row will contain column headings. Use Tab to move between cells.</p>
          </>
        )}
        {kind === "photo" && (
          <>
            <label>
              Choose a picture
              <Input
                autoFocus
                type="file"
                disabled={busy}
                accept="image/png,image/jpeg,image/webp"
                onChange={(e) => void picture(e.target.files?.[0])}
              />
            </label>
            {src && <img alt="Picture to insert" src={src} />}
            <label>
              Image description
              <Input
                value={alt}
                maxLength={300}
                onChange={(e) => describe(e.target.value)}
                placeholder="Describe the image for screen readers"
              />
            </label>
            <label>
              Width
              <Select value={percent} onChange={(e) => size(Number(e.target.value))}>
                {[25, 50, 75, 100].map((v) => (
                  <option key={v} value={v}>
                    {v}% of the page
                  </option>
                ))}
              </Select>
            </label>
            <p>Inserts a resized copy without location data. The picture is visible to anyone with this document.</p>
          </>
        )}
        {kind === "file" && links && (
          <>
            {links.map(({ item, pin }) => (
              <div key={item.id}>
                {item.name} · {pin ? "Selected version" : "Latest version"}
              </div>
            ))}
            <p>
              People who can read this document will see the linked filenames. Each link still requires its own permission. Access stays the
              same.
            </p>
            <Button
              disabled={busy}
              onClick={() => {
                show(undefined);
                fail("");
              }}
            >
              Choose again
            </Button>
          </>
        )}
        {error && (
          <p className="files-warning" role="alert">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}
