// Dispatch engine: every event goes to router; router may escalate to super; super's decision is final.
// Router and super never touch data. This file is the fixed program that reads tables to build their
// input and executes their decisions (write messages, create/retire agents, add/remove triggers, dispatch).
import type { Database } from "bun:sqlite";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { AgentManager } from "./agents.ts";
import {
  archiveGroup,
  createGroup,
  createOrMergeBubble,
  getBubble,
  listBubbles,
  listDefinedGroups,
  listFolders,
  listRollingTriageDecisions,
  normalizeGroupId,
  now,
  recordTokenUsage,
  recordTriageDecision,
  setGroupTitle,
  type BubbleCandidate,
  type BubbleRow,
  type MessageRow,
} from "./db.ts";
import { readBlueprintGroupSpec, readBlueprintRouterDoc, readBlueprintSuperSpec, readConfigContextFiles, type BlueprintDoc } from "./instance.ts";
import { chat, chatWithUsage, decideChoice, estimateTokens, modelConfig, parseJsonObject, type ChoiceResult, type TokenUsage } from "./llm.ts";
import {
  extractExplicitSummary,
  groupRouterDecisionInstructions,
  groupRouterInput,
  ROUTER_DECISION_INSTRUCTIONS,
  routerDispatchPrompt,
  routerInput,
  splitSummaryAndContent,
  stripAgentSuffix,
  SUPER_SYSTEM,
  superInput,
  truncate,
  type HistoryLine,
} from "./prompts.ts";
import type { TriggerRunner } from "./triggers.ts";

export const MAX_HOPS = 20; // router/super decisions per run
export const MAX_ESCALATIONS = 3; // escalations to super per run
export const GROUP_CONTEXT_LIMIT = 20;
export const LINE_LIMIT = 200;
export const ROUTER_DISPATCH_PROMPT =
  'It is your turn. Check recent messages via `bobber sql \'SELECT id, "from", "to", summary, content FROM messages ORDER BY id DESC LIMIT 10\'` and handle what your role is responsible for.';

export interface Decision {
  to: string;
  message: string;
  reason: string;
  bubble_title?: string;
  candidates?: BubbleCandidate[];
  suggested_profile?: string;
  merge_bubble?: number;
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
  private configDir?: () => string | null;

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

