import { lazy } from "react";
import type { OfficeDocument } from "./office";
import type { MatchLink } from "./section-toolbar";
import type { DriveItem } from "../../client/types";
import type { Draft } from "./draft";
import { Button } from "../../components/ui";
import { format } from "./formats";
import { ReviewPaper } from "./review";

const DeckReader = lazy(() => import("./slides/stage"));

const WriterReader = lazy(() => import("./writer/reader"));

export const SheetGrid = lazy(() => import("./grid").then((m) => ({ default: m.SheetGrid })));

export const loading = (
  <p className="files-message" role="status">
    &nbsp;Opening file…
  </p>
);

export function DocumentView({
  doc,
  item,
  link,
  onEdit,
  allowCopy = false,
}: {
  allowCopy?: boolean;
  doc: OfficeDocument;
  link?: MatchLink | undefined;
  item: Pick<DriveItem, "name" | "kind" | "mediaType">;
  onEdit?: (draft: Draft) => void;
}) {
  const name = item.name;
  const base = name.replace(/\.[^.]*$/, "").slice(0, 160);
  if (doc.kind === "workbook")
    return (
      <SheetGrid
        link={link}
        allowCopy={allowCopy}
        sheets={doc.sheets}
        action={(sheet) =>
          onEdit &&
          !sheet.truncated && (
            <>
              {!doc.nativeBook && (
                <Button
                  size="sm"
                  onClick={() =>
                    onEdit({
                      mode: "table",
                      text: "",
                      name: base + " analysis.xlsx",
                      imported: "sheet",
                      book: { kind: "values", name, sheets: [sheet] },
                    })
                  }
                >
                  Analyze a copy
                </Button>
              )}
              <Button
                size="sm"
                onClick={() => {
                  const tab = sheet.name.replace(/[\\/:*?"<>|\x00-\x1f]/g, "-").slice(0, 70);
                  onEdit({ mode: "table", text: "", name: base + " - " + tab + ".csv", rows: sheet.rows, imported: "sheet" });
                }}
              >
                Edit a CSV copy
              </Button>
            </>
          )
        }
      />
    );
  if (doc.nativeDeck) return <DeckReader deck={doc.nativeDeck} link={link} />;
  const lines = () =>
    doc.blocks.flatMap((block) =>
      block.kind === "break"
        ? [""]
        : block.kind === "table"
          ? block.rows.map((r) => r.join("\t"))
          : [block.runs.map((r) => r.text).join("")],
    );
  return (
    <div className="files-reader">
      <div className="files-reader-tools">
        <span>{doc.nativeDocument ? "Word document" : "Text preview"}</span>
        {onEdit && format(item).kind === "slides" && doc.blocks.length > 0 && (
          <Button
            size="sm"
            onClick={() => {
              const slides: string[][] = [[]];
              for (const block of doc.blocks) {
                if (block.kind === "break") slides.push([]);
                else if (block.kind === "paragraph") {
                  const text = block.runs.map((r) => r.text).join("");
                  if (text.trim()) slides.at(-1)!.push(text);
                } else slides.at(-1)!.push(...block.rows.map((r) => r.join("   ")));
              }
              onEdit({ mode: "text", name: base + " copy.pptx", text: "", imported: "text", deck: { kind: "copy", slides } });
            }}
          >
            Create slides from text
          </Button>
        )}
        {!doc.nativeDocument && onEdit && doc.blocks.length > 0 ? (
          <Button
            size="sm"
            onClick={() =>
              onEdit({ mode: "text", name: base + " copy.docx", text: "", writer: { kind: "copy", lines: lines() }, imported: "text" })
            }
          >
            Create Word copy
          </Button>
        ) : null}
        {onEdit && doc.blocks.length > 0 && (
          <Button
            size="sm"
            onClick={() => {
              const text = doc.blocks
                .map((block) =>
                  block.kind === "break"
                    ? ""
                    : block.kind === "table"
                      ? block.rows.map((row) => row.join("\t")).join("\n")
                      : block.runs.map((r) => r.text).join(""),
                )
                .join("\n\n");
              onEdit({ mode: "text", text, name: base + ".txt", imported: "text" });
            }}
          >
            Edit a text copy
          </Button>
        )}
      </div>
      <div className="files-reader-body">
        {doc.nativeDocument ? (
          <WriterReader doc={doc.nativeDocument} />
        ) : (
          <ReviewPaper>
            {doc.blocks.length ? (
              doc.blocks.map((block, i) => {
                if (block.kind === "break") return <hr key={i} />;
                if (block.kind === "table")
                  return (
                    <div className="files-scroll" key={i}>
                      <table>
                        <tbody>
                          {block.rows.map((row, r) => (
                            <tr key={r}>
                              {row.map((cell, c) => (
                                <td key={c}>{cell}</td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  );
                const Tag = (["p", "h1", "h2", "h3", "h4", "h5", "h6"] as const)[block.level] ?? "p";
                return (
                  <Tag key={i}>
                    {block.runs.map((r, j) => (
                      <span
                        key={j}
                        style={{
                          fontWeight: r.bold ? "bold" : undefined,
                          fontStyle: r.italic ? "italic" : undefined,
                          whiteSpace: "pre-wrap",
                        }}
                      >
                        {r.text}
                      </span>
                    ))}
                  </Tag>
                );
              })
            ) : (
              <p>No readable text. Download the original to see all content.</p>
            )}
          </ReviewPaper>
        )}
      </div>
    </div>
  );
}
