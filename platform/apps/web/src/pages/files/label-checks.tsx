import { FileText as JigFileText } from "@orbit/core/icons";
import { RowAction, InlineAction } from "../../components/actions";
import { useEffect, useState, useEffectEvent } from "react";
import type { AssistReplies } from "@admetos/contracts";
import { Button, Modal, Select } from "../../components/ui";
import { useClient, useOnline } from "../../lib/data";
import { ClientError } from "../../client/port";
import { useOrganizer } from "./organizer";
import { failed } from "./actions/feedback";
import "./label-checks.css";

type Report = AssistReplies["checkLabels"];
type Item = Report["items"][number];
type Undo = { id: string; version: string; at: number; value: string; label: string };
export function LabelChecks({ openFile, notice }: { openFile: (id: string) => void; notice: boolean }) {
  const client = useClient(),
    online = useOnline(),
    org = useOrganizer();
  const { labels } = org.profile;
  // Stop polling immediately, including while the profile is refreshing.
  const [retired, retire] = useState(false);
  const watch = retired ? undefined : org.profile.labelWatch;
  const open = org.panel === "labelWatch";
  const [label, select] = useState(labels[0]?.id ?? ""),
    [value, choose] = useState("");
  const [busy, lock] = useState(false),
    [off, confirm] = useState(false);
  const [report, set] = useState<Report>(),
    [waiting, notify] = useState(false);
  const [error, fail] = useState(""),
    [message, say] = useState("");
  const [retry, reload] = useState(0),
    [undo, offer] = useState<Undo>();
  const [choices, pick] = useState<Record<string, string>>({});
  const definition = labels.find((l) => l.id === (watch?.label ?? label));
  const close = () => {
    if (busy) return;
    confirm(false);
    org.show(undefined);
  };
  const refresh = () => {
    fail("");
    reload((t) => t + 1);
  };
  if (!watch && labels.length && !labels.some((l) => l.id === label)) {
    select(labels[0]!.id);
    choose("");
  }
  const watchId = watch?.id;
  const reloadProfile = useEffectEvent(() => org.reload());
  useEffect(() => {
    if (!watchId) return;
    const resume = () => {
      if (document.visibilityState === "visible") refresh();
    };
    document.addEventListener("visibilitychange", resume);
    return () => document.removeEventListener("visibilitychange", resume);
  }, [watchId]);
  useEffect(() => {
    if (!watchId || !online || busy || off) return;
    let live = true,
      timer: ReturnType<typeof setTimeout> | undefined;
    const abort = new AbortController();
    const scan = async (remaining: number) => {
      try {
        const result = await client.files({ op: "checkLabels", watch: watchId, process: true, quiet: !open }, abort.signal);
        if (!live) return;
        notify(!!result.items.length || result.more);
        if (open) set(result);
        // A very large upload must not occupy the connection indefinitely.
        // Continue in bounded groups on refresh, next visit or explicit action.
        if (result.pending && remaining > 1) timer = setTimeout(() => void scan(remaining - 1), 1000);
      } catch (e) {
        if (!live) return;
        notify(false);
        if (e instanceof ClientError && e.code === "conflict") reloadProfile();
        fail(failed(e, "Checking recent uploads"));
      }
    };
    timer = setTimeout(() => { set(undefined); void scan(4); }, open ? 0 : 650);
    return () => {
      live = false;
      clearTimeout(timer);
      abort.abort();
    };
  }, [watchId, org.tick, online, open, client, busy, retry, off]);
  const run = async (work: () => Promise<void>) => {
    if (busy || !online) return;
    lock(true);
    fail("");
    say("");
    offer(undefined);
    try {
      await work();
    } catch (e) {
      if (e instanceof ClientError && e.code === "conflict") org.reload();
      fail(failed(e, "Updating label suggestions"));
    } finally {
      lock(false);
    }
  };
  const change = () =>
    run(async () => {
      if (watch) {
        await client.files({ op: "stopLabelChecks", watch: watch.id });
        retire(true);
        notify(false);
        set(undefined);
        choose("");
      } else await client.files({ op: "startLabelChecks", label, value });
      org.reload();
      confirm(false);
    });
  const decide = (item: Item, action: "apply" | "incorrect" | "dismiss" | "appeal") =>
    run(async () => {
      if (!watch) return;
      const selected = choices[item.version] ?? watch.value;
      const base = { id: item.id, version: item.version, label: watch.label };
      const response = await client.files({
        op: "reviewLabel",
        ...base,
        previous: null,
        check: {
          watch: watch.id,
          feedback: action === "incorrect" ? "incorrect" : action === "apply" && selected === watch.value ? "correct" : "unsure",
        },
        choice: action === "apply" ? { kind: "apply", value: selected } : action === "appeal" ? { kind: "appeal" } : { kind: "dismiss" },
      });
      if (action === "apply") {
        offer({ ...base, value: selected, at: response.at });
        org.commands.refresh();
        say("Applied “" + selected + "”.");
      } else
        say(
          action === "incorrect"
            ? "Marked as a false positive."
            : action === "appeal"
              ? "Sent for manager review."
              : "Suggestion dismissed.",
        );
    });
  const revert = (action: Undo) =>
    run(async () => {
      const { value: previous, at, ...base } = action;
      await client.files({ op: "reviewLabel", ...base, previous, choice: { kind: "undo", value: null, at } });
      org.commands.refresh();
      say("Label removed.");
    });
  const total = (report?.correct ?? 0) + (report?.incorrect ?? 0);
  return (
    <>
      {notice && waiting && online && !open && (
        <div className="files-working">
          <JigFileText aria-hidden size={17} />
          <RowAction type="button" onClick={() => org.show("labelWatch")}>
            Review suggested labels
          </RowAction>
          <span>Only you can see suggestions for your uploads.</span>
        </div>
      )}
      <Modal
        open={open}
        title="Label suggestions"
        onClose={close}
        footer={
          <>
            {off ? (
              <>
                <Button disabled={busy} onClick={() => confirm(false)}>
                  Cancel
                </Button>
                <Button variant="danger" loading={busy} disabled={!online} onClick={change}>
                  Turn off and clear
                </Button>
              </>
            ) : (
              <>
                <Button disabled={busy} onClick={close}>
                  Done
                </Button>
                {!watch ? (
                  <Button
                    variant="primary"
                    loading={busy}
                    disabled={!online || !definition || !definition.choices.includes(value)}
                    onClick={change}
                  >
                    Turn on checks
                  </Button>
                ) : (
                  <Button disabled={busy || !online} onClick={refresh}>
                    Refresh
                  </Button>
                )}
              </>
            )}
          </>
        }
      >
        <div className="files-label-checks">
          {off ? (
            <p>
              Stop checking uploads and remove your queued suggestions and feedback totals. Applied labels and existing review requests will
              stay in place.
            </p>
          ) : !watch ? (
            <>
              <p>
                Check new uploads for likely sensitive information while you use Files. Only you see these suggestions. Nothing is labeled
                until you decide.
              </p>
              <p>
                Files checks names and up to 128 KiB of available text for English indicators, such as a confidentiality notice or a labeled
                account number. No external AI service is used. Some files have no readable text.
              </p>
              {labels.length ? (
                <>
                  <label>
                    Workspace label
                    <Select
                      value={label}
                      onValueChange={(nextValue) => {
                        select(nextValue);
                        choose("");
                      }}
                    >
                      {labels.map((l) => (
                        <option key={l.id} value={l.id}>
                          {l.name}
                        </option>
                      ))}
                    </Select>
                  </label>
                  <label>
                    Suggested value
                    <Select value={value} onValueChange={(nextValue) => choose(nextValue)}>
                      <option value="">Choose a value</option>
                      {definition?.choices.map((v) => (
                        <option key={v} value={v}>
                          {v}
                        </option>
                      ))}
                    </Select>
                  </label>
                </>
              ) : (
                <p>
                  {org.manager ? (
                    <InlineAction className="files-link" onClick={() => org.show("manageLabels")}>
                      Create a workspace label first
                    </InlineAction>
                  ) : (
                    "Ask a manager to create a workspace label first."
                  )}
                </p>
              )}
              <small>
                Checks wait up to 30 days. Files stores references to pending revisions and your feedback totals. Turning checks off clears
                both.
              </small>
            </>
          ) : (
            <>
              <header>
                <div>
                  <strong>
                    {definition?.name} · {watch.value}
                  </strong>
                  <small>Checking your new uploads in this workspace</small>
                </div>
                <InlineAction type="button" className="files-link" onClick={() => confirm(true)} disabled={busy}>
                  Turn off
                </InlineAction>
              </header>
              <p>
                Review each file before deciding. Label values can affect workspace rules for sharing and downloads. Sensitive text can be
                missed or identified incorrectly.
              </p>
              {message && (
                <div role="status">
                  {message}{" "}
                  {undo && (
                    <InlineAction type="button" className="files-link" disabled={busy || !online} onClick={() => revert(undo)}>
                      Undo
                    </InlineAction>
                  )}
                </div>
              )}
              {online && report ? (
                <>
                  {report.items.map((row) => (
                    <section key={row.version}>
                      <InlineAction
                        type="button"
                        className="files-link"
                        dir="auto"
                        disabled={busy}
                        onClick={() => {
                          close();
                          openFile(row.id);
                        }}
                      >
                        {row.name}
                      </InlineAction>
                      <small>
                        {row.reason} · {row.confidence === "high" ? "High" : "Medium"} confidence{row.partial ? " · Partial sample" : ""}
                      </small>
                      <div>
                        {row.protected ? (
                          <Button size="sm" disabled={busy} onClick={() => decide(row, "appeal")}>
                            Request manager review
                          </Button>
                        ) : (
                          <>
                            <Select
                              aria-label={"Label for " + row.name}
                              value={choices[row.version] ?? watch.value}
                              onValueChange={(nextValue) => pick({ ...choices, [row.version]: nextValue })}
                            >
                              {definition?.choices.map((v) => (
                                <option key={v} value={v}>
                                  {v}
                                </option>
                              ))}
                            </Select>
                            <Button size="sm" disabled={busy || !definition} onClick={() => decide(row, "apply")}>
                              Apply label
                            </Button>
                          </>
                        )}
                        <Button size="sm" variant="ghost" disabled={busy} onClick={() => decide(row, "incorrect")}>
                          False positive
                        </Button>
                        <Button size="sm" variant="ghost" disabled={busy} onClick={() => decide(row, "dismiss")}>
                          Dismiss
                        </Button>
                      </div>
                    </section>
                  ))}
                  {!report.items.length && !report.pending && !report.more && <p>No suggestions waiting for review.</p>}
                  {(report.pending || report.more) && (
                    <p>
                      {report.pending ? "More uploads are waiting." : "More suggestions are available after this group."}{" "}
                      {report.pending && (
                        <InlineAction type="button" className="files-link" onClick={refresh}>
                          Check more
                        </InlineAction>
                      )}
                    </p>
                  )}
                  <small>
                    {total
                      ? report.incorrect +
                        " marked incorrect out of " +
                        total +
                        " rated suggestions · " +
                        Math.round((100 * report.incorrect) / total) +
                        "%"
                      : "No rated suggestions yet."}{" "}
                    Only accepted suggestions and explicit false positives count. Your past ratings include later reversals.
                  </small>
                </>
              ) : online && !error ? (
                <p role="status">Checking uploads…</p>
              ) : null}
            </>
          )}
          {!online && <p role="status">Reconnect to check uploads or change these settings.</p>}
          {error && <p role="alert">{error}</p>}
        </div>
      </Modal>
    </>
  );
}
