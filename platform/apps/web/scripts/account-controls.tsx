// The server owns the forms, hidden OAuth fields, return URLs and authorization.
// Mount the Apollo components in place. No token or credential is sent by this script.
import { createPortal, flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { ComponentProps, ReactNode } from "react";
import {
  AppDirectory,
  Badge,
  Bot,
  Checkbox,
  CircleCheck,
  Code,
  DataTable,
  Dialog,
  EmptyState,
  FolderOpen,
  Grid2x2,
  House,
  IconButton,
  ChevronRight,
  InteractionSounds,
  Layers2,
  Activity,
  SectionHead,
  SegmentedControl,
  Select,
  ShieldCheck,
  StatCard,
  TextField,
  User,
  WorkspaceButton,
  WorkspaceShell,
  type AppCategory,
  type DataColumn,
  type DataRow,
  type DirectoryApp,
  type ShellGroup,
} from "../.apollo/build/controls";

const text = (node?: Element | null) => node?.textContent?.trim() ?? "";
const go = (url: string) => window.location.assign(url);

function native(node?: Element | null) {
  if (!node) return null;
  return (
    <div
      ref={(el) => {
        if (el && node.parentNode !== el) el.append(node);
      }}
    />
  );
}

// Use portals so browser form submission, Turnstile, downloads and the native
// form validation of the original pages keep working without a second API.
function mount(main: HTMLElement, auth: boolean) {
  const portals: ReactNode[] = [];
  const footer: ReactNode[] = [];
  function replace(node: Element, value: ReactNode, inline = false) {
    const host = document.createElement(inline ? "span" : "div");
    node.replaceWith(host);
    portals.push(createPortal(value, host));
  }

  const picker = main.querySelector<HTMLSelectElement>(
    "form.space-picker select[name=org]",
  );
  const choices =
    picker && picker.form
      ? Array.from(picker.options, (option) => {
          const url = new URL(picker.form!.action);
          url.searchParams.set("org", option.value);
          return { name: option.text, url: url.href };
        })
      : [];
  if (choices.length) picker?.form?.remove();
  const catalog = main.querySelector("#product-list");
  const access = catalog
    ? main.querySelector<HTMLAnchorElement>(".ui-vh-act a")
    : null;
  if (access) access.remove();
  const heading = main.querySelector(":scope > h1");
  const description = heading?.nextElementSibling?.matches(
    "p:not([role]):not(:has(a,button))",
  )
    ? heading.nextElementSibling
    : null;
  const title = text(heading) || document.title;
  const intro = text(description);
  if (auth) {
    heading?.remove();
    description?.remove();
  }

  for (const field of main.querySelectorAll<HTMLInputElement>(
    "input:not([type=hidden])",
  )) {
    if (field.closest(".cf-turnstile,.product-search")) continue;
    const label = field.labels?.[0];
    const props = {
      id: field.id || undefined,
      name: field.name || undefined,
      required: field.required,
      disabled: field.disabled,
      readOnly: field.readOnly,
      "aria-label": field.getAttribute("aria-label") ?? undefined,
      "aria-describedby": field.getAttribute("aria-describedby") ?? undefined,
    };
    if (field.type === "checkbox") {
      if (label?.querySelector("a,button,select,textarea")) continue;
      replace(
        label?.contains(field) ? label : field,
        <Checkbox
          {...props}
          label={text(label) || undefined}
          defaultChecked={field.checked}
          value={field.value}
        />,
        true,
      );
      if (label && !label.contains(field)) label.remove();
      continue;
    }
    if (
      ![
        "text",
        "password",
        "email",
        "tel",
        "number",
        "url",
        "search",
        "date",
        "datetime-local",
      ].includes(field.type)
    )
      continue;
    const formLabel = text(label);
    if (label?.contains(field)) continue;
    if (label?.nextElementSibling?.localName === "br")
      label.nextElementSibling.remove();
    label?.remove();
    const error =
      field.getAttribute("aria-invalid") === "true"
        ? main.querySelector("#error")
        : null;
    const invalid = text(error);
    if (error && invalid) error.remove();
    const inputMode = field.inputMode as ComponentProps<"input">["inputMode"];
    const input = (
      <TextField
        {...props}
        label={formLabel || undefined}
        type={field.type}
        error={invalid || undefined}
        pattern={field.pattern || undefined}
        defaultValue={field.value}
        autoComplete={field.autocomplete || undefined}
        autoCapitalize={field.autocapitalize || undefined}
        inputMode={inputMode || undefined}
        placeholder={field.placeholder || undefined}
        spellCheck={field.spellcheck}
        min={field.min || undefined}
        max={field.max || undefined}
        step={field.step || undefined}
        maxLength={field.maxLength < 0 ? undefined : field.maxLength}
        minLength={field.minLength < 0 ? undefined : field.minLength}
      />
    );
    const parent = field.parentElement;
    replace(
      parent?.matches("p, .ui-field") &&
        parent.children.length === 1 &&
        !text(parent)
        ? parent
        : field,
      input,
    );
  }

  for (const field of main.querySelectorAll<HTMLSelectElement>("select")) {
    if (
      field.multiple ||
      field.hasAttribute("data-autosubmit") ||
      field.querySelector("optgroup")
    )
      continue;
    const label = field.labels?.[0];
    if (label?.contains(field)) continue;
    const options = Array.from(field.options, (item) => ({
      label: item.text,
      value: item.value,
      disabled: item.disabled,
    }));
    replace(
      field,
      <Select
        options={options}
        defaultValue={field.value}
        id={field.id || undefined}
        name={field.name}
        label={text(label) || undefined}
        disabled={field.disabled}
        required={field.required}
        aria-label={field.getAttribute("aria-label") || undefined}
      />,
    );
    label?.remove();
  }

  for (const button of main.querySelectorAll<HTMLButtonElement>("button")) {
    const form = button.form;
    if (!form || button.type !== "submit" || button.closest(".cf-turnstile"))
      continue;
    const danger = button.hasAttribute("data-destructive");
    const secondary =
      button.value === "false" ||
      button.closest("li,details") ||
      form.action.endsWith("/resend") ||
      form.action.endsWith("/google");
    const primary = button.hasAttribute("data-primary") || (auth && !secondary);
    const inFoot =
      auth && !button.closest("li,details") && !form.action.endsWith("/google");
    if (inFoot && !form.id)
      form.id = "account-form-" + Array.from(document.forms).indexOf(form);
    const action = (
      <WorkspaceButton
        type="submit"
        key={footer.length}
        variant={danger ? "destructive" : primary ? "primary" : "secondary"}
        form={inFoot ? form.id : undefined}
        name={button.name || undefined}
        value={button.value}
        disabled={button.disabled}
        formAction={button.getAttribute("formaction") || undefined}
        formMethod={button.getAttribute("formmethod") || undefined}
        formNoValidate={button.formNoValidate}
        aria-label={button.getAttribute("aria-label") || undefined}
      >
        {text(button)}
      </WorkspaceButton>
    );
    if (inFoot) {
      if (primary) footer.push(action);
      else footer.unshift(action);
      button.remove();
    } else replace(button, action, true);
  }
  for (const link of main.querySelectorAll<HTMLAnchorElement>(
    auth ? "a[href]" : "a.ui-btn, .ui-row-act a, a.ui-crumb,.ui-foot a",
  )) {
    if (link.closest(".ui-row-link,.cf-turnstile")) continue;
    const action = (
      <WorkspaceButton
        asChild
        variant={link.hasAttribute("data-primary") ? "primary" : "ghost"}
      >
        <a
          href={link.href}
          aria-label={link.getAttribute("aria-label") || undefined}
        >
          {text(link)}
        </a>
      </WorkspaceButton>
    );
    if (link.hasAttribute("data-back")) {
      footer.unshift(action);
      link.remove();
    } else replace(link, action, true);
  }

  if (auth)
    return (
      <>
        <Dialog
          open
          title={title}
          description={intro || undefined}
          size="sm"
          closeButton={false}
          closeOnBackdrop={false}
          footer={footer.length ? footer : undefined}
        >
          {native(main)}
        </Dialog>
        {portals}
      </>
    );

  const rail = document.querySelector<HTMLElement>(".ad-rail");
  const items = rail?.querySelector<HTMLElement>('[role="navigation"]');
  if (!rail || !items)
    return (
      <>
        {native(main)}
        {portals}
      </>
    );
  const icons = {
    overview: House,
    files: FolderOpen,
    products: Grid2x2,
    team: Layers2,
    agents: Bot,
    approvals: CircleCheck,
    activity: Activity,
    person: User,
    shield: ShieldCheck,
    key: Code,
  };
  const groups: ShellGroup[] = [];
  const links = new Map<string, string>();
  let active = "";
  for (const item of items.children) {
    if (item instanceof HTMLAnchorElement) {
      const id = item.querySelector<HTMLElement>("[data-symbol]")?.dataset
        .symbol as keyof typeof icons;
      const label = text(item);
      links.set(label, item.href);
      if (item.hasAttribute("aria-current")) active = label;
      groups.at(-1)?.items.push({ label, icon: icons[id] ?? House });
    } else groups.push({ label: text(item), items: [] });
  }
  const workspace =
    text(rail.querySelector(".ad-space > span:not([aria-hidden])")) ||
    "Admetos";
  const exit = rail.querySelector<HTMLFormElement>('form[action="/logout"]');
  const nav = groups.shift()?.items ?? [];
  if (access) {
    links.set(text(access), access.href);
    groups.push({
      label: "Products",
      items: [{ label: text(access), icon: ShieldCheck }],
    });
  }
  if (choices.length) {
    groups.push({
      label: "Switch workspace",
      items: choices.map(({ name, url }, i) => {
        let label = name;
        if (
          links.has(label) ||
          [
            "Members",
            "Profile",
            "Permissions",
            "Billing",
            "New chat",
            "Log out",
          ].includes(label)
        )
          label = `${name} (${i + 1})`;
        links.set(label, url);
        return { label, icon: Layers2 };
      }),
    });
  }
  if (exit) {
    exit.hidden = true;
    main.append(exit);
  }
  rail.remove();
  main.querySelector(":scope > .bar")?.remove();
  main.className = "ui-as-page";
  main.querySelector(".ui-vt")?.classList.add("ui-as-page-title");
  main.querySelector(".ui-vs")?.classList.add("ui-as-page-sub");
  for (const panel of main.querySelectorAll(".ui-panel")) {
    const label = panel.querySelector(":scope > .ui-panel-h");
    if (!label) continue;
    const count = label.querySelector(".ui-count");
    const note = text(count);
    count?.remove();
    panel.setAttribute("data-heading", text(label));
    if (
      panel.querySelector(":scope > .ui-card > .ui-rows > .ui-row") &&
      !panel.querySelector(".ui-consent")
    ) {
      panel.setAttribute("aria-label", text(label));
      panel.removeAttribute("aria-labelledby");
      label.remove();
      continue;
    }
    replace(
      label,
      <div id={label.id}>
        <SectionHead
          title={text(label)}
          right={note ? <Badge>{note}</Badge> : undefined}
        />
      </div>,
    );
  }
  for (const entry of main.querySelectorAll(".ui-kpi")) {
    replace(
      entry,
      <StatCard
        label={text(entry.querySelector("dt"))}
        value={text(entry.querySelector(".ui-kpi-v"))}
        changeLabel={text(entry.querySelector("small"))}
        href={entry.querySelector<HTMLAnchorElement>("a")?.href}
      />,
    );
  }
  for (const node of main.querySelectorAll(".ui-empty")) {
    const line = node.querySelector("p");
    if (!line) continue;
    const label = text(line);
    line.remove();
    const holder = document.createElement("div");
    holder.append(...node.childNodes);
    replace(node, <EmptyState bare title={label} action={native(holder)} />);
  }
  for (const segment of main.querySelectorAll(".ui-seg,.ui-tabs")) {
    if (
      segment.closest(".catalog-filters") &&
      main.querySelector("#product-list")
    )
      continue;
    const options = Array.from(segment.children, (child) => ({
      label: text(child),
      value: child instanceof HTMLAnchorElement ? child.href : location.href,
    }));
    const index = Array.from(segment.children).findIndex(
      (child) => child.getAttribute("aria-current") === "page",
    );
    replace(
      segment,
      <SegmentedControl
        options={options}
        aria-label={segment.getAttribute("aria-label") ?? "View"}
        value={options[Math.max(index, 0)]?.value}
        onChange={go}
        kind="tabs"
      />,
    );
  }

  for (const rows of main.querySelectorAll(".ui-rows")) {
    const records = Array.from(rows.querySelectorAll(":scope > .ui-row"));
    if (!records.length || records.length !== rows.children.length) continue;
    const section = rows.closest(".ui-panel");
    const caption =
      rows.getAttribute("aria-label") ||
      section?.getAttribute("data-heading") ||
      text(main.querySelector(".ui-vt")) ||
      document.title;
    const values: DataRow[] = records.map((record, index) => {
      const name = text(record.querySelector(".ui-row-link,.ui-row-title"));
      const meta = text(record.querySelector(".ui-row-meta"));
      const state = text(record.querySelector(".ui-row-val"));
      const actions = record.querySelector(".ui-row-act");
      const open = record.querySelector<HTMLAnchorElement>("a.ui-row-link");
      const hasActions = !!(open || actions);
      const logo = (
        <span data-record={index}>
          {hasActions ? (
            <Dialog
              title={name}
              size="sm"
              description={meta || state || undefined}
              trigger={
                <IconButton
                  label={`Actions for ${name}`}
                  icon={<ChevronRight />}
                />
              }
              footer={
                open ? (
                  <WorkspaceButton asChild>
                    <a href={open.href}>Open</a>
                  </WorkspaceButton>
                ) : undefined
              }
            >
              {native(actions)}
            </Dialog>
          ) : (
            <Activity />
          )}
        </span>
      );
      return { id: String(index), name, logo, details: meta, state };
    });
    const columns: DataColumn[] = [
      { key: "name", label: "Name", type: "title" },
    ];
    if (values.some((x) => x.details))
      columns.push({ key: "details", label: "Details" });
    if (values.some((x) => x.state))
      columns.push({ key: "state", label: "Status" });
    replace(
      rows,
      <div
        className="contents"
        onClickCapture={(e) => {
          const target = e.target;
          if (
            !(target instanceof Element) ||
            target.closest("button,input,a,dialog,[role=checkbox]")
          )
            return;
          const row = target
            .closest("tr")
            ?.querySelector<HTMLElement>("[data-record]");
          if (!row) return;
          const link =
            records[
              Number(row.dataset.record)
            ]?.querySelector<HTMLAnchorElement>("a.ui-row-link");
          if (link) go(link.href);
          else row.querySelector("button")?.click();
        }}
      >
        <DataTable
          editable={false}
          title={caption}
          columns={columns}
          rows={values}
        />
      </div>,
    );
  }

  if (catalog) {
    const byName = new Map<string, string>();
    const apps: DirectoryApp[] = [];
    const categories: AppCategory[] = [
      { id: "essentials", label: "Products", icon: <Grid2x2 /> },
    ];
    for (const card of catalog.querySelectorAll<HTMLAnchorElement>(
      "a[data-product]",
    )) {
      const category = card.dataset.category || "Applications";
      const name = text(card.querySelector("strong"));
      byName.set(name, card.href);
      if (!categories.some((c) => c.id === category))
        categories.push({ id: category, label: category, icon: <Layers2 /> });
      apps.push({
        id: card.dataset.product!,
        name,
        description: text(card.querySelector(".product-info > span")),
        vendor: "Admetos",
        categories: [category],
        connected: card.dataset.installed === "true",
        essential: true,
        logo: native(card.querySelector(":scope > :first-child")),
      });
    }
    // The sample toggle is local. Always open the real consent or management
    // page before changing access and never show an unconfirmed connection.
    replace(
      catalog,
      <div
        className="contents"
        onClickCapture={(event) => {
          const node = event.target;
          if (!(node instanceof Element)) return;
          if (node.closest(".ui-adc__link")) {
            event.preventDefault();
            event.stopPropagation();
            go(access?.href || "/dashboard/workspaces");
            return;
          }
          const row = node.closest(".ui-adc__app");
          if (!row) return;
          const href = byName.get(
            text(row.querySelector(".ui-adc__name-text")),
          );
          if (href) {
            event.preventDefault();
            event.stopPropagation();
            go(href);
          }
        }}
      >
        <AppDirectory
          apps={apps}
          categories={categories}
          title="Products"
          subtitle={text(main.querySelector(".ui-vs"))}
          onToggle={(app) => {
            const href = byName.get(app.name);
            if (href) go(href);
          }}
        />
      </div>,
    );
    main.querySelector(".ui-vt")?.remove();
    main.querySelector(".ui-vs")?.remove();
    main.querySelector(".catalog-filters")?.remove();
  }
  links.set("Profile", "/account");
  links.set("Members", "/dashboard/workspaces");
  links.set("Permissions", "/account#security");
  links.set("Billing", "/dashboard#usage");
  links.set("New chat", "/dashboard/work?fileWork=open");
  const navigate = (label: string) => {
    if (label === "Log out") exit?.requestSubmit();
    const href = links.get(label);
    if (href) go(href);
  };
  return (
    <div
      className="contents"
      onClickCapture={(e) => {
        if (!(e.target instanceof Element)) return;
        const menu = e.target.closest(".ui-dmc__item");
        if (menu && text(menu) === "Log out") exit?.requestSubmit();
      }}
    >
      <WorkspaceShell
        workspace={workspace}
        workspaceMeta="Admetos"
        user={{ name: "My account", email: "" }}
        projects={[]}
        groups={groups}
        nav={nav}
        active={active}
        defaultPanelOpen={false}
        sideCards={false}
        onNavigate={navigate}
      >
        {native(main)}
      </WorkspaceShell>
      {portals}
    </div>
  );
}

const main = document.querySelector<HTMLElement>("#main");
if (main) {
  const root = document.createElement("div");
  root.className = "h-dvh";
  document.body.append(root);
  const auth = document.body.dataset.layout === "auth";
  const app = mount(main, auth);
  flushSync(() =>
    createRoot(root).render(
      <>
        <InteractionSounds />
        {app}
      </>,
    ),
  );
}
