// Synthetic host. Only bundled into the isolated browser test, never the
// deployed iframe. No server connection, host tools, links or user data.
import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";

const frame = document.querySelector("iframe");
const bridge = new AppBridge(null, { name: "Admetos test host", version: "1.0.0" }, {}, {
  hostContext: { theme: "light", displayMode: "inline" },
});
const reports = [];
addEventListener("message", event => {
  if (event.source === frame.contentWindow) reports.push(event.data);
});
bridge.onsizechange = ({ height }) => { frame.height = String(Math.ceil(height)); };
const started = new Promise(resolve => { bridge.oninitialized = () => resolve(true); });
window.directory = async (action, value) => {
  switch (action) {
    case "load": {
      const target = frame.contentWindow;
      await bridge.connect(new PostMessageTransport(target, target));
      frame.srcdoc = value;
      return Promise.race([started, new Promise(resolve => setTimeout(() => resolve(false), 6000))]);
    }
    case "input": return bridge.sendToolInput({ arguments: value });
    case "result": return bridge.sendToolResult(value);
    case "theme": return bridge.setHostContext({ theme: value, displayMode: "inline" });
    case "cancel": return bridge.sendToolCancelled({ reason: "local cancellation" });
    case "reports": return reports;
    case "close": return bridge.teardownResource({ reason: "local teardown" });
    default: throw Error("No such test action");
  }
};
