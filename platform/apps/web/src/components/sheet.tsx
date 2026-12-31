import { Overlay, type OverlayProps } from "./overlay";

export function Sheet(props: OverlayProps) {
  return <Overlay {...props} sheet/>;
}
