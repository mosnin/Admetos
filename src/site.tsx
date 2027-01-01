import { Fragment, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import {
  Box,
  Grid,
  GridItem,
  Text,
  GradientText,
  OrbitingSpheres,
  Button,
  InlineLink,
  Subnav,
  SubnavItem,
  List,
  ListItem,
  Select,
  SegmentedControl,
  TextField,
  TextArea,
  InteractionSounds,
  ArrowUpRight,
  OrbitField,
} from "../platform/apps/web/.apollo/build/controls";

// The public document supplies copy, links and crawlable content. The rendered
// controls, typography and layout use Apollo's app/page and AppShell examples.
const source = document.querySelector("main")!;
const mast = document.querySelector(".mast")!;
const footer = document.querySelector(".footer")!;
const label = (el: Element | null) => el?.textContent?.trim() ?? "";
const anchors = (el: Element | null) =>
  Array.from(el?.querySelectorAll<HTMLAnchorElement>("a[href]") ?? []);
const mainLinks = anchors(mast.querySelector("nav"));
const account = anchors(mast.querySelector(".mast-actions"));
const link = (node: HTMLAnchorElement) => (
  <InlineLink key={node.href} href={node.href}>
    {label(node)}
  </InlineLink>
);
const actions = (node: Element) =>
  anchors(node).map((a, i) => (
    <Button asChild key={a.href} variant={i === 0 ? "default" : "secondary"}>
      <a href={a.href}>{label(a)}</a>
    </Button>
  ));

function Home({ node }: { node: Element }) {
  const title = Array.from(node.querySelector("h1")?.childNodes ?? [], (part) =>
    part.nodeName === "BR" ? " " : part.textContent,
  ).join("").trim();
  return (
    <Box
      as="section"
      flexDirection="column"
      alignItems="center"
      textAlign="center"
      rowGap="xl"
      paddingTop="xl"
    >
      <Box width="100%" maxWidth={300} aspectRatio="1 / 1" aria-hidden>
        <OrbitingSpheres />
      </Box>
      <Box flexDirection="column" alignItems="center" rowGap="xs">
        <Text variant="heading-l" as="h1">
          <GradientText>Admetos</GradientText>
        </Text>
      </Box>
      <Box maxWidth={560}>
        <Text variant="heading-xxs">{title}</Text>
      </Box>
      <Box gap="m" justifyContent="center" flexWrap="wrap">
        {actions(node)}
      </Box>
    </Box>
  );
}

function Connector({ node }: { node: Element }) {
  const [client, select] = useState("claude");
  const help: Record<string, string> = {
    claude:
      "Run the command in a terminal with Claude Code installed. Sign in when prompted.",
    codex:
      "Run the command with the Codex CLI. Complete sign-in if your client asks for access.",
    grok: "Use the tools entry in a server-side xAI API request. Keep credentials out of the browser.",
  };
  const options = Array.from(
    node.querySelectorAll<HTMLElement>("[data-client-button]"),
    (el) => ({ value: el.dataset.clientButton!, label: label(el) }),
  );
  return (
    <Box flexDirection="column" rowGap="l">
      <SegmentedControl
        aria-label="AI client"
        options={options}
        value={client}
        onChange={select}
      />
      {Array.from(
        node.querySelectorAll<HTMLElement>("[data-endpoint]"),
        (item) => (
          <Box key={item.dataset.endpoint} flexDirection="column" rowGap="s">
            <TextField
              label={label(item.querySelector("b"))}
              value={label(
                item.querySelector(`[data-client="${client}"] code`),
              )}
              readOnly
              copyable
            />
            {anchors(item).map(link)}
          </Box>
        ),
      )}
      <Text color="supporting">{help[client]}</Text>
    </Box>
  );
}

function Contact({ node }: { node: Element }) {
  const topics = Array.from(node.querySelectorAll("option"), (o) => ({
    label: label(o),
    value: o.value,
  }));
  const selected = new URL(location.href).searchParams.get("topic");
  const [status, report] = useState("");
  return (
    <Box
      as="form"
      flexDirection="column"
      rowGap="l"
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        const subject =
          topics.find((o) => o.value === data.get("topic"))?.label || "Admetos";
        const from = [data.get("name"), data.get("company")]
          .filter(Boolean)
          .join(", ");
        const body = String(data.get("message")).trim() + "\n\n" + from;
        report("If no email app opens, write to hello@admetos.org.");
        location.href =
          "mailto:hello@admetos.org?subject=" +
          encodeURIComponent(subject) +
          "&body=" +
          encodeURIComponent(body);
      }}
    >
      <Text as="h2" variant="heading-xs">
        {label(node.querySelector("h2"))}
      </Text>
      <Text color="supporting">{label(node.querySelector("p"))}</Text>
      <Select
        name="topic"
        label="Topic"
        defaultValue={
          topics.find((o) => o.value === selected)?.value ?? topics[0]?.value
        }
        options={topics}
      />
      <TextField
        label="Name"
        name="name"
        autoComplete="name"
        maxLength={90}
        required
      />
      <TextField
        label="Company"
        name="company"
        autoComplete="organization"
        maxLength={100}
        optional
      />
      <OrbitField label="Message">
        <TextArea name="message" maxLength={1200} rows={5} required />
      </OrbitField>
      <Button type="submit">Open email app</Button>
      {status && <Text role="status">{status}</Text>}
    </Box>
  );
}

