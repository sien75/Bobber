// Dispatch engine: every event enters a group and is routed by that group kind's `groups/<kind>/router.md`.
// Router never touches data. This file reads tables to build router input and executes its decisions.
import type { Database } from "bun:sqlite";
import { AgentManager } from "./agents.ts";
import {
  getGroupKind,
  listDefinedGroups,
  listFolders,
  normalizeGroupId,
  now,
  recordTokenUsage,
  type MessageRow,
} from "./db.ts";
import {
  readGroupKindRouter,
  resolveGroupKindForId,
  resolveInboundGroupKind,
  type BlueprintDoc,
} from "./instance.ts";
import { chatWithUsage, decideChoice, estimateTokens, modelConfig, parseJsonObject, type ChoiceResult, type TokenUsage } from "./llm.ts";
import {
  extractExplicitSummary,
  groupRouterDecisionInstructions,
  groupRouterInput,
  ROUTER_CHAT_SYSTEM,
  routerDispatchPrompt,
  splitSummaryAndContent,
  stripAgentSuffix,
  type HistoryLine,
  type Profile,
} from "./prompts.ts";
import type { TriggerRunner } from "./triggers.ts";

export const MAX_HOPS = 20; // router decisions per run
export const GROUP_CONTEXT_LIMIT = 20;
export const ROUTER_DISPATCH_PROMPT =
  'It is your turn. Check recent messages via `bobber sql \'SELECT id, "from", "to", summary, content FROM messages ORDER BY id DESC LIMIT 10\'` and handle what your role is responsible for.';

export interface Decision {
  to: string;
  message: string;
  reason: string;
}

/** Model hook (overridable in tests). */
export type ModelFn = (role: "router", system: string, input: string) => Promise<string>;

/** Decision-model hook (overridable in tests). */
export type DecisionModelFn = (
  state: string,
  instructions: string,
  criteria: Record<string, string>,
) => Promise<ChoiceResult>;

export const defaultModel: ModelFn = async (role, system, input) => {
  const cfg = modelConfig(role);
  if (!cfg) throw new Error(`${role} model not configured (set BOBBER_${role.toUpperCase()}_URL and _MODEL)`);
  const res = await chatWithUsage(cfg, system, input);
  return res.content;
};

type QueuedMessage = { id: number; role?: string; routeAfter?: boolean; onComplete?: (success: boolean) => void };

export class Engine {
  private groupDebounceMs = 0;
  private groupActive = new Set<string>();
  private groupPending = new Map<
    string,
    { queue: QueuedMessage[]; timer: ReturnType<typeof setTimeout> | null; lastAt: number }
  >();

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

