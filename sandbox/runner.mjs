#!/usr/bin/env node
/**
 * 构建调度服务（docs/19 §3、docs/20）。Next.js 应用没有 Docker 权限，只能通过内部网络调用这里固定的一个接口：
 *
 *   POST /build  { files, entry, shell, jobId? }  →  build.mjs 的输出 + sandbox 元数据
 *   GET  /health                                  →  Docker 可用、构建镜像存在
 *
 * runner 自己也不挂载 Docker socket：它以非 root 身份运行，经 DOCKER_GATE_URL 访问 docker-gate，
 * gate 只放行"按 spec.mjs 策略创建 / 管理构建容器"所需的几个接口（docs/20 §2）。
 *
 * 每次构建都新建一个一次性容器（docker create → start → wait → logs → rm），限制见 spec.mjs：
 *   无网络、只读根文件系统、非 root 用户、去掉全部 capability、no-new-privileges、默认 seccomp、
 *   内存 / CPU / 进程数上限、/tmp 只给 16MB 的 noexec tmpfs、墙钟超时后强制 kill。
 * 源码通过环境变量（gzip + base64）传入，结果从容器 stdout 读回，不挂载任何宿主机目录。
 *
 * 只用 Node 内置模块，直接调用 Docker Engine HTTP API（不需要 docker 命令行）。
 */
import http from "node:http";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { dockerClient, removeContainer, runContainer } from "./docker.mjs";
import { LABEL, LABEL_VALUE, SANDBOX_USER, buildSpec, readLimits } from "./spec.mjs";

const PORT = Number(process.env.RUNNER_PORT || 7070);
const IMAGE = process.env.SANDBOX_IMAGE || "atoms-sandbox:latest";
const TOKEN = process.env.RUNNER_TOKEN || "";
const LIMITS = readLimits();
const MAX_CONCURRENT = Number(process.env.RUNNER_CONCURRENCY || 2);
const MAX_QUEUE = Number(process.env.RUNNER_QUEUE || 8);
const MAX_BODY = 1_000_000;
const MAX_ENV = 120_000; // 单个环境变量字符串的安全上限（Linux 单串上限 128KB）

const log = (event, data = {}) => process.stdout.write(JSON.stringify({ t: new Date().toISOString(), event, ...data }) + "\n");
const { docker, via } = dockerClient();

/** 启动时清理上次异常退出遗留的构建容器。 */
async function sweep() {
  try {
    const filters = encodeURIComponent(JSON.stringify({ label: [`${LABEL}=${LABEL_VALUE}`] }));
    const list = await docker("GET", `/containers/json?all=1&filters=${filters}`);
    for (const c of list) await removeContainer(docker, c.Id);
    if (list.length) log("sweep", { removed: list.length });
  } catch (e) {
    log("sweep.failed", { err: e.message });
  }
}

// ---------- 一次构建 ----------

/**
 * 跑一次构建。返回 build.mjs 的结果 + sandbox 元数据。
 * 超时、OOM、容器没有输出结果属于"沙箱故障"（infra: true）：不是源码问题，应用侧会重试一次而不是交给模型修。
 */
