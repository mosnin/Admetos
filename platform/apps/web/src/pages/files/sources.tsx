import { useCallback, useEffect, useRef, useState } from "react";
import { CompareSources } from "./compare-sources";
import { CompareVisit } from "./compare-visit";
import { useNavigate } from "react-router";
import type { FilesReplies, CitedFile } from "@admetos/contracts";
import { Button, Input, Modal } from "../../components/ui";
import { useClient } from "../../lib/data";
import { ClientError } from "../../client/port";
import type { DriveItem } from "../../client/types";
import { useShell } from "../../shell";
import { locationLabel as position } from "./citation";
import { displayBytes } from "./formats";
import { linkPath } from "./attachments";
import { ChooseFromFiles, SaveToFiles } from "./embedded";
import { citation, citationRefs, excerptNote } from "./excerpts";
import { SymbolIcon } from "./symbol";
import "./sources.css";

type Answer = FilesReplies["evidence"] & { changed?: true };
type Request = { topic?: string; items: DriveItem[]; question: string; highlights: boolean; visual?: DriveItem; objects?: true };
export type InquiryInput = { topic?: string; items: DriveItem[]; question?: string; highlights?: boolean; group?: boolean };

function useIdentity() {
  const { viewer } = useShell();
  return {
    person: viewer?.person.id ?? "",
    workspace: viewer?.workspace.id ?? "",
    actor: [viewer?.person.id, viewer?.workspace.id].join("/"),
  };
}
function useEvidence() {
  const client = useClient(),
    { actor, person, workspace } = useIdentity();
  const [reading, wait] = useState(false),
    [error, fail] = useState("");
  const [answer, set] = useState<Answer>();
  const seq = useRef(0);
  const reset = useCallback(() => {
    seq.current++;
    wait(false);
    fail("");
    set(undefined);
  }, []);
  useEffect(() => {
    reset();
    // A background tab must never reveal a previously authorized answer on return.
    const hide = () => {
      if (document.hidden) reset();
    };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", reset);
    window.addEventListener("offline", reset);
    return () => {
      seq.current++;
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", reset);
      window.removeEventListener("offline", reset);
    };
  }, [actor, reset]);
  // A check on focus, before comparison and periodically while visible
  // reads only revision permissions. Never replay a consented media scan.
  const validate = useCallback(async () => {
    if (!answer?.sources.length || document.hidden) return false;
    const request = seq.current;
    try {
      const { allowed } = await client.files({
        op: "sourceAccess",
        actor: { person, workspace },
        files: citationRefs(answer.sources),
      });
      if (seq.current !== request || document.hidden) return false;
      if (answer.sources.every((s) => allowed.includes(s.id))) return true;
      seq.current++;
      const sources = answer.sources.filter((s) => allowed.includes(s.id));
      set({ sources, characters: 0, changed: true, excluded: answer.excluded + answer.sources.length - sources.length });
    } catch {
      if (seq.current === request) {
        reset();
        fail("Couldn’t confirm access. Check your connection and ask again.");
      }
    }
    return false;
  }, [answer, client, person, workspace, reset]);
  useEffect(() => {
    if (!answer?.sources.length) return;
    const check = () => {
      if (!document.hidden) void validate();
    };
    const timer = window.setInterval(check, 60000);
    window.addEventListener("focus", check);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", check);
    };
  }, [validate, answer]);
  async function run({ items, question, highlights, visual, objects, topic }: Request) {
    const current = ++seq.current;
    wait(true);
    fail("");
    set(undefined);
    try {
      const viewer = await client.viewer();
      if ([viewer.person.id, viewer.workspace.id].join("/") !== actor) throw new Error();
      if (seq.current !== current || document.hidden) return;
      const result = await client.files({
        op: "evidence",
        actor: { person, workspace },
        ...(topic ? { topic } : {}),
        files: items.map((item) => ({ id: item.id, version: item.versionId! })),
        ...(visual?.versionId
          ? {
              visual: {
                id: visual.id,
                version: visual.versionId,
                person: viewer.person.id,
                workspace: viewer.workspace.id,
                consent: true,
                ...(objects ? { objects: true as const } : {}),
              },
            }
          : {}),
        mode: highlights ? "highlights" : "question",
        question,
      });
      if (current === seq.current && !document.hidden) {
        set(result);
        return result;
      }
    } catch (error) {
      if (current === seq.current)
        fail(
          error instanceof ClientError && error.status === 429
            ? visual
              ? "Media checks are busy or at the hourly limit. You can still ask about existing text and captions."
              : "Too many requests. Try again in a few minutes."
            : "Couldn’t read these sources. Check your workspace and try again.",
        );
    } finally {
      if (current === seq.current) wait(false);
    }
  }
  return { run, reading, error, answer, reset, validate };
}

