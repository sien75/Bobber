// A fake ACP agent for tests. Speaks JSON-RPC over stdio like `agy acp` would.
// On each prompt it writes a row into `results` through the real bobber CLI, then replies with a summary.
import { createInterface } from "node:readline";

const CLI = process.env.BOBBER_TEST_CLI!;
let promptCount = 0;
let nextId = 1000;
const waiting = new Map<number, (v: any) => void>();

function send(o: unknown) {
  process.stdout.write(JSON.stringify(o) + "\n");
}

function bobber(...args: string[]) {
  const r = Bun.spawnSync(["bun", CLI, ...args], { env: process.env });
  if (r.exitCode !== 0) throw new Error(`bobber ${args.join(" ")} failed: ${r.stderr.toString()}`);
  return r.stdout.toString();
}

function askPermission(sessionId: string): Promise<any> {
  const id = nextId++;
  send({
    jsonrpc: "2.0",
    id,
    method: "session/request_permission",
    params: {
      sessionId,
      toolCall: { toolCallId: "t1", title: "write file" },
      options: [
        { optionId: "no", name: "Reject", kind: "reject_once" },
        { optionId: "yes", name: "Allow", kind: "allow_once" },
      ],
    },
  });
  return new Promise((r) => waiting.set(id, r));
}

const rl = createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  const msg = JSON.parse(line);
  if (msg.id !== undefined && !msg.method) {
    waiting.get(msg.id)?.(msg.result);
    waiting.delete(msg.id);
    return;
  }
  if (msg.method === "initialize") return send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  if (msg.method === "session/new") return send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "s-" + process.pid } });
  if (msg.method === "session/prompt") {
    promptCount++;
    const text: string = msg.params.prompt.map((b: any) => b.text).join("");
    const bootstrap = text.includes("# Your role") ? "yes" : "no";
    const rawTask = text.includes("# Task\n") ? text.split("# Task\n").pop()!.trim() : text.trim();
    const task = rawTask.startsWith("It is your turn.")
      ? JSON.parse(bobber("sql", 'SELECT content FROM messages WHERE content != "" ORDER BY id DESC LIMIT 1'))[0]?.content ?? rawTask
      : rawTask;
    let perm = "none";
    if (task.includes("PERM")) {
      const r = await askPermission(msg.params.sessionId);
      perm = r?.outcome?.optionId ?? "none";
    }
    bobber("sql", "CREATE TABLE IF NOT EXISTS results (id INTEGER PRIMARY KEY, task TEXT, agent TEXT)");
    bobber("sql", "INSERT INTO results (task, agent) VALUES (?, ?)", "--params", JSON.stringify([task, process.env.BOBBER_AGENT]));
    const ask = task.includes("ASK") ? "need human to confirm" : "none";
    const reply = `Handled: ${task}\n[summary] done #${promptCount} bootstrap=${bootstrap} perm=${perm}; ${ask}`;
    for (const chunk of [reply.slice(0, 10), reply.slice(10)]) {
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: chunk } } },
      });
    }
    return send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
  }
  if (msg.id !== undefined) send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "nope" } });
});
