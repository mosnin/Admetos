import { createRoot } from "react-dom/client";
import { Company, Direct, Operate, Symbolic } from "./actions";
import "./products.css";

// Load only the interaction for this product. All brand destinations and the
// plain MCP address remain available if the interactive view cannot load.
const rooms = {
  "company-os": async () => Company,
  operate: async () => Operate,
  symbolic: async () => Symbolic,
  govern: () => import("./govern").then(m => m.default),
  cadre: () => import("./cadre").then(m => m.default),
  clusters: () => import("./clusters").then(m => m.default),
  stored: () => import("./stored").then(m => m.default),
  tellme: () => import("./tellme").then(m => m.default),
  scalar: () => import("./scalar").then(m => m.default),
  chippi: () => import("./chippi").then(m => m.default),
  marketer: () => import("./marketer").then(m => m.default),
};

export async function mount(root: HTMLElement) {
  const id = root.dataset.productRoom;
  if (!id || !Object.hasOwn(rooms,id)) return;
  const Room = await rooms[id as keyof typeof rooms]();
  createRoot(root).render(<Room/>);
  const independent = document.querySelector<HTMLElement>("[data-direct-setup]");
  if (id === "company-os" && independent) createRoot(independent).render(<Direct id="companyos"/>);
}
