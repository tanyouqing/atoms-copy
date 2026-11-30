import { describe, expect, it } from "vitest";
import { decide } from "../../sandbox/docker-gate.mjs";
import { buildSpec, checkCreate, readLimits } from "../../sandbox/spec.mjs";

/**
 * docker-gate 的策略（docs/20 §2）：不需要 Docker，直接测路由决策与 create 请求体校验。
 * 真实 Docker 上的同类检查见 scripts/sandbox-isolation.mjs（CI 的 sandbox 任务）。
 */
const IMAGE = "atoms-sandbox:latest";
const limits = readLimits({});
const good = () => buildSpec({ image: IMAGE, input: "x", jobId: "t1", limits });
const QUERY = "?name=atoms-build-t1-abcdef";
const sandboxInspect = async () => ({ ok: true, status: 200 });
const otherInspect = async () => ({ ok: false, status: 200 });
const body = (b: unknown) => async () => JSON.stringify(b);
const noBody = async () => "";

describe("checkCreate：构建容器规格白名单", () => {
  it("runner 生成的规格通过", () => {
    expect(checkCreate(good(), { image: IMAGE, query: QUERY })).toEqual([]);
  });

  it("默认限制：无网络、只读、非 root、去掉全部 capability、禁 swap", () => {
    const s = good();
    expect(s.HostConfig).toMatchObject({ NetworkMode: "none", ReadonlyRootfs: true, CapDrop: ["ALL"], SecurityOpt: ["no-new-privileges"], Privileged: false, PidsLimit: 64 });
    expect(s.HostConfig.MemorySwap).toBe(s.HostConfig.Memory);
    expect(s.User).toBe("1000:1000");
    expect(s.HostConfig.Tmpfs["/tmp"]).toMatch(/noexec/);
  });

  const cases: [string, (s: ReturnType<typeof good>) => void][] = [
    ["Privileged", (s) => (s.HostConfig.Privileged = true)],
    ["Binds", (s) => (s.HostConfig.Binds = ["/:/host"])],
    ["Mounts", (s) => (s.HostConfig.Mounts = [{ Type: "bind", Source: "/var/run/docker.sock", Target: "/s" }])],
    ["NetworkMode host", (s) => (s.HostConfig.NetworkMode = "host")],
    ["NetworkMode bridge", (s) => (s.HostConfig.NetworkMode = "bridge")],
    ["CapAdd", (s) => (s.HostConfig.CapAdd = ["SYS_ADMIN"])],
    ["没有 CapDrop ALL", (s) => (s.HostConfig.CapDrop = ["NET_RAW"])],
    ["seccomp=unconfined", (s) => s.HostConfig.SecurityOpt.push("seccomp=unconfined")],
    ["apparmor=unconfined", (s) => s.HostConfig.SecurityOpt.push("apparmor=unconfined")],
    ["去掉 no-new-privileges", (s) => (s.HostConfig.SecurityOpt = [])],
    ["PidMode host", (s) => (s.HostConfig.PidMode = "host")],
    ["IpcMode host", (s) => (s.HostConfig.IpcMode = "host")],
    ["UsernsMode host", (s) => (s.HostConfig.UsernsMode = "host")],
    ["Devices", (s) => (s.HostConfig.Devices = [{ PathOnHost: "/dev/sda" }])],
    ["VolumesFrom", (s) => (s.HostConfig.VolumesFrom = ["app"])],
    ["Sysctls", (s) => (s.HostConfig.Sysctls = { "net.ipv4.ip_forward": "1" })],
    ["可写根文件系统", (s) => (s.HostConfig.ReadonlyRootfs = false)],
    ["无内存上限", (s) => (s.HostConfig.Memory = 0)],
    ["内存超过硬上限", (s) => ((s.HostConfig.Memory = 8 * 1024 ** 3), (s.HostConfig.MemorySwap = 8 * 1024 ** 3))],
    ["允许 swap", (s) => (s.HostConfig.MemorySwap = -1)],
    ["进程数无上限", (s) => (s.HostConfig.PidsLimit = -1)],
    ["CPU 无上限", (s) => (s.HostConfig.NanoCpus = 0)],
    ["tmpfs 可执行", (s) => (s.HostConfig.Tmpfs = { "/tmp": "rw,size=16m" })],
    ["tmpfs 挂到别处", (s) => (s.HostConfig.Tmpfs = { "/opt/sandbox": "rw,noexec,nosuid,nodev,size=16m" })],
    ["tmpfs 不限大小", (s) => (s.HostConfig.Tmpfs = { "/tmp": "rw,noexec,nosuid,nodev" })],
    ["OomScoreAdj 为负", (s) => (s.HostConfig.OomScoreAdj = -1000)],
    ["其他镜像", (s) => (s.Image = "alpine:latest")],
    ["任意命令", (s) => (s.Cmd = ["sh", "-c", "id"])],
    ["node -e", (s) => (s.Cmd = ["node", "-e", "1"])],
    ["Entrypoint", (s) => (s.Entrypoint = ["sh"])],
    ["root 用户", (s) => (s.User = "0:0")],
    ["空用户（默认 root 或镜像用户）", (s) => (s.User = "")],
    ["额外环境变量", (s) => s.Env.push("LD_PRELOAD=/tmp/x.so")],
    ["打开网络", (s) => (s.NetworkDisabled = false)],
    ["TTY", (s) => (s.Tty = true)],
    ["缺少 atoms.sandbox 标签", (s) => (s.Labels = {})],
    ["Volumes", (s) => (s.Volumes = { "/data": {} })],
    ["HostConfig 未知字段", (s) => (s.HostConfig.Runtime = "runc")],
    ["AutoRemove（结果来不及读取）", (s) => (s.HostConfig.AutoRemove = true)],
  ];
  it.each(cases)("拒绝：%s", (_label, mutate) => {
    const s = good();
    mutate(s);
    expect(checkCreate(s, { image: IMAGE, query: QUERY }).length).toBeGreaterThan(0);
  });

  it("拒绝：容器名不是 atoms-build-*", () => {
    expect(checkCreate(good(), { image: IMAGE, query: "?name=evil" })).not.toEqual([]);
    expect(checkCreate(good(), { image: IMAGE, query: "" })).not.toEqual([]);
  });

  it("拒绝：不是对象的请求体", () => {
    expect(checkCreate(null, { image: IMAGE })).not.toEqual([]);
    expect(checkCreate([], { image: IMAGE })).not.toEqual([]);
  });
});