async function runJob(job) {
  const jobId = /^[A-Za-z0-9_-]{1,40}$/.test(job.jobId || "") ? job.jobId : crypto.randomBytes(6).toString("hex");
  const input = zlib.gzipSync(Buffer.from(JSON.stringify({ files: job.files, entry: job.entry, shell: job.shell }))).toString("base64");
  if (input.length > MAX_ENV) return { ok: false, errors: [{ message: `源码压缩后 ${input.length} 字节，超过沙箱输入上限` }], sandbox: { kind: "docker", image: IMAGE, ms: 0 } };

  const name = `atoms-build-${jobId}-${crypto.randomBytes(3).toString("hex")}`;
  const r = await runContainer(docker, { name, spec: buildSpec({ image: IMAGE, input, jobId, limits: LIMITS }), timeoutMs: LIMITS.timeoutMs });
  const sandbox = {
    kind: "docker",
    image: IMAGE,
    imageId: r.imageId,
    containerId: r.id.slice(0, 12),
    exitCode: r.exitCode,
    oomKilled: r.oomKilled,
    timedOut: r.timedOut,
    ms: r.ms,
    limits: { network: "none", readOnlyRootfs: true, user: SANDBOX_USER, capDrop: "ALL", noNewPrivileges: true, seccomp: "default", memoryMb: LIMITS.memoryMb, cpus: LIMITS.cpus, pids: LIMITS.pids, timeoutMs: LIMITS.timeoutMs, tmpfsMb: LIMITS.tmpfsMb, dockerApi: via.startsWith("gate") ? "gate" : "socket" },
  };
  if (r.timedOut) return { ok: false, infra: true, errors: [{ message: `构建超过 ${Math.round(LIMITS.timeoutMs / 1000)} 秒未完成，已强制停止` }], sandbox };
  if (r.oomKilled) return { ok: false, infra: true, errors: [{ message: `构建内存超过 ${LIMITS.memoryMb}MB 上限，已被终止` }], sandbox };
  const line = r.stdout.trim().split("\n").pop() || "";
  try {
    return { ...JSON.parse(line), sandbox };
  } catch {
    return { ok: false, infra: true, errors: [{ message: `构建器没有输出结果（退出码 ${sandbox.exitCode}）：${r.stderr.slice(0, 300)}` }], sandbox };
  }
}

// ---------- 并发控制 ----------

let running = 0;
const queue = [];
function acquire() {
  if (running < MAX_CONCURRENT) {
    running++;
    return Promise.resolve();
  }
  if (queue.length >= MAX_QUEUE) return null;
  return new Promise((resolve) => queue.push(resolve));
}
function release() {
  const next = queue.shift();
  if (next) next();
  else running--;
}

// ---------- HTTP ----------

function send(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(text) });
  res.end(text);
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

const server = http.createServer(async (req, res) => {
  try {
    if (TOKEN && req.headers["x-runner-token"] !== TOKEN) return send(res, 401, { error: "unauthorized" });
    if (req.method === "GET" && req.url === "/health") {
      await docker("GET", "/_ping");
      const img = await docker("GET", `/images/${encodeURIComponent(IMAGE)}/json`).catch(() => null);
      return send(res, img ? 200 : 503, { ok: !!img, dockerApi: via.startsWith("gate") ? "gate" : "socket", image: IMAGE, imageId: img ? String(img.Id).replace(/^sha256:/, "").slice(0, 12) : null, running, queued: queue.length, limits: LIMITS });
    }
    if (req.method !== "POST" || req.url !== "/build") return send(res, 404, { error: "not found" });
    const job = JSON.parse(await readBody(req));
    if (!job || typeof job.files !== "object" || typeof job.shell !== "string") return send(res, 400, { error: "bad request" });
    const slot = acquire();
    if (!slot) return send(res, 503, { error: "busy" });
    await slot;
    try {
      const r = await runJob(job);
      log("build", { job: job.jobId, ok: r.ok, infra: !!r.infra, ms: r.sandbox && r.sandbox.ms, container: r.sandbox && r.sandbox.containerId, timedOut: r.sandbox && r.sandbox.timedOut, oom: r.sandbox && r.sandbox.oomKilled });
      send(res, 200, r);
    } finally {
      release();
    }
  } catch (e) {
    log("error", { err: String(e.message || e).slice(0, 300) });
    if (!res.headersSent) send(res, e.status === 413 ? 413 : 500, { error: String(e.message || e).slice(0, 300) });
  }
});

server.listen(PORT, "0.0.0.0", () => {
  log("listen", { port: PORT, image: IMAGE, limits: LIMITS, concurrency: MAX_CONCURRENT, dockerApi: via });
  void sweep();
});
for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => server.close(() => process.exit(0)));
