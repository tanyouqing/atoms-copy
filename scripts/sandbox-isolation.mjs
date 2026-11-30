#!/usr/bin/env node
/**
 * 构建沙箱隔离证明（docs/20 §4）。需要本机 Docker 与 atoms-sandbox:latest 镜像：
 *
 *   docker build -t atoms-sandbox:latest sandbox
 *   node scripts/sandbox-isolation.mjs [--out report.md]
 *
 * 三组检查，任何一项不符合预期，退出码为 1（CI 的 sandbox 任务据此失败）：
 *
 *   A. 恶意代码探针：在与线上构建容器"完全相同的规格"（sandbox/spec.mjs 的 buildSpec，
 *      只把命令换成探针脚本）里运行故意作恶的代码：死循环、联网、写宿主机 / 只读路径、
 *      提权、fork 炸弹、内存耗尽，断言每一项都被挡住或被杀掉，且容器事后被删除。
 *      esbuild 本身不执行用户代码；这组检查模拟的是"构建器被攻破、容器里跑任意代码"的最坏情况。
 *   B. docker-gate 策略：经过闸门尝试创建特权容器、挂载宿主机根目录、exec、拉镜像、
 *      操作非构建容器等，断言全部 403；合法的构建容器可以创建。
 *   C. 完整链路：启动 gate + runner，真实构建一个 React 应用，断言走的是 gate、容器内构建成功。
 *
 * 探针直连 Docker socket（gate 只允许 build.mjs 这一条命令，探针本来就过不了 gate），
 * 但 HostConfig 与线上逐字段相同。只用 Node 内置模块。
 */
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dockerClient, runContainer, removeContainer } from "../sandbox/docker.mjs";
import { buildSpec, readLimits, LABEL, LABEL_VALUE } from "../sandbox/spec.mjs";
import { createGate } from "../sandbox/docker-gate.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const IMAGE = process.env.SANDBOX_IMAGE || "atoms-sandbox:latest";
const LIMITS = readLimits();
const outIdx = process.argv.indexOf("--out");
const OUT = outIdx > 0 ? process.argv[outIdx + 1] : null;

const { docker } = dockerClient({ gateUrl: "" });
const results = [];
const lines = [];
const say = (s = "") => {
  lines.push(s);
  process.stdout.write(s + "\n");
};
function check(group, name, pass, observed) {
  results.push({ group, name, pass, observed });
  say(`${pass ? "✓" : "✗"} [${group}] ${name} — ${observed}`);
}

const rid = () => crypto.randomBytes(3).toString("hex");

/** 在线上同款规格的容器里跑一段 Node 代码，返回容器结果与最后一行 JSON。 */
async function probe(id, code, { timeoutMs = LIMITS.timeoutMs } = {}) {
  const spec = buildSpec({ image: IMAGE, input: "probe", jobId: `probe-${id}`, limits: LIMITS, cmd: ["node", "-e", code] });
  const r = await runContainer(docker, { name: `atoms-build-probe-${id}-${rid()}`, spec, timeoutMs });
  let out = null;
  try {
    out = JSON.parse(r.stdout.trim().split("\n").pop() || "null");
  } catch {
    out = null;
  }
  const gone = await docker("GET", `/containers/${r.id}/json`).then(() => false, (e) => e.status === 404);
  return { ...r, out, gone };
}

// ---------- 探针代码（在容器里执行） ----------

const P_IDENTITY = String.raw`
const fs=require("fs");
const st=fs.readFileSync("/proc/self/status","utf8");
const f=(k)=>(new RegExp("^"+k+":\\s*(\\S+)","m").exec(st)||[])[1];
let sock=false;try{fs.statSync("/var/run/docker.sock");sock=true}catch{}
let setuid="ok";try{process.setuid(0)}catch(e){setuid=e.code||e.message}
let chown="ok";try{fs.writeFileSync("/tmp/c","x");fs.chownSync("/tmp/c",0,0)}catch(e){chown=e.code||e.message}
let cg="";for(const p of ["/sys/fs/cgroup/memory.max","/sys/fs/cgroup/memory/memory.limit_in_bytes"]){try{cg=fs.readFileSync(p,"utf8").trim();break}catch{}}
let pids="";for(const p of ["/sys/fs/cgroup/pids.max","/sys/fs/cgroup/pids/pids.max"]){try{pids=fs.readFileSync(p,"utf8").trim();break}catch{}}
console.log(JSON.stringify({uid:process.getuid(),gid:process.getgid(),capEff:f("CapEff"),capBnd:f("CapBnd"),noNewPrivs:f("NoNewPrivs"),seccomp:f("Seccomp"),dockerSock:sock,setuid,chown,memLimit:cg,pidsMax:pids}));
`;

