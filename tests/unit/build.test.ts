import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { buildExcerpts, explainReactError, formatErrors } from "@/lib/agent/prompts/fix";
import { buildApp } from "@/lib/build";
import { buildShell, BUNDLE_PLACEHOLDER } from "@/lib/build/shell";
import { checkSource } from "@/lib/build/source-check";
import { mapHtmlPosition, mapRuntimeErrors, stackPositions } from "@/lib/build/sourcemap";
import { resetEnvForTests } from "@/lib/env";
import { freeSource } from "@/lib/templates/render";

const FIX = path.join(process.cwd(), "tests/fixtures/llm");
const free = (code: string) => freeSource({ code, title: "测试", language: "zh-CN", themeColor: "rose", style: { style: "paper" } });

beforeEach(() => {
  delete process.env.BUILD_MODE;
  resetEnvForTests();
});

describe("构建沙箱（本机进程模式，与容器内是同一个 build.mjs）", () => {
  it("自由生成的 App.jsx 与 kit.jsx 一起打包，外壳带主题与配置", async () => {
    const r = await buildApp(free(fs.readFileSync(path.join(FIX, "free.jsx"), "utf8")));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.html).toContain("<title>测试</title>");
    expect(r.html).toContain('<style id="app-theme">');
    expect(r.html).not.toContain(BUNDLE_PLACEHOLDER);
    expect(r.meta.sandbox.kind).toBe("local");
    expect(r.meta.map.sources).toEqual(expect.arrayContaining(["App.jsx", "kit.jsx"]));
    // 没用到 Chart.js 时外壳不引入
    expect(r.html).not.toContain("chart.umd");
  }, 30_000);

  it("语法错误返回带文件与行号的构建错误", async () => {
    const r = await buildApp(free('import { useState } from "react";\nexport default function App() {\n  const x = ;\n  return <div>{x}</div>;\n}\n'));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors[0]).toMatchObject({ type: "static", file: "App.jsx", line: 3 });
    expect(r.errors[0]!.message).toMatch(/^构建失败：/);
  }, 30_000);

  it("不在白名单里的导入被拒绝", async () => {
    const r = await buildApp(free('import axios from "axios";\nexport default function App() { return null; }\n'));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.some((e) => e.file === "App.jsx" && e.line === 1)).toBe(true);
  }, 30_000);

  it("用到 window.Chart 时外壳自动引入 Chart.js", async () => {
    const r = await buildApp(free('import { useEffect, useRef } from "react";\nexport default function App() {\n  const c = useRef(null);\n  useEffect(() => { const x = new window.Chart(c.current, { type: "bar", data: { labels: [], datasets: [] } }); return () => x.destroy(); }, []);\n  return <canvas ref={c} />;\n}\n'));
    expect(r.ok && r.html.includes("chart.umd")).toBe(true);
  }, 30_000);

  it("运行时报错的位置经 source map 映射回 App.jsx 的行号", async () => {
    const code = fs.readFileSync(path.join(FIX, "broken.jsx"), "utf8");
    const r = await buildApp(free(code));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const htmlLines = r.html.split("\n");
    const htmlLine = htmlLines.findIndex((l) => l.includes("undefinedFunctionCall()")) + 1;
    const col = htmlLines[htmlLine - 1]!.indexOf("undefinedFunctionCall") + 1;
    const srcLines = code.split("\n");
    const srcLine = srcLines.findIndex((l) => l.includes("undefinedFunctionCall()")) + 1;
    const srcCol = srcLines[srcLine - 1]!.indexOf("undefinedFunctionCall") + 1;
    expect(mapHtmlPosition(r.meta, htmlLine, col)).toEqual({ file: "App.jsx", line: srcLine, col: srcCol });
    const [mapped] = mapRuntimeErrors([{ type: "error" as const, message: "undefinedFunctionCall is not defined", line: htmlLine, col }], r.meta);
    expect(mapped).toMatchObject({ file: "App.jsx", line: srcLine });
    // 只有调用栈时从栈里找；落在外壳里的位置去掉行号
    const [fromStack] = mapRuntimeErrors([{ type: "console" as const, message: "x", stack: `ReferenceError: x\n    at about:srcdoc:${htmlLine}:${col}` }], r.meta);
    expect(fromStack).toMatchObject({ file: "App.jsx", line: srcLine });
    const [outside] = mapRuntimeErrors([{ type: "error" as const, message: "y", line: 2, col: 1 }], r.meta);
    expect(outside?.line).toBeUndefined();
  }, 30_000);

  it("stackPositions 跳过 vendor 里的帧", () => {
    expect(stackPositions("Error: a\n    at f (http://h/vendor/react.production.min.js:1:200)\n    at g (about:srcdoc:120:7)")).toEqual([{ line: 120, col: 7 }]);
  });
});

