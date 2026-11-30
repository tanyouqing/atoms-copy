import { describe, expect, it } from "vitest";
import { SseParser } from "@/lib/sse-client";

const ev = (o: object) => `event: x\ndata: ${JSON.stringify(o)}\n\n`;

describe("SseParser", () => {
  it("一个 chunk 多个事件", () => {
    const p = new SseParser();
    expect(p.feed(ev({ type: "code_delta", text: "a" }) + ev({ type: "code_delta", text: "b" })).map((e) => e.type === "code_delta" && e.text)).toEqual(["a", "b"]);
  });
  it("事件跨 chunk", () => {
    const p = new SseParser();
    const s = ev({ type: "done", turnId: "t", versionId: null, fixRoundsUsed: 0 });
    expect(p.feed(s.slice(0, 10))).toEqual([]);
    expect(p.feed(s.slice(10, 30))).toEqual([]);
    expect(p.feed(s.slice(30))).toHaveLength(1);
  });
  it("忽略 : ping 注释行", () => {
    const p = new SseParser();
    expect(p.feed(": ping\n\n" + ev({ type: "code_delta", text: "x" }) + ": ping\n\n")).toHaveLength(1);
  });
});

describe("sseResponse", () => {
  it("流开头先发 ≥2KB 填充注释，解析器忽略它（防代理缓冲）", async () => {
    const { sseResponse, SSE_PADDING } = await import("@/lib/sse");
    const res = sseResponse(async (emit) => emit({ type: "done", turnId: "t", versionId: null, fixRoundsUsed: 0 }));
    const text = await res.text();
    expect(text.startsWith(SSE_PADDING)).toBe(true);
    expect(SSE_PADDING.length).toBeGreaterThanOrEqual(2048);
    expect(new SseParser().feed(text).map((e) => e.type)).toEqual(["done"]);
  });
});
