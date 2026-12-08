// Prompt templates for router, super and agents. All plain text; only router/super output is JSON.

export const ROUTER_DECISION_INSTRUCTIONS =
  "You are the router (dispatcher). Follow the # Router Rules if/else rules and check # Current run first. " +
  "Pick ONE next target: reuse a running agent or create new:<profile> for an unhandled inbound event; " +
  'pick "stop" if an agent already replied in # Current run and no further step is needed; ' +
  'pick "super" if unsure or if agent retirement / trigger changes / complex instructions are needed.';

export const SUPER_SYSTEM = `You are the supervisor. The dispatcher could not decide the next step.
Based on the state below, decide ONE target:
- <agent name>: hand the task to an existing active agent.
- new:<profile>: create a new agent from a profile and hand the task to it.
- bubble: stage an ambiguous/unassigned inbound event as a pending human-triage bubble with a concise short title ("bubble_title" <= 12 chars), a clear <= 40-char human-readable card summary in "message" (what happened + what needs human attention; no routing boilerplate or raw chat/trigger prefixes), and at most 1 candidate existing group in "candidates" (leave "candidates" empty [] when suggesting a new group, or merge into an existing pending bubble via "merge_bubble").
- stop: nothing more to do, noise/irrelevant, or cannot proceed further.
You may also assign or create an execution group ("group": "<existing_group_id>" or "new:<group_id>", plus an optional short human-readable "group_title" when creating or updating a group), retire agents ("retire") or whole groups ("retire_group"), and add or remove triggers.
Do not do the work yourself. Output JSON only:
{"to": "...", "message": "...", "reason": "...", "bubble_title": "<short title <=18 chars when to=bubble>", "candidates": [{"group": "<existing_group_id>", "score": 0.85, "reason": "<why>"}], "suggested_profile": "<profile>", "merge_bubble": 12, "group": "<group_id | new:<group_id>>", "group_title": "<short title>", "retire": ["<agent name>"], "retire_group": ["<group_id>"], "trigger_add": [{"name": "...", "type": "cron|interval|stream|webhook|watch", "spec": {}}], "trigger_rm": ["<trigger name>"]}
Only "to" and "reason" are required; all other fields are optional.
Trigger spec: cron {"expr": "*/5 * * * *", "text": "..."}; interval {"every": "5m", "command": "..."}; stream {"command": "..."}; webhook {"path": "..."}; watch {"path": "..."}.`;

export interface Profile {
  name: string;
  text: string;
  brief: string; // first non-empty line
  scope?: "group" | "global";
  contextFiles?: string[];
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
  routerDoc: string;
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
  return `# Router Rules
${args.routerDoc}

# Running agents
${running}

# Profiles
${profiles}
${groupSection}
${runHeader}
${formatHistory(args.currentRun)}`;
}

export function superInput(args: {
  routerDoc: string;
  superDoc?: string;
  instanceContext?: string;
  profiles: Profile[];
  agents: { name: string; profile: string; status: string; last_active_at: string; group_id?: string | null }[];
  triggers: { name: string; type: string; spec: string; enabled: number; group_id?: string | null }[];
  activeGroups?: { id: string; title?: string; folder?: string | null; agents: string[]; summary: string }[];
  pendingBubbles?: { id: number; title: string; summary: string; source: string; ts: string }[];
  recentDecisions?: {
    source: string;
    bubbleTitle: string;
    eventExcerpt?: string;
    action: string;
    chosenGroupId?: string | null;
    chosenGroupTitle?: string | null;
    aiTopGroup?: string | null;
  }[];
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
          .map((g) => {
            const label = g.title && g.title !== g.id ? ` "${g.title}"` : "";
            const folder = g.folder ? ` [${g.folder}]` : "";
            const ag = g.agents.length ? ` (agents: ${g.agents.join(", ")})` : "";
            return `- ${g.id}${label}${folder}${ag}${g.summary ? `: ${g.summary}` : ""}`;
          })
          .join("\n")}\n`
      : "";
  const bubblesSection =
    args.pendingBubbles && args.pendingBubbles.length
      ? `\n# Pending bubbles\n${args.pendingBubbles
          .map((b) => `- #${b.id} "${b.title}" (${b.source || "unknown"}, ${b.ts.slice(0, 16)}): ${b.summary}`)
          .join("\n")}\n`
      : "";
  const decisionsSection =
    args.recentDecisions && args.recentDecisions.length
      ? `\n# Recent human decisions (for reference)\n${args.recentDecisions
          .map((d) => {
            const target =
              d.action === "ignore"
                ? "IGNORED"
                : `${d.chosenGroupId}${d.chosenGroupTitle ? ` "${d.chosenGroupTitle}"` : ""}`;
            const corr = d.aiTopGroup && d.aiTopGroup !== d.chosenGroupId ? ` (corrected from ${d.aiTopGroup})` : "";
            const excerpt = d.eventExcerpt ? ` | ${d.eventExcerpt}` : "";
            return `- [${d.source || "event"}] "${d.bubbleTitle}"${excerpt} => ${target}${corr}`;
          })
          .join("\n")}\n`
      : "";
  const runHeader = args.groupId
    ? `# Current run (run_id=${args.runId}, group_id=${args.groupId}, hop=${args.hop})`
    : `# Current run (run_id=${args.runId}, hop=${args.hop})`;
  const current =
    args.runId !== undefined ? `\n${runHeader}\n${formatHistory(args.currentRun ?? [])}\n` : "\n";
  const superPolicySection = args.superDoc ? `# Super Rules\n${args.superDoc}\n\n` : "";
  const ctxSection = args.instanceContext ? `# Instance Context\n${args.instanceContext}\n\n` : "";
  const historySection = args.history.length
    ? `\n# Recent messages (hop ${args.hop}, escalation ${args.escalation})\n${formatHistory(args.history)}\n`
    : `\n# Dispatch meta\nhop ${args.hop}, escalation ${args.escalation}\n`;
  return `${superPolicySection}${ctxSection}# Router Rules
${args.routerDoc}

# Profiles
${profiles}

# Agents
${agents}

# Triggers
${triggers}
${groupsSection}${bubblesSection}${decisionsSection}${current}${historySection}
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

export function agentBootstrap(name: string, profileText: string, instanceContext?: string): string {
  const ctxSection = instanceContext ? `\n\n# Instance Context\n${instanceContext}` : "";
  return `You are ${name}, an agent in a Bobber app.
Use bobber to read/write shared data, store files, and register triggers.
Instance config lives in $BOBBER_CONFIG_DIR and runtime state in $BOBBER_STATE_DIR.
To check recent context, run:
bobber sql 'SELECT id, "from", "to", summary, content FROM messages ORDER BY id DESC LIMIT 10'

# Your role
${profileText}${ctxSection}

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
