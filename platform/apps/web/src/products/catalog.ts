import { Company, Operate, Symbolic } from "./actions";
import "./products.css";

// Public paths and workspace entries open the same tools.
const rooms = {
  companyos: async () => Company,
  operate: async () => Operate,
  symbolic: async () => Symbolic,
  glove: () => import("./glove").then(m => m.default),
  govern: () => import("./govern").then(m => m.default),
  cadre: () => import("./cadre").then(m => m.default),
  clusters: () => import("./clusters").then(m => m.default),
  stored: () => import("./stored").then(m => m.default),
  tellme: () => import("./tellme").then(m => m.default),
  scalar: () => import("./scalar").then(m => m.default),
  chippi: () => import("./chippi").then(m => m.default),
  marketer: () => import("./marketer").then(m => m.default),
};
export function roomFor(id: string) {
  if (!Object.hasOwn(rooms,id)) return;
  return rooms[id as keyof typeof rooms];
}
