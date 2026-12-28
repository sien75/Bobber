// Minimal ACP (Agent Client Protocol) client over stdio JSON-RPC.
// Bobber is the client: it starts the agent process, opens one long-lived session and sends prompts.
import { spawn, type ChildProcess } from "node:child_process";
import { createWriteStream, readFileSync, type WriteStream } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { killProcessGroup } from "./instance.ts";
import { normalizeUsage, type TokenUsage } from "./llm.ts";

const VERSION: string = JSON.parse(readFileSync(join(import.meta.dir, "..", "package.json"), "utf8")).version;

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void; touch?: () => void };

export interface AcpOptions {
  cmd: string; // shell command, e.g. "agy acp"
  cwd: string;
  env: Record<string, string>;
  logFile: string;
  model?: string;
  configOptions?: Record<string, string>;
  requestTimeoutMs?: number;
  promptTimeoutMs?: number;
}

export class AcpAgent {
  private proc: ChildProcess | null = null;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private sessionId: string | null = null;
  private buffer = "";
  private finalBuffer = "";
  private turnUsage: TokenUsage | null = null;
  private log: WriteStream;
  private exited = false;
  private exitError: Error | null = null;

  constructor(private opts: AcpOptions) {
    this.log = createWriteStream(opts.logFile, { flags: "a" });
  }

  get alive(): boolean {
    return !!this.proc && !this.exited;
  }

  private logLine(s: string) {
    if (!this.log.writableEnded && !this.log.destroyed) {
      this.log.write(`[${new Date().toISOString()}] ${s}\n`);
    }
  }

  async start(savedId?: string): Promise<{ sessionId: string; restored: boolean }> {
    this.logLine(`starting: ${this.opts.cmd} (cwd=${this.opts.cwd})`);
    const proc = spawn("sh", ["-c", this.opts.cmd], {
      cwd: this.opts.cwd,
      detached: true,
      env: { ...process.env, ...this.opts.env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.proc = proc;
    proc.stderr!.on("data", (d) => this.log.write(d));
    proc.on("exit", (code, signal) => {
      this.exited = true;
      this.exitError = new Error(`agent process exited (code=${code}, signal=${signal})`);
      this.logLine(this.exitError.message);
      for (const p of this.pending.values()) p.reject(this.exitError);
      this.pending.clear();
    });
    proc.on("error", (e) => {
      this.exited = true;
      this.exitError = e;
      this.logLine(`spawn error: ${e.message}`);
      for (const p of this.pending.values()) p.reject(e);
      this.pending.clear();
    });
    const rl = createInterface({ input: proc.stdout! });
    rl.on("line", (line) => this.onLine(line));

    const init = await this.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: "bobber", version: VERSION },
    });
    const params = { cwd: this.opts.cwd, mcpServers: [] };
    const caps = init?.agentCapabilities;
    if (savedId) {
      const methods: string[] = [];
      if (caps?.sessionCapabilities?.resume) methods.push("session/resume");
      if (caps?.loadSession) methods.push("session/load");
      for (const method of methods) {
        try {
          await this.request(method, { ...params, sessionId: savedId }, undefined, { resetOnActivity: true });
          this.sessionId = savedId;
          this.logLine(`session restored via ${method}`);
          break;
        } catch (e) {
          if (!this.alive) throw e;
          this.logLine(`warning: ${method} failed: ${(e as Error).message}`);
        }
      }
      if (!this.sessionId) this.logLine("session unavailable, starting a new session");
    }
    const restored = !!this.sessionId;
    if (!restored) {
      const res = await this.request("session/new", params);
      if (typeof res?.sessionId !== "string" || !res.sessionId) throw new Error("session/new returned no sessionId");
      this.sessionId = res.sessionId;
      this.logLine(`session: ${this.sessionId}`);
    }
    if (this.opts.model) {
      try {
        await this.request("session/set_model", { sessionId: this.sessionId, modelId: this.opts.model });
        this.logLine(`model set via session/set_model: ${this.opts.model}`);
      } catch (e1) {
        try {
          await this.request("session/set_config_option", {
            sessionId: this.sessionId,
            configId: "model",
            value: this.opts.model,
          });
          this.logLine(`model set via session/set_config_option: ${this.opts.model}`);
        } catch (e2) {
          this.logLine(`warning: failed to set model "${this.opts.model}": ${(e2 as Error).message || (e1 as Error).message}`);
        }
      }
    }
    if (this.opts.configOptions) {
      for (const [configId, value] of Object.entries(this.opts.configOptions)) {
        try {
          await this.request("session/set_config_option", { sessionId: this.sessionId, configId, value });
          this.logLine(`configOption set: ${configId}=${value}`);
        } catch (e) {
          this.logLine(`warning: failed to set configOption ${configId}=${value}: ${(e as Error).message}`);
        }
      }
    }
    return { sessionId: this.sessionId!, restored };
  }

