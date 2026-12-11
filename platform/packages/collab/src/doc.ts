import * as Y from "yjs";

export type TopKind = "text" | "array" | "map" | "xml";

/**
 * Yjs does not record a top-level type's kind in an update: a document
 * loaded on the server holds untyped placeholders until someone calls
 * `getText`/`getArray`/`getMap`. This reads the kind from the content
 * (keys mean a map, strings a text, XML nodes a fragment, anything else an
 * array) and instantiates the type, so the server can read and restore
 * documents it never opened by name. A type with nothing live in it is left
 * untyped unless `hint` names its kind, so it is never fixed to the wrong one.
 */
export function topLevelTypes(doc: Y.Doc, hint?: ReadonlyMap<string, TopKind>): Map<string, TopKind> {
  const out = new Map<string, TopKind>();
  for (const [name, t] of [...doc.share]) {
    const found = kindOf(t);
    // An untyped type with nothing live in it says nothing: take the hint, or leave it untyped.
    if (found === "empty" && !hint?.has(name)) continue;
    const kind = found === "empty" ? hint!.get(name)! : found;
    out.set(name, kind);
    if (kind === "text") doc.getText(name);
    else if (kind === "map") doc.getMap(name);
    else if (kind === "xml") doc.getXmlFragment(name);
    else doc.getArray(name);
  }
  return out;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Yjs types its share map with YEvent<any>.
function kindOf(t: Y.AbstractType<any>): TopKind | "empty" {
  if (t instanceof Y.Text) return "text";
  if (t instanceof Y.XmlFragment) return "xml";
  if (t instanceof Y.Array) return "array";
  if (t instanceof Y.Map) return "map";
  if (t._map.size > 0) return "map";
  let live = false;
  for (let item = t._start; item; item = item.right) {
    const c = item.content;
    if (c instanceof Y.ContentDeleted) continue;
    live = true;
    if (c instanceof Y.ContentString || c instanceof Y.ContentFormat || c instanceof Y.ContentEmbed) return "text";
    if (c instanceof Y.ContentType && (c.type instanceof Y.XmlElement || c.type instanceof Y.XmlText)) return "xml";
  }
  return live ? "array" : "empty";
}

/** The document's top-level shared types as JSON (XML fragments as their XML string). */
export function docJSON(doc: Y.Doc): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, kind] of topLevelTypes(doc)) {
    out[name] =
      kind === "text" ? doc.getText(name).toString() : kind === "map" ? doc.getMap(name).toJSON() : kind === "xml" ? doc.getXmlFragment(name).toString() : doc.getArray(name).toJSON();
  }
  return out;
}

/**
 * Change `doc` to read like `old`, in one transaction. Every top-level type
 * of either document is restored; nested shared types come back as their
 * JSON (texts and XML keep their formatting).
 */
export function restoreInto(doc: Y.Doc, old: Y.Doc, origin: unknown): void {
  const oldKinds = topLevelTypes(old);
  const kinds = topLevelTypes(doc, oldKinds);
  // A name both documents know keeps the current document's kind; a name only the version had is brought back.
  for (const [name, kind] of oldKinds) if (!kinds.has(name)) kinds.set(name, kind);
  doc.transact(() => {
    for (const [name, kind] of kinds) {
      if (kind === "text") {
        const t = doc.getText(name);
        t.delete(0, t.length);
        if (old.share.has(name)) t.applyDelta(old.getText(name).toDelta());
      } else if (kind === "xml") {
        const f = doc.getXmlFragment(name);
        f.delete(0, f.length);
        if (old.share.has(name)) f.insert(0, old.getXmlFragment(name).toArray().map((n) => n.clone()) as (Y.XmlElement | Y.XmlText)[]);
      } else if (kind === "map") {
        const m = doc.getMap(name);
        const src = old.share.has(name) ? (old.getMap(name).toJSON() as Record<string, unknown>) : {};
        for (const k of [...m.keys()]) if (!(k in src)) m.delete(k);
        for (const [k, v] of Object.entries(src)) if (JSON.stringify(m.get(k) instanceof Y.AbstractType ? (m.get(k) as Y.AbstractType<unknown>).toJSON() : m.get(k)) !== JSON.stringify(v)) m.set(k, v);
      } else {
        const a = doc.getArray(name);
        a.delete(0, a.length);
        if (old.share.has(name)) a.insert(0, old.getArray(name).toJSON());
      }
    }
  }, origin);
}
