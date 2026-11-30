// Model calls for router and super.
// Supports OpenAI-compatible chat completions (router/super) plus System-1 decision models for router (jev / google).

export type RouterProtocol = "openai" | "jev" | "google";

export interface ModelConfig {
  url: string;
  key: string;
  model: string;
  protocol?: RouterProtocol;
}

export interface ChoiceResult {
  choice: string;
  probability: number;
  confidence: number;
  probabilities: Record<string, number>;
}

export function resolveRouterProtocol(url: string, model: string, explicit?: string): RouterProtocol {
  const norm = explicit?.trim().toLowerCase();
  if (norm) {
    if (norm === "openai") return "openai";
    if (norm === "jev" || norm === "systemone" || norm === "typesafe") return "jev";
    if (norm === "google" || norm === "gemini" || norm === "gemini-decision") return "google";
    throw new Error(`invalid BOBBER_ROUTER_PROTOCOL: ${explicit}`);
  }
  if (/\/decisions\/?$/i.test(url) || (/googleapis\.com/i.test(url) && /decision/i.test(model))) return "google";
  if (/\/systemone\/?$/i.test(url) || /(^|\/)jev\b/i.test(model)) return "jev";
  return "openai";
}

export function modelConfig(role: "router" | "super"): ModelConfig | null {
  const p = role === "router" ? "BOBBER_ROUTER" : "BOBBER_SUPER";
  const url = process.env[`${p}_URL`];
  const model = process.env[`${p}_MODEL`];
  if (!url || !model) return null;
  const cleanUrl = url.replace(/\/+$/, "");
  return {
    url: cleanUrl,
    key: process.env[`${p}_KEY`] ?? "",
    model,
    protocol: role === "router" ? resolveRouterProtocol(cleanUrl, model, process.env.BOBBER_ROUTER_PROTOCOL) : "openai",
  };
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

/**
 * Call a System-1 decision model (`jev` / `google`) with a closed-set `choice` question.
 */
export async function decideChoice(
  cfg: ModelConfig,
  state: string,
  instructions: string,
  criteria: Record<string, string>,
  timeoutMs = 60_000,
): Promise<ChoiceResult> {
  const proto = cfg.protocol ?? resolveRouterProtocol(cfg.url, cfg.model);
  let endpoint: string;
  if (proto === "google") {
    const base = cfg.url.replace(/\/openai\/?$/i, "").replace(/\/+$/, "");
    endpoint = /\/decisions$/i.test(base) ? base : `${base}/decisions`;
  } else if (proto === "jev") {
    const base = cfg.url.replace(/\/+$/, "");
    endpoint = /\/systemone$/i.test(base) ? base : `${base}/systemone`;
  } else {
    throw new Error("decideChoice requires jev or google protocol");
  }

  const questions = { next: { type: "choice", instructions, criteria } };
  const payload =
    proto === "google" ? { model: cfg.model, input: state, questions } : { model: cfg.model, state, questions };
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (cfg.key) {
    if (proto === "google") headers["x-goog-api-key"] = cfg.key;
    else headers.authorization = `Bearer ${cfg.key}`;
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(endpoint, {
      method: "POST",
      signal: ctrl.signal,
      headers,
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(`decision HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const data: any = await res.json();
    const ans = data?.answers?.next ?? data?.data?.answers?.next;
    const choice = ans?.choice ?? ans?.selected;
    if (typeof choice !== "string" || !choice) throw new Error("decision model returned no choice");
    const probabilities: Record<string, number> =
      ans?.probabilities && typeof ans.probabilities === "object" ? ans.probabilities : {};
    const probability = Number(probabilities[choice] ?? 0);
    const confidence = Number(ans?.confidence ?? probability);
    return { choice, probability, confidence, probabilities };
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
