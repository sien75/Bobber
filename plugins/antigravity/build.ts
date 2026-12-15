import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

const built = await Bun.build({
  entrypoints: [join(HERE, "ui-entry.ts")],
  target: "browser",
  minify: true,
});

if (!built.success) {
  for (const log of built.logs) console.error(log);
  process.exit(1);
}

const js = (await built.outputs[0]!.text()).replace(/<\/script>/gi, "<\\/script>");

const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Bobber</title>
  <style>
    :root {
      --bg: #ffffff;
      --surface: #f8fafc;
      --line: #e2e8f0;
      --text: #0f172a;
      --muted: #64748b;
      --accent: #2563eb;
      --accent-hover: #1d4ed8;
    }
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      overflow: hidden;
      background: var(--bg);
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", sans-serif;
    }
    iframe {
      display: block;
      width: 100%;
      height: 100%;
      border: 0;
      background: var(--bg);
    }
    iframe[hidden], .offline-view[hidden] { display: none; }
    .offline-view {
      width: 100%;
      height: 100%;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
      box-sizing: border-box;
      background: var(--bg);
    }
    .offline-card {
      width: 100%;
      max-width: 480px;
      border: 1px solid var(--line);
      background: var(--surface);
      border-radius: 0;
      padding: 20px 22px;
      box-sizing: border-box;
    }
    .offline-title {
      margin: 0 0 8px 0;
      font-size: 15px;
      font-weight: 600;
      color: var(--text);
    }
    .offline-desc {
      margin: 0 0 14px 0;
      font-size: 13px;
      line-height: 1.55;
      color: var(--muted);
    }
    .cmd-box {
      font-size: 13px;
      line-height: 1.55;
      padding: 10px 12px;
      border-radius: 0;
      border: 1px solid var(--line);
      background: var(--bg);
      color: var(--text);
      user-select: all;
      margin-bottom: 14px;
      word-break: break-word;
    }
    .offline-actions {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .offline-status {
      margin-top: 10px;
      min-height: 16px;
      font-size: 12px;
      color: var(--muted);
    }
    .btn {
      appearance: none;
      border: 1px solid var(--accent);
      background: var(--accent);
      color: #ffffff;
      border-radius: 0;
      padding: 6px 12px;
      font-size: 12.5px;
      cursor: pointer;
      white-space: nowrap;
      font-family: inherit;
    }
    .btn:hover { background: var(--accent-hover); border-color: var(--accent-hover); }
    .btn.secondary {
      border-color: var(--line);
      background: var(--bg);
      color: var(--text);
    }
    .btn.secondary:hover { background: var(--surface); border-color: #cbd5e1; }
    .btn:disabled { opacity: 0.5; cursor: not-allowed; }
  </style>
</head>
<body>
  <iframe id="bobber-frame" __INITIAL_FRAME_ATTR__ allow="clipboard-write"></iframe>
  <div class="offline-view" id="offline-view" __INITIAL_OFFLINE_ATTR__>
    <div class="offline-card">
      <h2 class="offline-title">Bobber 网关未启动</h2>
      <p class="offline-desc">未检测到本地 Bobber 服务（<code>http://127.0.0.1:7500</code>）。点击下方按钮复制启动 Prompt 发给 agy，启动后点「重新检测」即可进入。</p>
      <div class="cmd-box">请帮我启动 Bobber 网关（运行 bobber gateway up），并确认 http://127.0.0.1:7500/ 可访问。</div>
      <div class="offline-actions">
        <button type="button" class="btn" id="copy-cmd-btn">复制启动 Prompt</button>
        <button type="button" class="btn secondary" id="retry-btn">重新检测</button>
      </div>
      <div class="offline-status" id="offline-status"></div>
    </div>
  </div>
  <script type="module">${js}</script>
</body>
</html>`;

const outPath = join(HERE, "app.html");
writeFileSync(outPath, html, "utf8");
console.log(`Built ${outPath} (${Buffer.byteLength(html)} bytes)`);