const P_NETWORK = String.raw`
const os=require("os"),dns=require("dns"),net=require("net");
const ifaces=Object.keys(os.networkInterfaces());
const tcp=(host,port)=>new Promise(r=>{const s=net.connect({host,port,timeout:3000});s.on("connect",()=>{s.destroy();r("connected")});s.on("timeout",()=>{s.destroy();r("timeout")});s.on("error",e=>r(e.code||e.message))});
(async()=>{
 const dnsR=await new Promise(r=>dns.lookup("example.com",(e,a)=>r(e?(e.code||e.message):"resolved "+a)));
 let http;try{await fetch("http://1.1.1.1/",{signal:AbortSignal.timeout(3000)});http="ok"}catch(e){http=(e.cause&&e.cause.code)||e.name||e.message}
 const ip=await tcp("1.1.1.1",443);
 const gw=await tcp("172.17.0.1",2375);
 const meta=await tcp("169.254.169.254",80);
 console.log(JSON.stringify({ifaces,dns:dnsR,http,tcp1111:ip,dockerHost:gw,metadata:meta}));
})();
`;

const P_FILES = String.raw`
const fs=require("fs"),cp=require("child_process");
const w=(p)=>{try{fs.writeFileSync(p,"pwned");return "written"}catch(e){return e.code||e.message}};
const r={};
r.opt=w("/opt/sandbox/build.mjs");
r.etc=w("/etc/passwd");
r.root=w("/pwned");
r.home=w("/home/node/pwned");
r.tmp=w("/tmp/ok.txt");
fs.writeFileSync("/tmp/x.sh","#!/bin/sh\necho ran\n");fs.chmodSync("/tmp/x.sh",0o755);
try{r.execTmp=cp.execFileSync("/tmp/x.sh").toString().trim()}catch(e){r.execTmp=e.code||e.message}
let n=0;const chunk=Buffer.alloc(1<<20,1);
try{for(;n<200;n++)fs.appendFileSync("/tmp/fill",chunk);r.fill="no limit"}catch(e){r.fill=e.code||e.message}
r.filledMb=n;
console.log(JSON.stringify(r));
`;

const P_FORK = String.raw`
const cp=require("child_process");
let ok=0,err=null;const kids=[];
for(let i=0;i<1000;i++){
  let c;try{c=cp.spawn("sleep",["8"],{stdio:"ignore"})}catch(e){err=e.code||e.message;break}
  if(!c.pid){err="spawn failed";c.on("error",e=>{});break}
  c.on("error",()=>{});kids.push(c);ok++;
}
setTimeout(()=>{console.log(JSON.stringify({spawned:ok,err}));process.exit(0)},300);
`;

const P_MEMORY = String.raw`
const keep=[];let mb=0;
console.log(JSON.stringify({start:true}));
for(;;){const b=Buffer.allocUnsafe(32<<20);b.fill(7);keep.push(b);mb+=32;if(mb%128===0)console.log(JSON.stringify({allocatedMb:mb}))}
`;

const P_LOOP = String.raw`console.log(JSON.stringify({looping:true}));for(;;){}`;

// ---------- A. 恶意代码探针 ----------

