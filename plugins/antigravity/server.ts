import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const APP_URI = "ui://bobber/app.html";
const GATEWAY_ORIGIN = process.env.BOBBER_GATEWAY_ORIGIN || "http://127.0.0.1:7500";

async function isGatewayUp(): Promise<boolean> {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 400);
    const res = await fetch(`${GATEWAY_ORIGIN}/`, { signal: ctrl.signal });
    clearTimeout(timer);
    return res.ok;
  } catch {
    return false;
  }
}

async function renderAppHtml(): Promise<string> {
  const up = await isGatewayUp();
  const tpl = readFileSync(join(HERE, "app.html"), "utf8");
  return tpl
    .replace("__INITIAL_FRAME_ATTR__", up ? `src="${GATEWAY_ORIGIN}/hub"` : "hidden")
    .replace("__INITIAL_OFFLINE_ATTR__", up ? "hidden" : "");
}

function send(msg: Record<string, unknown>) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

const TOOLS = [
  {
    name: "open_bobber",
    title: "Bobber",
    description: "Open the Bobber global dashboard or a specific group detail view.",
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Optional gateway path, e.g. /hub or /group/<instance>/<groupId>",
        },
      },
    },
    _meta: {
      ui: { resourceUri: APP_URI },
      "com.google.antigravity/ui": {
        entrypoints: [
          { type: "aux_pane", title: "Bobber", hideFloatingComposer: true },
          { type: "global", title: "Bobber" },
        ],
      },
    },
  },
  {
    name: "check_gateway",
    title: "Check Bobber gateway status",
    description: "Check whether the local Bobber gateway is reachable.",
    inputSchema: { type: "object", properties: {} },
    _meta: {
      ui: { visibility: ["app"] },
    },
  },
];

const RESOURCES = [
  {
    uri: APP_URI,
    name: "Bobber Dashboard",
    description: "Embedded Bobber gateway dashboard and group detail monitor.",
    mimeType: "text/html;profile=mcp-app",
    _meta: {
      ui: {
        prefersBorder: false,
        csp: {
          frameDomains: [GATEWAY_ORIGIN, "http://localhost:7500"],
          connectDomains: [GATEWAY_ORIGIN, "http://localhost:7500"],
        },
      },
    },
  },
];

async function handleRequest(req: any) {
  const { id, method, params } = req;
  if (method === "notifications/initialized" || method === "notifications/cancelled") {
    return;
  }
  if (id === undefined || id === null) return;

  try {
    if (method === "initialize") {
      send({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: params?.protocolVersion || "2025-03-26",
          capabilities: { tools: {}, resources: {} },
          serverInfo: { name: "bobber-app", version: "0.1.0" },
        },
      });
      return;
    }
    if (method === "ping") {
      send({ jsonrpc: "2.0", id, result: {} });
      return;
    }
    if (method === "tools/list") {
      send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
      return;
    }
    if (method === "resources/list") {
      send({ jsonrpc: "2.0", id, result: { resources: RESOURCES } });
      return;
    }
    if (method === "resources/read") {
      const uri = params?.uri;
      if (uri !== APP_URI) {
        send({ jsonrpc: "2.0", id, error: { code: -32602, message: `Unknown resource: ${uri}` } });
        return;
      }
      const htmlText = await renderAppHtml();
      send({
        jsonrpc: "2.0",
        id,
        result: {
          contents: [
            {
              uri: APP_URI,
              mimeType: "text/html;profile=mcp-app",
              text: htmlText,
              _meta: RESOURCES[0]!._meta,
            },
          ],
        },
      });
      return;
    }
    if (method === "tools/call") {
      const name = params?.name;
      const args = params?.arguments || {};
      if (name === "open_bobber") {
        const path = typeof args.path === "string" && args.path ? args.path : "/hub";
        send({
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: `Opened Bobber at ${GATEWAY_ORIGIN}${path}` }],
            structuredContent: { path, gatewayOrigin: GATEWAY_ORIGIN },
          },
        });
        return;
      }
      if (name === "check_gateway") {
        const up = await isGatewayUp();
        send({
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: up ? "up" : "down" }],
            structuredContent: { up, gatewayOrigin: GATEWAY_ORIGIN },
          },
        });
        return;
      }
      send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Unknown tool: ${name}` } });
      return;
    }
    send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
  } catch (err) {
    send({ jsonrpc: "2.0", id, error: { code: -32603, message: String(err) } });
  }
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buffer += chunk;
  let nl: number;
  while ((nl = buffer.indexOf("\n")) !== -1) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (!line) continue;
    try {
      const req = JSON.parse(line);
      void handleRequest(req);
    } catch {}
  }
});
