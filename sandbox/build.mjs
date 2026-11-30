#!/usr/bin/env node
/**
 * 生成应用的构建脚本（docs/17）。在一次性的 Docker 容器里运行（无网络、只读根文件系统、非 root），
 * 本地开发 / CI 时也可以直接作为子进程运行，输入输出协议相同：
 *
 *   输入：环境变量 ATOMS_JOB = base64(gzip(JSON))，没有时从 stdin 读 JSON
 *         { files: { "App.jsx": "...", "kit.jsx": "..." }, entry: "App.jsx", shell: "<!DOCTYPE html>…/*__ATOMS_BUNDLE__*\/…" }
 *   输出：stdout 一行 JSON
 *         成功 { ok: true, html, map, bundleLine, bundleLines, stats }
 *         失败 { ok: false, errors: [{ file, line, col, message }], stats }
 *
 * 构建全部在内存里完成（esbuild 插件提供虚拟文件），不读写磁盘。
 * 只允许导入 react / react-dom（运行时由页面上的 React UMD 提供，映射到 window.React / window.ReactDOM）和项目内文件。
 */
import zlib from "node:zlib";
import * as esbuild from "esbuild";

const MAX_FILES = 12;
const MAX_TOTAL = 400_000;
const NAME_RE = /^[A-Za-z][A-Za-z0-9_-]{0,40}\.(jsx|js)$/;
const PLACEHOLDER = "/*__ATOMS_BUNDLE__*/";
const GLOBALS = { react: "React", "react-dom": "ReactDOM", "react-dom/client": "ReactDOM" };