describe("decide：只放行构建所需的几个接口", () => {
  const opts = { image: IMAGE, inspect: sandboxInspect };

  it("放行 ping、构建镜像查询、合法 create（含版本前缀）", async () => {
    expect(await decide("GET", "/_ping", noBody, opts)).toEqual({ forward: "/_ping" });
    expect((await decide("GET", `/images/${encodeURIComponent(IMAGE)}/json`, noBody, opts)).forward).toBeTruthy();
    const d = await decide("POST", `/v1.43/containers/create${QUERY}`, body(good()), opts);
    expect(d.deny).toBeUndefined();
    expect(d.forward).toBe("/containers/create?name=atoms-build-t1-abcdef");
  });

  it("create 违规返回 403 并说明原因", async () => {
    const s = good();
    s.HostConfig.Privileged = true;
    const d = await decide("POST", `/containers/create${QUERY}`, body(s), opts);
    expect(d.deny).toBe(403);
    expect(d.reason).toMatch(/Privileged/);
    expect((await decide("POST", `/containers/create${QUERY}`, async () => "{", opts)).deny).toBe(400);
  });

  it("列容器时强制只列构建容器（忽略调用方的过滤条件）", async () => {
    const d = await decide("GET", `/containers/json?all=1&filters=${encodeURIComponent('{"name":["app"]}')}`, noBody, opts);
    expect(decodeURIComponent(d.forward ?? "")).toContain('{"label":["atoms.sandbox=build"]}');
    expect(decodeURIComponent(d.forward ?? "")).not.toContain("app");
  });

  it("构建容器：start / wait / kill / json / logs / delete 放行，参数被固定", async () => {
    expect((await decide("POST", "/containers/abc/start", noBody, opts)).forward).toBe("/containers/abc/start");
    expect((await decide("POST", "/containers/abc/wait", noBody, opts)).forward).toBe("/containers/abc/wait?condition=not-running");
    expect((await decide("POST", "/containers/abc/kill?signal=SIGCONT", noBody, opts)).forward).toBe("/containers/abc/kill?signal=SIGKILL");
    expect((await decide("GET", "/containers/abc/json", noBody, opts)).forward).toBe("/containers/abc/json");
    expect((await decide("GET", "/containers/abc/logs?follow=1&stdout=1", noBody, opts)).forward).toBe("/containers/abc/logs?stdout=1&stderr=1");
    expect((await decide("DELETE", "/containers/abc", noBody, opts)).forward).toBe("/containers/abc?force=1&v=1");
  });

  it("start 带 HostConfig 请求体（旧 API 可覆盖限制）被拒绝", async () => {
    expect((await decide("POST", "/containers/abc/start", body({ Privileged: true }), opts)).deny).toBe(403);
  });

  it("非构建容器的任何操作都被拒绝", async () => {
    const o = { image: IMAGE, inspect: otherInspect };
    for (const [m, p] of [["POST", "/containers/app/start"], ["POST", "/containers/app/kill"], ["DELETE", "/containers/app"], ["GET", "/containers/app/json"], ["GET", "/containers/app/logs"]] as const) {
      expect((await decide(m, p, noBody, o)).deny).toBe(403);
    }
    expect((await decide("GET", "/containers/gone/json", noBody, { image: IMAGE, inspect: async () => ({ ok: false, status: 404 }) })).deny).toBe(404);
  });

  it.each([
    ["POST", "/containers/abc/exec"],
    ["POST", "/v1.43/containers/abc/exec"],
    ["POST", "/containers/abc/attach"],
    ["POST", "/containers/abc/update"],
    ["POST", "/containers/abc/restart"],
    ["PUT", "/containers/abc/archive"],
    ["GET", "/containers/abc/archive"],
    ["GET", "/containers/abc/export"],
    ["POST", "/containers/abc/commit"],
    ["POST", "/commit"],
    ["POST", "/images/create?fromImage=alpine"],
    ["GET", "/images/json"],
    ["GET", "/images/alpine/json"],
    ["POST", "/build"],
    ["POST", "/volumes/create"],
    ["POST", "/networks/create"],
    ["POST", "/networks/host/connect"],
    ["GET", "/info"],
    ["GET", "/events"],
    ["POST", "/swarm/init"],
    ["POST", "/plugins/pull"],
    ["POST", "/containers/prune"],
    ["GET", "/containers/../info"],
  ])("拒绝：%s %s", async (m, p) => {
    expect((await decide(m, p, noBody, opts)).deny).toBe(403);
  });
});
