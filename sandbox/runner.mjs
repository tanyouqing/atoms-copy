#!/usr/bin/env node
/**
 * 构建调度服务（docs/19 §3）。整个系统里只有它挂载了 Docker socket；Next.js 应用本身没有 Docker 权限，
 * 只能通过内部网络调用这里固定的一个接口：
 *
 *   POST /build  { files, entry, shell, jobId? }  →  build.mjs 的输出 + sandbox 元数据
 *   GET  /health                                  →  Docker 可用、构建镜像存在
 *
 * 每次构建都新建一个一次性容器（docker create → start → wait → logs → rm），限制：
 *   无网络、只读根文件系统、非 root 用户、去掉全部 capability、no-new-privileges、
 *   内存 / CPU / 进程数上限、/tmp 只给 16MB 的 noexec tmpfs、墙钟超时后强制 kill。
 * 源码通过环境变量（gzip + base64）传入，结果从容器 stdout 读回，不挂载任何宿主机目录。
 *
 * 只用 Node 内置模块，直接调用 Docker Engine HTTP API（不需要 docker 命令行）。
 */
import http from "node:http";
import crypto from "node:crypto";
import zlib from "node:zlib";

const PORT = Number(process.env.RUNNER_PORT || 7070);
const SOCKET = process.env.DOCKER_SOCKET || "/var/run/docker.sock";
const IMAGE = process.env.SANDBOX_IMAGE || "atoms-sandbox:latest";
const TOKEN = process.env.RUNNER_TOKEN || "";
const LIMITS = {
  memoryMb: Number(process.env.SANDBOX_MEMORY_MB || 512),
  cpus: Number(process.env.SANDBOX_CPUS || 1),
  pids: Number(process.env.SANDBOX_PIDS || 64),
  timeoutMs: Number(process.env.SANDBOX_TIMEOUT_MS || 20_000),
  tmpfsMb: 16,
};
const MAX_CONCURRENT = Number(process.env.RUNNER_CONCURRENCY || 2);
const MAX_QUEUE = Number(process.env.RUNNER_QUEUE || 8);
const MAX_BODY = 1_000_000;
const MAX_ENV = 120_000; // 单个环境变量字符串的安全上限（Linux 单串上限 128KB）
const LABEL = "atoms.sandbox";

const log = (event, data = {}) => process.stdout.write(JSON.stringify({ t: new Date().toISOString(), event, ...data }) + "\n");

// ---------- Docker Engine API ----------

function docker(method, path, body, { timeoutMs = 15_000, raw = false } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request(
      { socketPath: SOCKET, method, path, headers: payload ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } : {}, timeout: timeoutMs },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const buf = Buffer.concat(chunks);
          if (res.statusCode >= 400) return reject(Object.assign(new Error(`docker ${method} ${path.split("?")[0]} → ${res.statusCode} ${buf.toString("utf8").slice(0, 300)}`), { status: res.statusCode }));
          if (raw) return resolve(buf);
          const text = buf.toString("utf8");
          try {
            resolve(text ? JSON.parse(text) : null);
          } catch {
            resolve(text);
          }
        });
      },
    );
    req.on("timeout", () => req.destroy(new Error(`docker ${method} ${path.split("?")[0]} 超时`)));
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