function Catalog({ entries }: { entries: HTMLAnchorElement[] }) {
  return (
    <Grid
      templateColumns={{
        base: "1fr",
        sm: "repeat(2, 1fr)",
        lg: "repeat(3, 1fr)",
      }}
      gap="l"
    >
      {entries.map((a, i) => (
        <GridItem key={a.href}>
          <a href={a.href} className="block h-full w-full">
            <Box
              flexDirection="column"
              justifyContent="between"
              rowGap="xl"
              height="100%"
              minHeight={148}
              padding="xl"
              opacity={{ base: 1, hover: 0.8 }}
              backgroundColor="background-card"
              transitionProperty="common"
              transitionDuration="fast"
              ease="quickOut"
              cursor="pointer"
            >
              <Box alignItems="center" justifyContent="between">
                <Text monospace color="supporting">
                  {String(i + 1).padStart(2, "0")}
                </Text>
                <Box
                  color={{ base: "text-tertiary", hover: "text-primary" }}
                  transform={{ hover: "translate(3px, -3px)" }}
                  transitionProperty="common"
                  transitionDuration="fast"
                  ease="quickOut"
                >
                  <ArrowUpRight size={18} aria-hidden />
                </Box>
              </Box>
              <Box flexDirection="column" rowGap="s">
                <Text variant="heading-xxs" as="h3">
                  {label(a.querySelector("strong")) || label(a)}
                </Text>
                {a.querySelector("small") && (
                  <Text variant="body" color="supporting">
                    {label(a.querySelector("small"))}
                  </Text>
                )}
              </Box>
            </Box>
          </a>
        </GridItem>
      ))}
    </Grid>
  );
}

function Directory({ node }: { node: Element }) {
  const groups = Array.from(
    node.querySelectorAll<HTMLElement>(".directory-group"),
  );
  const categories = Array.from(
    node.querySelectorAll<HTMLElement>("[data-filter]"),
    (el) => ({ value: el.dataset.filter!, label: label(el) }),
  );
  const hash = location.hash.slice(1);
  const [category, pick] = useState(
    categories.some((c) => c.value === hash) ? hash : "all",
  );
  const [query, search] = useState(
    new URL(location.href).searchParams.get("q") || "",
  );
  function update(value: string, filter: string) {
    search(value);
    pick(filter);
    const url = new URL(location.href);
    if (value.trim()) url.searchParams.set("q", value);
    else url.searchParams.delete("q");
    url.hash = filter === "all" ? "" : filter;
    history.replaceState(null, "", url);
  }
  const matches = groups.flatMap((group) => {
    if (category !== "all" && group.dataset.category !== category) return [];
    const entries = anchors(group).filter((a) => {
      const key = [label(a), a.dataset.product, group.dataset.category]
        .join(" ")
        .toLowerCase();
      return query
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .every((q) => key.includes(q));
    });
    return entries.length ? [{ group, entries }] : [];
  });
  return (
    <Box flexDirection="column" rowGap="xl">
      {render(node.querySelector(".page-lede"))}
      <TextField
        type="search"
        aria-label="Search products"
        placeholder="Search products"
        value={query}
        clearable
        onChange={(e) => update(e.currentTarget.value, category)}
      />
      <Select
        aria-label="Category"
        value={category}
        options={categories}
        onChange={(value) => update(query, value)}
      />
      {matches.map(({ group, entries }) => (
        <Box
          key={group.id}
          as="section"
          id={group.id}
          flexDirection="column"
          rowGap="l"
        >
          <Text as="h2" variant="heading-xs">
            {categories.find((c) => c.value === group.id)?.label}{" "}
            {entries.length}
          </Text>
          <Catalog entries={entries} />
        </Box>
      ))}
      {!matches.length && <Text role="status">No products found.</Text>}
    </Box>
  );
}

