// Run from the consuming app. Read licensed modules from a pinned checkout.
// Only the selected components go into the application bundle. No source maps.
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(process.env.APOLLO_DESIGN_DIR || join(here, "../../../apollo-design"));
const revision = "00bdc7e274839dd0cff95ba7bc5956a25bcf8652";
const git = (...args) => execFileSync("git", ["--no-optional-locks", "-C", root, ...args], {encoding:"utf8"}).trim();
if (git("rev-parse", "HEAD") !== revision || git("status", "--porcelain", "--", "packages/orbit")) {
  throw Error("Point APOLLO_DESIGN_DIR at a clean apollo-design clone at " + revision);
}
const orbit = join(root, "packages/orbit");
const output = resolve("src/apollo");
const { build } = createRequire(resolve("package.json"))("esbuild");

const icons = `Activity Archive ArrowDown ArrowDownToLine ArrowLeft ArrowLeftRight ArrowRight ArrowUp ArrowUpRight AtSign
  Bell Bot Briefcase Calendar ChartBars ChartColumn Check ChevronDown ChevronLeft ChevronRight ChevronUp ChevronsUpDown
  CircleAlert CircleCheck CircleCheckBig CircleError CircleHint CirclePending CircleQuestionMark CircleSubtract CircleUserRound
  Clock Cloud Code Copy Cpu CreditCard Database DotsThree Download ExternalLink Eye EyeOff File FileText Folder Funnel Gauge Globe
  Grid2x2 Hash History Home House Image Inbox Info Key Layers2 Link2 LoaderCircle Lock Mail MessageCircle Minus Moon
  Package PanelLeft Paperclip Pause Pencil Play Plus Receipt RefreshCw Rows3 Search Send Settings ShieldCheck Sun Tag Trash2
  TrendingUp TriangleAlert Upload User Users Wallet WorkspaceLogout WorkspacePlug WorkspaceUserAdd X`.split(/\s+/);

const components = `
  export { Avatar, AvatarGroup } from "@orbit/core/screens/avatar-clean";
  export { Badge } from "@orbit/core/screens/badge-clean";
  export { CommandMenu } from "@orbit/core/screens/command-menu-clean";
  export { Checkbox } from "@orbit/core/screens/checkbox-clean";
  export { IconButton } from "@orbit/core/screens/icon-button-clean";
  export { TextField } from "@orbit/core/screens/text-field-clean";
  export { EmptyState } from "@orbit/core/screens/empty-state-clean";
  export { SegmentedControl } from "@orbit/core/screens/segmented-control-clean";
  export { Select } from "@orbit/core/screens/select-clean";
  export { Skeleton, Loading } from "@orbit/core/screens/skeleton-clean";
  export { Spinner } from "@orbit/core/screens/spinner-clean";
  export { Switch } from "@orbit/core/screens/switch-clean";
  export { Tooltip } from "@orbit/core/screens/tooltip-clean";
  export { default as DotLoader } from "@orbit/core/bencho/dot-loader";
  export { default as DotGlobe } from "@orbit/core/bencho/dot-globe";
  export { ${icons.join(", ")} } from "@orbit/core/icons";
`;
const apollo = {
  name: "apollo-design",
  setup(build) {
    build.onResolve({filter:/^@orbit\/core\/screens\//}, ({path}) =>
      ({path:join(orbit,"screens",path.split("/").pop() + ".tsx")}));
    build.onResolve({filter:/^@orbit\/core\/bencho\//}, ({path}) =>
      ({path:join(orbit,"bencho-pro",path.split("/").pop() + ".tsx")}));
    build.onResolve({filter:/^(?:@orbit\/core\/icons|\.\.\/src\/icons\/index)$/}, () =>
      ({path:join(orbit,"src/icons/svg.generated.tsx")}));
    build.onLoad({filter:/svg\.generated\.tsx$/}, async ({path}) => ({
      contents:(await readFile(path,"utf8")).replaceAll("= jiggicon(", "= /* @__PURE__ */ jiggicon("), loader:"tsx"
    }));
    // The command palette searches real activity. The gallery's assistant action
    // has no service in Admetos, so bind its search row to the active feed.
    build.onLoad({filter:/\/screens\/command-menu-clean\.tsx$/}, async ({path}) => ({
      contents:(await readFile(path,"utf8"))
        .replace("Ask assistant about", "Search activity for")
        .replace("Asked the assistant about", "Searching activity for")
        .replace("label: \"Assistant\"", "label: \"Workspace activity\""),
      loader:"tsx"
    }));
    // We use the named, embeddable screen controls. Exclude the gallery's default wrapper.
    build.onLoad({filter:/\/screens\/empty-state-clean\.tsx$/}, async ({path}) => ({
      contents:(await readFile(path,"utf8")).split("import { WorkspaceSurface as OrbitWorkspace }")[0], loader:"tsx"
    }));
    // BenchoSurface reads resolved values for its inline CSS properties. Use the
    // token tables without extracting unused StyleX rules for the showcase.
    build.onLoad({filter:/\/tokens\/(value|labels|semantics)\.stylex\.ts$/}, async ({path}) => ({
      contents:(await readFile(path,"utf8")).replace("import * as stylex from '@stylexjs/stylex'", "")
        .replace(/stylex\.(?:defineVars|defineConsts|create)\(/g, "("), loader:"ts"
    }));
  },
};
await mkdir(output, {recursive:true});
await build({
  stdin:{contents:components, resolveDir:orbit, loader:"tsx"}, bundle:true,
  treeShaking:true, tsconfigRaw:{compilerOptions:{jsx:"react-jsx"}}, external:["react","react-dom","motion/react"], format:"esm",
  platform:"browser", target:["safari16","chrome110"], jsx:"automatic",
  outfile:join(output,"index.js"), plugins:[apollo], legalComments:"inline",
  minify:true, sourcemap:false, logLevel:"warning",
});
const types = await readFile(join(here,"components.d.ts"),"utf8");
await writeFile(join(output,"index.d.ts"), types + icons.map(name => "export const " + name + ": Glyph;\n").join(""));
