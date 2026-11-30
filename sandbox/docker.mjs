/**
 * 极简 Docker Engine API 客户端 + "跑一个一次性容器"（runner 与隔离证明脚本共用）。
 * 连接方式：DOCKER_GATE_URL（http://docker-gate:2375，经过策略闸门）优先，否则直连 DOCKER_SOCKET。
 * 只用 Node 内置模块。
 */
import http from "node:http";

export function dockerClient({ gateUrl = process.env.DOCKER_GATE_URL || "", socket = process.env.DOCKER_SOCKET || "/var/run/docker.sock" } = {}) {
  const target = gateUrl ? new URL(gateUrl) : null;
  const via = target ? `gate ${target.host}` : `socket ${socket}`;

  function docker(method, path, body, { timeoutMs = 15_000, raw = false } = {}) {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const headers = payload ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } : {};
      const opts = target ? { host: target.hostname, port: Number(target.port || 2375), method, path, headers, timeout: timeoutMs } : { socketPath: socket, method, path, headers, timeout: timeoutMs };
      const req = http.request(opts, (res) => {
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
      });
      req.on("timeout", () => req.destroy(new Error(`docker ${method} ${path.split("?")[0]} 超时`)));
      req.on("error", reject);
      if (payload) req.write(payload);
      req.end();
    });
  }
  return { docker, via };
}

/** 非 TTY 容器的日志是多路复用流：每帧 8 字节头（[stream, 0, 0, 0, size(4 字节大端)]）+ 内容。 */
export function demux(buf) {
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

export async function removeContainer(docker, id) {
  try {
    await docker("DELETE", `/containers/${id}?force=1&v=1`);
    return true;
  } catch (e) {
    if (e.status === 404) return true;
    return false;
  }
}

/**
 * create → start → wait（墙钟超时则 kill）→ inspect → logs → rm。
 * 无论成功、超时、出错，容器都会被删除（finally）。
 */
export async function runContainer(docker, { name, spec, timeoutMs }) {
  const t0 = Date.now();
  let id = null;
  try {
    const created = await docker("POST", `/containers/create?name=${encodeURIComponent(name)}`, spec);
    id = created.Id;
    await docker("POST", `/containers/${id}/start`);
    let timedOut = false;
    const waited = await Promise.race([docker("POST", `/containers/${id}/wait`, undefined, { timeoutMs: timeoutMs + 5000 }).catch(() => null), sleep(timeoutMs).then(() => null)]);
    if (!waited) {
      timedOut = true;
      await docker("POST", `/containers/${id}/kill`).catch(() => {});
    }
    const info = await docker("GET", `/containers/${id}/json`);
    const logs = demux(await docker("GET", `/containers/${id}/logs?stdout=1&stderr=1`, undefined, { raw: true }));
    return {
      id,
      imageId: String(info.Image || "").replace(/^sha256:/, "").slice(0, 12),
      exitCode: info.State ? info.State.ExitCode : null,
      oomKilled: !!(info.State && info.State.OOMKilled),
      timedOut,
      ms: Date.now() - t0,
      stdout: logs.stdout,
      stderr: logs.stderr,
    };
  } finally {
    if (id) await removeContainer(docker, id);
  }
}
