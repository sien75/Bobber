// Dispatch engine: every event goes to router; router may escalate to super; super's decision is final.
// Router and super never touch data. This file is the fixed program that reads tables to build their
// input and executes their decisions (write messages, create/retire agents, add/remove triggers, dispatch).
import type { Database } from "bun:sqlite";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentManager } from "./agents.ts";
import { now, type MessageRow } from "./db.ts";
import { chat, decideChoice, modelConfig, parseJsonObject, type ChoiceResult } from "./llm.ts";
import {
  extractSummary,
  ROUTER_DECISION_INSTRUCTIONS,
  ROUTER_SYSTEM,
  routerDispatchPrompt,
  routerInput,
  SUPER_SYSTEM,
  superInput,
  truncate,
  type HistoryLine,
} from "./prompts.ts";
import type { TriggerRunner } from "./triggers.ts";

export const MAX_HOPS = 20; // router/super decisions per run
export const MAX_ESCALATIONS = 3; // escalations to super per run
export const HISTORY_LIMIT = 100;
export const LINE_LIMIT = 200;
export const ROUTER_DISPATCH_PROMPT =
  'It is your turn. Check recent messages via `bobber sql \'SELECT id, "from", "to", summary, content FROM messages ORDER BY id DESC LIMIT 10\'` and handle what your role is responsible for.';

export interface Decision {
  to: string;
  message: string;
  reason: string;
  retire?: string[];
  trigger_add?: { name: string; type: string; spec: any }[];
  trigger_rm?: string[];
}

/** Model hook (overridable in tests). */
export type ModelFn = (role: "router" | "super", system: string, input: string) => Promise<string>;

/** Decision-model hook (overridable in tests). */
export type DecisionModelFn = (
  state: string,
  instructions: string,
  criteria: Record<string, string>,
) => Promise<ChoiceResult>;

export const defaultModel: ModelFn = async (role, system, input) => {
  const cfg = modelConfig(role);
  if (!cfg) throw new Error(`${role} model not configured (set BOBBER_${role.toUpperCase()}_URL and _MODEL)`);
  return chat(cfg, system, input);
};

export class Engine {
  constructor(
    private db: Database,
    private agents: AgentManager,
    private triggers: TriggerRunner,
    private blueprintDir: () => string,
    private onChange: (table: string) => void,
    private log: (s: string) => void,
    private model: ModelFn = defaultModel,
    private decisionModel?: DecisionModelFn,
  ) {}

