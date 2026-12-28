import { realpathSync, statSync } from "node:fs";
import { extname, join, sep } from "node:path";
import { paths } from "./instance.ts";

// Serve only named runtime assets, including on direct daemon connections.
const scripts = new Map([
  ["/__bobber/chat.js", join(import.meta.dir, "browser", "chat.js")],
  ["/__bobber/mermaid.js", join(import.meta.dir, "..", "vendor", "mermaid-11.16.0", "mermaid.min.js")],
]);
const mediaPrefix = "/__bobber/media/";

export function viewAsset(name: string, path: string, method: string): Response | null {
  const script = scripts.get(path);
  if (!script && !path.startsWith(mediaPrefix)) return null;
  if (method !== "GET" && method !== "HEAD") {
    return new Response(null, { status: 405, headers: { allow: "GET, HEAD" } });
  }
  if (!script) return cachedImage(name, path.slice(mediaPrefix.length));
  return new Response(Bun.file(script), { headers: {
    "content-type": "text/javascript; charset=utf-8",
    "x-content-type-options": "nosniff",
    "cache-control": "no-cache",
  } });
}

const imageTypes = new Map([
  [".png", "image/png"], [".jpg", "image/jpeg"], [".jpeg", "image/jpeg"],
  [".webp", "image/webp"], [".gif", "image/gif"],
]);

// Only raster attachments in this instance's media cache are available to views.
function cachedImage(name: string, relative: string): Response {
  const missing = () => new Response("not found", { status: 404 });
  try {
    const parts = decodeURIComponent(relative).split("/");
    if (parts.some(p => !p || p.startsWith(".") || p.includes("\\"))) return missing();
    const root = join(realpathSync(paths(name).stateDir), "media");
    const path = realpathSync(join(root, ...parts));
    const type = imageTypes.get(extname(path).toLowerCase());
    if (!type || !path.startsWith(root + sep) || !statSync(path).isFile()) return missing();
    return new Response(Bun.file(path), { headers: {
      "content-type": type, "x-content-type-options": "nosniff",
      "cross-origin-resource-policy": "same-origin", "cache-control": "private, no-store",
    } });
  } catch {
    return missing();
  }
}
