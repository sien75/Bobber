// A fake endpoint: OpenAI-compatible chat and a System-1 decision endpoint (/systemone) for the router.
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
      const decision = routerDecide(user);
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
    if (/^[@\w:-]+ → [@\w:-]+: /.test(lines[i]!)) {
      lastHop = lines[i]!;
      break;
    }
  }
  const from = lastHop.split(" → ")[0]!;
  if (currentRun.includes("HANDOFF")) {
    if (from === "@helper") return { to: "lead", reason: "return evidence" };
    if (from === "@lead") return { to: currentRun.includes("@helper →") ? "user" : "helper", reason: "follow-up" };
  }
  if (from.startsWith("agent:") || from === "@worker") {
    return { to: "stop", reason: "agent done" };
  }
  if (currentRun.includes("REPLY")) return { to: "stop", reason: "user replied" };
  if (currentRun.includes("BADTARGET")) return { to: "ghost", reason: "typo" };
  return { to: "worker", reason: "worker handles requests" };
}
