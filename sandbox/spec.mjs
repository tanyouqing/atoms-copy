/**
 * 构建容器的规格与安全策略（docs/19 §3.1、docs/20）。runner 和 docker-gate 共用这一份：
 *   - buildSpec()     ：runner 为每次构建生成的容器规格（Docker Engine API 的 create 请求体）；
 *   - checkCreate()   ：docker-gate 对 create 请求体做的逐字段校验。runner 即使被攻破，
 *                       也只能用这一个镜像、这一条命令、这一组限制去创建容器。
 * 只用 JavaScript 内置能力，不依赖任何包。
 */

export const LABEL = "atoms.sandbox";
export const LABEL_VALUE = "build";
export const BUILD_CMD = ["node", "/opt/sandbox/build.mjs"];
export const SANDBOX_USER = "1000:1000";
export const NAME_RE = /^atoms-build-[A-Za-z0-9_-]{1,40}-[0-9a-f]{6}$/;

const num = (v, d) => (v === undefined || v === "" || !Number.isFinite(Number(v)) ? d : Number(v));

/** 从环境变量读取限制值（runner 与 gate 读同一组变量）。 */
export function readLimits(env = process.env) {
  return {
    memoryMb: num(env.SANDBOX_MEMORY_MB, 512),
    cpus: num(env.SANDBOX_CPUS, 1),
    pids: num(env.SANDBOX_PIDS, 64),
    timeoutMs: num(env.SANDBOX_TIMEOUT_MS, 20_000),
    tmpfsMb: num(env.SANDBOX_TMPFS_MB, 16),
    nofile: 256,
  };
}

/** gate 允许的上限：再怎么配置也不能超过（防止被改成无限制）。 */
export const HARD_MAX = { memoryMb: 2048, cpus: 2, pids: 256, tmpfsMb: 64, nofile: 1024 };

/** 一次构建的容器规格。cmd 只在隔离证明脚本里替换（那里直连 Docker，不经过 gate）。 */
export function buildSpec({ image, input, jobId, limits, cmd = BUILD_CMD }) {
  const mem = limits.memoryMb * 1024 * 1024;
  return {
    Image: image,
    Cmd: cmd,
    Env: [`ATOMS_JOB=${input}`, "NODE_ENV=production"],
    User: SANDBOX_USER,
    WorkingDir: "/tmp",
    NetworkDisabled: true,
    AttachStdin: false,
    OpenStdin: false,
    Tty: false,
    Labels: { [LABEL]: LABEL_VALUE, "atoms.job": jobId },
    HostConfig: {
      NetworkMode: "none",
      Memory: mem,
      MemorySwap: mem, // 等于 Memory：不允许使用 swap
      NanoCpus: Math.round(limits.cpus * 1e9),
      PidsLimit: limits.pids,
      ReadonlyRootfs: true,
      CapDrop: ["ALL"],
      // 不写 seccomp=... 即使用 Docker 默认 seccomp 配置；gate 拒绝任何 unconfined
      SecurityOpt: ["no-new-privileges"],
      IpcMode: "private",
      Tmpfs: { "/tmp": `rw,noexec,nosuid,nodev,size=${limits.tmpfsMb}m` },
      Ulimits: [{ Name: "nofile", Soft: limits.nofile, Hard: limits.nofile }],
      OomScoreAdj: 1000, // 宿主机内存紧张时最先被杀的是构建容器
      LogConfig: { Type: "json-file", Config: { "max-size": "8m" } },
      AutoRemove: false,
      Privileged: false,
    },
  };
}

const TOP_KEYS = new Set(["Image", "Cmd", "Env", "User", "WorkingDir", "NetworkDisabled", "AttachStdin", "OpenStdin", "Tty", "Labels", "HostConfig"]);
const HOST_KEYS = new Set(["NetworkMode", "Memory", "MemorySwap", "NanoCpus", "PidsLimit", "ReadonlyRootfs", "CapDrop", "SecurityOpt", "IpcMode", "Tmpfs", "Ulimits", "OomScoreAdj", "LogConfig", "AutoRemove", "Privileged"]);
const MB = 1024 * 1024;

/**
 * 校验 create 请求体。返回拒绝原因列表，空数组表示通过。
 * 采用白名单：出现任何未列出的字段（Binds、Mounts、Devices、PidMode、CapAdd、Entrypoint……）都拒绝。
 */
