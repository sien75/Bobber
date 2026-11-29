// Model calls for router and super. Uses the OpenAI-compatible chat completions shape
// (POST {URL}/chat/completions), configured by env vars per role.

export interface ModelConfig {
  url: string;
  key: string;
  model: string;
}

export function modelConfig(role: "router" | "super"): ModelConfig | null {
  const p = role === "router" ? "BOBBER_ROUTER" : "BOBBER_SUPER";
  const url = process.env[`${p}_URL`];
  const model = process.env[`${p}_MODEL`];
  if (!url || !model) return null;
  return { url: url.replace(/\/+$/, ""), key: process.env[`${p}_KEY`] ?? "", model };
}

export async function chat(cfg: ModelConfig, system: string, user: string, timeoutMs = 120_000): Promise<string> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${cfg.url}/chat/completions`, {
      method: "POST",
      signal: ctrl.signal,
      headers: {
        "content-type": "application/json",
        ...(cfg.key ? { authorization: `Bearer ${cfg.key}` } : {}),
      },
      body: JSON.stringify({
        model: cfg.model,
        temperature: 0,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      }),
    });
    if (!res.ok) throw new Error(`model HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const data: any = await res.json();
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== "string") throw new Error("model returned no content");
    return content;
  } finally {
    clearTimeout(timer);
  }
}

/** Parse the first JSON object in a model reply (tolerates code fences / surrounding text). */
export function parseJsonObject(text: string): any {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const body = fenced ? fenced[1]! : text;
  const start = body.indexOf("{");
  if (start < 0) throw new Error("no JSON object in reply");
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < body.length; i++) {
    const c = body[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return JSON.parse(body.slice(start, i + 1));
    }
  }
  throw new Error("unterminated JSON object in reply");
}
