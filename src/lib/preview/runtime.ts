/**
 * 注入预览 iframe 的运行时脚本（docs/09 §4）。在生成代码之前执行：
 * - localStorage 垫片：opaque origin 下原生 localStorage 不可用，改为内存 + postMessage 回传父页面；
 * - 报错捕获：error / unhandledrejection / console.error → atoms:error；
 * - 就绪信号：DOM 解析完 1500ms 后页面不空即上报 atoms:ready，不等 load（外部资源卡住时 load 可能很久不来）；
 * - 拦截页面内导航，改为新窗口打开。
 *
 * 规则：源码里每条语句都必须以分号结尾，注释只能整行写 `//`，
 * 因为导出前会去掉注释并把换行替换为空格（注入后不能改变 HTML 行号）。
 */
const SOURCE = String.raw`
(function () {
  var A = window.__ATOMS__ || { channel: "", storage: {} };
  var collected = [];
  var seen = {};
  function send(msg) {
    msg.channel = A.channel;
    try { parent.postMessage(msg, "*"); } catch (e) {}
  }
  function report(err) {
    if (seen[err.message] || collected.length >= 20) return;
    seen[err.message] = 1;
    collected.push(err);
    send({ type: "atoms:error", error: err });
  }
  // ---- localStorage 垫片 ----
  var nativeOk = false;
  try { window.localStorage.getItem("__t"); nativeOk = true; } catch (e) { nativeOk = false; }
  function makeStore(initial, persist) {
    var data = {};
    var k0;
    for (k0 in initial) { if (Object.prototype.hasOwnProperty.call(initial, k0)) data[k0] = String(initial[k0]); }
    function post(op, key, value) { if (persist) send({ type: "atoms:storage", op: op, key: key, value: value }); }
    var store = {
      getItem: function (k) { k = String(k); return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null; },
      setItem: function (k, v) { k = String(k); v = String(v); data[k] = v; post("set", k, v); },
      removeItem: function (k) { k = String(k); delete data[k]; post("remove", k); },
      clear: function () { data = {}; post("clear"); },
      key: function (i) { var ks = Object.keys(data); return i >= 0 && i < ks.length ? ks[i] : null; }
    };
    Object.defineProperty(store, "length", { get: function () { return Object.keys(data).length; } });
    return store;
  }
  if (!nativeOk) {
    var local = makeStore(A.storage || {}, true);
    var session = makeStore({}, false);
    try { Object.defineProperty(window, "localStorage", { value: local, configurable: true }); } catch (e) { window.__atomsLocal = local; }
    try { Object.defineProperty(window, "sessionStorage", { value: session, configurable: true }); } catch (e) {}
  }
  // ---- 报错捕获 ----
  window.addEventListener("error", function (e) {
    var t = e.target;
    if (t && t !== window && (t.src || t.href)) {
      report({ type: "error", message: "资源加载失败：" + (t.src || t.href) });
      return;
    }
    report({ type: "error", message: String(e.message || "Unknown error"), line: e.lineno, col: e.colno, stack: e.error && e.error.stack ? String(e.error.stack).slice(0, 1000) : undefined });
  }, true);
  window.addEventListener("unhandledrejection", function (e) {
    var r = e.reason;
    report({ type: "unhandledrejection", message: String((r && r.message) || r), stack: r && r.stack ? String(r.stack).slice(0, 1000) : undefined });
  });
  var origError = console.error;
  console.error = function () {
    try {
      var first = arguments[0];
      if (first instanceof Error) report({ type: "console", message: String(first.message || first), stack: first.stack ? String(first.stack).slice(0, 1000) : undefined });
      else report({ type: "console", message: Array.prototype.map.call(arguments, String).join(" ").slice(0, 500) });
    } catch (_) {}
    return origError.apply(console, arguments);
  };
  // React 错误边界（构建入口里的 AtomsBoundary）捕获的渲染错误从这里上报
  window.__atomsReport = function (err) {
    try { report({ type: (err && err.type) || "error", message: String((err && err.message) || "Unknown error").slice(0, 500), stack: err && err.stack ? String(err.stack).slice(0, 1000) : undefined }); } catch (_) {}
  };
  // ---- 就绪信号 ----
  // 不能只等 window load：页面里一张外部图片 / 字体卡住（国内访问常见），页面早已渲染可用，load 却迟迟不来。
  // DOM 解析完 1500ms 后页面不空就上报；空白则等 load 后 1500ms，最晚 DOM 解析完 8 秒按当时状态上报。
  var readySent = false;
  function sendReady(force) {
    if (readySent) return;
    var body = document.body;
    var elementCount = body ? body.querySelectorAll("*").length : 0;
    var textLength = body ? (body.innerText || "").trim().length : 0;
    var hasCanvas = !!document.querySelector("canvas");
    var blank = elementCount < 5 && textLength < 10 && !hasCanvas;
    if (blank && !force) return;
    readySent = true;
    send({ type: "atoms:ready", errors: collected, blank: blank, elementCount: elementCount });
  }
  document.addEventListener("DOMContentLoaded", function () {
    setTimeout(function () { sendReady(false); }, 1500);
    setTimeout(function () { sendReady(true); }, 8000);
  });
  window.addEventListener("load", function () {
    setTimeout(function () { sendReady(true); }, 1500);
  });
  // ---- 导航拦截 ----
  document.addEventListener("click", function (e) {
    var a = e.target && e.target.closest ? e.target.closest("a[href]") : null;
    if (!a) return;
    var href = a.getAttribute("href") || "";
    if (href.charAt(0) === "#" || href.indexOf("javascript:") === 0 || a.hasAttribute("download")) return;
    e.preventDefault();
    window.open(a.href, "_blank", "noopener");
  }, true);
})();
`;

/** 去掉整行注释，把换行替换为空格。结果不含任何换行符。 */
export function minifyRuntime(src: string): string {
  return src
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "" && !l.startsWith("//"))
    .join(" ");
}

export const RUNTIME_SOURCE = minifyRuntime(SOURCE);
