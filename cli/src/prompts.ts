// Prompt templates for router, super and agents. All plain text; only router/super output is JSON.

export const ROUTER_DECISION_INSTRUCTIONS =
  "You are the router (dispatcher). Follow the # SOP if/else rules and check # Current run first. " +
  "Pick ONE next target: reuse a running agent or create new:<profile> for an unhandled inbound event; " +
  'pick "stop" if an agent already replied in # Current run and no further step is needed; ' +
  'pick "super" if unsure or if agent retirement / trigger changes / complex instructions are needed.';

export const ROUTER_SYSTEM = `You are the router (dispatcher), not a worker.
You only decide the next hop from the SOP (treat it as if/else rules) and # Current run.
Pick ONE target:
- <agent name>: an existing running agent should handle the next step.
- new:<profile>: create a new agent from a profile for the next step.
- stop: this round is done, or there is nothing to do.
- super: you are unsure, or complex instructions / agent or trigger changes are needed.
Do not do the agent's work (no classifying, no SQL, no business writeups, no task instructions).
Check # Current run first: if the agent already replied in # Current run and the SOP does not require another hop, output "stop".
Do not re-dispatch an agent just to "confirm", "stand by", or "follow up".
Output JSON only: {"to": "...", "reason": "..."}`;

export const SUPER_SYSTEM = `You are the supervisor. The dispatcher could not decide the next step.
Based on the full state below, decide:
- <agent name>: hand the task to an existing agent.
- new:<profile>: create a new agent from a profile and hand the task to it.
- stop: nothing more to do, or cannot proceed further.
You may also assign or create an execution group ("group": "<existing_group_id>" or "new:<group_id>", plus an optional short Chinese/human-readable "group_title" when creating or updating a group), retire agents ("retire") or whole groups ("retire_group"), and add or remove triggers.
Do not do the work yourself. Output JSON only:
{"to": "...", "message": "...", "reason": "...", "group": "<group_id | new:<group_id>>", "group_title": "<short title>", "retire": ["<agent name>"], "retire_group": ["<group_id>"], "trigger_add": [{"name": "...", "type": "cron|interval|stream|webhook|watch", "spec": {}}], "trigger_rm": ["<trigger name>"]}
group, group_title, retire, retire_group, trigger_add and trigger_rm are optional.
Trigger spec: cron {"expr": "*/5 * * * *", "text": "..."}; interval {"every": "5m", "command": "..."}; stream {"command": "..."}; webhook {"path": "..."}; watch {"path": "..."}.`;

export interface Profile {
  name: string;
  text: string;
  brief: string; // first non-empty line
  scope?: "group" | "global";
}

export interface HistoryLine {
  from: string;
  to: string;
  text: string;
}

export function formatHistory(lines: HistoryLine[]): string {
  return lines.map((l) => `${l.from} → ${l.to}: ${l.text}`).join("\n") || "(none)";
}

export function routerInput(args: {
  sop: string;
  running: { name: string; profile: string; brief: string; groupId?: string | null; groupSummary?: string }[];
  profiles: Profile[];
  hop: number;
  runId: number;
  groupId?: string | null;
  groupContext?: HistoryLine[];
  currentRun: HistoryLine[];
}): string {
  const running =
    args.running
      .map((a) => {
        if (a.groupId) {
          const tail = a.groupSummary ? ` | last: ${a.groupSummary}` : "";
          return `- ${a.name} (${a.profile}) [group: ${a.groupId}]: ${a.brief}${tail}`;
        }
        return `- ${a.name} (${a.profile}): ${a.brief}`;
      })
      .join("\n") || "(none)";
  const profiles = args.profiles.map((p) => `- ${p.name}: ${p.brief}`).join("\n") || "(none)";
  const groupSection =
    args.groupId && args.groupContext?.length
      ? `\n# Group context (group_id=${args.groupId})\n${formatHistory(args.groupContext)}\n`
      : "";
  const runHeader = args.groupId
    ? `# Current run (run_id=${args.runId}, group_id=${args.groupId}, hop=${args.hop})`
    : `# Current run (run_id=${args.runId}, hop=${args.hop})`;
  return `# SOP
${args.sop}

# Running agents
${running}

# Profiles
${profiles}
${groupSection}
${runHeader}
${formatHistory(args.currentRun)}`;
}

