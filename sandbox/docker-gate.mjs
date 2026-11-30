#!/usr/bin/env node
/**
 * docker-gate：Docker Engine API 的策略闸门（docs/20 §2）。整个系统里只有它挂载 /var/run/docker.sock。
 *
 * 挂载 Docker socket 等同于宿主机 root：拿到它的人可以创建特权容器、把宿主机根目录挂进去。
 * 普通的 socket 代理只能按接口类别放行（例如"允许 containers + POST"），挡不住
 * "POST /containers/create { Privileged: true, Binds: ["/:/host"] }"。
 * 这里按请求体逐字段校验，只放行 runner 真正需要的几个调用：
 *
 *   GET    /_ping
 *   GET    /images/<SANDBOX_IMAGE>/json
 *   GET    /containers/json            （强制只列出 atoms.sandbox=build 的容器）
 *   POST   /containers/create?name=atoms-build-*   请求体必须通过 spec.mjs 的 checkCreate
 *   POST   /containers/<id>/start | wait | kill    容器必须带 atoms.sandbox=build 标签
 *   GET    /containers/<id>/json | logs            同上；logs 不允许 follow
 *   DELETE /containers/<id>                        同上
 *
 * 其余一律 403：exec、attach、build、pull、volumes、networks、swarm、plugins、system、
 * 以及任何非构建容器的操作。被拒绝的请求写一行日志（不含请求体）。
 *
 * 只监听内部网络（compose 的 dockerapi 网络只有 runner 和 gate），只用 Node 内置模块。
 */
import http from "node:http";
import { LABEL, LABEL_VALUE, checkCreate } from "./spec.mjs";

const PORT = Number(process.env.GATE_PORT || 2375);
const HOST = process.env.GATE_HOST || "0.0.0.0";
const SOCKET = process.env.DOCKER_SOCKET || "/var/run/docker.sock";
const IMAGE = process.env.SANDBOX_IMAGE || "atoms-sandbox:latest";
const MAX_BODY = 1_000_000;

const log = (event, data = {}) => (process.env.GATE_LOG === "0" ? undefined : process.stdout.write(JSON.stringify({ t: new Date().toISOString(), event, ...data }) + "\n"));

function upstream(method, path, body) {
  return new Promise((resolve, reject) => {
    const headers = body ? { "content-type": "application/json", "content-length": Buffer.byteLength(body) } : {};
    const req = http.request({ socketPath: SOCKET, method, path, headers, timeout: 60_000 }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on("timeout", () => req.destroy(new Error("docker 超时")));
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error("请求体过大"), { status: 413 }));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

const deny = (res, status, message) => {
  const text = JSON.stringify({ message: `docker-gate: ${message}` });
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(text) });
  res.end(text);
};

/** 去掉可选的 API 版本前缀 /v1.xx。 */
const stripVersion = (p) => p.replace(/^\/v\d+\.\d+(?=\/)/, "");
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;

/** 目标容器必须是构建容器（按标签判断，先向 Docker 查询一次）。 */
async function isSandboxContainer(id) {
  const r = await upstream("GET", `/containers/${encodeURIComponent(id)}/json`);
  if (r.status !== 200) return { ok: false, status: r.status };
  try {
    const info = JSON.parse(r.body.toString("utf8"));
    return { ok: !!(info.Config && info.Config.Labels && info.Config.Labels[LABEL] === LABEL_VALUE), status: 200 };
  } catch {
    return { ok: false, status: 500 };
  }
}

/**
 * 路由决策。返回 { forward: path, body? } 表示放行（可能改写了 path），或 { deny: status, reason }。
 * 单独导出以便单元测试。
 */
