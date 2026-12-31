import { posix } from "node:path";
import type { Plugin, Rollup } from "vite";

// A browser can cache a failed dynamic import for the lifetime of the
// document. Give the next user-initiated attempt a new module identity,
// without reloading the signed-in shell or losing work in other panels.
function opensViews(context: Rollup.PluginContext, id: string) {
  return context.getModuleInfo(id)?.importedIds.some((source) => source.endsWith("/src/pages/files/deferred.tsx"));
}

export function filesViewImports(): Plugin {
  return {
    name: "admetos:files-view-imports",
    apply: "build",
    renderDynamicImport({ moduleId, targetModuleId, chunk, targetChunk, format }) {
      if (format !== "es" || !targetChunk || !targetModuleId?.includes("/src/pages/files/") || !opensViews(this, moduleId)) return null;
      // Rollup supplies both final paths (including hash placeholders).
      // Keep the original literal import for Vite preloading, tree shaking
      // and the manifest. Never derive executable URLs from error messages.
      const path = posix.relative(posix.dirname(chunk.fileName), targetChunk.fileName);
      return { left: "__admetosFilesView(() => import(", right: `), ${JSON.stringify("./" + path)})` };
    },
    outro(chunk) {
      if (!chunk.moduleIds.some((id) => opensViews(this, id))) return "";
      // Only counts of rejected module loads live here. No timers or
      // background retries. A successful URL stays in the module cache.
      return `
        const __filesFailures = new Map();
        function __admetosFilesView(open, path) {
          const attempt = __filesFailures.get(path) || 0;
          const request = attempt ? import(path + "?files-retry=" + attempt) : open();
          return request.catch(error => {
            __filesFailures.set(path, attempt + 1);
            throw error;
          });
        }
      `;
    },
  };
}
