import { useRef, useEffect, type ReactNode } from "react";
const paths = {
  plus: "M5 12h14M12 5v14",
  play: "M7 4.5 19 12 7 19.5z",
  pause: "M8 6v12m8-12v12",
  bolt: "M14 2 4 14h7l-1 8 10-13h-7z",
  next: "m9 6 6 6-6 6",
  after: "M4 4v7a4 4 0 0 0 4 4h12m-4-4 4 4-4 4",
  at: "M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0m0-4v6c0 3 5 3 5-2a9 9 0 1 0-4.5 7.8",
  refresh: "M20 10a8 8 0 1 0-.8 6M20 5v5h-5",
  volume: "M3 11h3l2-7 4 16 3-12 2 5h4",
  overview: "m3 10 9-7 9 7v10H15v-7H9v7H3z",
  eval: "m12 2 8 3v6q0 7-8 11-8-4-8-11V5zm-4 9 3 3 5-6",
  more: "M5 7h14M5 12h14M5 17h14",
  activity: "M4 19V9m6 10V4m6 15v-7m5 7V6",
  home: "M4 14V7l8-4 8 4v10l-8 4-8-4zm0-7 8 4 8-4m-8 4v10",
  team: "M15 20v-1a5 5 0 0 0-5-5H8a5 5 0 0 0-5 5v1m10-13a4 4 0 1 1-8 0 4 4 0 0 1 8 0m4-3a4 4 0 0 1 0 7m1 4q4 1 3 5",
  integrations:
    "M10 6h4v4a3 3 0 1 1 4 4h-4v4h-4a3 3 0 1 1-4-4V6h4a3 3 0 1 1 4 0",
  usage:
    "M3 6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 9h18M7 15h3",
  search: "M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0m-2 5 5 5",
  down: "m6 9 6 6 6-6",
  x: "M6 6l12 12M6 18 18 6",
  compare: "M4 8h9a4 4 0 1 1 0 8H4zM11 4h2c11 0 11 16 0 16h-2",
  layers: "m3 8 9-5 9 5-9 5zM3 12l9 5 9-5M3 16l9 5 9-5",
  check: "M5 12l5 5L20 7",
  choice:
    "M4 8a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3h-5l-5 3v-3a3 3 0 0 1-3-3zM9 11l2 2 4-4",
  time: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 7v5l3 2",
  account:
    "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M6 18c1-5 11-5 12 0M15 9a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
};
export function Icon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      aria-hidden="true"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      viewBox="0 0 24 24"
    >
      <path d={paths[name]} />
    </svg>
  );
}
export function Panel({
  title,
  children,
  close,
  back,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
  back?: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    d.querySelector<HTMLElement>("[data-focus]")?.focus();
    return () => d.close();
  }, []);
  return (
    <dialog
      className="smooth"
      ref={ref}
      aria-labelledby="pt"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <div className="inside">
        <div className="panelTitle">
          {back && (
            <button className="back" onClick={back}>
              Back
            </button>
          )}
          <h2 id="pt">{title}</h2>
          <button className="icon" aria-label="Close" onClick={close}>
            <Icon name="x" />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}
