import { X as JigX } from "@orbit/core/icons";
import { RowAction } from "../../components/actions";
import { useEffect, useRef, useState } from "react";
import { useClient, useResource } from "../../lib/data";
import { useShell } from "../../shell";
import type { SpeechLanguage, CaptionTrack } from "@admetos/contracts";
import { Button, CheckField, Input, Select, TextControl } from "../../components/ui";
import { ClientError } from "../../client/port";
import { duration } from "./comment-position";
import { importLimit, parseVtt, writeVtt, vttLanguage } from "./captions";
import { ExportPreview } from "./export-preview";

export type Publish = (
  language: string,
  revision: number,
  track: Pick<CaptionTrack, "label" | "cues"> | null,
  stamp?: string,
) => Promise<void>;
function TrackEdit({
  current,
  draft,
  all,
  onClose,
  publish,
}: {
  draft?: CaptionTrack;
  current?: CaptionTrack;
  all: CaptionTrack[];
  onClose: () => void;
  publish: Publish;
}) {
  const seed = current ?? draft;
  const [language, code] = useState(seed?.language ?? "");
  const [title, label] = useState(seed?.label ?? "");
  const [content, write] = useState(seed ? writeVtt(seed.cues) : "");
  const [error, fail] = useState("");
  const [saving, busy] = useState(false);
  const read = async (file: File) => {
    fail("");
    if (file.size > importLimit) return fail("Choose a .vtt file smaller than 512 KiB.");
    try {
      const value = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
      const cues = parseVtt(value);
      write(writeVtt(cues));
    } catch (e) {
      fail(e instanceof Error ? e.message : "Choose a UTF-8 WebVTT file.");
    }
  };
  async function save() {
    fail("");
    const lang = language.trim().toLowerCase();
    if (!vttLanguage.test(lang)) return fail("Enter a language code such as en, en-US or es.");
    if (!current && all.some((t) => t.language === lang)) return fail("This language already exists. Select it and use Edit captions.");
    if (!title.trim()) return fail("Enter a track name.");
    busy(true);
    try {
      const cues = parseVtt(content);
      await publish(lang, current?.revision ?? 0, { label: title.trim(), cues }, current?.stamp);
      onClose();
    } catch (e) {
      fail(
        e instanceof ClientError
          ? e.code === "conflict"
            ? "The file or track changed. Copy your text and reopen the file."
            : "Unable to update this track. Check access and try again."
          : e instanceof Error
            ? e.message
            : "Could not save captions.",
      );
    } finally {
      busy(false);
    }
  }
  return (
    <form
      className="files-track-edit"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <h3>{current ? "Edit captions" : draft ? "Review generated captions" : "Add captions"}</h3>
      {draft && (
        <p role="status">
          Check the words and timing before sharing. Automatic captions can miss or invent speech. Cancel discards this draft.
        </p>
      )}
      <p>
        Import WebVTT or paste timed captions below. Only words and timing are kept. Anyone with workspace access to this version can read
        them.
      </p>
      <label>
        Language code
        <Input
          autoFocus
          required
          maxLength={21}
          disabled={!!current || saving}
          placeholder="en"
          value={language}
          onChange={(e) => code(e.target.value)}
        />
      </label>
      <label>
        Track name
        <Input required maxLength={60} placeholder="English" disabled={saving} value={title} onChange={(e) => label(e.target.value)} />
      </label>
      <label>
        Import WebVTT
        <input
          type="file"
          disabled={saving}
          accept="text/vtt,.vtt"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void read(file);
            e.target.value = "";
          }}
        />
      </label>
      <label>
        WebVTT text
        <TextControl
          aria-label="WebVTT text"
          rows={8}
          maxLength={importLimit}
          placeholder={"WEBVTT\n\n00:00.000 --> 00:03.000\nWelcome"}
          required
          value={content}
          onChange={(e) => write(e.target.value)}
          disabled={saving}
        />
      </label>
      {error && <p role="alert">{error}</p>}
      <div className="files-player-actions">
        <Button size="sm" type="button" disabled={saving} onClick={onClose}>
          Cancel
        </Button>
        <Button size="sm" variant="primary" type="submit" disabled={saving}>
          {saving ? "Saving…" : "Save captions"}
        </Button>
      </div>
    </form>
  );
}

function download(track: CaptionTrack) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([writeVtt(track.cues)], { type: "text/vtt;charset=utf-8" }));
  a.download = "Captions." + track.language + ".vtt";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
