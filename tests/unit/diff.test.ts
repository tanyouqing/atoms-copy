import { describe, expect, it } from "vitest";
import { diffConfigKeys, diffHunks, diffLines } from "@/lib/diff";

describe("diffLines / diffHunks", () => {
  it("相同文本没有改动", () => {
    const r = diffHunks("a\nb\nc\n", "a\nb\nc\n");
    expect(r).toMatchObject({ added: 0, removed: 0, identical: true, hunks: [] });
  });

  it("中间改一行：一删一增，带行号", () => {
    const lines = diffLines("a\nb\nc", "a\nB\nc");
    expect(lines.map((l) => `${l.type}:${l.text}`)).toEqual(["same:a", "del:b", "add:B", "same:c"]);
    expect(lines.find((l) => l.type === "del")).toMatchObject({ oldNo: 2, newNo: null });
    expect(lines.find((l) => l.type === "add")).toMatchObject({ oldNo: null, newNo: 2 });
  });

  it("插入与删除混合，LCS 保留公共行", () => {
    const lines = diffLines("x\na\nb\nc\ny", "x\na\nc\nd\ny");
    expect(lines.filter((l) => l.type !== "same").map((l) => `${l.type}:${l.text}`)).toEqual(["del:b", "add:d"]);
  });

  it("相距很远的改动切成两个片段，片段带 3 行上下文", () => {
    const old = Array.from({ length: 40 }, (_, i) => `line${i + 1}`).join("\n");
    const neu = old.replace("line5", "LINE5").replace("line35", "LINE35");
    const r = diffHunks(old, neu);
    expect(r.added).toBe(2);
    expect(r.removed).toBe(2);
    expect(r.hunks).toHaveLength(2);
    expect(r.hunks[0]).toMatchObject({ oldStart: 2, newStart: 2 });
    expect(r.hunks[0]!.lines).toHaveLength(3 + 2 + 3);
    expect(r.hunks[1]!.oldStart).toBe(32);
  });

  it("相邻改动合并为一个片段", () => {
    const old = Array.from({ length: 20 }, (_, i) => `l${i}`).join("\n");
    const neu = old.replace("l5", "X").replace("l9", "Y");
    expect(diffHunks(old, neu).hunks).toHaveLength(1);
  });

  it("空文本 → 全部新增", () => {
    expect(diffHunks("", "a\nb")).toMatchObject({ added: 2, removed: 0 });
  });
});

describe("diffConfigKeys", () => {
  it("列出变化的配置路径", () => {
    expect(diffConfigKeys({ title: "A", theme: { primary: "#f00", radius: 8 }, items: [1] }, { title: "B", theme: { primary: "#0f0", radius: 8 }, items: [1] })).toEqual(["title", "theme.primary"]);
    expect(diffConfigKeys({ a: 1 }, { a: 1 })).toEqual([]);
    expect(diffConfigKeys(null, { a: 1 })).toEqual(["(全部)"]);
  });
});
