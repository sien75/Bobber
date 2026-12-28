// Shared by Hub chat and HTML views. Never modify the stored message.
export function unwrap(content) {
  // Manual forwards can add a [source] prefix, including bracketed chat names.
  return (content || "").trim().replace(/\r\n/g, "\n")
    .replace(/^\[.*?\]\s+(?=\[(?:dws-im|minutes)\] channel=)/, "");
}

export function sourceLabel(value) {
  return (value || "").replace(/^(?:群聊|单聊|服务号|工作通知|dws-group|dws-direct)[:：]\s*/, "").trim();
}

// Separate the adapter envelope from the original payload kept for forwarding.
export function messagesFor(item) {
  const source = sourceLabel(item.source);
  const raw = unwrap(item.content);
  if (raw.startsWith("[minutes]")) {
    const titles = Array.from(raw.matchAll(/^- id=\S+ title=(.*)$/gm), m => m[1]);
    return [{ name: source || "听记", source: source || "听记", ts: item.ts, body: titles.join("\n") || raw.slice(raw.indexOf("\n") + 1) }];
  }
  if (!raw.startsWith("[dws-im]")) {
    const { sender, mine } = item.groupAuthor || {};
    return [{ name: sender ? source + " · " + sender : source, sender, mine, source, ts: item.ts, body: raw }];
  }

  // Older entries may use literal "\n" or a space after the timestamp.
  const events = raw.replace(/\\n/g, "\n").split(/\n(?=\[dws-im\] channel=)/);
  return events.flatMap(text => parseEvent(text, source, item.ts));
}

function parseEvent(text, source, fallbackTime) {
  const header = text.split("\n", 1)[0];
  const stamp = header.match(/\btime=(\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:?\d\d)?)/);
  const meta = stamp ? header.slice(0, stamp.index) : header;
  const ts = stamp?.[1] || fallbackTime;
  const body = text.slice(stamp ? stamp.index + stamp[0].length : header.length).trim();
  const chat = sourceLabel(meta.match(/\bchat_title=(.*?)\s+sender=/)?.[1]) || source;
  const sender = meta.match(/\bsender=(.*?)(?=\s+\w+=|$)/)?.[1]?.trim();
  const direct = meta.includes("channel=direct");
  const origin = {
    direct,
    sender,
    source: chat && !chat.startsWith("trigger:") ? chat : direct ? sender : "",
    conversation: meta.match(/\bconversation_id=(\S+)/)?.[1],
    messageId: meta.match(/\bmessage_id=(\S+)/)?.[1],
    mine: /\bfrom_me=true\b/.test(meta),
  };
  const nameFor = who => {
    const person = who && who !== "unknown" ? who : "";
    if (direct || person === chat) return person || chat;
    return [chat, person].filter(Boolean).join(" · ");
  };
  if (!/^batch\(/.test(sender)) return [{ ...origin, name: nameFor(sender), ts, body }];

  const parts = [];
  for (const line of body.split("\n")) {
    const match = line.match(/^\[(\d\d:\d\d:\d\d)\]\s+(.+?):\s*(.*)$/);
    if (match) {
      parts.push({ sender: match[2], name: nameFor(match[2]), ts: ts.replace(/T\d\d:\d\d:\d\d/, "T" + match[1]), body: match[3] });
    } else if (parts.length) {
      parts.at(-1).body += "\n" + line;
    } else {
      const first = line.match(/^(.+?):\s+(.*)$/);
      parts.push({ sender: first?.[1], name: nameFor(first?.[1]), ts, body: first?.[2] ?? line });
    }
  }
  return parts.length ? parts.map(part => ({ ...origin, ...part })) : [{ ...origin, name: nameFor(""), ts, body }];
}

export function cleanBody(body, keepImages = false) {
  const text = body.replace(/(?:^|\s)\[quoted [^\n]*?\]:[\s\S]*$/, "")
    .replace(/\[图片消息\]\(mediaId=[^)]+\)/g, "[图片]").trim();
  return keepImages ? text : text.replace(/\[图片:\s*[^\]]+\]/g, "[图片]");
}