// Plain text and links remain text and links, including long-form legal copy.
function inline(node: Element): ReactNode {
  return Array.from(node.childNodes, (part, i) => {
    if (part instanceof HTMLAnchorElement)
      return (
        <InlineLink key={i} href={part.href}>
          {label(part)}
        </InlineLink>
      );
    if (part instanceof HTMLElement && part.localName === "br")
      return <br key={i} />;
    if (part instanceof HTMLElement && part.localName === "code")
      return <code key={i}>{part.textContent}</code>;
    if (part instanceof HTMLElement && part.localName === "strong")
      return <strong key={i}>{part.textContent}</strong>;
    return part.textContent;
  });
}
function content(node: Element): ReactNode {
  return Array.from(node.childNodes, (child, i) => (
    <Fragment key={i}>
      {child instanceof Element ? (
        render(child)
      ) : child.textContent?.trim() ? (
        <Text>{child.textContent}</Text>
      ) : null}
    </Fragment>
  ));
}
function render(node: Element | null): ReactNode {
  if (!node) return null;
  if (node.matches(".opening")) return <Home node={node} />;
  if (node.matches(".connector")) return <Connector node={node} />;
  if (node.matches(".directory")) return <Directory node={node} />;
  if (node.matches("[data-contact]")) return <Contact node={node} />;
  if (node.matches("svg, .product-mark, [hidden], script")) return null;
  if (node.matches(".lines,.shelf-rail,.catalog-grid"))
    return <Catalog entries={anchors(node)} />;
  if (node.matches(".actions"))
    return (
      <Box gap="m" flexWrap="wrap">
        {actions(node)}
      </Box>
    );
  if (node instanceof HTMLAnchorElement) {
    if (node.matches(".action"))
      return (
        <Button
          variant={node.matches(".quiet") ? "secondary" : "default"}
          asChild
        >
          <a href={node.href}>{label(node)}</a>
        </Button>
      );
    if (node.matches(".line"))
      return (
        <Box flexDirection="column" rowGap="s">
          <InlineLink href={node.href}>
            {label(node.querySelector("strong")) || label(node)}
          </InlineLink>
          {node.querySelector("small") && (
            <Text color="supporting">{label(node.querySelector("small"))}</Text>
          )}
        </Box>
      );
    return link(node);
  }
  if (node.matches("h1"))
    return (
      <Text variant="heading-l" as="h1">
        {inline(node)}
      </Text>
    );
  if (node.matches("h2"))
    return (
      <Text variant="heading-xs" as="h2">
        {inline(node)}
      </Text>
    );
  if (node.matches("h3,h4"))
    return (
      <Text variant="heading-xxs" as="h3">
        {inline(node)}
      </Text>
    );
  if (node.matches(".eyebrow,small,time"))
    return (
      <Text color="supporting" monospace>
        {inline(node)}
      </Text>
    );
  if (node.matches("span,p,strong,b,blockquote"))
    return (
      <Text variant={node.matches(".lead") ? "heading-xxs" : "body"}>
        {inline(node)}
      </Text>
    );
  if (node.matches("pre"))
    return (
      <Box overflowWrap="anywhere">
        <Text monospace>{node.textContent}</Text>
      </Box>
    );
  if (node.matches("ol,ul"))
    return (
      <List ordered={node.matches("ol")}>
        {Array.from(node.children, (li, i) => (
          <ListItem key={i}>{content(li)}</ListItem>
        ))}
      </List>
    );
  if (node.matches("details"))
    return (
      <details>
        <summary>{label(node.querySelector("summary"))}</summary>
        {content(node)}
      </details>
    );
  if (node.matches("summary")) return null;
  if (node.matches("hr")) return <hr />;
  if (node.matches("br")) return <br />;
  if (
    node.children.length === 1 &&
    !node.id &&
    !Array.from(node.childNodes).some(
      (n) => n.nodeType === 3 && n.textContent?.trim(),
    )
  )
    return render(node.firstElementChild);
  return (
    <Box
      as={
        node.matches("section")
          ? "section"
          : node.matches("article")
            ? "article"
            : "div"
      }
      id={node.id || undefined}
      flexDirection="column"
      rowGap={node.matches("section,header") ? "xl" : "l"}
    >
      {content(node)}
    </Box>
  );
}

