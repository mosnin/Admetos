import { createRoot } from "react-dom/client";
import { Direct } from "../../platform/apps/web/src/products/actions";
import { roomFor } from "../../platform/apps/web/src/products/catalog";
import "./website.css";

export async function mount(root: HTMLElement) {
  const id = root.dataset.productRoom;
  const load = id && roomFor(id === "company-os" ? "companyos" : id);
  if (!load) return;
  const Room = await load();
  createRoot(root).render(<Room/>);
  const independent = document.querySelector<HTMLElement>("[data-direct-setup]");
  if (id === "company-os" && independent) createRoot(independent).render(<Direct id="companyos"/>);
}