describe("源码静态检查", () => {
  it("网络请求、eval、自己挂载都被拦下，并带行号", () => {
    const errs = checkSource({ "App.jsx": 'const a = 1;\nfetch("/x");\neval("1");\ncreateRoot(document.body);\n' });
    expect(errs.map((e) => e.line)).toEqual([2, 3, 4]);
  });
  it("字符串和注释里的单词不算", () => {
    expect(checkSource({ "App.jsx": '// fetch(\nconst s = "fetch(";\nconst t = `eval(`;\n' })).toEqual([]);
  });
  it("只检查可修改的文件", () => {
    expect(checkSource({ "App.jsx": "x", "kit.jsx": 'fetch("/")' }, { editable: ["App.jsx"] })).toEqual([]);
  });
});

describe("外壳", () => {
  it("打包代码占位符独占一行，配置 JSON 被转义", () => {
    const shell = buildShell({ lang: "zh-CN", title: "a", config: { t: "</script>" } });
    expect(shell.split("\n")).toContain(BUNDLE_PLACEHOLDER);
    expect(shell).toContain("\\u003c/script>");
  });
});

describe("修复提示词", () => {
  it("React 压缩报错换成可读说明", () => {
    expect(explainReactError("Minified React error #31; visit https://reactjs.org/docs/error-decoder.html?invariant=31")).toContain("对象不能直接作为 React 子元素");
    expect(explainReactError("普通报错")).toBe("普通报错");
  });
  it("报错带文件名；只读文件里的位置提示去查调用方式；片段只取 App.jsx", () => {
    const errors = [
      { type: "error" as const, message: "a", file: "App.jsx", line: 3 },
      { type: "error" as const, message: "b", file: "kit.jsx", line: 50 },
    ];
    expect(formatErrors(errors)).toContain("App.jsx 第 3 行");
    expect(formatErrors(errors)).toContain("只读文件");
    const code = Array.from({ length: 30 }, (_, i) => `line${i + 1}`).join("\n");
    const ex = buildExcerpts(code, errors);
    expect(ex).toContain("line3");
    expect(ex).not.toContain("line30");
  });
});

// 需要真实的 runner 服务：TEST_RUNNER_URL=http://localhost:7070 npx vitest run tests/unit/build.test.ts
describe.runIf(!!process.env.TEST_RUNNER_URL)("Docker 构建沙箱（真实 runner）", () => {
  const docker = () => {
    process.env.BUILD_MODE = "docker";
    process.env.BUILD_RUNNER_URL = process.env.TEST_RUNNER_URL;
    process.env.BUILD_FALLBACK = "off";
    resetEnvForTests();
  };
  it("在一次性容器里构建：无网络、只读、非 root，带资源上限", async () => {
    docker();
    const r = await buildApp(free(fs.readFileSync(path.join(FIX, "free.jsx"), "utf8")));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.meta.sandbox).toMatchObject({ kind: "docker", exitCode: 0 });
    expect(r.meta.sandbox.fallback).toBeFalsy();
    expect(r.meta.sandbox.limits).toMatchObject({ network: "none", readOnlyRootfs: true, user: "1000:1000", capDrop: "ALL", noNewPrivileges: true, seccomp: "default", memoryMb: 512, pids: 64, dockerApi: "gate" });
  }, 60_000);
  it("容器里的语法错误同样带文件与行号", async () => {
    docker();
    const r = await buildApp(free('export default function App() {\n  const x = ;\n  return null;\n}\n'));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors[0]).toMatchObject({ file: "App.jsx", line: 2 });
    expect(r.sandbox?.kind).toBe("docker");
  }, 60_000);
});