type Recording = { id: string; version: string };
const languageName = (value: string) => new Intl.DisplayNames(["en"], { type: "language" }).of(value) ?? value;
function Speech({
  recording,
  languages,
  tracks,
  cancel,
  ready,
}: {
  recording: Recording;
  languages: SpeechLanguage[];
  tracks: CaptionTrack[];
  cancel: () => void;
  ready: (track: CaptionTrack) => void;
}) {
  const { viewer } = useShell(),
    client = useClient();
  const [language, pick] = useState<SpeechLanguage>(languages.find((l) => !tracks.some((t) => t.language === l)) ?? "en");
  const [consent, accept] = useState(false),
    [busy, wait] = useState(false),
    [error, fail] = useState("");
  const pending = useRef(true);
  useEffect(() => {
    pending.current = true;
    return () => {
      pending.current = false;
    };
  }, []);
  const exists = tracks.some((t) => t.language === language);
  const run = async () => {
    if (!consent || busy || !viewer || exists) return;
    wait(true);
    fail("");
    try {
      const cues = await client.files({
        op: "transcribe",
        ...recording,
        actor: { person: viewer.person.id, workspace: viewer.workspace.id },
        language,
        consent: true,
      });
      if (!pending.current) return;
      ready({ label: languageName(language), language, cues, revision: 0 });
    } catch (e) {
      fail(
        e instanceof ClientError && e.status === 429
          ? "Too many requests. Try later."
          : "No captions were saved. Check permissions, recording length and speech quality, or import a WebVTT file.",
      );
      wait(false);
    }
  };
  return (
    <div className="files-track-edit">
      <h3>Generate captions</h3>
      <p>
        Files sends this version to a private speech processor. It runs without internet access and deletes its working copy after
        processing. Up to 4 minutes and 128 MiB.
      </p>
      <p>You’ll review an unsaved draft. Saved captions are searchable and visible to people who can open this version.</p>
      <label>
        Spoken language
        <Select value={language} disabled={busy} onValueChange={(nextValue) => pick(nextValue as SpeechLanguage)}>
          {languages.map((l) => (
            <option key={l} value={l}>
              {languageName(l)}
            </option>
          ))}
        </Select>
      </label>
      {exists && <p>There’s already a track in this language. Choose another or edit the existing captions.</p>}
      <CheckField className="files-speech-consent" checked={consent} disabled={busy} onChange={(e) => accept(e.target.checked)} label={<>I have permission to
        transcribe this recording.</>} />
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">Listening for speech… You can discard the result while processing finishes.</p>}
      <div className="files-player-actions">
        <Button size="sm" onClick={cancel}>
          {busy ? "Discard" : "Cancel"}
        </Button>
        <Button size="sm" variant="primary" disabled={!consent || exists || busy} onClick={() => void run()}>
          Generate draft
        </Button>
      </div>
    </div>
  );
}
interface TranscriptProps {
  exportSource?: Recording;
  recording?: Recording;
  tracks: CaptionTrack[];
  choice?: CaptionTrack;
  select: (lang: string) => void;
  publish?: Publish;
  ms: number;
  seek: (ms: number) => void;
  close: () => void;
}
export function Transcript({ tracks, choice, select, ms, seek, close, publish, recording, exportSource }: TranscriptProps) {
  const [draft, setDraft] = useState<CaptionTrack>();
  const speech = useResource(
    "files:speech:" + JSON.stringify(recording),
    (c) => (recording ? c.files({ op: "speechInfo", ...recording }) : Promise.resolve({ languages: [] })),
    "fresh",
  );
  const languages = speech.data?.languages ?? [];
  const [mode, show] = useState<"view" | "edit" | "add" | "generate" | "delete">("view");
  const [error, fail] = useState("");
  const [saving, busy] = useState(false);
  const [search, filter] = useState("");
  const [follow, keep] = useState(true);
  const selected = choice ?? tracks[0];
  const list = useRef<HTMLDivElement>(null);
  const term = search.toLocaleLowerCase().trim();
  const matches = selected?.cues.flatMap((c, index) => (!term || c.text.toLocaleLowerCase().includes(term) ? [{ c, index }] : [])) ?? [];
  const active = matches.find(({ c }) => ms >= c.start && ms < c.end)?.index;
  const [limit, more] = useState(100);
  const upto = follow && !term && active !== undefined ? Math.max(limit, active + 15) : limit;
  useEffect(() => {
    if (follow && active !== undefined && !term) list.current?.querySelector("[aria-current=true]")?.scrollIntoView({ block: "nearest" });
  }, [active, follow, term, mode, selected]);
  const remove = async () => {
    if (!selected || !publish) return;
    fail("");
    busy(true);
    try {
      await publish(selected.language, selected.revision, null, selected.stamp);
      show("view");
    } catch {
      fail("Could not delete this track. Check access and reopen the file.");
    } finally {
      busy(false);
    }
  };
  return (
    <aside className="files-transcript" aria-label="Transcript">
      {mode !== "edit" && mode !== "add" && (
        <header>
          <h3>Transcript</h3>
          <RowAction aria-label="Close transcript" onClick={close}>
            <JigX aria-hidden />
          </RowAction>
        </header>
      )}
      {publish && recording && mode === "generate" ? (
        <Speech
          recording={recording}
          tracks={tracks}
          languages={languages}
          cancel={() => show("view")}
          ready={(t) => {
            setDraft(t);
            show("add");
          }}
        />
      ) : publish && (mode === "edit" || mode === "add") ? (
        <TrackEdit
          draft={draft}
          all={tracks}
          current={mode === "edit" ? selected : undefined}
          publish={publish}
          onClose={() => {
            setDraft(undefined);
            show("view");
          }}
        />
      ) : mode === "delete" && selected ? (
        <div className="files-track-edit">
          <p>Remove the {selected.label} captions and transcript from this version for everyone?</p>
          {error && <p role="alert">{error}</p>}
          <div className="files-player-actions">
            <Button size="sm" onClick={() => show("view")} disabled={saving}>
              Cancel
            </Button>
            <Button size="sm" onClick={() => void remove()} disabled={saving}>
              Remove track
            </Button>
          </div>
        </div>
      ) : (
        <>
          {selected ? (
            <div className="files-transcript-head">
              {tracks.length > 1 ? (
                <Select aria-label="Transcript language" value={selected.language} onValueChange={(nextValue) => select(nextValue)}>
                  {tracks.map((t) => (
                    <option key={t.language} value={t.language}>
                      {t.label} · {t.language}
                    </option>
                  ))}
                </Select>
              ) : (
                <b>
                  {selected.label} · {selected.language}
                </b>
              )}
              <Input
                type="search"
                aria-label="Find in transcript"
                value={search}
                maxLength={100}
                placeholder="Find in transcript"
                onChange={(e) => {
                  filter(e.target.value);
                  more(100);
                }}
              />
              <div className="files-player-actions">
                {term ? (
                  <span role="status">{matches.length} matching lines</span>
                ) : (
                  <CheckField checked={follow} onChange={(e) => keep(e.target.checked)} label="Follow playback" />
                )}
                {exportSource && selected.stamp && (
                  <ExportPreview
                    key={selected.language + ":" + selected.stamp}
                    request={{
                      op: "exportPreview",
                      ...exportSource,
                      target: { kind: "captions", language: selected.language, revision: selected.revision, stamp: selected.stamp },
                    }}
                    save={() => download(selected)}
                  />
                )}
              </div>
            </div>
          ) : (
            <p className="files-no-track">There are no captions for this version.</p>
          )}
          <div className="files-transcript-list" ref={list} onWheel={() => keep(false)} onTouchMove={() => keep(false)}>
            {matches.slice(0, upto).map(({ c, index }) => (
              <RowAction key={index} type="button" aria-current={index === active ? "true" : undefined} onClick={() => seek(c.start)}>
                <time>{duration(c.start / 1000)}</time>
                <span dir="auto">{c.text}</span>
              </RowAction>
            ))}
            {matches.length > upto && (
              <Button size="sm" onClick={() => more(upto + 100)}>
                Show more lines
              </Button>
            )}
          </div>
          {publish && (
            <footer className="files-player-actions">
              {tracks.length < 6 && languages.length > 0 && (
                <Button size="sm" onClick={() => show("generate")}>
                  Generate captions
                </Button>
              )}
              {tracks.length < 6 && (
                <Button size="sm" onClick={() => show("add")}>
                  Add captions
                </Button>
              )}
              {selected && (
                <>
                  <Button size="sm" onClick={() => show("edit")}>
                    Edit captions
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => show("delete")}>
                    Delete track
                  </Button>
                </>
              )}
            </footer>
          )}
        </>
      )}
    </aside>
  );
}
