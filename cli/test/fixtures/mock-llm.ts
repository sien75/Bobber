// A fake endpoint: OpenAI-compatible chat for super, and a System-1 decision endpoint (/systemone) for the router.
export function startMockLlm() {
  const calls: { model: string; system: string; user: string }[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const body: any = await req.json();
      if (new URL(req.url).pathname.endsWith("/systemone")) {
        // System-1 decision endpoint used by the router (closed-set choice).
        const d = routerDecide(String(body.state));
        calls.push({ model: body.model, system: "decision", user: String(body.state) });
        return Response.json({ answers: { next: { choice: d.to, probabilities: { [d.to]: 0.95 }, confidence: 0.95 } } });
      }
      const system = body.messages[0].content as string;
      const user = body.messages[1].content as string;
      calls.push({ model: body.model, system, user });
      const decision = body.model === "mock-super" ? superDecide(user) : routerDecide(user);
      // wrap in a code fence to exercise tolerant JSON parsing
      const content = "```json\n" + JSON.stringify(decision) + "\n```";
      return Response.json({ choices: [{ message: { role: "assistant", content } }] });
    },
  });
  return { url: `http://127.0.0.1:${server.port}/v1`, calls, stop: () => server.stop(true) };
}

function section(input: string, title: string): string {
  const m = new RegExp(`(?:^|\\n)# ${title}[^\\n]*\\n([\\s\\S]*?)(?:\\n# |$)`).exec(input);
  return m ? m[1]!.trim() : "";
}

function routerDecide(input: string) {
  const currentRun = section(input, "Current run");
  const lines = currentRun.split("\n");
  let lastHop = lines[lines.length - 1] ?? "";
  for (let i = lines.length - 1; i >= 0; i--) {
    if (/^[\w:-]+ → [\w:-]+: /.test(lines[i]!)) {
      lastHop = lines[i]!;
      break;
    }
  }
  const from = lastHop.split(" → ")[0]!;
  const running = section(input, "Running agents");
  if (from.startsWith("agent:")) {
    return { to: "stop", reason: "agent done" };
  }
  if (currentRun.includes("REPLY")) return { to: "stop", reason: "user replied" };
  if (currentRun.includes("ESCALATE")) return { to: "super", reason: "not sure" };
  if (currentRun.includes("BADTARGET")) return { to: "ghost", reason: "typo" };
  const target = running.includes("- worker-1 ") ? "worker-1" : "new:worker";
  return { to: target, reason: "worker handles requests" };
}

function superDecide(input: string) {
  const agents = section(input, "Agents");
  const target = /- worker-1 \(worker\): active/.test(agents) ? "worker-1" : "new:worker";
  return {
    to: target,
    message: "escalated task",
    reason: "super decided",
    trigger_add: [{ name: "from-super", type: "cron", spec: { expr: "0 0 1 1 *" } }],
  };
}
