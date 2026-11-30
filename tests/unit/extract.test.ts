import { describe, expect, it } from "vitest";
import { cleanJsx, extractJson, extractJsx, joinContinuation } from "@/lib/agent/extract";

describe("extractJson", () => {
  it("带 ```json 围栏", () => expect(JSON.parse(extractJson('```json\n{"a":1}\n```') ?? "")).toEqual({ a: 1 }));
  it("前后有说明文字", () => expect(JSON.parse(extractJson('好的：{"a":{"b":2}} 以上') ?? "")).toEqual({ a: { b: 2 } }));
  it("字符串中的 } 与转义引号", () => expect(JSON.parse(extractJson('{"a":"x}\\"y{","b":[{"c":1}]}') ?? "")).toEqual({ a: 'x}"y{', b: [{ c: 1 }] }));
  it("没有 JSON", () => expect(extractJson("没有")).toBeNull());
});

describe("extractJsx", () => {
  it("去掉 ```jsx 围栏与前面的说明", () => {
    expect(extractJsx("好的，代码如下：\n```jsx\nimport { useState } from \"react\";\nexport default function App() { return null; }\n```\n以上")).toBe('import { useState } from "react";\nexport default function App() { return null; }\n');
  });
  it("没有 export default 报错", () => expect(() => extractJsx("function App() {}")).toThrow(/export default/));
  it("cleanJsx 不校验（续写前的半截代码）", () => expect(cleanJsx("```jsx\nconst a = 1;\nfunction B() {")).toBe("const a = 1;\nfunction B() {"));
});

describe("joinContinuation", () => {
  it("去掉重叠", () => {
    const buf = "a".repeat(20) + "<div class='abcdefghij'>";
    expect(joinContinuation(buf, "<div class='abcdefghij'></div></html>")).toBe(buf + "</div></html>");
  });
  it("无重叠直接拼接", () => expect(joinContinuation("abc", "def")).toBe("abcdef"));
});
