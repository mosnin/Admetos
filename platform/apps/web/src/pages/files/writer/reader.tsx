import { useCallback } from "react";
import { DOMSerializer, type Node as Doc } from "prosemirror-model";
import { ReviewPaper } from "../review";
import { checkDocument, paper } from "./model";
import "./writer.css";
const docs = new WeakMap<HTMLElement, Doc>();
const render = (doc: Doc) => DOMSerializer.fromSchema(paper).serializeFragment(checkDocument(doc).content);
export function printDocument(el: HTMLElement) {
  const source = docs.get(el);
  if (!source) throw Error();
  const article = document.createElement("article");
  article.className = "writer-page";
  article.append(render(source));
  return article;
}
export default function Reader({ doc }: { doc: Doc }) {
  const mount = useCallback(
    (el: HTMLElement) => {
      el.replaceChildren(render(doc));
      docs.set(el, doc);
      return () => {
        docs.delete(el);
        el.replaceChildren();
      };
    },
    [doc],
  );
  return <ReviewPaper mount={mount} />;
}