function ReadAloud({ answer }: { answer: Answer }) {
  const [voice, choose] = useState<SpeechSynthesisVoice>();
  const [speaking, speak] = useState(false);
  const active = useRef<SpeechSynthesisUtterance | null>(null);
  useEffect(() => {
    if (!("speechSynthesis" in window)) return;
    const local = () => {
      const voices = speechSynthesis.getVoices().filter((v) => v.localService);
      choose(voices.find((v) => v.lang === navigator.language) ?? voices.find((v) => v.default) ?? voices[0]);
    };
    local();
    speechSynthesis.addEventListener("voiceschanged", local);
    return () => {
      speechSynthesis.removeEventListener("voiceschanged", local);
      if (active.current) {
        active.current = null;
        speechSynthesis.cancel();
      }
    };
  }, []);
  function read() {
    if (!voice) return;
    if (active.current) {
      active.current = null;
      speechSynthesis.cancel();
      speak(false);
      return;
    }
    const queue = answer.sources.flatMap((s) => s.passages.map((p) => s.name + ". Version " + s.number + ". " + p.quote));
    function next() {
      const text = queue.shift();
      if (!text || !voice) {
        active.current = null;
        speak(false);
        return;
      }
      const utter = new SpeechSynthesisUtterance(text);
      utter.voice = voice;
      utter.lang = voice.lang;
      utter.onend = () => {
        if (active.current === utter) next();
      };
      utter.onerror = () => {
        if (active.current === utter) {
          active.current = null;
          speak(false);
        }
      };
      active.current = utter;
      speak(true);
      speechSynthesis.speak(utter);
    }
    next();
  }
  return voice ? (
    <Button size="sm" title={"On this device · " + voice.name} onClick={read}>
      {speaking ? "Stop reading" : "Read aloud on device"}
    </Button>
  ) : null;
}
function coverage(source: CitedFile) {
  const a = source.coverage;
  if (!a) return "";
  return " · " + displayBytes(a.read) + " read" + (a.total > a.read ? " · " + displayBytes(a.total - a.read) + " remaining" : "");
}
function Evidence({
  answer,
  highlights,
  validate,
  follow,
}: {
  answer: Answer;
  highlights: boolean;
  validate: () => Promise<boolean>;
  follow?: (id?: string) => void;
}) {
  const [compare, compareWith] = useState(false),
    [checking, wait] = useState(false);
  const [saving, save] = useState<{ answer: Answer; input: NonNullable<ReturnType<typeof excerptNote>> }>();
  useEffect(() => {
    save(undefined);
  }, [answer]);
  const [preparing, prepare] = useState(false);
  const startNote = async () => {
    prepare(true);
    try {
      if (!(await validate())) return;
      const input = excerptNote(answer.sources, workspace, window.location.origin, new Date());
      if (input) save({ answer, input });
    } finally {
      prepare(false);
    }
  };
  const toggle = async () => {
    if (compare) {
      compareWith(false);
      return;
    }
    wait(true);
    try {
      if (await validate()) compareWith(true);
    } finally {
      wait(false);
    }
  };
  const { workspace } = useIdentity();
  const result = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = result.current;
    if (!node?.closest("dialog[open]")) return;
    const inquiry = node.closest(".files-inquiry");
    const view = inquiry && getComputedStyle(inquiry).overflowY === "auto" ? inquiry : node.closest("dialog")!;
    const dialog = view.getBoundingClientRect();
    const quote = node.querySelector("blockquote, .files-source-row:not(.headings)") ?? node;
    if (compare || quote.getBoundingClientRect().bottom > dialog.bottom - 12)
      view.scrollTop += node.getBoundingClientRect().top - dialog.top;
  }, [answer, compare]);
  const cited = answer.sources.filter((s) => s.passages.length);
  const empty = answer.sources.filter((s) => !s.passages.length);
  const objects = answer.sources.some((s) => s.visual?.objects);
  const comparable = answer.sources.length > 1 && cited.length > 0 && !objects;
  const table = comparable && compare;
  const canSave =
    cited.length > 0 && !cited.some((s) => s.visual || s.passages.some((p) => p.detection || p.area || (p.language && !p.trackStamp)));
  return (
    <div ref={result} className="files-evidence" aria-live="polite">
      <div className="files-evidence-heading">
        <strong>
          {objects
            ? cited.length
              ? "What Files found"
              : "No matching evidence"
            : !cited.length
              ? "No supporting passage found"
              : highlights
                ? "Highlights"
                : "Answer from your files"}
        </strong>
        {!!cited.length && <ReadAloud answer={answer} />}
      </div>
      <p>
        {cited.length} of {answer.sources.length} sources cited
        {objects
          ? " · Check the highlighted regions in the original."
          : answer.changed
            ? " · Access rechecked"
            : " · " + answer.characters.toLocaleString() + " characters checked · Exact excerpts"}
      </p>
      {(comparable || canSave || (follow && answer.sources.length > 0)) && (
        <div className="files-question-tools">
          {(comparable || canSave) && (
            <div>
              {comparable && (
                <Button size="sm" aria-pressed={table} loading={checking} onClick={() => void toggle()}>
                  <SymbolIcon name={table ? "list" : "sheet"} size={16} />
                  {table ? "Show passages" : "Compare sources"}
                </Button>
              )}
              {canSave && (
                <Button size="sm" loading={preparing} onClick={() => void startNote()}>
                  Save excerpts
                </Button>
              )}
            </div>
          )}
          {follow && answer.sources.length > 0 && (
            <Button size="sm" onClick={() => follow()}>
              Ask a follow-up
            </Button>
          )}
        </div>
      )}
      {saving?.answer === answer && <SaveToFiles input={saving.input} onClose={() => save(undefined)} />}
      {!!answer.excluded && <p role="status">{answer.excluded} changed or unavailable. Choose again to read the latest version.</p>}
      {answer.sources.map(
        (s) =>
          s.visual && (
            <p key={s.id} role="status" className="files-scan-coverage">
              {s.name} ·{" "}
              {s.visual.objects
                ? s.visual.unavailable
                  ? "Object detection was unavailable. Only existing text and captions were checked."
                  : (s.visual.video ? "Checked " + s.visual.samples + " sampled frames. Other frames may differ." : "Checked one image.") +
                    " Detections can be wrong or incomplete."
                : s.visual.unavailable
                  ? "Couldn’t check visible text. Only existing text and captions were available."
                  : (s.visual.video
                      ? "Checked " + s.visual.samples + " sampled frames. Other frames may have different text."
                      : "Checked the image for text.") + " Recognition can be inaccurate. Verify the marked area."}
            </p>
          ),
      )}
      {table ? (
        <CompareSources sources={[...cited, ...empty]} link={(s, p) => citation(workspace, s, p)} focus={follow} />
      ) : (
        cited.map((s) => (
          <section key={s.id}>
            <b>
              {s.name} · v{s.number}
            </b>
            <small>
              {s.visual?.objects && !s.visual.unavailable
                ? "Object matches and available excerpts"
                : s.visual && !s.visual.unavailable
                  ? s.kind === "captions"
                    ? "Captions and recognized text"
                    : "Recognized text"
                  : s.kind === "captions"
                    ? "Captions only"
                    : s.kind === "extracted"
                      ? "Extracted text"
                      : "Text"}
              {coverage(s)}
              {s.partial ? " · Partial coverage" : ""}
            </small>
            {s.passages.map((p, i) => (
              <blockquote key={i}>
                <span dir="auto">{p.quote}</span>
                {p.detection && <small>Detector score {p.detection.score}/100</small>}
                <a
                  target="_blank"
                  rel="noopener noreferrer"
                  href={citation(workspace, s, p)}
                  aria-label={"Open " + s.name + " v" + s.number + " · " + position(p)}
                >
                  {position(p)} · Open v{s.number} <SymbolIcon size={13} name="external" />
                </a>
              </blockquote>
            ))}
          </section>
        ))
      )}
      {!table && !!empty.length && (
        <details>
          <summary>Other sources ({empty.length})</summary>
          {empty.map((s) => (
            <p key={s.id}>
              {s.name} · v{s.number} ·{" "}
              {s.visual?.objects
                ? s.visual.unavailable
                  ? "Objects unavailable"
                  : "No matching object or text found"
                : s.kind === "unreadable"
                  ? "No readable text or captions"
                  : s.partial
                    ? "No match within the reading limit"
                    : "No matching passage"}
              {coverage(s)}
            </p>
          ))}
        </details>
      )}
      {!cited.length && (
        <p>
          {objects
            ? "A missed detection doesn’t rule anything out. Try a common object name or select Highlights."
            : "Try specific words that appear in the source, or choose Highlights to see what was readable."}
        </p>
      )}
    </div>
  );
}

