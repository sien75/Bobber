import {version} from "../package.json";

export const help =
  "Bobber " +
  version +
  " — Visualization and continuous learning for AI projects\n" +
  [
    "",
    "Usage: bobber <command> [options]",
    "",
    "Server",
    "  up [--port 7500]               Start the local server",
    "  down                           Stop the server",
    "  status                         Show server status",
    "",
    "Project",
    "  create [dir]                   Create missing blueprint files (default: cwd)",
    "  register <id> [dir]            Register an existing blueprint (default: cwd)",
    "  unregister <id>                Keep the blueprint and data, remove registration",
    "  ls                             List project IDs, blueprint paths and view URLs",
    "",
    "Data",
    "  sql <id> <statement>           Run one statement [--params '[...]']",
    "  file ls <id> [path]            List files",
    "  file get <id> <path>           Write raw bytes to stdout",
    "  file put <id> <path>           Store bytes from stdin",
    "  file rm <id> <path>            Remove one file",
    "",
    "Memory",
    "  memory get <id>                Read project memory",
    "  memory evolve <id>             Summarize now and reset the schedule on success",
    "  memory status <id>             Show policy and next run (Unix ms)",
    "  memory history <id>            Show evolution results",
    "",
    "Options",
    "  -h, --help                     Show help",
    "  -v, --version                  Show version",
  ].join("\n");
