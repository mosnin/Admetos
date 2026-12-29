/** Issue through preview and explicit confirmation on disposable fixtures. */
export async function issueFixedReads(org: string, readList: string,
  submit: (path: "/mcp-keys/reads", form: URLSearchParams) => Promise<string>, readGrantLimit?: number, readInputs?: string, oncePerTool?: true, issueTogether?: true) {
  const path = "/mcp-keys/reads";
  const review = await submit(path, new URLSearchParams({
    intent: "preview", name: "Disposable fixed reads", org, minutes: "15", readList,
    ...(readGrantLimit === undefined ? {} : { readGrantLimit: String(readGrantLimit) }),
    ...(readInputs === undefined ? {} : { readInputs }), ...(oncePerTool && { oncePerTool: "yes" }),
    ...(issueTogether && { issueTogether: "yes" }),
  }));
  const form = new URLSearchParams({ intent: "issue", confirm: "yes" });
  for (const [, field, value] of review.matchAll(/type="hidden" name="([^"]+)" value="([^"]+)"/g)) {
    form.append(field!, value!.replaceAll("&quot;", '"').replaceAll("&amp;", "&"));
  }
  if (form.get("readGrantLimit") !== (readGrantLimit === undefined ? null : String(readGrantLimit))) throw Error("Unexpected grant limit");
  if (form.get("oncePerTool") !== (oncePerTool ? "yes" : null)) throw Error("Unexpected ticket rule");
  if (form.get("issueTogether") !== (issueTogether ? "yes" : null)) throw Error("Unexpected ticket group");
  if (form.has("inputReview") !== !!readInputs || form.has("readInputs")) throw Error("Unexpected input approval");
  if (form.get("readList") !== readList || !form.has("stamp") || review.includes("amk_")) throw Error("Unexpected key review");
  const html = await submit(path, form);
  const key = /value="(amk_[A-Za-z0-9]+)"/.exec(html)?.[1];
  if (!key) throw Error("Missing fixed read key");
  return key;
}