  // ---------- messages ----------
  record(m: {
    from: string;
    to: string;
    content?: string;
    summary?: string;
    reason?: string;
    run_id?: number | null;
  }): number {
    const r = this.db.run(
      `INSERT INTO messages (ts, "from", "to", content, summary, reason, run_id) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [now(), m.from, m.to, m.content ?? "", m.summary ?? "", m.reason ?? "", m.run_id ?? null],
    );
    this.onChange("messages");
    return Number(r.lastInsertRowid);
  }

  private recentMessages(limit = HISTORY_LIMIT): MessageRow[] {
    const rows = this.db.query(`SELECT * FROM messages ORDER BY id DESC LIMIT ?`).all(limit) as MessageRow[];
    return rows.reverse();
  }

  private runMessages(runId: number): MessageRow[] {
    return this.db.query(`SELECT * FROM messages WHERE run_id = ? ORDER BY id`).all(runId) as MessageRow[];
  }

  private inboundMessage(runId: number): MessageRow | null {
    return (this.db.query(`SELECT * FROM messages WHERE id = ?`).get(runId) as MessageRow) ?? null;
  }

  private history(msgs: MessageRow[], limit?: number): HistoryLine[] {
    const sel = limit ? msgs.slice(-limit) : msgs;
    return sel.map((m) => ({
      from: m.from,
      to: m.to,
      text: truncate(m.summary || m.content || (m.to === "stop" ? "(stop)" : ""), LINE_LIMIT) || `(${m.reason})`,
    }));
  }

  private runHistory(msgs: MessageRow[]): HistoryLine[] {
    return msgs.map((m) => ({
      from: m.from,
      to: m.to,
      text: (m.content || m.summary || (m.to === "stop" ? "(stop)" : "")).trim() || `(${m.reason})`,
    }));
  }

  private sopText(): string {
    const p = join(this.blueprintDir(), "sop.md");
    return existsSync(p) ? readFileSync(p, "utf8").trim() : "(sop.md missing)";
  }

  // ---------- entry ----------
  /**
   * An event (trigger / user / external). Returns the recorded message id; processing continues in the background.
   */
  emit(from: string, content: string): number {
    const id = this.record({ from, to: "router", content, summary: truncate(content, LINE_LIMIT) });
    // run_id equals the inbound message id; every hop in this dispatch shares it.
    this.db.run(`UPDATE messages SET run_id = ? WHERE id = ?`, [id, id]);
    this.run(id).catch((e) => this.log(`dispatch run crashed (msg ${id}): ${(e as Error).stack ?? e}`));
    return id;
  }

  private async run(runId: number): Promise<void> {
    // Loop: route → (maybe super) → execute → if dispatched to an agent, wait for its reply and route again.
    let escalations = 0;
    for (let hop = 1; ; hop++) {
      const sawActiveProfiles = new Set(this.agents.list().map((a) => a.profile));
      let d: Decision;
      let by: "router" | "super" = "router";
      if (hop > MAX_HOPS) {
        d = { to: "stop", message: "Hit the hop limit.", reason: `hop limit ${MAX_HOPS}` };
      } else {
        d = await this.callRouter(hop, runId);
      }
      if (d.to === "super") {
        escalations++;
        this.record({ from: "router", to: "super", content: d.message, reason: d.reason, run_id: runId });
        if (escalations > MAX_ESCALATIONS) {
          d = { to: "stop", message: "Escalation limit reached.", reason: `escalation limit ${MAX_ESCALATIONS}` };
        } else {
          d = await this.callSuper(this.recentMessages(), hop, d.reason, escalations, runId);
        }
        by = "super";
      }
      const res = await this.execute(by, d, hop, escalations, runId, sawActiveProfiles);
      escalations = res.escalations;
      if (!res.agent) return; // stop
      const promptText =
        res.by === "super" && res.message ? res.message : routerDispatchPrompt(runId, this.inboundMessage(runId));
      await this.dispatch(res.agent, promptText, runId);
    }
  }

  // ---------- model calls ----------
  private async callRouter(hop: number, runId: number): Promise<Decision> {
    const running = this.agents.list();
    const profiles = this.agents.profiles();
    const brief = new Map(profiles.map((p) => [p.name, p.brief]));
    const input = routerInput({
      sop: this.sopText(),
      running: running.map((a) => ({ name: a.name, profile: a.profile, brief: brief.get(a.profile) ?? "" })),
      profiles,
      hop,
      runId,
      currentRun: this.runHistory(this.runMessages(runId)),
    });

    const routerCfg = this.model === defaultModel ? modelConfig("router") : null;
    const useDecision = !!this.decisionModel || (routerCfg?.protocol && routerCfg.protocol !== "openai");
    if (useDecision) {
      const criteria: Record<string, string> = {};
      for (const a of running) {
        criteria[a.name] = `Dispatch next step to running ${a.profile} agent "${a.name}": ${brief.get(a.profile) ?? ""}`;
      }
      for (const p of profiles) {
        criteria[`new:${p.name}`] = `Create a new agent from profile "${p.name}" and dispatch to it: ${p.brief}`;
      }
      criteria.stop = "This round is done (agent already replied in # Current run and SOP requires no further step), or nothing to do.";
      criteria.super = "Unsure, ambiguous, or agent retirement / trigger changes / complex custom instructions are needed.";
      try {
        const r = this.decisionModel
          ? await this.decisionModel(input, ROUTER_DECISION_INSTRUCTIONS, criteria)
          : await decideChoice(routerCfg!, input, ROUTER_DECISION_INSTRUCTIONS, criteria);
        const rawMin = process.env.BOBBER_ROUTER_MIN_CONFIDENCE;
        const minConf = rawMin !== undefined && rawMin !== "" ? Number(rawMin) : 0.5;
        if (r.choice !== "super" && minConf > 0 && r.confidence < minConf) {
          return {
            to: "super",
            message: "",
            reason: `low confidence: ${r.choice} (p=${r.probability.toFixed(2)}, conf=${r.confidence.toFixed(2)} < ${minConf})`,
          };
        }
        return {
          to: r.choice,
          message: "",
          reason: `decision=${r.choice} (p=${r.probability.toFixed(2)}, conf=${r.confidence.toFixed(2)})`,
        };
      } catch (e) {
        this.log(`router failed: ${(e as Error).message}`);
        return { to: "super", message: "", reason: `router failed: ${(e as Error).message}` };
      }
    }

    try {
      return normalize(parseJsonObject(await this.model("router", ROUTER_SYSTEM, input)));
    } catch (e) {
      this.log(`router failed: ${(e as Error).message}`);
      return { to: "super", message: "", reason: `router failed: ${(e as Error).message}` };
    }
  }

  private async callSuper(
    msgs: MessageRow[],
    hop: number,
    why: string,
    escalation: number,
    runId: number,
  ): Promise<Decision> {
    const input = superInput({
      sop: this.sopText(),
      profiles: this.agents.profiles(),
      agents: this.agents.list(true),
      triggers: this.triggers.list(),
      hop,
      escalation,
      runId,
      currentRun: this.runHistory(this.runMessages(runId)),
      history: this.history(msgs),
      why,
    });
    try {
      const d = normalize(parseJsonObject(await this.model("super", SUPER_SYSTEM, input)));
      if (d.to === "super") return { ...d, to: "stop", reason: `super returned "super": ${d.reason}` };
      return d;
    } catch (e) {
      this.log(`super failed: ${(e as Error).message}`);
      return { to: "stop", message: "Dispatch failed.", reason: `super failed: ${(e as Error).message}` };
    }
  }

  // ---------- execute a decision ----------
  /** Returns the agent name to dispatch to (or null when stopped) and updated escalation count. */
  private async execute(
    by: "router" | "super",
    d: Decision,
    hop: number,
    escalations: number,
    runId: number,
    sawActiveProfiles: Set<string>,
  ): Promise<{ agent: string | null; by: "router" | "super"; message: string; escalations: number }> {
    const notes: string[] = [];
    if (by === "super") {
      for (const name of d.retire ?? []) {
        try {
          this.agents.retire(name);
          notes.push(`retired ${name}`);
        } catch (e) {
          notes.push(`retire ${name} failed: ${(e as Error).message}`);
        }
      }
      for (const name of d.trigger_rm ?? []) {
        try {
          this.triggers.remove(name);
          notes.push(`removed trigger ${name}`);
        } catch (e) {
          notes.push(`remove trigger ${name} failed: ${(e as Error).message}`);
        }
      }
      for (const t of d.trigger_add ?? []) {
        try {
          this.triggers.add(t.name, t.type, t.spec, "super");
          notes.push(`added trigger ${t.name}`);
        } catch (e) {
          notes.push(`add trigger ${t?.name} failed: ${(e as Error).message}`);
        }
      }
    }
    const reason = [d.reason, ...notes].filter(Boolean).join("; ");

    if (d.to === "stop") {
      this.record({ from: by, to: "stop", content: by === "super" ? d.message : "", reason, run_id: runId });
      return { agent: null, by, message: "", escalations };
    }

    let agentName: string | null = null;
    let problem = "";
    if (d.to.startsWith("new:")) {
      const profileName = d.to.slice(4);
      // Coalesce concurrent cold-start `new:<profile>` decisions when no active agent existed at decision time.
      const coalesced = !sawActiveProfiles.has(profileName)
        ? this.agents.list().find((a) => a.profile === profileName)
        : undefined;
      if (coalesced) {
        agentName = coalesced.name;
        notes.push(`reused ${agentName}`);
      } else {
        try {
          agentName = this.agents.add({ profile: profileName, createdBy: by }).name;
        } catch (e) {
          problem = (e as Error).message;
        }
      }
    } else {
      const row = this.agents.get(d.to);
      if (row?.status === "active") agentName = row.name;
      else problem = row ? `agent ${d.to} is retired` : `unknown target "${d.to}"`;
    }

    if (!agentName) {
      // Invalid target: router's mistake goes to super; super's mistake stops the run.
      if (by === "router") {
        escalations++;
        this.record({
          from: "router",
          to: "super",
          content: d.message,
          reason: `${reason}; ${problem}`,
          run_id: runId,
        });
        const superSawProfiles = new Set(this.agents.list().map((a) => a.profile));
        const sd =
          escalations > MAX_ESCALATIONS
            ? { to: "stop", message: "Escalation limit reached.", reason: `escalation limit ${MAX_ESCALATIONS}` }
            : await this.callSuper(this.recentMessages(), hop, problem, escalations, runId);
        return this.execute("super", sd, hop, escalations, runId, superSawProfiles);
      }
      this.record({ from: "super", to: "stop", content: d.message, reason: `${reason}; ${problem}`, run_id: runId });
      return { agent: null, by: "super", message: "", escalations };
    }

    const msg = by === "super" ? d.message : "";
    this.record({ from: by, to: `agent:${agentName}`, content: msg, reason, run_id: runId });
    return { agent: agentName, by, message: msg, escalations };
  }

  private async dispatch(agent: string, message: string, runId: number) {
    let reply: string;
    try {
      reply = await this.agents.prompt(agent, message);
    } catch (e) {
      reply = `[error] agent ${agent} failed: ${(e as Error).message}\n[summary] failed: ${truncate((e as Error).message, 80)}`;
      this.log(`agent ${agent} failed: ${(e as Error).message}`);
    }
    this.record({
      from: `agent:${agent}`,
      to: "router",
      content: reply,
      summary: extractSummary(reply),
      run_id: runId,
    });
  }
}

function normalize(o: any): Decision {
  if (!o || typeof o.to !== "string" || !o.to.trim()) throw new Error("decision has no 'to'");
  let to = o.to.trim();
  if (to.startsWith("agent:")) to = to.slice(6);
  if (["stop", "super"].includes(to.toLowerCase())) to = to.toLowerCase();
  return {
    to,
    message: typeof o.message === "string" ? o.message : "",
    reason: typeof o.reason === "string" ? o.reason : "",
    retire: Array.isArray(o.retire) ? o.retire.map(String) : undefined,
    trigger_add: Array.isArray(o.trigger_add) ? o.trigger_add : undefined,
    trigger_rm: Array.isArray(o.trigger_rm) ? o.trigger_rm.map(String) : undefined,
  };
}