// Delegate clicks so images also work when a view serializes message markup.
if (typeof document !== "undefined") document.addEventListener("click", event => {
  const thumb = event.target.closest?.("button[data-chat-image]")?.querySelector("img");
  if (!thumb) return;
  const frame = window.frameElement;
  const host = frame?.id === "blueprint-iframe" ? frame.ownerDocument : document;
  const dialog = host.createElement("dialog");
  dialog.className = "chat-image-preview";
  dialog.setAttribute("aria-label", "图片预览，点击或按 Esc 关闭");
  const style = host.createElement("style");
  style.textContent = `
    dialog.chat-image-preview {
      padding: 0; border: none; outline: none; background: transparent;
      max-width: 94vw; max-height: 92dvh; cursor: zoom-out;
    }
    dialog.chat-image-preview::backdrop { background: rgb(15 23 42 / 18%); }
    dialog.chat-image-preview img {
      display: block; max-width: 94vw; max-height: 92dvh; object-fit: contain;
      box-shadow: 0 3px 18px rgb(15 23 42 / 12%);
    }
  `;
  const image = host.createElement("img");
  image.alt = thumb.alt;
  image.src = thumb.currentSrc || thumb.src;
  dialog.append(style, image);
  dialog.addEventListener("click", () => dialog.close());
  dialog.addEventListener("keydown", e => {
    if (e.key === "Escape") e.stopPropagation();
  });
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  host.body.append(dialog);
  dialog.showModal();
});

// Build links as DOM nodes so raw chat text and labels never become HTML.
export function renderBody(text) {
  const result = document.createElement("span");
  const parts = text.split(/\[图片:\s*([^\]\n]+)\]/g);
  parts.forEach((part, index) => {
    if (index % 2 === 0) {
      if (part) result.append(renderText(part));
      return;
    }
    // Both legacy and current paths end in state/media/<day>/<key>/<file>.
    const path = part.trim().match(/\/state\/media\/(\d{4}-\d{2}-\d{2}\/[a-f0-9]+\/[^/]+\.(?:png|jpe?g|webp|gif))$/i)?.[1];
    if (!path) return result.append("[图片]");
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.chatImage = "";
    button.setAttribute("aria-label", "查看大图");
    button.style.cssText = "display:block;max-width:100%;padding:0;border:none;background:transparent;cursor:zoom-in";
    const img = document.createElement("img");
    img.alt = "图片";
    img.style.cssText = "display:block;max-width:min(320px,100%);max-height:300px;object-fit:contain";
    img.onerror = () => button.replaceWith("[图片不可用]");
    img.src = new URL("media/" + path.split("/").map(encodeURIComponent).join("/"), import.meta.url).href;
    button.append(img);
    result.append(button);
  });
  return result;
}

function renderText(text) {
  const span = document.createElement("span");
  const urls = /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|https?:\/\/[^\s<>"'，。；！？、）】]+/gi;
  let offset = 0;
  for (const match of text.matchAll(urls)) {
    const href = match[2] || match[0].replace(/[.,;:!?]+$/, "");
    let url;
    try { url = new URL(href); } catch { continue; }
    const link = document.createElement("a");
    link.href = url.href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = match[1] && !/^https?:\/\//i.test(match[1]) ? match[1] : url.hostname + " ↗";
    span.append(text.slice(offset, match.index), link);
    offset = match.index + (match[2] ? match[0].length : href.length);
  }
  span.append(text.slice(offset));
  return span;
}

export function formatChatMessage(message) {
  const content = unwrap(message.content);
  if (!/^\[(?:dws-im|minutes)\] channel=/.test(content)) return null;
  return messagesFor({ content, ts: message.ts }).map(({ name, ts, body }) => ({
    name, ts, body: renderBody(cleanBody(body, true)),
  }));
}
