import { useEffect, useState } from "react";
import StaticWorker from "./static-page.worker?worker";

export default function StaticFrame({ html, title = "Static HTML preview" }: { html: string; title?: string }) {
  const [page, set] = useState<{ source: string; body: string | null }>();
  useEffect(() => {
    const worker = new StaticWorker();
    const finish = (body: string | null) => {
      clearTimeout(timeout);
      worker.terminate();
      set({ source: html, body });
    };
    const timeout = setTimeout(() => finish(null), 4000);
    worker.onmessage = ({ data }) => finish(typeof data === "string" ? data : null);
    worker.onerror = () => finish(null);
    worker.postMessage(html);
    return () => {
      clearTimeout(timeout);
      worker.terminate();
    };
  }, [html]);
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