/** 非 TTY 容器的日志是多路复用流：每帧 8 字节头（[stream, 0, 0, 0, size(4 字节大端)]）+ 内容。 */
function demux(buf) {
  const out = { stdout: "", stderr: "" };
  let i = 0;
  while (i + 8 <= buf.length) {
    const type = buf[i];
    const size = buf.readUInt32BE(i + 4);
    const chunk = buf.subarray(i + 8, i + 8 + size).toString("utf8");
    if (type === 2) out.stderr += chunk;
    else out.stdout += chunk;
    i += 8 + size;
  }
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function removeContainer(id) {
  try {
    await docker("DELETE", `/containers/${id}?force=1&v=1`);
  } catch (e) {
    if (e.status !== 404) log("rm.failed", { id: id.slice(0, 12), err: e.message });
  }
}

/** 启动时清理上次异常退出遗留的构建容器。 */
async function sweep() {
  try {
    const filters = encodeURIComponent(JSON.stringify({ label: [`${LABEL}=build`] }));
    const list = await docker("GET", `/containers/json?all=1&filters=${filters}`);
    for (const c of list) await removeContainer(c.Id);
    if (list.length) log("sweep", { removed: list.length });
  } catch (e) {
    log("sweep.failed", { err: e.message });
  }
}

// ---------- 一次构建 ----------

async function runJob(job) {
  const jobId = /^[A-Za-z0-9_-]{1,40}$/.test(job.jobId || "") ? job.jobId : crypto.randomBytes(6).toString("hex");
  const input = zlib.gzipSync(Buffer.from(JSON.stringify({ files: job.files, entry: job.entry, shell: job.shell }))).toString("base64");
  if (input.length > MAX_ENV) return { ok: false, errors: [{ message: `源码压缩后 ${input.length} 字节，超过沙箱输入上限` }], sandbox: { kind: "docker", image: IMAGE } };

  const t0 = Date.now();
  const name = `atoms-build-${jobId}-${crypto.randomBytes(3).toString("hex")}`;
  const spec = {
    Image: IMAGE,
    Cmd: ["node", "/opt/sandbox/build.mjs"],
    Env: [`ATOMS_JOB=${input}`, "NODE_ENV=production"],
    User: "1000:1000",
    WorkingDir: "/tmp",
    NetworkDisabled: true,
    Labels: { [LABEL]: "build", "atoms.job": jobId },
    HostConfig: {
      NetworkMode: "none",
      Memory: LIMITS.memoryMb * 1024 * 1024,
      MemorySwap: LIMITS.memoryMb * 1024 * 1024,
      NanoCpus: Math.round(LIMITS.cpus * 1e9),
      PidsLimit: LIMITS.pids,
      ReadonlyRootfs: true,
      CapDrop: ["ALL"],
      SecurityOpt: ["no-new-privileges"],
      Tmpfs: { "/tmp": `rw,noexec,nosuid,nodev,size=${LIMITS.tmpfsMb}m` },
      Ulimits: [{ Name: "nofile", Soft: 256, Hard: 256 }],
      LogConfig: { Type: "json-file", Config: { "max-size": "8m" } },
      AutoRemove: false,
      Privileged: false,
    },
  };

  let id = null;
  let timedOut = false;
  try {
    const created = await docker("POST", `/containers/create?name=${name}`, spec);
    id = created.Id;
    await docker("POST", `/containers/${id}/start`);
    const waited = await Promise.race([
      docker("POST", `/containers/${id}/wait`, undefined, { timeoutMs: LIMITS.timeoutMs + 5000 }),
      sleep(LIMITS.timeoutMs).then(() => null),
    ]);
    if (!waited) {
      timedOut = true;
      await docker("POST", `/containers/${id}/kill`).catch(() => {});
    }
    const info = await docker("GET", `/containers/${id}/json`);
    const logs = demux(await docker("GET", `/containers/${id}/logs?stdout=1&stderr=1`, undefined, { raw: true }));
    const sandbox = {
      kind: "docker",
      image: IMAGE,
      imageId: String(info.Image || "").replace(/^sha256:/, "").slice(0, 12),
      containerId: id.slice(0, 12),
      exitCode: info.State ? info.State.ExitCode : null,
      oomKilled: !!(info.State && info.State.OOMKilled),
      timedOut,
      ms: Date.now() - t0,
      limits: { network: "none", readOnlyRootfs: true, user: "1000:1000", capDrop: "ALL", memoryMb: LIMITS.memoryMb, cpus: LIMITS.cpus, pids: LIMITS.pids, timeoutMs: LIMITS.timeoutMs },
    };
    if (timedOut) return { ok: false, errors: [{ message: `构建超过 ${Math.round(LIMITS.timeoutMs / 1000)} 秒未完成，已强制停止` }], sandbox };
    if (sandbox.oomKilled) return { ok: false, errors: [{ message: `构建内存超过 ${LIMITS.memoryMb}MB 上限，已被终止` }], sandbox };
    const line = logs.stdout.trim().split("\n").pop() || "";
    let result;
    try {
      result = JSON.parse(line);
    } catch {
      return { ok: false, errors: [{ message: `构建器没有输出结果（退出码 ${sandbox.exitCode}）：${logs.stderr.slice(0, 300)}` }], sandbox };
    }
    return { ...result, sandbox };
  } finally {
    if (id) await removeContainer(id);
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
      return send(res, img ? 200 : 503, { ok: !!img, image: IMAGE, imageId: img ? String(img.Id).replace(/^sha256:/, "").slice(0, 12) : null, running, queued: queue.length, limits: LIMITS });
    }
    if (req.method !== "POST" || req.url !== "/build") return send(res, 404, { error: "not found" });
    const job = JSON.parse(await readBody(req));
    if (!job || typeof job.files !== "object" || typeof job.shell !== "string") return send(res, 400, { error: "bad request" });
    const slot = acquire();
    if (!slot) return send(res, 503, { error: "busy" });
    await slot;
    try {
      const r = await runJob(job);
      log("build", { job: job.jobId, ok: r.ok, ms: r.sandbox && r.sandbox.ms, container: r.sandbox && r.sandbox.containerId, timedOut: r.sandbox && r.sandbox.timedOut, oom: r.sandbox && r.sandbox.oomKilled });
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
  log("listen", { port: PORT, image: IMAGE, limits: LIMITS, concurrency: MAX_CONCURRENT });
  void sweep();
});
for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => server.close(() => process.exit(0)));
