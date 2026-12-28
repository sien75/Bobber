import { expect, test } from "bun:test";
import { cleanBody, formatChatMessage, messagesFor } from "../src/browser/chat.js";

test("chat parses batched messages and preserves their source and time", () => {
  const content = "[dws-im] channel=group chat_title=Dev Team sender=batch(2条) from_me=false " +
    "conversation_id=sample time=2026-01-10T10:01:03+08:00\n" +
    "[10:01:01] Alex: first\ncontinued\n[10:01:03] Kai: second";
  const items = messagesFor({ content });
  expect(items).toHaveLength(2);
  expect(items[0]).toMatchObject({ name: "Dev Team · Alex", body: "first\ncontinued",
    conversation: "sample", ts: "2026-01-10T10:01:01+08:00" });
  expect(items[1]).toMatchObject({ name: "Dev Team · Kai", body: "second" });
});

test("chat recognizes forwarded messages and minutes, leaving plain text to the default renderer", () => {
  const content = "[Source] [dws-im] channel=direct chat_title=单聊:Sam sender=Sam from_me=true\nHello";
  expect(messagesFor({ content })[0]).toMatchObject({ name: "Sam", body: "Hello", mine: true });
  expect(messagesFor({ content: "[minutes] channel=minutes\n- id=a title=Team sync" })[0].body).toBe("Team sync");
  expect(cleanBody("hello [图片: /state/media/abc] [quoted Sam]: reply")).toBe("hello [图片]");
  expect(formatChatMessage({ content: "hello" })).toBeNull();
});