// One same-tab handoff. No question, source text, filename or grant goes into
// history, the query string or persistent storage. Chat loads each reference.
type Handoff = {
  topic?: string;
  actor: string;
  refs: { id: string; version: string }[];
  question: string;
  highlights: boolean;
  expiry: number;
};
let handoff: Handoff | undefined;
export function AskFiles() {
  const { actor } = useIdentity();
  const [initial, set] = useState<InquiryInput>();
  const [omitted, warn] = useState(false);
  const client = useClient();
  useEffect(() => {
    const input = handoff;
    if (!input || actor !== input.actor || input.expiry < Date.now()) return;
    let live = true;
    void Promise.allSettled(
      input.refs.map(async (f) => {
        const { item } = await client.driveFile(f.id);
        if (item.versionId !== f.version || item.trashedAt) throw new Error();
        return item;
      }),
    ).then((results) => {
      if (!live || handoff !== input) return;
      handoff = undefined;
      const items = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
      warn(items.length < input.refs.length);
      set({ items, question: input.question, highlights: input.highlights, ...(input.topic ? { topic: input.topic } : {}) });
    });
    return () => {
      live = false;
    };
  }, [client, actor]);
  return (
    <>
      <Button onClick={() => set({ items: [] })}>
        <SymbolIcon name="folder" size={16} /> Ask Files
      </Button>
      {initial && (
        <Inquiry
          chat
          omitted={omitted}
          initial={initial}
          close={() => {
            set(undefined);
            warn(false);
          }}
        />
      )}
    </>
  );
}

