import { useMemo, useState } from "react";
import type { DriveItem } from "../../client/types";
import { Button } from "../../components/ui";
import { useClient } from "../../lib/data";
import { accessLost } from "./read-access";
import { PdfSizeError, type PdfSource } from "./pdf-parts";
import { useUnsupported } from "./guide";
import Pdf from "./pdf";
import type { MatchLink } from "./section-toolbar";

type Props = { item: DriveItem; personal: boolean; folderToken?: string | undefined; link?: MatchLink | undefined };

export default function PagedPdf({ item, personal, folderToken, link }: Props) {
  const client = useClient();
  const [issue, fail] = useState<"limit" | "access" | "read">();
  const [attempt, retry] = useState(0);
  const { id, versionId: version, sizeBytes: size } = item;
  useUnsupported(item, issue === "limit");
  const remote = useMemo<PdfSource>(
    () => ({
      size: size!,
      read: (offset, length, signal) =>
        client.driveRead(id, {
          version,
          folderToken,
          range: { offset, length, total: size! },
          limit: length,
          signal,
        }),
      failed: (error) => fail(accessLost(error) ? "access" : error instanceof PdfSizeError ? "limit" : "read"),
    }),
    [client, id, size, version, folderToken],
  );
  if (issue)
    return (
      <div className="files-message">
        <p role="alert">
          {issue === "access"
            ? "You no longer have access to this PDF version."
            : issue === "limit"
              ? "Part of this PDF is too large to preview here. Download the original to read it."
              : "Couldn’t load part of this PDF. Check your connection and try again."}
        </p>
        <Button
          onClick={() => {
            fail(undefined);
            retry((a) => a + 1);
          }}
        >
          Try again
        </Button>
      </div>
    );
  return <Pdf key={attempt} remote={remote} item={personal ? item : undefined} link={link} />;
}