  /** Send one prompt turn; resolves with reply text and any ACP-reported token usage. */
  async promptWithMeta(text: string): Promise<{ reply: string; usage: TokenUsage | null; model?: string; latencyMs: number; stopReason?: string }> {
    if (!this.sessionId) throw new Error("agent not started");
    this.buffer = "";
    this.finalBuffer = "";
    this.turnUsage = null;
    const startedAt = Date.now();
    this.logLine(`>>> prompt (${text.length} chars)`);
    const timeoutMs = this.opts.promptTimeoutMs ?? (Number(process.env.BOBBER_PROMPT_TIMEOUT_MS) || 600_000);
    let res: any;
    try {
      res = await this.request(
        "session/prompt",
        {
          sessionId: this.sessionId,
          prompt: [{ type: "text", text }],
        },
        timeoutMs,
        { resetOnActivity: true },
      );
    } catch (e) {
      this.logLine(`prompt error: ${(e as Error).message}`);
      if (!this.exited) this.stop();
      throw e;
    }
    const reply = this.finalBuffer.trim() || this.buffer.trim();
    const resUsage = normalizeUsage(res?.usage ?? res?._meta?.usage, this.opts.model, "acp");
    const usage = resUsage ?? this.turnUsage;
    this.logLine(`<<< reply (${reply.length} chars, stopReason=${res?.stopReason}${usage ? `, tokens=${usage.totalTokens}` : ""})`);
    return { reply, usage, model: usage?.model ?? this.opts.model, latencyMs: Date.now() - startedAt, stopReason: res?.stopReason };
  }

  /** Send one prompt turn; resolves with the agent's full text reply. */
  async prompt(text: string): Promise<string> {
    const res = await this.promptWithMeta(text);
    return res.reply;
  }

  stop(): number | null {
    const pid = !this.exited ? killProcessGroup(this.proc) : null;
    if (pid) this.logLine("stopping");
    this.log.end();
    return pid;
  }

  private send(obj: unknown) {
    if (!this.proc || this.exited) throw this.exitError ?? new Error("agent not running");
    this.proc.stdin!.write(JSON.stringify(obj) + "\n");
  }

  private touchPending() {
    for (const p of this.pending.values()) p.touch?.();
  }

  private request(
    method: string,
    params: unknown,
    timeoutMs?: number,
    opts?: { resetOnActivity?: boolean },
  ): Promise<any> {
    const id = this.nextId++;
    const t = timeoutMs ?? this.opts.requestTimeoutMs ?? 120_000;
    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const arm = () => {
        if (timer) clearTimeout(timer);
        if (t > 0) {
          timer = setTimeout(() => {
            this.pending.delete(id);
            reject(new Error(`ACP ${method} timed out after ${t}ms${opts?.resetOnActivity ? " of inactivity" : ""}`));
          }, t);
        }
      };
      arm();
      this.pending.set(id, {
        resolve: (v) => (timer && clearTimeout(timer), resolve(v)),
        reject: (e) => (timer && clearTimeout(timer), reject(e)),
        touch: opts?.resetOnActivity ? arm : undefined,
      });
      try {
        this.send({ jsonrpc: "2.0", id, method, params });
      } catch (e) {
        if (timer) clearTimeout(timer);
        this.pending.delete(id);
        reject(e as Error);
      }
    });
  }

  private onLine(line: string) {
    if (!line.trim()) return;
    let msg: any;
    try {
      msg = JSON.parse(line);
    } catch {
      this.logLine(`non-JSON stdout: ${line.slice(0, 500)}`);
      return;
    }
    // Response to our request
    if (msg.id !== undefined && msg.method === undefined) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(`ACP error ${msg.error.code}: ${msg.error.message}`));
      else p.resolve(msg.result);
      return;
    }
    // Notification
    if (msg.method === "session/update") {
      this.touchPending();
      // session/load can replay an entire transcript before returning.
      if (!this.sessionId || (msg.params?.sessionId && msg.params.sessionId !== this.sessionId)) return;
      const u = msg.params?.update;
      if (u?.sessionUpdate === "tool_call" || u?.sessionUpdate === "tool_call_update") {
        this.finalBuffer = "";
      } else if (u?.sessionUpdate === "agent_message_chunk" && u.content?.type === "text") {
        this.buffer += u.content.text;
        this.finalBuffer += u.content.text;
      }
      const uUsage = normalizeUsage(u?.usage ?? u?._meta?.usage ?? msg.params?._meta?.usage, this.opts.model, "acp");
      if (uUsage) this.turnUsage = uUsage;
      return;
    }
    // Request from agent
    if (msg.id !== undefined && msg.method) {
      this.touchPending();
      this.onAgentRequest(msg.id, msg.method, msg.params);
    }
  }

  private onAgentRequest(id: number | string, method: string, params: any) {
    if (method === "session/request_permission") {
      // Permission requests are allowed by default (no approval flow in this version).
      const options: any[] = params?.options ?? [];
      const pick =
        options.find((o) => o.kind === "allow_always") ??
        options.find((o) => o.kind === "allow_once") ??
        options.find((o) => String(o.kind).startsWith("allow")) ??
        options[0];
      this.logLine(`permission auto-allowed: ${params?.toolCall?.title ?? ""} -> ${pick?.optionId}`);
      const result = pick
        ? { outcome: { outcome: "selected", optionId: pick.optionId } }
        : { outcome: { outcome: "cancelled" } };
      this.send({ jsonrpc: "2.0", id, result });
      return;
    }
    this.send({ jsonrpc: "2.0", id, error: { code: -32601, message: `method not supported: ${method}` } });
  }
}