export function superInput(args: {
  sop: string;
  profiles: Profile[];
  agents: { name: string; profile: string; status: string; last_active_at: string; group_id?: string | null }[];
  triggers: { name: string; type: string; spec: string; enabled: number; group_id?: string | null }[];
  activeGroups?: { id: string; agents: string[]; summary: string }[];
  hop: number;
  escalation: number;
  runId?: number;
  groupId?: string | null;
  currentRun?: HistoryLine[];
  history: HistoryLine[];
  why: string;
}): string {
  const profiles = args.profiles.map((p) => `## ${p.name}\n${p.text}`).join("\n\n") || "(none)";
  const agents =
    args.agents
      .map((a) => {
        const g = a.group_id ? ` [group: ${a.group_id}]` : "";
        return `- ${a.name} (${a.profile})${g}: ${a.status}, last active ${a.last_active_at}`;
      })
      .join("\n") || "(none)";
  const triggers =
    args.triggers
      .map((t) => {
        const g = t.group_id ? ` [group: ${t.group_id}]` : "";
        return `- ${t.name}${g}: ${t.type} ${t.spec}${t.enabled ? "" : " (disabled)"}`;
      })
      .join("\n") || "(none)";
  const groupsSection =
    args.activeGroups && args.activeGroups.length
      ? `\n# Active groups\n${args.activeGroups
          .map((g) => `- ${g.id} (agents: ${g.agents.join(", ") || "none"})${g.summary ? `: ${g.summary}` : ""}`)
          .join("\n")}\n`
      : "";
  const runHeader = args.groupId
    ? `# Current run (run_id=${args.runId}, group_id=${args.groupId}, hop=${args.hop})`
    : `# Current run (run_id=${args.runId}, hop=${args.hop})`;
  const current =
    args.runId !== undefined ? `\n${runHeader}\n${formatHistory(args.currentRun ?? [])}\n` : "\n";
  return `# SOP
${args.sop}

# Profiles
${profiles}

# Agents
${agents}

# Triggers
${triggers}
${groupsSection}${current}# Recent messages (hop ${args.hop}, escalation ${args.escalation})
${formatHistory(args.history)}

# Why escalated
${args.why || "(no reason given)"}`;
}

export function routerDispatchPrompt(
  runId: number,
  inbound?: { id: number; from: string; content: string } | null,
  groupId?: string | null,
): string {
  if (!inbound) {
    return 'It is your turn. Check recent messages via `bobber sql \'SELECT id, "from", "to", summary, content FROM messages ORDER BY id DESC LIMIT 10\'` and handle what your role is responsible for.';
  }
  const groupPart = groupId ? `, group_id=${groupId}` : "";
  return (
    `It is your turn. (run_id=${runId}${groupPart}, inbound message id=${inbound.id}, from=${inbound.from})\n` +
    `Handle what your role is responsible for on this inbound event (query \`messages\` via \`bobber sql\` if you need surrounding history):\n\n` +
    inbound.content
  );
}

export function agentBootstrap(name: string, profileText: string): string {
  return `You are ${name}, an agent in a Bobber app.
Use bobber to read/write shared data, store files, and register triggers.
Instance config lives in $BOBBER_CONFIG_DIR and runtime state in $BOBBER_STATE_DIR.
To check recent context, run:
bobber sql 'SELECT id, "from", "to", summary, content FROM messages ORDER BY id DESC LIMIT 10'

# Your role
${profileText}

# Reply rule
Always reply in a two-part \`content + summary\` structure:
1. Write your detailed findings, actions, or response in the body (this becomes \`content\`).
2. End with a single concise line (≤100 chars) starting with \`[summary]\` (this becomes \`summary\`, shown on the flow graph and at the top of your message):
[summary] <progress/result>; <questions or requests>
Next steps are decided by the dispatcher.`;
}

/** Extract an explicit trailing "[summary] ..." line and return { summary, content } with that line removed from content. */
export function extractExplicitSummary(text: string): { summary: string; content: string } | null {
  const lines = text.trim().split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /^\s*\[summary\]\s*(.*)$/i.exec(lines[i]!);
    if (m) {
      const summary = m[1]!.trim();
      if (!summary) continue;
      const content = [...lines.slice(0, i), ...lines.slice(i + 1)].join("\n").trim();
      return { summary, content };
    }
  }
  return null;
}

/** Split an agent reply into separate { summary, content }, falling back to extractSummary when no [summary] line exists. */
export function splitSummaryAndContent(reply: string): { summary: string; content: string } {
  const explicit = extractExplicitSummary(reply);
  if (explicit) return explicit;
  return { summary: extractSummary(reply), content: reply.trim() };
}

/** Extract the trailing "[summary] ..." line; fall back to the last 200 chars. */
export function extractSummary(reply: string): string {
  const lines = reply.trim().split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /^\s*\[summary\]\s*(.*)$/i.exec(lines[i]!);
    if (m) return m[1]!.trim();
  }
  const t = reply.trim();
  return t.length > 200 ? t.slice(-200) : t;
}

export function truncate(s: string, n: number): string {
  s = s.replace(/\s+/g, " ").trim();
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}
