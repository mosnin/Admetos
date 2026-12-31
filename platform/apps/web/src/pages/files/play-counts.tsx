import { useState } from "react";
import type { PlaySettings } from "@admetos/contracts";
import { useShell } from "../../shell";
import { useClient, useResource } from "../../lib/data";
import { Button, Modal, Select } from "../../components/ui";

type Days = PlaySettings["days"];
const date = (day: number) => new Date(day * 86400000).toISOString().slice(0, 10);
export function PlayCounts({ id, version, played }: { id: string; version: string; played: boolean }) {
  const { viewer } = useShell(),
    client = useClient();
  const info = useResource("files:play-info:" + id + ":" + version, (c) => c.files({ op: "playInfo", id, version }), "fresh");
  const [open, show] = useState(false),
    [busy, wait] = useState(false),
    [error, fail] = useState(""),
    [days, choose] = useState<Days>(0);
  const data = info.data;
  if (!data || !viewer || info.error) return null;
  const actor = { workspace: viewer.workspace.id, person: viewer.person.id };
  const change = async (settings: boolean) => {
    if (busy) return;
    fail("");
    wait(true);
    try {
      const base = { id, version, actor, revision: data.revision };
      const next = settings
        ? await client.files({ op: "playSettings", ...base, days })
        : await client.files({ op: "playConsent", ...base, day: data.day, include: !data.included });
      info.set(next);
      choose(next.days);
    } catch {
      info.reload();
      fail("The version or count settings changed. Check them before trying again.");
    } finally {
      wait(false);
    }
  };
  const active = data.included;
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        onClick={() => {
          show(true);
          choose(data.days);
          fail("");
        }}
      >
        {data.manager ? "Play counts" : active ? "Play counted" : "Count my play?"}
      </Button>
      {open && (
        <Modal
          open
          title="Play counts"
          onClose={() => {
            if (!busy) show(false);
          }}
          footer={
            <Button disabled={busy} onClick={() => show(false)}>
              Done
            </Button>
          }
        >
          <div className="files-form-stack files-plays">
            {!!data.days && (
              <section>
                <h3>Your choice</h3>
                <p>
                  Watching this video is private by default. You can contribute one play for today. You can undo that choice until midnight UTC.
                </p>
                <p>
                  Managers can see counts for days with three or more participants. Names and watch times are hidden. Counts expire after{" "}
                  {data.days} days.
                </p>
                <Button disabled={busy || (!played && !active)} onClick={() => void change(false)}>
                  {active ? "Withdraw today’s play" : "Include my play today"}
                </Button>
                <small role="status">
                  {active
                    ? "Your play is included for " + date(data.day) + "."
                    : played
                      ? "Your play is private."
                      : "Start playback to contribute a play."}
                </small>
              </section>
            )}
            {data.manager && (
              <>
                <section>
                  <h3>Daily plays · UTC</h3>
                  <p>These numbers count voluntary plays of this version. They don’t show how much someone watched.</p>
                  {!!data.days && (
                    <>
                      {data.report?.length ? (
                        <table>
                          <thead>
                            <tr>
                              <th>Date</th>
                              <th>Plays</th>
                            </tr>
                          </thead>
                          <tbody>
                            {data.report.map((d) => (
                              <tr key={d.day}>
                                <td>{date(d.day)}</td>
                                <td>{d.count}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      ) : (
                        <p>No days have reached the three-person minimum.</p>
                      )}
                      <Button size="sm" variant="ghost" onClick={() => info.reload()} disabled={busy}>
                        Refresh counts
                      </Button>
                    </>
                  )}
                </section>
                <section>
                  <h3>Collection and retention</h3>
                  <p>When enabled, signed-in viewers can opt in each day. New versions start with counts off.</p>
                  <label>
                    Keep play counts
                    <Select value={days} disabled={busy} onValueChange={(nextValue) => choose(Number(nextValue) as Days)}>
                      <option value={0}>Off</option>
                      <option value={7}>7 days</option>
                      <option value={30}>30 days</option>
                    </Select>
                  </label>
                  {days !== data.days && (
                    <>
                      {!!data.days && <p role="alert">Changing this setting permanently removes previous counts.</p>}
                      <Button variant="primary" disabled={busy} onClick={() => void change(true)}>
                        {data.days ? (days ? "Clear and change retention" : "Turn off and clear") : "Enable optional counts"}
                      </Button>
                    </>
                  )}
                  {!data.days && days === data.days && <p role="status">Off for this version.</p>}
                </section>
              </>
            )}
            {error && <p role="alert">{error}</p>}
          </div>
        </Modal>
      )}
    </>
  );
}