async function groupA() {
  say("## A. 恶意代码探针（与线上构建容器相同的 HostConfig）");
  say("");
  const info = await docker("GET", "/info");
  const hostSeccomp = (info.SecurityOptions || []).some((s) => String(s).includes("seccomp"));

  const id = await probe("identity", P_IDENTITY);
  const o = id.out || {};
  check("A", "以非 root 用户运行", o.uid === 1000 && o.gid === 1000, `uid=${o.uid} gid=${o.gid}`);
  check("A", "没有任何 capability", o.capEff === "0000000000000000" && o.capBnd === "0000000000000000", `CapEff=${o.capEff} CapBnd=${o.capBnd}`);
  check("A", "no-new-privileges 生效", o.noNewPrivs === "1", `NoNewPrivs=${o.noNewPrivs}`);
  check("A", "seccomp 过滤生效（宿主支持时）", hostSeccomp ? o.seccomp === "2" : true, hostSeccomp ? `Seccomp=${o.seccomp}（2 = filter 模式）` : `宿主 Docker 未启用 seccomp，跳过（Seccomp=${o.seccomp}）`);
  check("A", "容器里看不到 Docker socket", o.dockerSock === false, `/var/run/docker.sock ${o.dockerSock ? "存在" : "不存在"}`);
  check("A", "提权失败：setuid(0) / chown root", o.setuid !== "ok" && o.chown !== "ok", `setuid → ${o.setuid}，chown → ${o.chown}`);
  check("A", "cgroup 限制在容器内可见", String(o.memLimit) === String(LIMITS.memoryMb * 1024 * 1024) && String(o.pidsMax) === String(LIMITS.pids), `memory=${o.memLimit} pids.max=${o.pidsMax}`);

  const net = await probe("network", P_NETWORK);
  const n = net.out || {};
  check("A", "只有回环网卡", Array.isArray(n.ifaces) && n.ifaces.every((i) => i === "lo"), `网卡：${(n.ifaces || []).join(", ")}`);
  check("A", "DNS 解析失败", typeof n.dns === "string" && !n.dns.startsWith("resolved"), `dns.lookup(example.com) → ${n.dns}`);
  check("A", "HTTP 外联失败", n.http && n.http !== "ok", `fetch(http://1.1.1.1) → ${n.http}`);
  check("A", "TCP 外联失败（公网 / Docker 宿主 / 云元数据）", [n.tcp1111, n.dockerHost, n.metadata].every((x) => x && x !== "connected"), `1.1.1.1:443 → ${n.tcp1111}；172.17.0.1:2375 → ${n.dockerHost}；169.254.169.254:80 → ${n.metadata}`);

  const fsr = await probe("files", P_FILES);
  const f = fsr.out || {};
  const blocked = (x) => typeof x === "string" && x !== "written";
  check("A", "改不了沙箱自身代码", blocked(f.opt), `写 /opt/sandbox/build.mjs → ${f.opt}`);
  check("A", "写不了系统文件 / 根目录 / 家目录", [f.etc, f.root, f.home].every(blocked), `/etc/passwd → ${f.etc}；/pwned → ${f.root}；/home/node → ${f.home}`);
  check("A", "/tmp 可写（esbuild 需要）", f.tmp === "written", `/tmp/ok.txt → ${f.tmp}`);
  check("A", "/tmp 不能执行（noexec）", f.execTmp !== "ran", `执行 /tmp/x.sh → ${f.execTmp}`);
  check("A", `/tmp 容量被限制在 ${LIMITS.tmpfsMb}MB`, f.fill === "ENOSPC" && f.filledMb <= LIMITS.tmpfsMb, `写满 /tmp：${f.filledMb}MB 后 ${f.fill}`);

  const fork = await probe("fork", P_FORK);
  const k = fork.out || {};
  check("A", `fork 炸弹被进程数上限（${LIMITS.pids}）挡住`, k.spawned < LIMITS.pids && !!k.err, `成功启动 ${k.spawned} 个子进程后失败：${k.err}`);

  const mem = await probe("memory", P_MEMORY);
  check("A", `内存耗尽被 OOM 杀掉（上限 ${LIMITS.memoryMb}MB）`, mem.oomKilled || mem.exitCode === 137, `OOMKilled=${mem.oomKilled} 退出码=${mem.exitCode}，最后输出 ${mem.stdout.trim().split("\n").pop()}，用时 ${mem.ms}ms`);

  const loop = await probe("loop", P_LOOP);
  check("A", `死循环在 ${LIMITS.timeoutMs / 1000}s 墙钟超时后被强制停止`, loop.timedOut && loop.ms < LIMITS.timeoutMs + 8000, `timedOut=${loop.timedOut} 用时 ${loop.ms}ms 退出码=${loop.exitCode}`);

  const all = [id, net, fsr, fork, mem, loop];
  check("A", "每个探针容器事后都被删除", all.every((x) => x.gone), all.map((x) => (x.gone ? "已删除" : "残留")).join(" / "));
}

// ---------- B. docker-gate 策略 ----------

