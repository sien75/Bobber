// Dispatch engine: every event goes to router; router may escalate to super; super's decision is final.
// Router and super never touch data. This file is the fixed program that reads tables to build their
// input and executes their decisions (write messages, create/retire agents, add/remove triggers, dispatch).
import type { Database } from "bun:sqlite";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { AgentManager } from "./agents.ts";
import { normalizeGroupId, now, recordTokenUsage, setGroupTitle, type MessageRow } from "./db.ts";
import { chat, chatWithUsage, decideChoice, estimateTokens, modelConfig, parseJsonObject, type ChoiceResult, type TokenUsage } from "./llm.ts";
import {
  extractExplicitSummary,
  ROUTER_DECISION_INSTRUCTIONS,
  ROUTER_SYSTEM,
  routerDispatchPrompt,
  routerInput,
  splitSummaryAndContent,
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
  group?: string;
  group_title?: string;
  retire?: string[];
  retire_group?: string[];
  trigger_add?: { name: string; type: string; spec: any; group?: string }[];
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
    group_id?: string | null;
  }): number {
    const r = this.db.run(
      `INSERT INTO messages (ts, "from", "to", content, summary, reason, run_id, group_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [now(), m.from, m.to, m.content ?? "", m.summary ?? "", m.reason ?? "", m.run_id ?? null, m.group_id ?? null],
    );
    this.onChange("messages");
    return Number(r.lastInsertRowid);
  }

  private bindRunGroup(runId: number, groupId: string) {
    this.db.run(`UPDATE messages SET group_id = ? WHERE run_id = ? AND group_id IS NULL`, [groupId, runId]);
    this.db.run(`UPDATE token_usage SET group_id = ? WHERE run_id = ? AND group_id IS NULL`, [groupId, runId]);
    this.onChange("messages");
  }

  private recordUsage(entry: {
    runId: number;
    hop: number;
    messageId?: number | null;
    groupId: string | null;
    actor: string;
    profile?: string | null;
    harness?: string | null;
    model?: string | null;
    usage: TokenUsage | null;
    fallbackInput?: string;
    fallbackOutput?: string;
    latencyMs: number;
  }) {
    try {
      const u = entry.usage ?? {
        inputTokens: estimateTokens(entry.fallbackInput ?? ""),
        outputTokens: estimateTokens(entry.fallbackOutput ?? ""),
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: estimateTokens(entry.fallbackInput ?? "") + estimateTokens(entry.fallbackOutput ?? ""),
        model: entry.model ?? undefined,
        source: "estimated" as const,
      };
      recordTokenUsage(this.db, {
        run_id: entry.runId,
        hop: entry.hop,
        message_id: entry.messageId ?? null,
        group_id: entry.groupId,
        actor: entry.actor,
        profile: entry.profile ?? null,
        harness: entry.harness ?? null,
        model: u.model ?? entry.model ?? null,
        input_tokens: u.inputTokens,
        output_tokens: u.outputTokens,
        cache_read_tokens: u.cacheReadTokens,
        cache_write_tokens: u.cacheWriteTokens,
        total_tokens: u.totalTokens,
        latency_ms: entry.latencyMs,
        source: u.source,
      });
      this.onChange("token_usage");
    } catch (e) {
      this.log(`token_usage record failed: ${(e as Error).message}`);
    }
  }

  private groupSummary(groupId: string): string {
    const row = this.db
      .query(
        `SELECT summary, content FROM messages
         WHERE group_id = ? AND "to" != 'stop' AND (summary != '' OR content != '')
         ORDER BY id DESC LIMIT 1`,
      )
      .get(groupId) as { summary: string; content: string } | null;
    if (!row) return "";
    return truncate(row.summary || row.content, 100);
  }

  private groupContext(groupId: string, excludeRunId: number, limit = 10): HistoryLine[] {
    const rows = this.db
      .query(`SELECT * FROM messages WHERE group_id = ? AND run_id != ? ORDER BY id DESC LIMIT ?`)
      .all(groupId, excludeRunId, limit) as MessageRow[];
    return this.history(rows.reverse());
  }

  private activeGroups(): { id: string; agents: string[]; summary: string }[] {
    const byGroup = new Map<string, string[]>();
    for (const a of this.agents.list()) {
      if (!a.group_id) continue;
      const list = byGroup.get(a.group_id) ?? [];
      list.push(a.name);
      byGroup.set(a.group_id, list);
    }
    for (const t of this.triggers.list()) {
      if (t.enabled && t.group_id && !byGroup.has(t.group_id)) byGroup.set(t.group_id, []);
    }
    return [...byGroup.entries()].map(([id, agents]) => ({ id, agents, summary: this.groupSummary(id) }));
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
    return msgs.map((m) => {
      const s = (m.summary || "").trim();
      const c = (m.content || "").trim();
      let text: string;
      if (c && s && s !== c && !c.includes(s)) {
        text = `[summary] ${s}\n${c}`;
      } else {
        text = c || s || (m.to === "stop" ? "(stop)" : "") || `(${m.reason})`;
      }
      return { from: m.from, to: m.to, text };
    });
  }

  private sopText(): string {
    const p = join(this.blueprintDir(), "sop.md");
    return existsSync(p) ? readFileSync(p, "utf8").trim() : "(sop.md missing)";
  }

  // ---------- entry ----------
  /**
   * An event (trigger / user / external). Returns the recorded message id; processing continues in the background.
   */
  emit(from: string, content: string, opts: { groupId?: string | null; summary?: string | null } = {}): number {
    const groupId = normalizeGroupId(opts.groupId);
    const explicitOpt = typeof opts.summary === "string" ? opts.summary.trim() : "";
    let summary: string;
    let storedContent = content;
    if (explicitOpt) {
      summary = explicitOpt;
    } else {
      const extracted = extractExplicitSummary(content);
      if (extracted) {
        summary = extracted.summary;
        storedContent = extracted.content;
      } else {
        summary = truncate(content, LINE_LIMIT);
      }
    }
    const id = this.record({ from, to: "router", content: storedContent, summary, group_id: groupId });
    // run_id equals the inbound message id; every hop in this dispatch shares it.
    this.db.run(`UPDATE messages SET run_id = ? WHERE id = ?`, [id, id]);
    this.run(id, groupId).catch((e) => this.log(`dispatch run crashed (msg ${id}): ${(e as Error).stack ?? e}`));
    return id;
  }

  private async run(runId: number, initialGroupId: string | null): Promise<void> {
    // Loop: route → (maybe super) → execute → if dispatched to an agent, wait for its reply and route again.
    let escalations = 0;
    let groupId = initialGroupId;
    for (let hop = 1; ; hop++) {
      const sawActiveKeys = new Set(this.agents.list().map((a) => `${a.profile}::${a.group_id ?? ""}`));
      let d: Decision;
      let by: "router" | "super" = "router";
      if (hop > MAX_HOPS) {
        d = { to: "stop", message: "Hit the hop limit.", reason: `hop limit ${MAX_HOPS}` };
      } else {
        d = await this.callRouter(hop, runId, groupId);
      }
      if (d.to === "super") {
        escalations++;
        this.record({ from: "router", to: "super", content: d.message, reason: d.reason, run_id: runId, group_id: groupId });
        if (escalations > MAX_ESCALATIONS) {
          d = { to: "stop", message: "Escalation limit reached.", reason: `escalation limit ${MAX_ESCALATIONS}` };
        } else {
          d = await this.callSuper(this.recentMessages(), hop, d.reason, escalations, runId, groupId);
        }
        by = "super";
      }
      const res = await this.execute(by, d, hop, escalations, runId, sawActiveKeys, groupId);
      escalations = res.escalations;
      groupId = res.groupId;
      if (!res.agent) return; // stop
      const promptText =
        res.by === "super" && res.message ? res.message : routerDispatchPrompt(runId, this.inboundMessage(runId), groupId);
      await this.dispatch(res.agent, promptText, runId, groupId, hop);
    }
  }

  // ---------- model calls ----------
  private async callRouter(hop: number, runId: number, groupId: string | null): Promise<Decision> {
    const allRunning = this.agents.list();
    const visible = groupId
      ? allRunning.filter((a) => a.group_id === groupId || a.group_id === null)
      : allRunning;
    const profiles = this.agents.profiles();
    const brief = new Map(profiles.map((p) => [p.name, p.brief]));
    const summaryByGroup = new Map<string, string>();
    const getGroupSummary = (gid: string) => {
      if (!summaryByGroup.has(gid)) summaryByGroup.set(gid, this.groupSummary(gid));
      return summaryByGroup.get(gid)!;
    };

    const input = routerInput({
      sop: this.sopText(),
      running: visible.map((a) => ({
        name: a.name,
        profile: a.profile,
        brief: brief.get(a.profile) ?? "",
        groupId: a.group_id,
        groupSummary: a.group_id ? getGroupSummary(a.group_id) : undefined,
      })),
      profiles,
      hop,
      runId,
      groupId,
      groupContext: groupId ? this.groupContext(groupId, runId) : undefined,
      currentRun: this.runHistory(this.runMessages(runId)),
    });

    const routerCfg = this.model === defaultModel ? modelConfig("router") : null;
    const useDecision = !!this.decisionModel || (routerCfg?.protocol && routerCfg.protocol !== "openai");
    if (useDecision) {
      const criteria: Record<string, string> = {};
      for (const a of visible) {
        const gLabel = a.group_id ? ` [group: ${a.group_id}${getGroupSummary(a.group_id) ? ` | last: ${getGroupSummary(a.group_id)}` : ""}]` : "";
        criteria[a.name] = `Dispatch next step to running ${a.profile} agent "${a.name}"${gLabel}: ${brief.get(a.profile) ?? ""}`;
      }
      for (const p of profiles) {
        criteria[`new:${p.name}`] = `Create a new agent from profile "${p.name}" and dispatch to it: ${p.brief}`;
      }
      criteria.stop = "This round is done (agent already replied in # Current run and SOP requires no further step), or nothing to do.";
      criteria.super = "Unsure, ambiguous, or new group / agent retirement / trigger changes / complex custom instructions are needed.";
      const t0 = Date.now();
      try {
        const r = this.decisionModel
          ? await this.decisionModel(input, ROUTER_DECISION_INSTRUCTIONS, criteria)
          : await decideChoice(routerCfg!, input, ROUTER_DECISION_INSTRUCTIONS, criteria);
        this.recordUsage({
          runId,
          hop,
          groupId,
          actor: "router",
          model: routerCfg?.model ?? null,
          usage: r.usage ?? null,
          fallbackInput: input,
          fallbackOutput: r.choice,
          latencyMs: r.latencyMs ?? Date.now() - t0,
        });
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

    const t0 = Date.now();
    try {
      if (this.model === defaultModel && routerCfg) {
        const res = await chatWithUsage(routerCfg, ROUTER_SYSTEM, input);
        this.recordUsage({
          runId,
          hop,
          groupId,
          actor: "router",
          model: res.model,
          usage: res.usage,
          fallbackInput: `${ROUTER_SYSTEM}\n${input}`,
          fallbackOutput: res.content,
          latencyMs: res.latencyMs,
        });
        return normalize(parseJsonObject(res.content));
      }
      const rawReply = await this.model("router", ROUTER_SYSTEM, input);
      this.recordUsage({
        runId,
        hop,
        groupId,
        actor: "router",
        model: routerCfg?.model ?? null,
        usage: null,
        fallbackInput: `${ROUTER_SYSTEM}\n${input}`,
        fallbackOutput: rawReply,
        latencyMs: Date.now() - t0,
      });
      return normalize(parseJsonObject(rawReply));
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
    groupId: string | null,
  ): Promise<Decision> {
    const input = superInput({
      sop: this.sopText(),
      profiles: this.agents.profiles(),
      agents: this.agents.list(true),
      triggers: this.triggers.list(),
      activeGroups: this.activeGroups(),
      hop,
      escalation,
      runId,
      groupId,
      currentRun: this.runHistory(this.runMessages(runId)),
      history: this.history(msgs),
      why,
    });
    const superCfg = this.model === defaultModel ? modelConfig("super") : null;
    const t0 = Date.now();
    try {
      let rawReply: string;
      if (this.model === defaultModel && superCfg) {
        const res = await chatWithUsage(superCfg, SUPER_SYSTEM, input);
        rawReply = res.content;
        this.recordUsage({
          runId,
          hop,
          groupId,
          actor: "super",
          model: res.model,
          usage: res.usage,
          fallbackInput: `${SUPER_SYSTEM}\n${input}`,
          fallbackOutput: rawReply,
          latencyMs: res.latencyMs,
        });
      } else {
        rawReply = await this.model("super", SUPER_SYSTEM, input);
        this.recordUsage({
          runId,
          hop,
          groupId,
          actor: "super",
          model: superCfg?.model ?? null,
          usage: null,
          fallbackInput: `${SUPER_SYSTEM}\n${input}`,
          fallbackOutput: rawReply,
          latencyMs: Date.now() - t0,
        });
      }
      const d = normalize(parseJsonObject(rawReply));
      if (d.to === "super") return { ...d, to: "stop", reason: `super returned "super": ${d.reason}` };
      return d;
    } catch (e) {
      this.log(`super failed: ${(e as Error).message}`);
      return { to: "stop", message: "Dispatch failed.", reason: `super failed: ${(e as Error).message}` };
    }
  }

  // ---------- execute a decision ----------
  /** Returns the agent name to dispatch to (or null when stopped), updated escalation count, and resolved group_id. */
  private async execute(
    by: "router" | "super",
    d: Decision,
    hop: number,
    escalations: number,
    runId: number,
    sawActiveKeys: Set<string>,
    groupId: string | null,
  ): Promise<{ agent: string | null; by: "router" | "super"; message: string; escalations: number; groupId: string | null }> {
    const notes: string[] = [];
    if (by === "super") {
      if (d.group) {
        try {
          const g = normalizeGroupId(d.group, { stripNewPrefix: true });
          if (g) {
            this.bindRunGroup(runId, g);
            groupId = g;
            notes.push(`group=${g}`);
          }
        } catch (e) {
          notes.push(`group "${d.group}" failed: ${(e as Error).message}`);
        }
      }
      if (d.group_title && groupId) {
        try {
          const saved = setGroupTitle(this.db, groupId, d.group_title);
          this.onChange("groups");
          notes.push(`title=${saved.title}`);
        } catch (e) {
          notes.push(`group_title failed: ${(e as Error).message}`);
        }
      }
      for (const name of d.retire ?? []) {
        try {
          this.agents.retire(name);
          notes.push(`retired ${name}`);
        } catch (e) {
          notes.push(`retire ${name} failed: ${(e as Error).message}`);
        }
      }
      for (const gid of d.retire_group ?? []) {
        try {
          const retired = this.agents.retireGroup(gid);
          const removed = this.triggers.removeGroup(gid);
          notes.push(`retired group ${gid} (agents: ${retired.length}, triggers: ${removed.length})`);
        } catch (e) {
          notes.push(`retire group ${gid} failed: ${(e as Error).message}`);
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
          const tGroup = t.group ? normalizeGroupId(t.group, { stripNewPrefix: true }) : groupId;
          this.triggers.add(t.name, t.type, t.spec, "super", tGroup);
          notes.push(`added trigger ${t.name}`);
        } catch (e) {
          notes.push(`add trigger ${t?.name} failed: ${(e as Error).message}`);
        }
      }
    }
    const reason = [d.reason, ...notes].filter(Boolean).join("; ");

    if (d.to === "stop") {
      this.record({ from: by, to: "stop", content: by === "super" ? d.message : "", reason, run_id: runId, group_id: groupId });
      return { agent: null, by, message: "", escalations, groupId };
    }

    let agentName: string | null = null;
    let problem = "";
    if (d.to.startsWith("new:")) {
      const profileName = d.to.slice(4);
      const profile = this.agents.profiles().find((p) => p.name === profileName);
      const agentGroup = profile?.scope === "global" ? null : groupId;
      const key = `${profileName}::${agentGroup ?? ""}`;
      // Coalesce concurrent cold-start `new:<profile>` decisions within the same (profile, group_id).
      const coalesced = !sawActiveKeys.has(key)
        ? this.agents.list().find((a) => a.profile === profileName && (a.group_id ?? null) === (agentGroup ?? null))
        : undefined;
      if (coalesced) {
        agentName = coalesced.name;
        notes.push(`reused ${agentName}`);
      } else {
        try {
          agentName = this.agents.add({ profile: profileName, createdBy: by, groupId: agentGroup }).name;
        } catch (e) {
          problem = (e as Error).message;
        }
      }
    } else {
      const row = this.agents.get(d.to);
      if (row?.status === "active") {
        agentName = row.name;
        // Reverse-inherit group_id when a bare inbound run is routed to an already-grouped agent.
        if (!groupId && row.group_id) {
          this.bindRunGroup(runId, row.group_id);
          groupId = row.group_id;
          notes.push(`inherited group=${row.group_id}`);
        }
      } else problem = row ? `agent ${d.to} is retired` : `unknown target "${d.to}"`;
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
          group_id: groupId,
        });
        const superSawKeys = new Set(this.agents.list().map((a) => `${a.profile}::${a.group_id ?? ""}`));
        const sd =
          escalations > MAX_ESCALATIONS
            ? { to: "stop", message: "Escalation limit reached.", reason: `escalation limit ${MAX_ESCALATIONS}` }
            : await this.callSuper(this.recentMessages(), hop, problem, escalations, runId, groupId);
        return this.execute("super", sd, hop, escalations, runId, superSawKeys, groupId);
      }
      this.record({ from: "super", to: "stop", content: d.message, reason: `${reason}; ${problem}`, run_id: runId, group_id: groupId });
      return { agent: null, by: "super", message: "", escalations, groupId };
    }

    const msg = by === "super" ? d.message : "";
    const finalReason = [d.reason, ...notes].filter(Boolean).join("; ");
    this.record({ from: by, to: `agent:${agentName}`, content: msg, reason: finalReason, run_id: runId, group_id: groupId });
    return { agent: agentName, by, message: msg, escalations, groupId };
  }

  private async dispatch(agent: string, message: string, runId: number, groupId: string | null, hop: number) {
    let reply: string;
    let meta: { usage: TokenUsage | null; model?: string; profile: string; cmd?: string; latencyMs: number; promptText: string } | null = null;
    const t0 = Date.now();
    try {
      if (this.agents.prompt === AgentManager.prototype.prompt && typeof this.agents.promptWithMeta === "function") {
        const res = await this.agents.promptWithMeta(agent, message);
        reply = res.reply;
        meta = res;
      } else {
        reply = await this.agents.prompt(agent, message);
      }
    } catch (e) {
      reply = `[error] agent ${agent} failed: ${(e as Error).message}\n[summary] failed: ${truncate((e as Error).message, 80)}`;
      this.log(`agent ${agent} failed: ${(e as Error).message}`);
    }
    const { summary, content } = splitSummaryAndContent(reply);
    const msgId = this.record({
      from: `agent:${agent}`,
      to: "router",
      content,
      summary,
      run_id: runId,
      group_id: groupId,
    });
    const row = this.agents.get(agent);
    this.recordUsage({
      runId,
      hop,
      messageId: msgId,
      groupId,
      actor: `agent:${agent}`,
      profile: meta?.profile ?? row?.profile ?? null,
      harness: harnessFromCmd(meta?.cmd ?? row?.cmd),
      model: meta?.model ?? row?.model ?? null,
      usage: meta?.usage ?? null,
      fallbackInput: meta?.promptText ?? message,
      fallbackOutput: reply,
      latencyMs: meta?.latencyMs ?? Date.now() - t0,
    });
  }
}

function harnessFromCmd(cmd?: string | null): string | null {
  const s = String(cmd ?? "").trim();
  if (!s) return null;
  if (/aiwork/i.test(s)) return "aiwork";
  if (/opencode/i.test(s)) return "opencode";
  if (/cursor/i.test(s)) return "cursor";
  if (/\bagy\b/i.test(s)) return "agy";
  if (/dsh-acp/i.test(s)) return "dsh";
  const first = s.split(/\s+/)[0] ?? "";
  return first.split("/").pop()?.replace(/\.sh$/i, "") || null;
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
    group: typeof o.group === "string" && o.group.trim() ? o.group.trim() : undefined,
    group_title: typeof o.group_title === "string" && o.group_title.trim() ? o.group_title.trim() : undefined,
    retire: Array.isArray(o.retire) ? o.retire.map(String) : undefined,
    retire_group: Array.isArray(o.retire_group) ? o.retire_group.map(String) : undefined,
    trigger_add: Array.isArray(o.trigger_add) ? o.trigger_add : undefined,
    trigger_rm: Array.isArray(o.trigger_rm) ? o.trigger_rm.map(String) : undefined,
  };
}