function out(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

async function readInput() {
  const env = process.env.ATOMS_JOB;
  if (env) return JSON.parse(zlib.gunzipSync(Buffer.from(env, "base64")).toString("utf8"));
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function fail(errors, stats) {
  out({ ok: false, errors, stats });
}

/** 入口：挂载 App，外面包一层错误边界，渲染报错时显示提示并上报给预览 runtime。 */
function entrySource(entry) {
  return `import App from "./${entry}";
const React = window.React;
const ReactDOM = window.ReactDOM;
class AtomsBoundary extends React.Component {
  constructor(props) { super(props); this.state = { error: null }; }
  static getDerivedStateFromError(error) { return { error }; }
  componentDidCatch(error) {
    if (window.__atomsReport) window.__atomsReport({ type: "error", message: String((error && error.message) || error), stack: error && error.stack ? String(error.stack).slice(0, 1000) : undefined });
  }
  render() {
    if (!this.state.error) return this.props.children;
    return React.createElement("div", { style: { padding: "48px 16px", textAlign: "center", fontFamily: "system-ui, sans-serif", color: "#64748b" } },
      React.createElement("div", { style: { fontSize: 36 } }, "🛠️"),
      React.createElement("p", { style: { marginTop: 8, fontSize: 14 } }, "页面运行出错：" + String((this.state.error && this.state.error.message) || this.state.error)));
  }
}
const el = document.getElementById("root");
ReactDOM.createRoot(el).render(React.createElement(AtomsBoundary, null, React.createElement(App)));
`;
}

function sandboxPlugin(files, entry) {
  return {
    name: "atoms-sandbox",
    setup(b) {
      b.onResolve({ filter: /.*/ }, (args) => {
        if (args.kind === "entry-point") return { path: "__entry__.jsx", namespace: "mem" };
        const p = args.path;
        if (Object.prototype.hasOwnProperty.call(GLOBALS, p)) return { path: p, namespace: "global" };
        if (p.startsWith("./")) {
          const name = p.slice(2);
          const hit = files[name] !== undefined ? name : files[`${name}.jsx`] !== undefined ? `${name}.jsx` : files[`${name}.js`] !== undefined ? `${name}.js` : null;
          if (hit) return { path: hit, namespace: "mem" };
          return { errors: [{ text: `找不到文件 "${p}"（可用文件：${Object.keys(files).join("、")}）` }] };
        }
        return { errors: [{ text: `不允许导入 "${p}"：只能导入 react、react-dom 和项目内的文件（./xxx.jsx）` }] };
      });
      b.onLoad({ filter: /.*/, namespace: "global" }, (args) => ({ contents: `module.exports = window.${GLOBALS[args.path]};`, loader: "js" }));
      b.onLoad({ filter: /.*/, namespace: "mem" }, (args) => {
        if (args.path === "__entry__.jsx") return { contents: entrySource(entry), loader: "jsx" };
        return { contents: files[args.path], loader: "jsx" };
      });
    },
  };
}

function toError(m) {
  const loc = m.location;
  const file = loc && loc.file ? loc.file.replace(/^mem:/, "") : undefined;
  return { file: file === "__entry__.jsx" ? undefined : file, line: loc ? loc.line : undefined, col: loc ? loc.column + 1 : undefined, message: m.text };
}

async function main() {
  const t0 = Date.now();
  let job;
  try {
    job = await readInput();
  } catch (e) {
    return fail([{ message: `构建输入无法解析：${e.message}` }], { ms: Date.now() - t0 });
  }
  const files = job && typeof job.files === "object" && job.files ? job.files : {};
  const entry = typeof job.entry === "string" ? job.entry : "App.jsx";
  const shell = typeof job.shell === "string" ? job.shell : "";
  const names = Object.keys(files);
  const total = names.reduce((s, n) => s + String(files[n]).length, 0);
  const stats = { esbuild: esbuild.version, node: process.version, files: names.length, inputBytes: total };

  if (!names.length) return fail([{ message: "没有源码文件" }], stats);
  if (names.length > MAX_FILES) return fail([{ message: `文件数 ${names.length} 超过上限 ${MAX_FILES}` }], stats);
  if (total > MAX_TOTAL) return fail([{ message: `源码总长度 ${total} 超过上限 ${MAX_TOTAL}` }], stats);
  const bad = names.find((n) => !NAME_RE.test(n) || typeof files[n] !== "string");
  if (bad) return fail([{ message: `文件名不合法：${bad}（只允许 .jsx / .js，且不能有目录）` }], stats);
  if (files[entry] === undefined) return fail([{ message: `缺少入口文件 ${entry}` }], stats);
  if (!/export\s+default\b/.test(files[entry])) return fail([{ file: entry, message: `${entry} 必须用 export default 导出根组件（例如 export default function App() { … }）` }], stats);
  if (!shell.includes(PLACEHOLDER)) return fail([{ message: "页面外壳缺少打包占位符" }], stats);

  let result;
  try {
    result = await esbuild.build({
      entryPoints: ["__entry__.jsx"],
      bundle: true,
      write: false,
      outfile: "bundle.js",
      format: "iife",
      platform: "browser",
      target: ["es2020"],
      jsx: "transform",
      jsxFactory: "React.createElement",
      jsxFragment: "React.Fragment",
      charset: "utf8",
      sourcemap: "external",
      sourcesContent: false,
      legalComments: "none",
      logLevel: "silent",
      define: { "process.env.NODE_ENV": '"production"' },
      plugins: [sandboxPlugin(files, entry)],
    });
  } catch (e) {
    const errs = Array.isArray(e.errors) && e.errors.length ? e.errors.map(toError) : [{ message: String(e.message || e) }];
    return fail(errs.slice(0, 10), { ...stats, ms: Date.now() - t0 });
  }
  const js = result.outputFiles.find((f) => f.path.endsWith(".js"));
  const map = result.outputFiles.find((f) => f.path.endsWith(".map"));
  // 去掉 sourceMappingURL 注释（预览里没有 map 文件），转义 </script 防止提前闭合
  const code = js.text.replace(/\n\/\/# sourceMappingURL=.*\s*$/, "\n").replace(/<\/(script)/gi, "<\\/$1").trimEnd();
  const idx = shell.indexOf(PLACEHOLDER);
  const bundleLine = shell.slice(0, idx).split("\n").length;
  const html = shell.slice(0, idx) + code + shell.slice(idx + PLACEHOLDER.length);
  const mapJson = JSON.parse(map.text);
  out({
    ok: true,
    html,
    bundleLine,
    bundleLines: code.split("\n").length,
    map: { sources: mapJson.sources.map((s) => s.replace(/^mem:/, "")), mappings: mapJson.mappings },
    warnings: result.warnings.slice(0, 5).map(toError),
    stats: { ...stats, ms: Date.now() - t0, outputBytes: code.length },
  });
}

main().catch((e) => fail([{ message: `构建器异常：${String((e && e.message) || e)}` }], {}));