function Site() {
  const [dark, setDark] = useState(
    document.documentElement.classList.contains("dark"),
  );
  const sections = Array.from(
    footer.querySelectorAll(".footer-main>div"),
  ).filter((section) => section.querySelector("h2"));
  const nav = mainLinks.map((a) => (
    <SubnavItem key={a.href} active={a.pathname === location.pathname}>
      <a href={a.href}>{label(a)}</a>
    </SubnavItem>
  ));
  return (
    <Box
      as="main"
      id="main"
      data-orbit-docs=""
      flexDirection="column"
      width="100%"
      minWidth={0}
      maxWidth={840}
      overflowWrap="anywhere"
      marginHorizontal="auto"
      paddingHorizontal={{ base: "l", md: "3xl" }}
      paddingTop={{ base: "xl", md: "3xl" }}
      paddingBottom="5xl"
      rowGap="5xl"
    >
      <InteractionSounds />
      <Box as="header" flexDirection="column" rowGap="l">
        <Subnav label="Main">{nav}</Subnav>
        <Box gap="m" flexWrap="wrap">
          {account.map((a, i) => (
            <Button key={a.href} variant={i ? "secondary" : "default"} asChild>
              <a href={a.href}>{label(a)}</a>
            </Button>
          ))}
        </Box>
      </Box>
      {content(source)}
      <Box as="footer" flexDirection="column" rowGap="xl">
        <Grid
          templateColumns={{
            base: "1fr",
            sm: "repeat(2, 1fr)",
            lg: "repeat(3, 1fr)",
          }}
          gap="l"
        >
          {sections.map((section) => (
            <GridItem key={label(section.querySelector("h2"))}>
              <Box flexDirection="column" rowGap="s">
                <Text as="h2" variant="heading-xxs">
                  {label(section.querySelector("h2"))}
                </Text>
                {anchors(section).map(link)}
              </Box>
            </GridItem>
          ))}
        </Grid>
        <Box gap="m" flexWrap="wrap">
          {anchors(footer.querySelector(".footer-bottom")).map(link)}
          <Button
            variant="ghost"
            onClick={() => {
              const theme = dark ? "light" : "dark";
              setDark(!dark);
              document.documentElement.dataset.theme = theme;
              document.documentElement.classList.toggle("dark", !dark);
              try {
                localStorage.setItem("admetos.theme", theme);
              } catch {
                /* Device storage disabled. */
              }
            }}
          >
            {dark ? "Light mode" : "Dark mode"}
          </Button>
        </Box>
      </Box>
    </Box>
  );
}

const root = document.createElement("div");
mast.before(root);
flushSync(() => createRoot(root).render(<Site />));
if (root.childElementCount) {
  source.remove();
  mast.remove();
  footer.remove();
  if (location.hash)
    document.getElementById(location.hash.slice(1))?.scrollIntoView();
}
