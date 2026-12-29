import { useEffect, useState } from "react";
import type { OfflineFiles } from "../../lib/offline-files";
import { readHtml } from "./text-reader";

export default function StaticFrame({
  html,
  offline,
  title = "Static HTML preview",
}: {
  html: string;
  offline?: OfflineFiles;
  title?: string;
}) {
  const [page, set] = useState<{ source: string; body: string | null }>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const finish = (body: string | null) => {
      if (!signal.aborted) set({ source: html, body });
    };
    void readHtml({ html }, signal, offline).then(
      (result) => finish(result.body),
      () => finish(null),
    );
    return () => controller.abort();
  }, [html, offline]);
  if (page?.source !== html)
    return (
      <p role="status" className="files-message">
        Preparing safe preview…
      </p>
    );
  if (!page.body)
    return (
      <p role="alert" className="files-message">
        This page is too complex to preview. Open its source instead.
      </p>
    );
  return <iframe title={title} className="h-full w-full border-0 bg-white" referrerPolicy="no-referrer" sandbox="" srcDoc={page.body} />;
}