  setConfigDir(fn: () => string | null) {
    this.configDir = fn;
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
    return truncate(row.summary || row.content, 100);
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
      return { from, to: "group", text: truncate(m.summary || m.content, LINE_LIMIT) };
    });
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

  private routerDocText(): string {
    return readBlueprintRouterDoc(this.blueprintDir()) || "(router.md missing)";
  }

  private superSpec() {
    return readBlueprintSuperSpec(this.blueprintDir());
  }

  /**
   * Close any runs whose latest message did not reach "stop" or "bubble" (e.g. left open when a previous daemon exited).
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
         WHERE m."to" NOT IN ('stop', 'bubble', 'user')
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
      const groupSpec = groupId ? readBlueprintGroupSpec(this.blueprintDir()) : null;
      const maxHops = groupSpec?.maxTurns ?? MAX_HOPS;
      let d: Decision;
      let by: "router" | "super" = "router";
      // Without a decision router configured, every hop goes straight to super (no router→super record, no escalation count).
      const routerless = hop <= maxHops && !this.hasRouter();
      if (hop > maxHops) {
        d = {
          to: "stop",
          message: "Hit the hop limit.",
          reason: groupSpec ? `group turn limit ${maxHops}` : `hop limit ${maxHops}`,
        };
      } else if (routerless) {
        d = { to: "super", message: "", reason: "no decision router configured" };
      } else if (groupSpec && groupId) {
        d = await this.callGroupRouter(hop, runId, groupId, groupSpec);
      } else {
        d = await this.callRouter(hop, runId, groupId);
      }
      if (d.to === "super") {
        if (routerless) {
          d = await this.callSuper(hop, d.reason, escalations, runId, groupId);
        } else {
          escalations++;
          this.record({ from: "router", to: "super", content: d.message, reason: d.reason, run_id: runId, group_id: groupId });
          if (escalations > MAX_ESCALATIONS) {
            d = { to: "stop", message: "Escalation limit reached.", reason: `escalation limit ${MAX_ESCALATIONS}` };
          } else {
            d = await this.callSuper(hop, d.reason, escalations, runId, groupId);
          }
        }
        by = "super";
      }
      const res = await this.execute(by, d, hop, escalations, runId, sawActiveKeys, groupId);
      escalations = res.escalations;
      groupId = res.groupId;
      if (!res.agent) return; // stop
      const turnMsg = groupSpec ? this.latestTurnMessage(runId) : this.inboundMessage(runId);
      const groupUserRole = groupSpec ? (groupSpec.userRole?.trim() || "user") : undefined;
      const unread =
        groupSpec && groupId
          ? this.unreadGroupMessages(groupId, res.agent, turnMsg?.id ?? null, groupUserRole!)
          : undefined;
      const promptText =
        res.by === "super" && res.message
          ? res.message
          : routerDispatchPrompt(runId, turnMsg, groupId, groupUserRole, unread);
      await this.dispatch(res.agent, promptText, runId, groupId, hop);
    }
  }

  // ---------- model calls ----------
  /** The router only supports decision models (jev / google); without one, everything goes to super. */
  private hasRouter(): boolean {
    if (this.decisionModel) return true;
    return this.model === defaultModel && !!modelConfig("router");
  }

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
      routerDoc: this.routerDocText(),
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
    {
      const criteria: Record<string, string> = {};
      for (const a of visible) {
        const gLabel = a.group_id ? ` [group: ${a.group_id}${getGroupSummary(a.group_id) ? ` | last: ${getGroupSummary(a.group_id)}` : ""}]` : "";
        criteria[a.name] = `Dispatch next step to running ${a.profile} agent "${a.name}"${gLabel}: ${brief.get(a.profile) ?? ""}`;
      }
      for (const p of profiles) {
        criteria[`new:${p.name}`] = `Create a new agent from profile "${p.name}" and dispatch to it: ${p.brief}`;
      }
      criteria.stop = "This round is done (agent already replied in # Current run and router rules require no further step), or nothing to do.";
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
  }

  private async callGroupRouter(hop: number, runId: number, groupId: string, groupSpec: BlueprintDoc): Promise<Decision> {
    const profiles = this.agents.profiles();
    const userRole = groupSpec.userRole?.trim() || "user";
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
      groupDoc: groupSpec.body,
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
    const lastFromTrigger = !!latestNonSys?.from.startsWith("trigger:");

    const fallbackDecision = (why: string): Decision => {
      if (lastFromAgent) {
        return { to: "stop", message: "", reason: `${why}; after agent reply → stop` };
      }
      const tfb = lastFromTrigger ? groupSpec.triggerFallback?.trim() : "";
      if (tfb && profiles.some((p) => p.name === tfb)) {
        return { to: resolveRoleTarget(tfb), message: "", reason: `${why}; trigger fallback → @${tfb}` };
      }
      const fb = groupSpec.fallback?.trim();
      if (fb && profiles.some((p) => p.name === fb)) {
        return { to: resolveRoleTarget(fb), message: "", reason: `${why}; fallback → @${fb}` };
      }
      return { to: "stop", message: "", reason: why };
    };

    const instructions = groupRouterDecisionInstructions(userRole);
    const routerCfg = this.model === defaultModel ? modelConfig("router") : null;
    const t0 = Date.now();
    try {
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
    } catch (e) {
      this.log(`group router failed: ${(e as Error).message}`);
      return fallbackDecision(`group router failed: ${(e as Error).message}`);
    }
  }

  private async callSuper(
    hop: number,
    why: string,
    escalation: number,
    runId: number,
    groupId: string | null,
  ): Promise<Decision> {
    const superSpec = this.superSpec();
    const superDoc = superSpec.body;
    const instanceContext = readConfigContextFiles(this.configDir?.(), superSpec.contextFiles);
    const activeGroups = this.activeGroups();
    const activeGroupIds = new Set(activeGroups.map((g) => g.id));
    const pendingBubbles = !groupId
      ? listBubbles(this.db, "pending")
          .slice(0, 20)
          .map((b) => ({ id: b.id, title: b.title, summary: b.summary, source: b.source, ts: b.updated_at }))
      : [];
    const recentDecisions = !groupId
      ? listRollingTriageDecisions(this.db, activeGroupIds, 25).map((d) => ({
          source: d.source,
          bubbleTitle: d.bubble_title,
          eventExcerpt: d.event_excerpt,
          action: d.action,
          chosenGroupId: d.chosen_group_id,
          chosenGroupTitle: d.chosen_group_title,
          aiTopGroup: d.ai_top_group,
        }))
      : [];

    const input = superInput({
      routerDoc: this.routerDocText(),
      superDoc: superDoc || undefined,
      instanceContext: instanceContext || undefined,
      profiles: this.agents.profiles(),
      agents: this.agents.list(true),
      triggers: this.triggers.list(),
      activeGroups,
      pendingBubbles,
      recentDecisions,
      hop,
      escalation,
      runId,
      groupId,
      currentRun: this.runHistory(this.runMessages(runId)),
      history: groupId ? this.groupContext(groupId, runId) : [],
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
          archiveGroup(this.db, gid, true);
          this.onChange("groups");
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

    if (d.to === "stop" || d.to === "user") {
      this.record({ from: by, to: d.to, content: by === "super" ? d.message : "", reason, run_id: runId, group_id: groupId });
      return { agent: null, by, message: "", escalations, groupId };
    }

    if (by === "super" && d.to === "bubble") {
      const inbound = this.inboundMessage(runId);
      const title = d.bubble_title || truncate(inbound?.summary || inbound?.content || d.reason || "待归类事项", 24);
      const summary = truncate(d.message || d.reason || inbound?.summary || inbound?.content || "", 200);
      const bubble = createOrMergeBubble(this.db, {
        mergeBubbleId: d.merge_bubble ?? null,
        title,
        summary,
        source: inbound?.from ?? "",
        candidates: d.candidates ?? [],
        suggestedProfile: d.suggested_profile ?? null,
        runId,
      });
      this.onChange("bubbles");
      this.record({
        from: "super",
        to: "bubble",
        content: d.message,
        summary: `气泡 #${bubble.id}: ${bubble.title}`,
        reason,
        run_id: runId,
        group_id: groupId,
      });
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
            : await this.callSuper(hop, problem, escalations, runId, groupId);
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

  resolveBubble(
    bubbleId: number,
    opts: {
      action: "assign" | "new_group" | "ignore";
      groupId?: string;
      title?: string;
      folderId?: string | null;
      profile?: string | null;
      wake?: boolean;
    },
  ): { bubble: BubbleRow; groupId: string | null; wokenRunId: number | null } {
    const bubble = getBubble(this.db, bubbleId);
    if (!bubble) throw new Error(`unknown bubble: ${bubbleId}`);

    let candidates: BubbleCandidate[] = [];
    try {
      const parsed = JSON.parse(bubble.candidates || "[]");
      if (Array.isArray(parsed)) candidates = parsed;
    } catch {}
    const aiTopGroup = candidates[0]?.group ?? null;

    let runIds: number[] = [];
    try {
      const parsed = JSON.parse(bubble.run_ids || "[]");
      if (Array.isArray(parsed)) runIds = parsed.map(Number).filter(Number.isFinite);
    } catch {}
    const latestRunId = runIds[runIds.length - 1] ?? null;
    const latestInbound = latestRunId ? this.inboundMessage(latestRunId) : null;
    const eventExcerpt = truncate(latestInbound?.summary || latestInbound?.content || bubble.summary, 240);

    if (opts.action === "ignore") {
      this.db.run(`UPDATE bubbles SET status = 'ignored', updated_at = ? WHERE id = ?`, [now(), bubble.id]);
      recordTriageDecision(this.db, {
        source: bubble.source,
        bubbleTitle: bubble.title,
        eventExcerpt,
        aiTopGroup,
        action: "ignore",
      });
      this.onChange("bubbles");
      this.onChange("triage_decisions");
      return { bubble: getBubble(this.db, bubble.id)!, groupId: null, wokenRunId: null };
    }

    let targetGroupId: string;
    let targetGroupTitle: string;
    if (opts.action === "new_group") {
      const created = createGroup(this.db, {
        id: opts.groupId,
        title: opts.title?.trim() || bubble.title,
        folderId: opts.folderId ?? null,
      });
      targetGroupId = created.id;
      targetGroupTitle = created.title;
      this.onChange("groups");
    } else {
      const gid = normalizeGroupId(opts.groupId, { stripNewPrefix: true });
      if (!gid) throw new Error("missing groupId for assign");
      archiveGroup(this.db, gid, false);
      const row = this.db.query(`SELECT title FROM groups WHERE id = ?`).get(gid) as { title: string } | null;
      targetGroupId = gid;
      targetGroupTitle = row?.title || gid;
      this.onChange("groups");
    }

    for (const rid of runIds) {
      this.db.run(`UPDATE messages SET group_id = ? WHERE run_id = ?`, [targetGroupId, rid]);
      this.db.run(`UPDATE token_usage SET group_id = ? WHERE run_id = ?`, [targetGroupId, rid]);
    }
    this.db.run(
      `UPDATE bubbles SET status = 'assigned', assigned_group_id = ?, updated_at = ? WHERE id = ?`,
      [targetGroupId, now(), bubble.id],
    );
    recordTriageDecision(this.db, {
      source: bubble.source,
      bubbleTitle: bubble.title,
      eventExcerpt,
      aiTopGroup,
      action: opts.action,
      chosenGroupId: targetGroupId,
      chosenGroupTitle: targetGroupTitle,
    });
    this.onChange("bubbles");
    this.onChange("messages");
    this.onChange("triage_decisions");

    let wokenRunId: number | null = null;
    if (opts.wake !== false && latestRunId) {
      const chosenProfile = (opts.profile ?? bubble.suggested_profile ?? "").trim();
      const extraMsgs = runIds
        .slice(0, -1)
        .map((rid) => this.inboundMessage(rid))
        .filter((m): m is MessageRow => !!m)
        .map((m) => `[合并消息 #${m.id} from ${m.from}] ${m.content || m.summary}`);
      const hintLine = chosenProfile ? `[suggested_profile=${chosenProfile}]` : "";
      const triageContent = [
        `人工已将待归类气泡 #${bubble.id}「${bubble.title}」关联到需求组「${targetGroupTitle}」(${targetGroupId})。`,
        hintLine,
        ...extraMsgs,
      ]
        .filter(Boolean)
        .join("\n");
      this.record({
        from: "user:triage",
        to: "router",
        content: triageContent,
        summary: `已关联到「${targetGroupTitle}」${chosenProfile ? ` (建议 ${chosenProfile})` : ""}`,
        run_id: latestRunId,
        group_id: targetGroupId,
      });
      wokenRunId = latestRunId;
      this.run(latestRunId, targetGroupId).catch((e) =>
        this.log(`bubble resume crashed (bubble ${bubble.id}, run ${latestRunId}): ${(e as Error).stack ?? e}`),
      );
    }

    return { bubble: getBubble(this.db, bubble.id)!, groupId: targetGroupId, wokenRunId };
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
    bubble_title: typeof o.bubble_title === "string" && o.bubble_title.trim() ? o.bubble_title.trim() : undefined,
    candidates: Array.isArray(o.candidates)
      ? o.candidates
          .filter((c: any) => c && typeof c.group === "string" && c.group.trim())
          .map((c: any) => ({
            group: String(c.group).trim(),
            ...(typeof c.score === "number" && Number.isFinite(c.score) ? { score: c.score } : {}),
            ...(typeof c.reason === "string" && c.reason.trim() ? { reason: c.reason.trim() } : {}),
          }))
          .slice(0, 5)
      : undefined,
    suggested_profile:
      typeof o.suggested_profile === "string" && o.suggested_profile.trim() ? o.suggested_profile.trim() : undefined,
    merge_bubble:
      typeof o.merge_bubble === "number" && Number.isFinite(o.merge_bubble) && o.merge_bubble > 0
        ? Math.floor(o.merge_bubble)
        : undefined,
    group: typeof o.group === "string" && o.group.trim() ? o.group.trim() : undefined,
    group_title: typeof o.group_title === "string" && o.group_title.trim() ? o.group_title.trim() : undefined,
    retire: Array.isArray(o.retire) ? o.retire.map(String) : undefined,
    retire_group: Array.isArray(o.retire_group) ? o.retire_group.map(String) : undefined,
    trigger_add: Array.isArray(o.trigger_add) ? o.trigger_add : undefined,
    trigger_rm: Array.isArray(o.trigger_rm) ? o.trigger_rm.map(String) : undefined,
  };
}
