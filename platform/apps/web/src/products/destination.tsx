import { createContext, useContext, type ComponentType, type ReactNode } from "react";

export type Draft = { name: string; text: string };
export type SetupLinkProps = { query: string; className: string; children: ReactNode };
type Destination = {
  access: string;
  workspace: boolean;
  localArtwork?: string;
  SetupLink: ComponentType<SetupLinkProps>;
  Save?: ComponentType<Draft>;
};

// The public site only has local output. Only the app can supply Drive access.
export const ProductDestination = createContext<Destination>({
  workspace: false,
  access: "https://accounts.admetos.org/connect",
  SetupLink: ({ query, ...rest }) => <a href={"/connect/" + query} {...rest}/>,
});
export function useDestination() { return useContext(ProductDestination); }