export function checkCreate(body, { image, query = "" } = {}) {
  const why = [];
  if (!body || typeof body !== "object" || Array.isArray(body)) return ["请求体不是对象"];
  for (const k of Object.keys(body)) if (!TOP_KEYS.has(k) && body[k] !== null && body[k] !== undefined) why.push(`不允许的字段 ${k}`);
  if (body.Image !== image) why.push(`镜像必须是 ${image}`);
  if (!Array.isArray(body.Cmd) || body.Cmd.length !== BUILD_CMD.length || body.Cmd.some((c, i) => c !== BUILD_CMD[i])) why.push("命令必须是 node /opt/sandbox/build.mjs");
  if (body.User !== SANDBOX_USER) why.push(`用户必须是 ${SANDBOX_USER}`);
  if (!Array.isArray(body.Env) || body.Env.some((e) => typeof e !== "string" || !/^(ATOMS_JOB|NODE_ENV)=/.test(e))) why.push("环境变量只允许 ATOMS_JOB 与 NODE_ENV");
  if (body.NetworkDisabled !== true) why.push("必须 NetworkDisabled");
  if (body.Tty || body.OpenStdin || body.AttachStdin) why.push("不允许 TTY / stdin");
  if (!body.Labels || body.Labels[LABEL] !== LABEL_VALUE) why.push(`必须带标签 ${LABEL}=${LABEL_VALUE}`);
  const name = new URLSearchParams(query).get("name");
  if (!name || !NAME_RE.test(name)) why.push("容器名必须是 atoms-build-*");

  const h = body.HostConfig;
  if (!h || typeof h !== "object") return [...why, "缺少 HostConfig"];
  for (const k of Object.keys(h)) if (!HOST_KEYS.has(k) && h[k] !== null && h[k] !== undefined) why.push(`不允许的 HostConfig.${k}`);
  if (h.NetworkMode !== "none") why.push("NetworkMode 必须是 none");
  if (h.Privileged) why.push("不允许 Privileged");
  if (h.ReadonlyRootfs !== true) why.push("根文件系统必须只读");
  if (!Array.isArray(h.CapDrop) || !h.CapDrop.includes("ALL")) why.push("必须 CapDrop ALL");
  const so = Array.isArray(h.SecurityOpt) ? h.SecurityOpt : [];
  if (!so.some((s) => /^no-new-privileges(?::true|=true)?$/.test(s))) why.push("必须 no-new-privileges");
  if (so.some((s) => !/^no-new-privileges(?::true|=true)?$/.test(s))) why.push("SecurityOpt 只允许 no-new-privileges（seccomp / apparmor 保持默认）");
  if (h.IpcMode !== undefined && h.IpcMode !== "private" && h.IpcMode !== "none") why.push("IpcMode 只能是 private / none");
  if (!(h.Memory > 0 && h.Memory <= HARD_MAX.memoryMb * MB)) why.push(`Memory 必须在 0~${HARD_MAX.memoryMb}MB`);
  if (h.MemorySwap !== h.Memory) why.push("MemorySwap 必须等于 Memory（禁用 swap）");
  if (!(h.NanoCpus > 0 && h.NanoCpus <= HARD_MAX.cpus * 1e9)) why.push(`NanoCpus 必须在 0~${HARD_MAX.cpus} 核`);
  if (!(Number.isInteger(h.PidsLimit) && h.PidsLimit > 0 && h.PidsLimit <= HARD_MAX.pids)) why.push(`PidsLimit 必须在 1~${HARD_MAX.pids}`);
  const tmpfs = h.Tmpfs && typeof h.Tmpfs === "object" ? h.Tmpfs : {};
  for (const [dir, opts] of Object.entries(tmpfs)) {
    const o = String(opts).split(",");
    const size = o.map((x) => /^size=(\d+)m$/.exec(x)).find(Boolean);
    if (dir !== "/tmp") why.push(`tmpfs 只允许 /tmp（收到 ${dir}）`);
    if (!o.includes("noexec") || !o.includes("nosuid") || !o.includes("nodev")) why.push("tmpfs 必须 noexec,nosuid,nodev");
    if (!size || Number(size[1]) > HARD_MAX.tmpfsMb) why.push(`tmpfs 必须带 size 且不超过 ${HARD_MAX.tmpfsMb}m`);
  }
  const ul = Array.isArray(h.Ulimits) ? h.Ulimits : [];
  if (ul.some((u) => u.Name !== "nofile" || u.Hard > HARD_MAX.nofile || u.Soft > u.Hard)) why.push("Ulimits 只允许 nofile 且有上限");
  if (h.OomScoreAdj !== undefined && !(h.OomScoreAdj >= 0 && h.OomScoreAdj <= 1000)) why.push("OomScoreAdj 不能为负");
  if (h.LogConfig && (h.LogConfig.Type !== "json-file" || Object.keys(h.LogConfig.Config || {}).some((k) => k !== "max-size"))) why.push("LogConfig 只允许 json-file + max-size");
  if (h.AutoRemove) why.push("AutoRemove 必须关闭（由 runner 读取结果后删除）");
  return why;
}