  setGroupDebounceMs(ms: number) {
    this.groupDebounceMs = Math.max(0, ms);
  }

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
    return row.summary || row.content;
  }

  private groupContext(groupId: string, excludeRunId: number, limit = GROUP_CONTEXT_LIMIT): HistoryLine[] {
    const rows = this.db
      .query(`SELECT * FROM messages WHERE group_id = ? AND run_id != ? ORDER BY id DESC LIMIT ?`)
      .all(groupId, excludeRunId, limit) as MessageRow[];
    return this.history(rows.reverse());
  }

  private activeGroups(): { id: string; title?: string; folder?: string | null; agents: string[]; summary: string }[] {
    const byGroup = new Map<string, string[]>();
    const allAgents = this.agents.list(true);
    const activeCountByGroup = new Map<string, number>();
    const retiredCountByGroup = new Map<string, number>();
    for (const a of allAgents) {
      if (!a.group_id) continue;
      if (a.status === "active") {
        activeCountByGroup.set(a.group_id, (activeCountByGroup.get(a.group_id) ?? 0) + 1);
        const list = byGroup.get(a.group_id) ?? [];
        list.push(a.name);
        byGroup.set(a.group_id, list);
      } else {
        retiredCountByGroup.set(a.group_id, (retiredCountByGroup.get(a.group_id) ?? 0) + 1);
      }
    }
    for (const t of this.triggers.list()) {
      if (t.enabled && t.group_id && !byGroup.has(t.group_id)) byGroup.set(t.group_id, []);
    }

    const folderMap = new Map(listFolders(this.db).map((f) => [f.id, f.name]));
    const defined = listDefinedGroups(this.db);
    const definedMap = new Map(defined.map((g) => [g.id, g]));

    for (const g of defined) {
      if (g.archived) {
        byGroup.delete(g.id);
        continue;
      }
      const hasRetiredOnly = (activeCountByGroup.get(g.id) ?? 0) === 0 && (retiredCountByGroup.get(g.id) ?? 0) > 0;
      if (!hasRetiredOnly && !byGroup.has(g.id)) {
        byGroup.set(g.id, []);
      }
    }

    return [...byGroup.entries()].map(([id, agents]) => {
      const def = definedMap.get(id);
      return {
        id,
        title: def?.title || id,
        folder: def?.folder_id ? (folderMap.get(def.folder_id) ?? null) : null,
        agents,
        summary: this.groupSummary(id),
      };
    });
  }

  private runMessages(runId: number): MessageRow[] {
    return this.db.query(`SELECT * FROM messages WHERE run_id = ? ORDER BY id`).all(runId) as MessageRow[];
  }

  private inboundMessage(runId: number): MessageRow | null {
    return (this.db.query(`SELECT * FROM messages WHERE id = ?`).get(runId) as MessageRow) ?? null;
  }

  private inboundBatch(runId: number): MessageRow[] {
    return this.db
      .query(
        `SELECT * FROM messages
         WHERE run_id = ? AND "from" NOT IN ('router', 'super', 'system')
         ORDER BY id ASC`,
      )
      .all(runId) as MessageRow[];
  }

  private buildTurnInbound(
    runId: number,
    hop: number,
    isGroupSpec: boolean,
  ): { msg: MessageRow | null; excludeBeforeId: number | null } {
    if (hop === 1) {
      const batch = this.inboundBatch(runId);
      if (batch.length === 0) {
        return { msg: this.inboundMessage(runId), excludeBeforeId: runId };
      }
      if (batch.length === 1) {
        return { msg: batch[0]!, excludeBeforeId: batch[0]!.id };
      }
      const last = batch[batch.length - 1]!;
      const sameSender = batch.every((m) => m.from === batch[0]!.from);
      const mergedContent = sameSender
        ? batch.map((m) => m.content).join("\n\n")
        : batch.map((m) => `[${m.from}]\n${m.content}`).join("\n\n");
      return {
        msg: { ...last, content: mergedContent },
        excludeBeforeId: batch[0]!.id,
      };
    }
    const msg = isGroupSpec ? this.latestTurnMessage(runId) : this.inboundMessage(runId);
    return { msg, excludeBeforeId: msg?.id ?? null };
  }

  private latestTurnMessage(runId: number): MessageRow | null {
    const row = this.db
      .query(
        `SELECT * FROM messages
         WHERE run_id = ? AND "from" NOT IN ('router', 'super', 'system')
         ORDER BY id DESC LIMIT 1`,
      )
      .get(runId) as MessageRow | null;
    return row ?? this.inboundMessage(runId);
  }

  private groupTitle(groupId: string): string {
    const row = this.db.query(`SELECT title FROM groups WHERE id = ?`).get(groupId) as { title?: string } | null;
    return row?.title || groupId;
  }

  private unreadGroupMessages(
    groupId: string,
    agentName: string,
    excludeMsgId: number | null,
    userRole: string,
  ): HistoryLine[] {
    const lastRow = this.db
      .query(`SELECT COALESCE(MAX(id), 0) AS id FROM messages WHERE group_id = ? AND "from" = ?`)
      .get(groupId, `agent:${agentName}`) as { id: number } | null;
    const lastId = lastRow?.id ?? 0;
    const rows = (
      excludeMsgId !== null
        ? this.db
            .query(
              `SELECT * FROM messages
               WHERE group_id = ? AND id > ? AND id < ? AND "from" NOT IN ('router', 'super', 'system')
               ORDER BY id ASC`,
            )
            .all(groupId, lastId, excludeMsgId)
        : this.db
            .query(
              `SELECT * FROM messages
               WHERE group_id = ? AND id > ? AND "from" NOT IN ('router', 'super', 'system')
               ORDER BY id ASC`,
            )
            .all(groupId, lastId)
    ) as MessageRow[];
    return rows.map((m) => {
      const from = m.from.startsWith("agent:")
        ? `@${stripAgentSuffix(m.from)}`
        : m.from === "user" || m.from.startsWith("user:")
          ? `@${userRole}`
          : m.from;
      return { from, to: "group", text: m.summary || m.content };
    });
  }

  private history(msgs: MessageRow[], limit?: number): HistoryLine[] {
    const sel = limit ? msgs.slice(-limit) : msgs;
    return sel.map((m) => ({
      from: m.from,
      to: m.to,
      text: m.summary || m.content || (m.to === "stop" ? "(stop)" : `(${m.reason})`),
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

  /**
   * Close any runs whose latest message did not reach "stop" or "user" (e.g. left open when a previous daemon exited).
   * Safe and idempotent: appends a synthetic system -> stop record for each orphaned run_id.
   */
  closeOrphanedRuns(reason = "daemon restarted"): number[] {
    const rows = this.db
      .query(
        `SELECT m.run_id, m.group_id
         FROM messages m
         JOIN (
           SELECT run_id, MAX(id) AS max_id
           FROM messages
           WHERE run_id IS NOT NULL
           GROUP BY run_id
         ) latest ON m.id = latest.max_id
         WHERE m."to" NOT IN ('stop', 'user')
         ORDER BY m.run_id ASC`,
      )
      .all() as { run_id: number; group_id: string | null }[];
    for (const r of rows) {
      this.record({
        from: "system",
        to: "stop",
        content: "",
        summary: "",
        reason,
        run_id: r.run_id,
        group_id: r.group_id,
      });
    }
    return rows.map((r) => r.run_id);
  }

  // ---------- entry ----------
  /**
   * An event (trigger / user / external). Returns the recorded message id; processing continues in the background.
   */
  emit(from: string, content: string, opts: { groupId?: string | null; summary?: string | null; to?: string; routeAfter?: boolean; onComplete?: (success: boolean) => void } = {}): number {
    const role = opts.to;
    if (opts.routeAfter !== undefined && typeof opts.routeAfter !== "boolean") throw new Error("routeAfter must be a boolean");
    if (opts.routeAfter && !role) throw new Error("--route-after requires --to");
    if (role !== undefined) {
      const id = normalizeGroupId(opts.groupId);
      if (!id) throw new Error("--to requires --group");
      if (typeof role !== "string" || !role.trim()) throw new Error("missing target role");
      this.checkDirectRole(id, role);
    }
    const groupId = normalizeGroupId(opts.groupId) || resolveInboundGroupKind(this.blueprintDir()) || "default";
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
        summary = content.trim();
      }
    }
    const id = this.record({ from, to: "router", content: storedContent, summary, group_id: groupId });
    // run_id equals the inbound message id; every hop in this dispatch shares it.
    this.db.run(`UPDATE messages SET run_id = ? WHERE id = ?`, [id, id]);
    this.enqueueGroupMessage(groupId, { id, role, routeAfter: opts.routeAfter, onComplete: opts.onComplete });
    return id;
  }

  checkDirectRole(groupId: string, role: string) {
    if (!this.db.query("SELECT 1 FROM groups WHERE id = ? AND archived = 0").get(groupId)) {
      throw new Error(`unknown or archived group: ${groupId}`);
    }
    const bp = this.blueprintDir();
    const kind = resolveGroupKindForId(bp, groupId, getGroupKind(this.db, groupId));
    if (!kind || role === (readGroupKindRouter(bp, kind)?.userRole || "user") ||
        !this.agents.profiles(kind).some((p) => p.name === role)) {
      throw new Error(`unknown agent role in ${groupId}: ${role}`);
    }
  }

  private enqueueGroupMessage(groupId: string, msg: QueuedMessage) {
    let entry = this.groupPending.get(groupId);
    if (!entry) {
      entry = { queue: [], timer: null, lastAt: 0 };
      this.groupPending.set(groupId, entry);
    }
    entry.queue.push(msg);
    entry.lastAt = Date.now();
    if (this.groupActive.has(groupId)) return;
    if (!msg.role && this.groupDebounceMs > 0) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.timer = setTimeout(() => this.flushGroup(groupId), this.groupDebounceMs);
    } else {
      this.flushGroup(groupId);
    }
  }

  private flushGroup(groupId: string) {
    const entry = this.groupPending.get(groupId);
    if (!entry || entry.queue.length === 0 || this.groupActive.has(groupId)) return;
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    // Direct messages are FIFO barriers. Only consecutive routed messages coalesce.
    const role = entry.queue[0]!.role;
    const nextDirect = entry.queue.findIndex((m) => m.role !== undefined);
    const batch = entry.queue.splice(0, role ? 1 : nextDirect < 0 ? entry.queue.length : nextDirect);
    if (!entry.queue.length) this.groupPending.delete(groupId);
    this.groupActive.add(groupId);

    const runId = batch[0]!.id;
    if (batch.length > 1) {
      for (const { id: mid } of batch.slice(1)) {
        this.db.run(`UPDATE messages SET run_id = ? WHERE id = ?`, [runId, mid]);
      }
      this.onChange("messages");
    }

    this.run(runId, groupId, role, batch[0]!.routeAfter)
      .catch((e) => {
        this.log(`dispatch run crashed (msg ${runId}): ${(e as Error).stack ?? e}`);
        return false;
      })
      .then((success) => {
        for (const item of batch) {
          try { item.onComplete?.(success); }
          catch (e) { this.log(`completion failed (msg ${item.id}): ${e}`); }
        }
      })
      .finally(() => {
        this.groupActive.delete(groupId);
        const pending = this.groupPending.get(groupId);
        if (pending && pending.queue.length > 0) {
          const wait = pending.queue.some((m) => m.role) ? 0 : Math.max(0, this.groupDebounceMs - (Date.now() - pending.lastAt));
          if (wait === 0) {
            this.flushGroup(groupId);
          } else {
            if (pending.timer) clearTimeout(pending.timer);
            pending.timer = setTimeout(() => this.flushGroup(groupId), wait);
          }
        }
      });
  }

  private async run(runId: number, groupId: string, role?: string, routeAfter = false): Promise<boolean> {
    let success = true;
    // Loop: route → execute → if dispatched to an agent, wait for its reply and route again.
    for (let hop = 1; ; hop++) {
      const sawActiveKeys = new Set(this.agents.list().map((a) => `${a.profile}::${a.group_id ?? ""}`));
      const bp = this.blueprintDir();
      const kind = resolveGroupKindForId(bp, groupId, getGroupKind(this.db, groupId));
      const groupSpec = kind ? readGroupKindRouter(bp, kind) : null;
      const profiles = kind ? this.agents.profiles(kind) : this.agents.profiles();
      const maxHops = groupSpec?.maxTurns ?? MAX_HOPS;
      let direct: Decision | undefined;
      if (role && hop === 1) {
        try {
          this.checkDirectRole(groupId, role);
          const existing = this.agents.list().find((a) => a.group_id === groupId && a.profile === role);
          direct = { to: existing?.name ?? `new:${role}`, message: "", reason: `explicit --to ${role}${routeAfter ? " --route-after" : ""}` };
        } catch (e) {
          direct = { to: "stop", message: "", reason: (e as Error).message };
        }
      }
      const d: Decision = direct ?? (
        hop > maxHops
          ? {
              to: "stop",
              message: "Hit the hop limit.",
              reason: groupSpec ? `group turn limit ${maxHops}` : `hop limit ${maxHops}`,
            }
          : await this.callGroupRouter(hop, runId, groupId, groupSpec, profiles));
      const res = await this.execute(d, runId, sawActiveKeys, groupId, kind, profiles);
      if (!res.agent) return success && hop > 1 && hop <= maxHops && (d.to === "stop" || d.to === "user");
      const { msg: turnMsg, excludeBeforeId } = this.buildTurnInbound(runId, hop, Boolean(groupSpec));
      const groupUserRole = groupSpec ? (groupSpec.userRole?.trim() || "user") : undefined;
      const unread = groupSpec && !direct
        ? this.unreadGroupMessages(groupId, res.agent, excludeBeforeId, groupUserRole!)
        : undefined;
      const promptText = routerDispatchPrompt(runId, turnMsg, groupId, groupUserRole, unread);
      if (!await this.dispatch(res.agent, promptText, runId, groupId, hop)) success = false;
      if (role && !routeAfter) {
        this.record({ from: "router", to: "stop", content: "", reason: "direct turn finished", run_id: runId, group_id: groupId });
        return success;
      }
    }
  }

  // ---------- router call ----------
  private async callGroupRouter(
    hop: number,
    runId: number,
    groupId: string,
    groupSpec: BlueprintDoc | null,
    profiles: Profile[],
  ): Promise<Decision> {
    const userRole = groupSpec?.userRole?.trim() || "user";
    const activeInGroup = this.agents.list().filter((a) => a.group_id === groupId || a.group_id === null);
    const activeByProfile = new Map<string, string>();
    for (const a of activeInGroup) {
      if (!activeByProfile.has(a.profile)) activeByProfile.set(a.profile, a.name);
    }

    const maskActor = (actor: string) => {
      if (actor.startsWith("agent:")) return `@${stripAgentSuffix(actor)}`;
      if (actor.startsWith("user:")) return `@${userRole}`;
      if (actor === "user") return `@${userRole}`;
      return actor;
    };
    const maskLines = (lines: HistoryLine[]): HistoryLine[] =>
      lines.map((l) => ({ from: maskActor(l.from), to: maskActor(l.to), text: l.text }));

    const rawRunMsgs = this.runMessages(runId);
    const currentRun = maskLines(this.runHistory(rawRunMsgs));
    const groupContext = maskLines(this.groupContext(groupId, runId));

    const input = groupRouterInput({
      groupDoc: groupSpec?.body || "",
      groupId,
      groupTitle: this.groupTitle(groupId),
      userRole,
      profiles,
      activeProfiles: new Set(activeByProfile.keys()),
      hop,
      runId,
      groupContext,
      currentRun,
    });

    const criteria: Record<string, string> = {};
    for (const p of profiles) {
      criteria[p.name] = `Reply as @${p.name}: ${p.brief}`;
    }
    criteria[userRole] = `Hand off to human @${userRole} (question answered, waiting for approval, or reporting completion).`;
    criteria.stop = "Silently complete with no human attention needed (e.g. background note logged).";

    const resolveRoleTarget = (roleName: string): string => {
      const existing = activeByProfile.get(roleName);
      return existing ?? `new:${roleName}`;
    };

    const latestNonSys = [...rawRunMsgs].reverse().find((m) => m.from !== "router" && m.from !== "super" && m.from !== "system");
    const lastFromAgent = !!latestNonSys?.from.startsWith("agent:");

    const fallbackDecision = (why: string): Decision => {
      if (lastFromAgent) {
        return { to: "stop", message: "", reason: `${why}; after agent reply → stop` };
      }
      const fb = groupSpec?.fallback?.trim();
      if (fb && profiles.some((p) => p.name === fb)) {
        return { to: resolveRoleTarget(fb), message: "", reason: `${why}; fallback → @${fb}` };
      }
      const cause = fb ? `unknown fallback @${fb}` : "no fallback";
      return { to: "stop", message: "", reason: `${why}; ${cause} → stop` };
    };

    const instructions = groupRouterDecisionInstructions(userRole);
    const routerCfg = this.model === defaultModel ? modelConfig("router") : null;
    const useDecision = Boolean(this.decisionModel) || routerCfg?.protocol === "jev" || routerCfg?.protocol === "google";
    const useChat = !useDecision && (this.model !== defaultModel || routerCfg?.protocol === "openai");

    if (!useDecision && !useChat) {
      return fallbackDecision("no router model configured");
    }

    const t0 = Date.now();
    try {
      if (useDecision) {
        const r = this.decisionModel
          ? await this.decisionModel(input, instructions, criteria)
          : await decideChoice(routerCfg!, input, instructions, criteria);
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
        if (minConf > 0 && r.confidence < minConf) {
          return fallbackDecision(`group-router low confidence: ${r.choice} (p=${r.probability.toFixed(2)}, conf=${r.confidence.toFixed(2)} < ${minConf})`);
        }
        if (r.choice === "stop") {
          return {
            to: "stop",
            message: "",
            reason: `group-router=stop (p=${r.probability.toFixed(2)}, conf=${r.confidence.toFixed(2)})`,
          };
        }
        if (r.choice === userRole) {
          return {
            to: "user",
            message: "",
            reason: `group-router=@${userRole} (p=${r.probability.toFixed(2)}, conf=${r.confidence.toFixed(2)})`,
          };
        }
        return {
          to: resolveRoleTarget(r.choice),
          message: "",
          reason: `group-router=@${r.choice} (p=${r.probability.toFixed(2)}, conf=${r.confidence.toFixed(2)})`,
        };
      }

      let rawReply: string;
      if (this.model === defaultModel && routerCfg) {
        const res = await chatWithUsage(routerCfg, ROUTER_CHAT_SYSTEM, input);
        rawReply = res.content;
        this.recordUsage({
          runId,
          hop,
          groupId,
          actor: "router",
          model: res.model,
          usage: res.usage,
          fallbackInput: `${ROUTER_CHAT_SYSTEM}\n${input}`,
          fallbackOutput: rawReply,
          latencyMs: res.latencyMs,
        });
      } else {
        rawReply = await this.model("router", ROUTER_CHAT_SYSTEM, input);
        this.recordUsage({
          runId,
          hop,
          groupId,
          actor: "router",
          model: routerCfg?.model ?? null,
          usage: null,
          fallbackInput: `${ROUTER_CHAT_SYSTEM}\n${input}`,
          fallbackOutput: rawReply,
          latencyMs: Date.now() - t0,
        });
      }
      const parsed = normalize(parseJsonObject(rawReply));
      const choice = parsed.to.replace(/^@/, "");
      if (choice === "stop") {
        return { to: "stop", message: "", reason: parsed.reason || "chat-router=stop" };
      }
      if (choice === "user" || choice === userRole) {
        return { to: "user", message: "", reason: parsed.reason || `chat-router=@${userRole}` };
      }
      if (profiles.some((p) => p.name === choice)) {
        return { to: resolveRoleTarget(choice), message: "", reason: parsed.reason || `chat-router=@${choice}` };
      }
      if (choice.startsWith("new:")) {
        const prof = choice.slice(4);
        if (profiles.some((p) => p.name === prof)) {
          return { to: resolveRoleTarget(prof), message: "", reason: parsed.reason || `chat-router=@${prof}` };
        }
      }
      const activeMatch = activeInGroup.find((a) => a.name === choice);
      if (activeMatch) {
        return { to: activeMatch.name, message: "", reason: parsed.reason || `chat-router=${activeMatch.name}` };
      }
      return fallbackDecision(`chat-router invalid target "${parsed.to}"`);
    } catch (e) {
      this.log(`group router failed: ${(e as Error).message}`);
      return fallbackDecision(`group router failed: ${(e as Error).message}`);
    }
  }

  // ---------- execute a decision ----------
  private async execute(
    d: Decision,
    runId: number,
    sawActiveKeys: Set<string>,
    groupId: string,
    kind: string | null,
    profiles: Profile[],
  ): Promise<{ agent: string | null; groupId: string }> {
    const notes: string[] = [];
    const reason = d.reason;

    if (d.to === "stop" || d.to === "user") {
      this.record({ from: "router", to: d.to, content: "", reason, run_id: runId, group_id: groupId });
      return { agent: null, groupId };
    }

    let agentName: string | null = null;
    let problem = "";
    if (d.to.startsWith("new:")) {
      const profileName = d.to.slice(4);
      const agentGroup = groupId;
      const key = `${profileName}::${agentGroup ?? ""}`;
      const coalesced = !sawActiveKeys.has(key)
        ? this.agents.list().find((a) => a.profile === profileName && (a.group_id ?? null) === (agentGroup ?? null))
        : undefined;
      if (coalesced) {
        agentName = coalesced.name;
        notes.push(`reused ${agentName}`);
      } else {
        try {
          agentName = this.agents.add({
            profile: profileName,
            createdBy: "router",
            groupId: agentGroup,
            groupKind: kind,
          }).name;
        } catch (e) {
          problem = (e as Error).message;
        }
      }
    } else {
      const row = this.agents.get(d.to);
      if (row?.status === "active") {
        agentName = row.name;
      } else {
        problem = row ? `agent ${d.to} is retired` : `unknown target "${d.to}"`;
      }
    }

    if (!agentName) {
      this.record({ from: "router", to: "stop", content: "", reason: [reason, problem].filter(Boolean).join("; "), run_id: runId, group_id: groupId });
      return { agent: null, groupId };
    }

    const finalReason = [d.reason, ...notes].filter(Boolean).join("; ");
    this.record({ from: "router", to: `agent:${agentName}`, content: "", reason: finalReason, run_id: runId, group_id: groupId });
    return { agent: agentName, groupId };
  }

  private async dispatch(agent: string, message: string, runId: number, groupId: string | null, hop: number) {
    let reply: string;
    let meta: Awaited<ReturnType<AgentManager["promptWithMeta"]>> | null = null;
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
      const message = (e as Error).message;
      reply = `[error] agent ${agent} failed: ${message}\n[summary] failed: ${message.replace(/\s+/g, " ").trim()}`;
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
    return (!meta?.stopReason || meta.stopReason === "end_turn") && !reply.trimStart().startsWith("[error]");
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
  if (to.toLowerCase() === "stop") to = "stop";
  return {
    to,
    message: typeof o.message === "string" ? o.message : "",
    reason: typeof o.reason === "string" ? o.reason : "",
  };
}
