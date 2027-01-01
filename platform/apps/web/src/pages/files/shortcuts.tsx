import { Pencil as JigPencil, WorkspaceArrowTurnForward as JigWorkspaceArrowTurnForward, X as JigX } from "@orbit/core/icons";
import { RowAction, IconAction } from "../../components/actions";
import { useEffect, useState } from "react";
import type { FileShortcut } from "@admetos/contracts";
import type { DriveItem } from "../../client/types";
import { Button, Input, Modal } from "../../components/ui";
import { useClient, useResource } from "../../lib/data";
import { useOrganizer } from "./organizer";

type Change = { row: FileShortcut; change: "remove" | "rename" };

export function Shortcuts({
  location,
  open,
  picker = false,
}: {
  location: string;
  open: (d: DriveItem, all: DriveItem[]) => void;
  picker?: boolean;
}) {
  const { commands, tick, visit } = useOrganizer();
  const client = useClient();
  const resource = useResource("files:shortcuts:" + location, (c) => c.files({ op: "shortcuts", location }), "fresh");
  const [edit, choose] = useState<Change>();
  const [name, set] = useState("");
  const [busy, work] = useState(false);
  const [error, fail] = useState("");
  useEffect(() => {
    if (tick) resource.reload();
  }, [tick]);
  useEffect(() => {
    const reload = () => resource.reload();
    window.addEventListener("focus", reload);
    return () => window.removeEventListener("focus", reload);
  }, [resource.reload]);
  const change = async ({ row, change }: Change) => {
    work(true);
    fail("");
    const ok = await commands.act("Changing shortcut", () =>
      client.files({
        op: "changeShortcut",
        location,
        id: row.id,
        change,
        revision: row.revision ?? 0,
        label: change === "remove" ? null : name.trim() || null,
      }),
    );
    if (ok) {
      choose(undefined);
      commands.setStatus({ text: change === "remove" ? "Shortcut removed. The original is unchanged." : "Shortcut name updated." });
    } else fail("Check your access and reopen the shortcut.");
    work(false);
    resource.reload();
  };
  const start = (row: FileShortcut, action: Change["change"]) => {
    fail("");
    if (!row.shared && action === "remove") {
      void change({ row, change: action });
      return;
    }
    set(row.label ?? "");
    choose({ row, change: action });
  };
  const follow = async (row: FileShortcut) => {
    if (!row.target) return;
    try {
      const target = await client.files({ op: "openShortcut", location, id: row.id });
      if (target.folder) {
        void client.drivePreference(target.id, "open").catch(() => {});
        visit({ folder: target.id });
      } else {
        const file = await client.driveFile(target.id);
        open(file.item, [file.item]);
      }
    } catch {
      resource.reload();
      commands.setError("This shortcut is no longer available. Check access to the original and its location.");
    }
  };
  const section = (shared: boolean, title: string) => {
    const rows = resource.data?.filter((row) => !!row.shared === shared && (!picker || row.target));
    if (!rows?.length) return null;
    return (
      <section className="files-shortcuts" aria-label={title}>
        <h3>{title}</h3>
        <div>
          {rows.map((row) => {
            const original = row.target?.name;
            const label = row.label ?? original;
            return (
              <div key={row.id}>
                <RowAction
                  type="button"
                  disabled={!row.target}
                  title={row.label ? label + " · " + original : label}
                  onClick={() => void follow(row)}
                >
                  <JigWorkspaceArrowTurnForward aria-hidden size={15} />
                  <span dir="auto">
                    {label ?? "Original unavailable"}
                    {row.label && <small dir="auto">{original}</small>}
                  </span>
                </RowAction>
                {!picker && (!shared || row.manage) && (
                  <>
                    {row.target && (
                      <IconAction
                        className="files-glyph"
                        type="button"
                        aria-label={"Rename shortcut " + label}
                        title="Rename shortcut"
                        disabled={busy}
                        onClick={() => start(row, "rename")}
                      >
                        <JigPencil aria-hidden size={14} />
                      </IconAction>
                    )}
                    <IconAction
                      className="files-glyph"
                      type="button"
                      aria-label={"Remove shortcut " + (label ?? "to unavailable item")}
                      title="Remove shortcut"
                      disabled={busy}
                      onClick={() => start(row, "remove")}
                    >
                      <JigX aria-hidden size={14} />
                    </IconAction>
                  </>
                )}
              </div>
            );
          })}
        </div>
      </section>
    );
  };
  const remove = edit?.change === "remove";
  return (
    <>
      {section(false, "My shortcuts")}
      {section(true, "Folder shortcuts")}
      {edit && (
        <Modal open title={remove ? "Remove folder shortcut?" : "Rename shortcut"} onClose={() => !busy && choose(undefined)}>
          <form
            className="files-form-stack"
            onSubmit={(e) => {
              e.preventDefault();
              if (!busy) void change(edit);
            }}
          >
            {remove ? (
              <p>
                This removes <strong dir="auto">{edit.row.label ?? edit.row.target?.name ?? "this shortcut"}</strong> for everyone in this
                location. The original and its access settings stay the same.
              </p>
            ) : (
              <>
                <label>
                  Shortcut name
                  <Input
                    autoFocus
                    aria-label="Shortcut name"
                    maxLength={80}
                    value={name}
                    placeholder={edit.row.target?.name}
                    dir="auto"
                    onChange={(e) => set(e.target.value)}
                  />
                </label>
                <p>
                  {edit.row.shared
                    ? "People who can open both the location and the original will see this name."
                    : "Only you will see this name."}{" "}
                  Leave it blank to follow the original name, <bdi>{edit.row.target?.name}</bdi>.
                </p>
              </>
            )}
            {error && <p role="alert">{error}</p>}
            <div className="files-form-footer">
              <Button type="button" disabled={busy} onClick={() => choose(undefined)}>
                Cancel
              </Button>
              <Button type="submit" loading={busy} variant="primary">
                {remove ? "Remove shortcut" : "Save name"}
              </Button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