export async function decide(method, rawUrl, readBodyFn, { image = IMAGE, inspect = isSandboxContainer } = {}) {
  const url = new URL(rawUrl, "http://gate");
  const path = stripVersion(url.pathname);
  const q = url.searchParams;

  if ((method === "GET" || method === "HEAD") && path === "/_ping") return { forward: "/_ping" };
  if (method === "GET" && path === `/images/${encodeURIComponent(image)}/json`) return { forward: path };
  if (method === "GET" && path === `/images/${image}/json`) return { forward: `/images/${encodeURIComponent(image)}/json` };

  if (method === "GET" && path === "/containers/json") {
    // 不管调用方传了什么过滤条件，都只列出构建容器
    const filters = JSON.stringify({ label: [`${LABEL}=${LABEL_VALUE}`] });
    return { forward: `/containers/json?all=1&filters=${encodeURIComponent(filters)}` };
  }

  if (method === "POST" && path === "/containers/create") {
    const text = await readBodyFn();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      return { deny: 400, reason: "请求体不是 JSON" };
    }
    const why = checkCreate(body, { image, query: url.search });
    if (why.length) return { deny: 403, reason: `create 被拒绝：${why.join("；")}` };
    return { forward: `/containers/create?name=${encodeURIComponent(q.get("name"))}`, body: JSON.stringify(body) };
  }

  const m = /^\/containers\/([^/]+)(?:\/([a-z]+))?$/.exec(path);
  if (m && ID_RE.test(m[1])) {
    const [, id, action] = m;
    const allowed =
      (method === "POST" && (action === "start" || action === "wait" || action === "kill")) ||
      (method === "GET" && (action === "json" || action === "logs")) ||
      (method === "DELETE" && action === undefined);
    if (!allowed) return { deny: 403, reason: `不允许 ${method} /containers/{id}${action ? "/" + action : ""}` };
    if (method === "POST" && action === "start") {
      // 旧版 API 允许在 start 时带 HostConfig 覆盖创建时的限制，这里要求请求体为空
      const text = await readBodyFn();
      if (text.trim() && text.trim() !== "{}" && text.trim() !== "null") return { deny: 403, reason: "start 不允许带请求体" };
    }
    const target = await inspect(id);
    if (!target.ok) return target.status === 404 ? { deny: 404, reason: "容器不存在" } : { deny: 403, reason: "只允许操作构建容器（atoms.sandbox=build）" };
    let forward = `/containers/${encodeURIComponent(id)}${action ? "/" + action : ""}`;
    if (action === "logs") forward += "?stdout=1&stderr=1"; // 不允许 follow / since 等参数
    if (action === "kill") forward += "?signal=SIGKILL";
    if (method === "DELETE") forward += "?force=1&v=1";
    if (action === "wait") forward += "?condition=not-running";
    return { forward };
  }

  return { deny: 403, reason: `不允许 ${method} ${path}` };
}

export function createGate({ image = IMAGE } = {}) {
  return http.createServer(async (req, res) => {
    // 不支持连接升级（attach / exec 的 hijack 流）
    if (req.headers.upgrade) return deny(res, 403, "不允许连接升级");
    try {
      let cached = null;
      const read = async () => (cached ??= await readBody(req));
      const d = await decide(req.method, req.url, read, { image });
      if (d.deny) {
        log("deny", { method: req.method, path: String(req.url).split("?")[0].slice(0, 120), status: d.deny, reason: d.reason.slice(0, 300) });
        return deny(res, d.deny, d.reason);
      }
      const up = await upstream(req.method, d.forward, d.body);
      const headers = { "content-type": up.headers["content-type"] || "application/json", "content-length": up.body.length };
      res.writeHead(up.status, headers);
      res.end(up.body);
    } catch (e) {
      log("error", { err: String(e.message || e).slice(0, 300) });
      if (!res.headersSent) deny(res, e.status === 413 ? 413 : 502, String(e.message || e).slice(0, 200));
    }
  });
}

// 作为脚本运行时启动服务（被测试 import 时不启动）
if (import.meta.url === `file://${process.argv[1]}`) {
  const server = createGate();
  server.listen(PORT, HOST, () => log("listen", { port: PORT, image: IMAGE, socket: SOCKET }));
  for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => server.close(() => process.exit(0)));
}
