/** Compact, theme-aware icons for the Files workspace. */
const paths = {
  left: "M15 5 8 12l7 7",
  play: "M7 4.5v15L19.5 12Z",
  pause: "M7 5h3v14H7ZM14 5h3v14h-3Z",
  rotate: "M20 4v6h-6m6-.5A8.5 8.5 0 1 0 20 15",
  expand: "M4 9V4h5m6 0h5v5M4 15v5h5m6 0h5v-5",
  shrink: "M9 4v5H4m11-5v5h5M9 20v-5H4m11 5v-5h5",
  loop: "m14 3 3 3-3 3M17 6H9a6 6 0 0 0-6 6m7 9-3-3 3-3m-3 3h8a6 6 0 0 0 6-6",
  strip: "M2 6h20v12H2zM8.5 6v12m7-12v12",
  zoomIn: "M5 12h14M12 5v14",
  zoomOut: "M5 12h14",
  upload: "M12 16V3m-5 5 5-5 5 5M3 14v4a3 3 0 0 0 3 3h12a3 3 0 0 0 3-3v-4",
  copy: "M8 10a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2zM4 16a2 2 0 0 1-1-2V5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 1",
  cut: "M20 4 8 16m0-8 12 12M9 6a3 3 0 1 0-6 0 3 3 0 0 0 6 0Zm0 12a3 3 0 1 0-6 0 3 3 0 0 0 6 0Z",
  move: "M3 9V6a2 2 0 0 1 2-2h5l3 3h6a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zm5 5h8m-3-3 3 3-3 3",
  edit: "m4 16 12-12a2.8 2.8 0 0 1 4 4L8 20l-5 1Zm10-10 4 4M13 21h8",
  calendar: "M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM7 3v4m10-4v4M3 10h18M7 14h3m4 0h3m-10 3h3",
  shield: "M12 2 4 5v6c0 5 3 9 8 11 5-2 8-6 8-11V5zm-4 10 3 3 5-6",
  sheet: "M3 6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM3 9h18M3 14h18M9 9v11",
  presentation: "M3 4h18M4 4v12h16V4m-8 12v3m-4 2 4-2 4 2M8 12l3-3 2 2 3-3",
  code: "m7 6-5 6 5 6m10-12 5 6-5 6M14 4l-4 16",
  text: "M4 6h16M4 10h11M4 14h16M4 18h8",
  markdown: "M3 19V6l5 7 5-7v13m6-13v12m-3-3 3 3 3-3",
  restore: "M3 10a9 9 0 1 1 1 7m-1-13v6h6M12 7v5l4 2",
  eye: "M2 12Q12-3 22 12 12 27 2 12Zm13 0a3 3 0 1 0-6 0 3 3 0 0 0 6 0Z",
  keyboard:
    "M2 7a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2ZM6 9h.1M10 9h.1M14 9h.1M18 9h.1M6 12h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M8 15h8",
  disk: "M4 20a2 2 0 0 1-2-2v-4l4-10h12l4 10v4a2 2 0 0 1-2 2ZM2 14h20m-5 3h1M7 17h2",
  bubble: "M4 21v-5a7 7 0 0 1-1-4V9a6 6 0 0 1 6-6h6a6 6 0 0 1 6 6v3a6 6 0 0 1-6 6H9Zm5-13a3 3 0 0 1 6 0c0 2-3 2-3 4m0 3h.1",
  palette: "M12 2a10 10 0 1 0 0 20q3 0 2-3t3-3q5 0 5-5c0-5-5-9-10-9ZM7 9h.4M12 6h.4M17 9h.4M6 14h.4",
  print: "M6 8V3h12v5M6 17H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2M6 14h12v7H6zM17 11h1",
  scan: "M3 8V4a1 1 0 0 1 1-1h4m8 0h4a1 1 0 0 1 1 1v4m0 8v4a1 1 0 0 1-1 1h-4m-8 0H4a1 1 0 0 1-1-1v-4M3 12h18M8 8h8M8 16h5",
  offline: "M8 20h-2a4.5 4.5 0 0 1-.8-8.9A7 7 0 0 1 19 10a5 5 0 0 1 0 9.8H17M8 15l3 3 5-6",
  external: "M14 4h6v6m0-6L9 15m1-10H5a1.5 1.5 0 0 0-1.5 1.5V19A1.5 1.5 0 0 0 5 20.5h12.5A1.5 1.5 0 0 0 19 19v-5",
  home: "M3 10l9-7.2 9 7.2v9a1 1 0 0 1-1 1h-5.5v-6.5h-5V20H4a1 1 0 0 1-1-1Z",
  folder: "M2.5 8.8h19m-17-4.5h5l2.1 2.2h8a2 2 0 0 1 1.9 2v9a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2V6.3a2 2 0 0 1 2-2Z",
  lock: "M7 10V7a5 5 0 0 1 10 0v3M6 10h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2Zm6 4v3",
  people: "M12.8 7.5a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0ZM2 20v-1c0-3 3-5 7.3-5s7.2 2 7.2 5v1m.3-15.5a3.5 3.5 0 0 1 0 6.3m1.4 3.3q4 1.3 4 5.9",
  person: "M12 8a3.7 3.7 0 1 1-7.4 0A3.7 3.7 0 0 1 12 8ZM1.8 20a6.5 6 0 0 1 13 0M19 7v7m-3.5-3.5h7",
  recent: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9-5v5l3.2 2",
  star: "m12 2.7 3 6 6.5.9-4.7 4.6 1.1 6.5-5.9-3-5.9 3 1.1-6.5-4.7-4.6L9 8.7Z",
  grid: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  list: "M4 5h.5M8 5h12M4 12h.5M8 12h12M4 19h.5M8 19h12",
  bin: "M3 6h18M9 6V3h6v3m-10 0 .9 13a2 2 0 0 0 2 2h8.2a2 2 0 0 0 2-2L19 6m-9.5 4 .3 7m4.7-7-.3 7",
  collection: "M12 2.8 22 8l-10 5L2 8Zm-10 10 10 5.1 10-5.1M2 17l10 5 10-5",
  add: "M5 12h14M12 5v14",
  search: "M16.6 9.9a6.7 6.7 0 1 1-13.4 0 6.7 6.7 0 0 1 13.4 0ZM15 15l6 6",
  columns: "M5 4.5h14a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-11a2 2 0 0 1 2-2ZM9 5v14m6-14v14",
  filters: "M3 7h4m5 0h9M3 17h10m5 0h3M12 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0Zm6 10a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0Z",
  nav: "M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM9 4v16",
  info: "M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 0 1 19 0ZM12 11v5.2M12 7.8V8",
  link: "M8.8 10 6 13a3.8 3.8 0 0 0 5.3 5.5l3.1-3.1m.8-1.4 2.9-3a3.8 3.8 0 0 0-5.4-5.4l-3.1 3.1M9.5 14.5l5-5",
  right: "m9 5 7 7-7 7",
  down: "m5 9 7 7 7-7",
  close: "m6 6 12 12M6 18 18 6",
  shortcut: "M4 19v-5a5 5 0 0 1 5-5h11M14 3l6 6-6 6",
  download: "M12 3v12m-5-5 5 5 5-5M3 15v4a1 1 0 0 0 1 1h16a1 1 0 0 0 1-1v-4",
  inbox: "M3 14h5l2 3h4l2-3h5M3 14l2-9h14l2 9v6H3Z",
  label: "M3 3h8l10 10-8 8L3 11Zm4 4 .2.2",
  check: "m4 12 5 5 11-11",
  attach: "m20 12-8.9 8.8a6.1 6.1 0 0 1-8.6-8.6l9.4-9.4a4.2 4.2 0 1 1 6 6l-9.5 9.4a2.3 2.3 0 0 1-3.2-3.3l8.6-8.5",
  file: "M5 3h9l5 5v13H5Zm9 0v6h5M9 13h6M9 17h4",
  refresh: "M4 4v6h6M4 10a8.3 8.3 0 1 1 0 5",
};
export type Glyph = keyof typeof paths;
export function SymbolIcon({ name, size = 18 }: { name: Glyph; size?: number }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ flex: "none" }}
    >
      <path d={paths[name]} />
    </svg>
  );
}
