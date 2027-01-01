import { Lock as JigLock } from "@orbit/core/icons";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button } from "../../components/ui";
import { displayBytes } from "./formats";
import { SectionFind, useTextFind } from "./section-toolbar";
import { sourceOffsets } from "./text-section";
import type { SavedMessage } from "./message-data";
import "./message.css";

export default function Message({ message: m, children }: { message: SavedMessage; children?: ReactNode }) {
  const [attachments, show] = useState(false);
  const find = useTextFind(!attachments && !!m.body);
  const encoded = useMemo(() => (find.finding ? new TextEncoder().encode(m.body) : undefined), [find.finding, m.body]);
  const at = useMemo(() => (encoded && find.found ? sourceOffsets(encoded, find.found) : undefined), [encoded, find.found]);
  const mark = useRef<HTMLElement>(null);
  useEffect(() => {
    if (at) mark.current?.scrollIntoView({ block: "center", inline: "nearest" });
  }, [at]);
  const additional = [
    ["Cc", m.cc],
    ["Bcc", m.bcc],
    ["Reply to", m.reply],
    ["Sender", m.sender !== m.from ? m.sender : ""],
    ["Message ID", m.messageId],
  ].filter(([, value]) => !!value);
  const count = m.attachments.length;
  const label = count === 1 ? "1 attachment" : count + " attachments";
  const time = !!m.date && Number.isFinite(Date.parse(m.date)) ? new Date(m.date) : undefined;
  return (
    <div className="files-reader files-message-view" ref={find.root}>
      {find.finding && encoded ? (
        <SectionFind
          size={encoded.length}
          read={({ offset, length }) => Promise.resolve(encoded.slice(offset, offset + length).buffer)}
          onHit={find.select}
          close={find.close}
        />
      ) : (
        <div className="files-reader-tools files-message-bar">
          {count > 0 && children ? (
            <>
              <Button size="sm" aria-pressed={!attachments} onClick={() => show(false)}>
                Message
              </Button>
              <Button size="sm" aria-pressed={attachments} onClick={() => show(true)}>
                {label}
              </Button>
            </>
          ) : (
            <span>Saved email</span>
          )}
          {find.button}
        </div>
      )}
      {attachments ? (
        children
      ) : (
        <div className="files-reader-body" tabIndex={0} aria-label="Saved message" role="region">
          <article className="files-mail-paper">
            <h3 dir="auto">{m.subject}</h3>
            <div className="files-message-meta">
              <div>
                <span>From</span> <bdi dir="auto">{m.from || "Unknown"}</bdi>
              </div>
              {time ? (
                <time dateTime={time.toISOString()} title={time.toISOString()}>
                  {time.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
                </time>
              ) : m.date ? (
                <span>{m.date}</span>
              ) : null}
            </div>
            {m.to && (
              <div className="files-message-to">
                To <bdi dir="auto">{m.to}</bdi>
              </div>
            )}
            {!!additional.length && (
              <details>
                <summary>More headers</summary>
                <dl>
                  {additional.map(([name, value]) => (
                    <div key={name}>
                      <dt>{name}</dt>
                      <dd dir="auto">{value}</dd>
                    </div>
                  ))}
                </dl>
              </details>
            )}
            <p className="files-message-security">
              <JigLock aria-hidden size={15} />
              <span>{m.converted ? "Converted to plain text. " : ""}Sender unverified. Remote images and links are disabled.</span>
            </p>
            <div dir="auto" className="files-message-body">
              {at ? (
                <>
                  {m.body.slice(0, at.start)}
                  <mark ref={mark}>{m.body.slice(at.start, at.end)}</mark>
                  {m.body.slice(at.end)}
                </>
              ) : (
                m.body || "No message text."
              )}
            </div>
            {m.truncated && <p role="status">This preview stops after one million characters. Download the original to read more.</p>}
            {count > 0 && (
              <footer>
                <h4>{label}</h4>
                {m.attachments.some((a) => a.renamed) && (
                  <p>Some names were missing, unsafe or repeated. Files assigned safe names to these attachments.</p>
                )}
                <ul>
                  {m.attachments.map(({ name, bytes }) => (
                    <li key={name}>
                      <bdi dir="auto">{name}</bdi>
                      <small className="tabular">{displayBytes(bytes.byteLength)}</small>
                    </li>
                  ))}
                </ul>
                {children ? (
                  <Button
                    size="sm"
                    onClick={() => {
                      find.dismiss();
                      show(true);
                      requestAnimationFrame(() => find.root.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus());
                    }}
                  >
                    Browse attachments
                  </Button>
                ) : (
                  <p>Open the message as its own file to inspect attachments.</p>
                )}
              </footer>
            )}
          </article>
        </div>
      )}
    </div>
  );
}