export function Inquiry({
  initial,
  close,
  chat,
  omitted,
}: {
  initial: InquiryInput;
  close: () => void;
  chat?: boolean;
  omitted?: boolean;
}) {
  const { actor } = useIdentity(),
    nav = useNavigate();
  const [items, select] = useState(initial.items),
    [choosing, choose] = useState(false);
  const [question, type] = useState(initial.question ?? ""),
    [highlights, skim] = useState(!!initial.highlights);
  // Preserve the draft for switching back, without sending a hidden question
  // to a different selection or carrying it with a Highlights handoff.
  const visibleQuestion = highlights ? "" : question;
  const { run, reading, error, answer, reset, validate } = useEvidence();
  const visible = answer ? items.filter((i) => answer.sources.some((r) => r.id === i.id)) : items;
  const field = useRef<HTMLInputElement>(null);
  const [topic, about] = useState(initial.topic ?? ""),
    [keep, include] = useState(!!initial.topic);
  const [history, remember] = useState<{ question: string; topic: string }[]>([]);
  const clearTrail = useCallback(() => {
    about("");
    include(false);
    remember([]);
  }, []);
  useEffect(() => {
    const hide = () => {
      if (document.hidden) clearTrail();
    };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", clearTrail);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", clearTrail);
    };
  }, [actor, clearTrail]);
  useEffect(() => {
    if (answer?.excluded) {
      select(visible);
      clearTrail();
    }
  }, [answer]);
  function nextQuestion(text: string, context: string, id?: string) {
    reset();
    consent("");
    skim(false);
    if (id) {
      select(visible.filter((item) => item.id === id));
      remember([]);
    }
    type(text);
    about(context);
    include(!!context);
    requestAnimationFrame(() => {
      field.current?.focus();
      field.current?.scrollIntoView({ block: "center", inline: "nearest" });
    });
  }
  function openChat() {
    const pending = (handoff = {
      actor,
      refs: visible.map((item) => ({ id: item.id, version: item.versionId! })),
      question: visibleQuestion,
      highlights,
      ...(!highlights && topic && keep ? { topic } : {}),
      expiry: Date.now() + 60000,
    });
    setTimeout(() => {
      if (handoff === pending) handoff = undefined;
    }, 60000);
    close();
    nav("/chat");
  }
  const [selection, consent] = useState("");
  const media = visible.filter(
    (item) =>
      item.app === "drive" &&
      item.versionId &&
      item.sizeBytes &&
      ((/^image\/(png|jpeg|webp)$/.test(item.mediaType ?? "") && item.sizeBytes <= 24 * 1024 ** 2) ||
        (/^video\/(mp4|quicktime|webm|x-msvideo|x-matroska)$/.test(item.mediaType ?? "") && item.sizeBytes <= 128 * 1024 ** 2)),
  );
  const [available, offer] = useState(false);
  const [canDetect, enableObjects] = useState(false);
  const [objects, detect] = useState(false);
  const [budget, remaining] = useState<FilesReplies["visualInfo"]["budget"]>();
  const [checks, refresh] = useState(0);
  const client = useClient();
  const hasMedia = !!media.length;
  useEffect(() => {
    consent("");
    offer(false);
    enableObjects(false);
    detect(false);
    remaining(undefined);
  }, [hasMedia, actor, client]);
  useEffect(() => {
    let mounted = true;
    let reload: number | undefined;
    if (hasMedia)
      void client.files({ op: "visualInfo" }).then(
        (r) => {
          if (mounted) {
            offer(r.available);
            enableObjects(!!r.objects);
            detect((previous) => !!r.objects && (!r.available || previous));
            remaining(r.budget);
            if (r.budget) reload = window.setTimeout(() => refresh((n) => n + 1), r.budget.resetInMs + 1000);
          }
        },
        () => {},
      );
    return () => {
      mounted = false;
      window.clearTimeout(reload);
    };
  }, [hasMedia, actor, client, checks]);
  const exhausted = budget?.remaining === 0;
  const scan = !exhausted && (objects ? canDetect : available) ? media.find((item) => item.versionId === selection) : undefined;
  const applied = keep && topic && !highlights && !scan ? topic : "";
  const request = () => {
    const pending = run({
      items: visible,
      question: visibleQuestion,
      highlights,
      ...(applied ? { topic: applied } : {}),
      ...(scan ? { visual: scan, ...(objects ? { objects: true as const } : {}) } : {}),
    });
    if (scan) void pending.then(() => refresh((n) => n + 1));
    else if (!highlights)
      void pending.then((answer) => {
        if (!answer?.sources.length || answer.excluded) return;
        const q = question.trim();
        remember((current) =>
          [{ question: q, topic: applied }, ...current.filter((r) => r.question !== q || r.topic !== applied)].slice(0, 5),
        );
      });
    consent("");
  };
  const disabled = reading || !visible.length || (!highlights && !question.trim());
  return (
    <Modal
      open
      wide
      onClose={close}
      title={chat ? "Ask Files in Chat" : "Ask about files"}
      footer={
        <>
          {!chat && (
            <Button disabled={reading || !visible.length} onClick={openChat}>
              Open in Chat
            </Button>
          )}
          <Button onClick={close}>Done</Button>
          <Button variant="primary" loading={reading} disabled={disabled} onClick={request}>
            {answer ? "Check again" : highlights ? "Get highlights" : "Ask Files"}
          </Button>
        </>
      }
    >
      <div className="files-inquiry">
        <div className="files-evidence-heading">
          <strong>Sources · {visible.length}/10</strong>
          <Button size="sm" disabled={reading} onClick={() => choose(true)}>
            Choose sources
          </Button>
        </div>
        {initial.group && <p>Starts with up to ten files from this view. Subfolders are excluded.</p>}
        {omitted && <p role="status">A changed or unavailable source was left out.</p>}
        <div className="embed-chips">
          {visible.map((i) => (
            <button
              disabled={reading}
              key={i.id}
              onClick={() => {
                reset();
                consent("");
                clearTrail();
                select(visible.filter((row) => row.id !== i.id));
              }}
              aria-label={"Remove source " + i.name}
            >
              {i.name}
              <SymbolIcon size={13} name="close" />
            </button>
          ))}
        </div>
        <div className="files-inquiry-mode" role="group" aria-label="Reading mode">
          {[false, true].map((h) => (
            <button
              key={String(h)}
              aria-pressed={highlights === h}
              onClick={() => {
                reset();
                consent("");
                skim(h);
              }}
            >
              {h ? "Highlights" : "Question"}
            </button>
          ))}
        </div>
        {!highlights && (
          <Input
            ref={field}
            autoComplete="off"
            spellCheck={false}
            maxLength={320}
            aria-label="Question for Files"
            placeholder="What is the launch date?"
            value={question}
            onChange={(e) => {
              reset();
              type(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !disabled && !e.nativeEvent.isComposing) {
                e.preventDefault();
                request();
              }
            }}
          />
        )}
        {!highlights && topic && (
          <label className="files-inquiry-topic">
            <input
              type="checkbox"
              checked={keep && !scan}
              disabled={reading || !!scan}
              aria-label="Keep previous topic"
              onChange={(e) => {
                reset();
                include(e.target.checked);
              }}
            />
            <span>
              {scan ? (
                "A new media check uses the current question only."
              ) : (
                <>
                  Require a keyword from “<bdi>{topic}</bdi>” in the same passage.
                </>
              )}
            </span>
          </label>
        )}
        {!highlights && history.length > 0 && (
          <details className="files-inquiry-history">
            <summary>Recent questions ({history.length})</summary>
            <p>Only in this panel. Choose a question to edit it and check the sources again.</p>
            {history.map((r, i) => (
              <button
                type="button"
                key={i}
                disabled={reading}
                onClick={(e) => {
                  const details = e.currentTarget.closest("details");
                  if (details) details.open = false;
                  nextQuestion(r.question, r.topic);
                }}
              >
                <bdi>{r.question}</bdi>
                {r.topic && (
                  <small>
                    Topic · <bdi>{r.topic}</bdi>
                  </small>
                )}
              </button>
            ))}
            <Button size="sm" onClick={() => remember([])}>
              Clear recent questions
            </Button>
          </details>
        )}
        <p>
          Checks up to 8 MiB per text file and 16 MiB of plain text in total. Other files use extracted text or up to 1,000 captions. Only
          you see the excerpts. No model charge.
        </p>
        {(available || canDetect) && hasMedia && (
          <fieldset className="files-visual-check" disabled={reading || exhausted}>
            <legend>{canDetect ? "Check an image or video once" : "Check visible text once"}</legend>
            {canDetect && available && (
              <div className="files-inquiry-mode" role="group" aria-label="Media check">
                {[false, true].map((mode) => (
                  <button
                    type="button"
                    key={String(mode)}
                    aria-pressed={objects === mode}
                    onClick={() => {
                      detect(mode);
                      consent("");
                      reset();
                    }}
                  >
                    {mode ? "Find objects" : "Read visible text"}
                  </button>
                ))}
              </div>
            )}
            <p>
              {objects
                ? "Choose one source for private object detection. Try “bicycle” or “cat”. Checks up to eight frames of videos under four minutes. No person labels or identification."
                : "Send one source to the private English text reader. Videos up to four minutes use six frames or fewer."}{" "}
              No extra charge. Results aren’t saved.
            </p>
            {budget && (
              <p role="note">
                {exhausted
                  ? "Media limit reached. Text and captions are still available."
                  : budget.remaining + " of " + budget.limit + " media checks left this hour."}{" "}
                Resets at {new Date(budget.resetAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.
              </p>
            )}
            {media.map((item) => (
              <label key={item.id}>
                <input
                  type="checkbox"
                  checked={selection === item.versionId}
                  onChange={(e) => {
                    consent(e.target.checked ? item.versionId! : "");
                    reset();
                  }}
                />
                <span>
                  {item.name} · {displayBytes(item.sizeBytes!)}
                </span>
              </label>
            ))}
          </fieldset>
        )}
        {reading && <p role="status">Checking access and reading your sources…</p>}
        {error && <p role="alert">{error}</p>}
        {answer && (
          <Evidence
            answer={answer}
            highlights={highlights}
            validate={validate}
            follow={(id) =>
              nextQuestion(
                "",
                highlights || !answer.sources.some((s) => s.passages.length) || answer.sources.some((s) => s.visual)
                  ? ""
                  : applied || question.trim(),
                id,
              )
            }
          />
        )}
      </div>
      {choosing && (
        <ChooseFromFiles
          action="Use"
          picked={visible.map((item) => ({ item, pin: true }))}
          onClose={() => choose(false)}
          onChoose={(picked) => {
            reset();
            consent("");
            clearTrail();
            select(picked.map((p) => p.item));
            choose(false);
          }}
        />
      )}
    </Modal>
  );
}

export function SearchAnswers({ items, question, ask }: { items: DriveItem[]; question: string; ask: (a: InquiryInput) => void }) {
  const { run, reading, error, answer, reset, validate } = useEvidence();
  const candidates = items.filter((d) => d.app === "drive" && d.versionId);
  const chosen = candidates.slice(0, 10);
  if (!chosen.length) return null;
  return (
    <section className="files-answer-strip" aria-label="Ask about search results">
      <div className="files-evidence-heading">
        <div>
          <strong>Ask Files</strong>
          <p>
            Find exact passages in {candidates.length > 10 ? "the first 10" : chosen.length} {chosen.length === 1 ? "result" : "results"} ·
            No model charge
          </p>
        </div>
        <div>
          <Button variant="ghost" size="sm" onClick={() => ask({ items: chosen, question })}>
            Review sources
          </Button>
          <Button size="sm" loading={reading} onClick={() => (answer ? reset() : void run({ items: chosen, question, highlights: false }))}>
            {answer ? "Hide answer" : "Find an answer"}
          </Button>
        </div>
      </div>
      {error && <p role="alert">{error}</p>}
      {answer && <Evidence answer={answer} highlights={false} validate={validate} />}
    </section>
  );
}

type Changes = FilesReplies["catchUp"];
export function CatchUp({ tick }: { tick: number }) {
  const [page, set] = useState<Changes>(),
    [busy, wait] = useState(false),
    [failed, fail] = useState(false);
  const { workspace, actor } = useIdentity(),
    client = useClient();
  const seq = useRef(0);
  async function read(older?: Changes) {
    const n = ++seq.current;
    wait(true);
    fail(false);
    try {
      let offset = older?.next;
      let r: Changes,
        remaining = 5;
      do {
        r = await client.files({ op: "catchUp", offset });
        if (seq.current !== n) return;
        offset = r.next;
      } while (!r.items.length && offset !== undefined && --remaining > 0);
      set({ items: [...(older?.items ?? []), ...r.items.filter((item) => !older?.items.some((i) => i.id === item.id))], next: r.next });
    } catch {
      if (seq.current === n && older) fail(true);
    } finally {
      if (seq.current === n) wait(false);
    }
  }
  useEffect(() => {
    set(undefined);
    void read();
    const focus = () => {
      set(undefined);
      if (!document.hidden) void read();
      else seq.current++;
    };
    document.addEventListener("visibilitychange", focus);
    return () => {
      document.removeEventListener("visibilitychange", focus);
      seq.current++;
    };
  }, [actor, client, tick]);
  if (!page || (!page.items.length && page.next === undefined)) return null;
  return (
    <details className="files-catch-up">
      <summary>
        Changed since you last opened{" "}
        {page.items.length > 0 && (
          <span>
            {page.items.length}
            {page.next !== undefined ? "+" : ""}
          </span>
        )}
      </summary>
      <div>
        {page.items.map((i) => {
          const count = i.number - i.seenNumber;
          return (
            <article key={i.id}>
              <div>
                <a href={linkPath({ id: i.id, version: i.version, workspace })}>{i.name}</a>
                <p>
                  {count} new {count === 1 ? "version" : "versions"} since {new Date(i.opened).toLocaleDateString()} · v{i.seenNumber} → v
                  {i.number}
                </p>
                {i.note && <blockquote>{i.note}</blockquote>}
              </div>
              {i.seenVersion && (
                <div className="files-change-actions">
                  <a href={linkPath({ id: i.id, version: i.seenVersion, workspace })}>Previous v{i.seenNumber}</a>
                  <CompareVisit change={i} key={i.seenVersion + i.version} />
                </div>
              )}
            </article>
          );
        })}
        {failed && <p role="alert">Couldn’t check for more changes.</p>}
        {page.next !== undefined && (
          <Button size="sm" loading={busy} onClick={() => void read(page)}>
            Check more files
          </Button>
        )}
      </div>
    </details>
  );
}