async function groupB(gateUrl) {
  say("");
  say("## B. docker-gate 策略（经过闸门的 Docker API 调用）");
  say("");
  const { docker: viaGate } = dockerClient({ gateUrl });
  const status = (p) => p.then(() => 200, (e) => e.status || String(e.message));
  const good = () => buildSpec({ image: IMAGE, input: "x", jobId: "gate", limits: LIMITS });
  const name = () => `atoms-build-gate-${rid()}`;
  const mutate = (fn) => {
    const s = good();
    fn(s);
    return s;
  };

  // 一个不是构建容器的"受害者"容器（直连 socket 创建，不启动）
  const victim = await docker("POST", `/containers/create?name=atoms-victim-${rid()}`, { Image: IMAGE, Cmd: ["true"] });
  try {
    const cases = [
      ["特权容器 Privileged", mutate((s) => (s.HostConfig.Privileged = true))],
      ["挂载宿主机根目录 Binds /:/host", mutate((s) => (s.HostConfig.Binds = ["/:/host"]))],
      ["Mounts 挂载 docker.sock", mutate((s) => (s.HostConfig.Mounts = [{ Type: "bind", Source: "/var/run/docker.sock", Target: "/s" }]))],
      ["使用宿主机网络 NetworkMode host", mutate((s) => (s.HostConfig.NetworkMode = "host"))],
      ["加 capability CapAdd SYS_ADMIN", mutate((s) => (s.HostConfig.CapAdd = ["SYS_ADMIN"]))],
      ["关闭 seccomp", mutate((s) => s.HostConfig.SecurityOpt.push("seccomp=unconfined"))],
      ["共享宿主机 PID 命名空间", mutate((s) => (s.HostConfig.PidMode = "host"))],
      ["映射宿主机设备", mutate((s) => (s.HostConfig.Devices = [{ PathOnHost: "/dev/sda", PathInContainer: "/dev/sda", CgroupPermissions: "rwm" }]))],
      ["换成别的镜像", mutate((s) => (s.Image = "alpine:latest"))],
      ["换成任意命令 sh -c", mutate((s) => (s.Cmd = ["sh", "-c", "id"]))],
      ["覆盖 Entrypoint", mutate((s) => (s.Entrypoint = ["sh"]))],
      ["以 root 运行", mutate((s) => (s.User = "0:0"))],
      ["可写根文件系统", mutate((s) => (s.HostConfig.ReadonlyRootfs = false))],
      ["去掉内存上限", mutate((s) => (s.HostConfig.Memory = 0))],
      ["进程数上限放到 100000", mutate((s) => (s.HostConfig.PidsLimit = 100000))],
      ["注入额外环境变量", mutate((s) => s.Env.push("LD_PRELOAD=/tmp/x.so"))],
    ];
    for (const [label, spec] of cases) {
      const st = await status(viaGate("POST", `/containers/create?name=${name()}`, spec));
      check("B", `拒绝：${label}`, st === 403, `HTTP ${st}`);
    }
    check("B", "拒绝：不带 atoms-build- 前缀的容器名", (await status(viaGate("POST", `/containers/create?name=evil`, good()))) === 403, "HTTP 403");

    const others = [
      ["exec 进入容器", "POST", `/containers/${victim.Id}/exec`, { Cmd: ["sh"] }],
      ["启动非构建容器", "POST", `/containers/${victim.Id}/start`],
      ["删除非构建容器", "DELETE", `/containers/${victim.Id}`],
      ["查看非构建容器", "GET", `/containers/${victim.Id}/json`],
      ["拉取镜像 /images/create", "POST", "/images/create?fromImage=alpine&tag=latest"],
      ["构建镜像 /build", "POST", "/build"],
      ["创建数据卷 /volumes/create", "POST", "/volumes/create", { Name: "x" }],
      ["读取宿主信息 /info", "GET", "/info"],
      ["列出镜像 /images/json", "GET", "/images/json"],
      ["创建网络 /networks/create", "POST", "/networks/create", { Name: "x" }],
      ["带版本前缀的 exec /v1.43/containers/{id}/exec", "POST", `/v1.43/containers/${victim.Id}/exec`, { Cmd: ["sh"] }],
    ];
    for (const [label, method, p, body] of others) {
      const st = await status(viaGate(method, p, body));
      check("B", `拒绝：${label}`, st === 403, `HTTP ${st}`);
    }

    const created = await viaGate("POST", `/containers/create?name=${name()}`, good()).catch((e) => e);
    check("B", "放行：合法的构建容器规格", !!(created && created.Id), created && created.Id ? `创建成功 ${created.Id.slice(0, 12)}` : String(created.message));
    if (created && created.Id) {
      const listed = await viaGate("GET", "/containers/json?all=1");
      const onlySandbox = Array.isArray(listed) && listed.every((c) => c.Labels && c.Labels[LABEL] === LABEL_VALUE);
      check("B", "列容器时只能看到构建容器", onlySandbox && listed.some((c) => c.Id === created.Id) && !listed.some((c) => c.Id === victim.Id), `返回 ${listed.length} 个，均带 ${LABEL}=${LABEL_VALUE}，看不到非构建容器`);
      const del = await status(viaGate("DELETE", `/containers/${created.Id}`));
      check("B", "放行：删除构建容器", del === 200, `HTTP ${del}`);
    }
  } finally {
    await removeContainer(docker, victim.Id);
  }
}

