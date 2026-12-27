// Each case comes from the same ordered sequence against the installed Job Desk starter.
function setupFirstRead({ $, assets, el, set, homeOf, count }) {
  const { cases, app, jobs, home } = JSON.parse(assets["evidence/first-read.json"]);
  const selector = $("read-case");
  const [a, b] = jobs;
  if (!jobs.every(i => homeOf("org_test0001", "urn:admetos:" + app + ":job:" + i) === home))
    throw new Error("Job addresses differ from the installed trial");
  const messages = new Map([
    ["current", ["No change", "The verified caller can read job " + a + ". Only the job URN, state and version leave the product."]],
    ["other job", ["Request the other job", "Jobs " + a + " and " + b + " share home " + count(home) + ". Their URNs select distinct rows."]],
    ["other workspace", ["Select a second workspace", "An authorized person in a second workspace gets that workspace’s own job with the same URN."]],
    ["updated before capture", ["Update before the lookup", "The product sees version 4 when it reads the current row and permission together."]],
    ["update after capture", ["Update just after the lookup", "Version 5 arrived after the read transaction. The caller still sees the captured version."]],
    ["next read", ["Read again after the update", "The next authorized request can see version 5."]],
    ["early withdrawal", ["Withdraw before entry", "The service denies entry before it asks for the job."]],
    ["withdrawal before capture", ["Withdraw before the lookup", "The first check passed. The product checks again inside the transaction and returns a tool refusal without reading the job."]],
    ["withdrawal after capture", ["Withdraw just after the lookup", "The authorized observation already happened. A later change cannot recall it."]],
    ["withdrawn", ["Read again after withdrawal", "The next request observes the withdrawal. There is no job lookup."]],
    ["absent", ["Remove the requested job", "The lookup ran under valid permission and found no job. The service returns a not_found refusal."]],
    ["wrong job", ["Return a different job", "The returned URN belongs to the other job at this home. The service withholds the row."]],
    ["wrong lifetime", ["Return an earlier installation", "The source row belongs to another installation. The service withholds it even though the URN matches."]],
    ["wrong workspace", ["Return another workspace’s row", "A valid URN is insufficient. The source workspace must match too."]],
    ["invalid version", ["Return an invalid version", "Version zero is outside the product contract. The caller receives no data."]],
    ["refreshed before capture", ["Refresh the grant before lookup", "The same installation now has a new grant revision. The handler refuses the earlier authorization."]],
  ]);
  for (const [key] of cases) {
    const option = el("option", messages.get(key)[0]);
    option.value = key;
    selector.append(option);
  }
  function show() {
    const [key, http, service, hits, version] = cases[selector.selectedIndex];
    set("read-rows", hits);
    set("read-http", http);
    set("read-outcome", service);
    set("read-version", version ?? "None");
    set("read-explanation", messages.get(key)[1]);
  }
  selector.value = "withdrawal before capture";
  selector.addEventListener("change", show);
  show();
}
