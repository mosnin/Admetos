// Browser side of an isolated test receiver. Loaded on a .test HTTPS
// origin in the local harness. No app credential reaches this page.
import { takeFileAction } from "/sdk.js";
const grant = takeFileAction();
const status = document.querySelector("output");
const text = document.querySelector("textarea");
const save = document.querySelector("#save");
const back = document.querySelector("#return");
const post = async (action, body) => {
  const response = await fetch(action, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return response.ok ? response.json() : { status: response.status };
};
back.addEventListener("click", () => window.close());
const current = grant && (await post(location.pathname + "/open", { grant }));
if (!current?.session) status.textContent = "Access unavailable";
else {
  document.querySelector("h1").textContent = current.name;
  status.textContent = "Selected version opened";
  if (current.body !== undefined) {
    text.hidden = false;
    text.value = current.body;
    save.hidden = false;
    save.onclick = async () => {
      save.disabled = true;
      const result = await post("/revise/save", { session: current.session, text: text.value });
      status.textContent =
        result.status === 409 ? "Review the new version in Files" : result.saved ? "New version saved" : "Access unavailable";
      save.disabled = false;
    };
  } else {
    document.querySelector("#digest").textContent = current.digest;
  }
}