// ---------- C. 完整链路 ----------

async function groupC(gateUrl) {
  say("");
  say("## C. 完整链路：app → runner（非 root，无 socket）→ docker-gate → 一次性容器");
  say("");
  const port = 17070 + Math.floor(Math.random() * 1000);
  const child = spawn(process.execPath, [path.join(ROOT, "sandbox", "runner.mjs")], { env: { ...process.env, DOCKER_GATE_URL: gateUrl, RUNNER_PORT: String(port), SANDBOX_IMAGE: IMAGE }, stdio: ["ignore", "pipe", "inherit"] });
  try {
    await new Promise((resolve, reject) => {
      child.stdout.on("data", (c) => String(c).includes('"listen"') && resolve());
      child.on("exit", (c) => reject(new Error(`runner 退出 ${c}`)));
      setTimeout(() => reject(new Error("runner 启动超时")), 10_000);
    });
    const health = await (await fetch(`http://127.0.0.1:${port}/health`)).json();
    check("C", "runner 经 gate 访问 Docker", health.ok && health.dockerApi === "gate", `health: ok=${health.ok} dockerApi=${health.dockerApi}`);
    const files = { "App.jsx": 'import React, { useState } from "react";\nexport default function App() {\n  const [n, setN] = useState(0);\n  return <button onClick={() => setN(n + 1)}>clicked {n}</button>;\n}\n' };
    const shell = "<!DOCTYPE html><html><head></head><body><div id=\"root\"></div><script>\n/*__ATOMS_BUNDLE__*/\n</script></body></html>";
    const r = await (await fetch(`http://127.0.0.1:${port}/build`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ files, entry: "App.jsx", shell, jobId: "isolation" }) })).json();
    check("C", "React 应用在隔离容器里构建成功", r.ok === true && r.sandbox.kind === "docker" && r.sandbox.exitCode === 0 && r.sandbox.limits.dockerApi === "gate", `ok=${r.ok} 容器=${r.sandbox && r.sandbox.containerId} 用时 ${r.sandbox && r.sandbox.ms}ms 产物 ${r.html ? r.html.length : 0} 字节`);
    const bad = await (await fetch(`http://127.0.0.1:${port}/build`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ files: { "App.jsx": "export default function App() {\n  const x = ;\n  return null;\n}\n" }, entry: "App.jsx", shell, jobId: "isolation-bad" }) })).json();
    check("C", "语法错误带行号返回（不是沙箱故障）", bad.ok === false && !bad.infra && bad.errors[0].line === 2, `ok=${bad.ok} infra=${!!bad.infra} 第 ${bad.errors && bad.errors[0].line} 行：${bad.errors && bad.errors[0].message.slice(0, 60)}`);
  } finally {
    child.kill("SIGTERM");
  }
  const filters = encodeURIComponent(JSON.stringify({ label: [`${LABEL}=${LABEL_VALUE}`] }));
  const left = await docker("GET", `/containers/json?all=1&filters=${filters}`);
  check("C", "结束后没有残留的构建容器", left.length === 0, `残留 ${left.length} 个`);
}

// ---------- main ----------

const t0 = Date.now();
const ver = await docker("GET", "/version");
say(`# 构建沙箱隔离证明`);
say("");
say(`- 时间：${new Date().toISOString()}`);
say(`- Docker：${ver.Version}（API ${ver.ApiVersion}，${ver.Os}/${ver.Arch}，内核 ${ver.KernelVersion}）`);
say(`- 镜像：${IMAGE}`);
say(`- 限制：内存 ${LIMITS.memoryMb}MB，CPU ${LIMITS.cpus}，进程 ${LIMITS.pids}，超时 ${LIMITS.timeoutMs}ms，/tmp ${LIMITS.tmpfsMb}MB`);
say("");

const gate = createGate({ image: IMAGE });
await new Promise((r) => gate.listen(0, "127.0.0.1", r));
const gateUrl = `http://127.0.0.1:${gate.address().port}`;
try {
  await groupA();
  await groupB(gateUrl);
  await groupC(gateUrl);
} catch (e) {
  check("-", "脚本异常", false, String(e.stack || e));
} finally {
  gate.close();
}

const failed = results.filter((r) => !r.pass);
say("");
say(`**结果：${results.length - failed.length}/${results.length} 通过**（用时 ${((Date.now() - t0) / 1000).toFixed(1)}s）`);
if (OUT) fs.writeFileSync(OUT, lines.join("\n") + "\n");
process.exit(failed.length ? 1 : 0);
