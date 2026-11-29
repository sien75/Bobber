// Prompt templates for router, super and agents. All plain text; only router/super output is JSON.

export const ROUTER_SYSTEM = `You are a decision-only dispatcher. Based on the SOP and recent messages, pick ONE target:
- <agent name>: an existing running agent should handle the next step.
- new:<profile>: create a new agent from a profile for the next step.
- stop: this round is done, or there is nothing to do.
- super: you are unsure, or complex instructions / agent or trigger changes are needed.
Do not write task instructions or do the work yourself. Output JSON only: {"to": "...", "reason": "..."}`;

export const SUPER_SYSTEM = `You are the supervisor. The dispatcher could not decide the next step.
Based on the full state below, decide:
- <agent name>: hand the task to an existing agent.
- new:<profile>: create a new agent from a profile and hand the task to it.
- stop: nothing more to do, or cannot proceed further.
You may also retire agents and add or remove triggers.
Do not do the work yourself. Output JSON only:
{"to": "...", "message": "...", "reason": "...", "retire": ["<agent name>"], "trigger_add": [{"name": "...", "type": "cron|interval|webhook|watch", "spec": {}}], "trigger_rm": ["<trigger name>"]}
retire, trigger_add and trigger_rm are optional.
Trigger spec: cron {"expr": "*/5 * * * *", "text": "..."}; interval {"every": "5m", "command": "..."}; webhook {"path": "..."}; watch {"path": "..."}.`;

export interface Profile {
  name: string;
  text: string;
  brief: string; // first non-empty line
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
  running: { name: string; profile: string; brief: string }[];
  profiles: Profile[];
  hop: number;
  history: HistoryLine[];
}): string {
  const running = args.running.map((a) => `- ${a.name} (${a.profile}): ${a.brief}`).join("\n") || "(none)";
  const profiles = args.profiles.map((p) => `- ${p.name}: ${p.brief}`).join("\n") || "(none)";
  return `# SOP
${args.sop}

# Running agents
${running}

# Profiles
${profiles}

# Recent messages (hop ${args.hop})
${formatHistory(args.history)}`;
}

export function superInput(args: {
  sop: string;
  profiles: Profile[];
  agents: { name: string; profile: string; status: string; last_active_at: string }[];
  triggers: { name: string; type: string; spec: string; enabled: number }[];
  hop: number;
  escalation: number;
  history: HistoryLine[];
  why: string;
}): string {
  const profiles = args.profiles.map((p) => `## ${p.name}\n${p.text}`).join("\n\n") || "(none)";
  const agents =
    args.agents.map((a) => `- ${a.name} (${a.profile}): ${a.status}, last active ${a.last_active_at}`).join("\n") ||
    "(none)";
  const triggers =
    args.triggers.map((t) => `- ${t.name}: ${t.type} ${t.spec}${t.enabled ? "" : " (disabled)"}`).join("\n") ||
    "(none)";
  return `# SOP
${args.sop}

# Profiles
${profiles}

# Agents
${agents}

# Triggers
${triggers}

# Recent messages (hop ${args.hop}, escalation ${args.escalation})
${formatHistory(args.history)}

# Why escalated
${args.why || "(no reason given)"}`;
}

export function agentBootstrap(name: string, profileText: string): string {
  return `You are ${name}, an agent in a Bobber workflow.
Use bobber to read/write shared data, store files, and register triggers.
To check recent context, run:
bobber sql 'SELECT id, "from", "to", summary, content FROM messages ORDER BY id DESC LIMIT 10'

# Your role
${profileText}

# Reply rule
Reply freely, but end with one line (≤100 chars):
[summary] <progress/result>; <questions or requests>
Next steps are decided by the dispatcher.`;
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
