import { beforeEach, describe, expect, it } from "vitest";
import { setDbForTests } from "@/lib/db";
import {
  countUsage,
  createProject,
  createVersion,
  deleteProject,
  getProjectDetail,
  getProjectForVisitor,
  insertMessage,
  insertUsage,
  lastOkVersion,
  listMessages,
  listProjects,
  listVersionSummaries,
  restoreAsNewVersion,
  setCurrentVersion,
  updateMessage,
  updateVersionStatus,
  upsertVisitor,
} from "@/lib/db/queries";

const V = "visitor_aaaaaaaaaaaaaa";

function version(projectId: string, extra: Partial<Parameters<typeof createVersion>[0]> = {}) {
  return createVersion({
    projectId,
    turnId: "t1",
    label: "初版",
    source: "template",
    templateId: "todo",
    config: { a: 1 },
    html: "<html></html>",
    plan: null,
    status: "pending",
    errors: null,
    parentVersionId: null,
    ...extra,
  });
}

describe("queries", () => {
  beforeEach(() => {
    setDbForTests(":memory:");
    upsertVisitor(V);
  });

  it("createProject → createVersion（seq 递增）→ setCurrentVersion → lastOkVersion", () => {
    const p = createProject({ visitorId: V, prompt: "做一个待办" });
    const v1 = version(p.id);
    const v2 = version(p.id, { label: "第二版" });
    expect([v1.seq, v2.seq]).toEqual([1, 2]);
    expect(getProjectForVisitor(p.id, V)?.currentVersionId).toBe(v2.id);

    setCurrentVersion(p.id, v1.id);
    expect(getProjectForVisitor(p.id, V)?.currentVersionId).toBe(v1.id);

    expect(lastOkVersion(p.id)).toBeNull();
    updateVersionStatus(v1.id, "ok");
    updateVersionStatus(v2.id, "ok");
    expect(lastOkVersion(p.id)?.id).toBe(v2.id);
    expect(lastOkVersion(p.id, v2.id)?.id).toBe(v1.id);
  });

  it("归属校验：其他访客读不到", () => {
    const p = createProject({ visitorId: V, prompt: "x" });
    upsertVisitor("visitor_bbbbbbbbbbbbbb");
    expect(getProjectForVisitor(p.id, "visitor_bbbbbbbbbbbbbb")).toBeNull();
    expect(getProjectDetail(p.id, "visitor_bbbbbbbbbbbbbb", false)).toBeNull();
  });

  it("项目详情包含消息（按时间升序）、版本（seq 倒序）与当前版本", () => {
    const p = createProject({ visitorId: V, prompt: "x" });
    const m1 = insertMessage({ projectId: p.id, turnId: "t1", role: "user", kind: "text", status: "done", content: "hi" });
    const m2 = insertMessage({ projectId: p.id, turnId: "t1", role: "pm", kind: "pm_plan", status: "running" });
    updateMessage(m2.id, { status: "done", content: "ok", meta: { a: 1 } });
    version(p.id);
    version(p.id);
    const d = getProjectDetail(p.id, V, false);
    expect(d?.messages.map((m) => m.id)).toEqual([m1.id, m2.id]);
    expect(d?.messages[1]?.meta).toEqual({ a: 1 });
    expect(d?.messages[1]?.finishedAt).not.toBeNull();
    expect(d?.versions.map((v) => v.seq)).toEqual([2, 1]);
    expect(d?.currentVersion?.seq).toBe(2);
    expect(d?.currentVersion?.config).toEqual({ a: 1 });
    expect(listProjects(V)[0]?.currentSeq).toBe(2);
  });

  it("恢复历史版本：复制成新版本作为当前版本，原当前版本仍在，可再恢复回去", () => {
    const p = createProject({ visitorId: V, prompt: "x" });
    const v1 = version(p.id, { status: "ok", html: "<p>v1</p>", config: { title: "A" }, files: { files: { "App.jsx": "export default () => 1;" } } as never });
    const v2 = version(p.id, { status: "ok", html: "<p>v2</p>", config: { title: "B" }, parentVersionId: v1.id });
    const { version: v3 } = restoreAsNewVersion({ projectId: p.id, from: v1 });
    expect(v3).toMatchObject({ seq: 3, source: "restore", status: "ok", html: "<p>v1</p>", restoredFromId: v1.id, parentVersionId: v2.id, label: "恢复 v1" });
    const d = getProjectDetail(p.id, V, false);
    expect(d?.currentVersion?.id).toBe(v3.id);
    expect(d?.currentVersion?.config).toEqual({ title: "A" });
    expect(d?.currentVersion?.files).toEqual({ "App.jsx": "export default () => 1;" });
    expect(d?.versions.map((v) => v.seq)).toEqual([3, 2, 1]);
    // 撤销恢复：再把 v2 恢复回来
    const { version: v4 } = restoreAsNewVersion({ projectId: p.id, from: v2 });
    expect(v4).toMatchObject({ seq: 4, html: "<p>v2</p>", restoredFromId: v2.id, parentVersionId: v3.id });
  });

  it("版本时间线：需求原话、测试员结论、被中断", () => {
    const p = createProject({ visitorId: V, prompt: "x" });
    insertMessage({ projectId: p.id, turnId: "t1", role: "user", kind: "text", status: "done", content: "做一个待办" });
    const v1 = version(p.id, { turnId: "t1", status: "ok" });
    insertMessage({ projectId: p.id, turnId: "t1", role: "qa", kind: "qa_report", status: "done", meta: { outcome: "pass" }, versionId: v1.id });
    insertMessage({ projectId: p.id, turnId: "t2", role: "user", kind: "text", status: "done", content: "x".repeat(200) });
    const v2 = version(p.id, { turnId: "t2", status: "error" });
    insertMessage({ projectId: p.id, turnId: "t2", role: "qa", kind: "qa_report", status: "error", meta: { outcome: "rolled_back" }, versionId: v2.id });
    const v3 = version(p.id, { turnId: "t3", status: "pending" });
    insertMessage({ projectId: p.id, turnId: "t3", role: "system", kind: "error", status: "error", meta: { code: "INTERRUPTED", retryable: true } });
    const list = listVersionSummaries(p.id);
    expect(list.find((v) => v.id === v1.id)).toMatchObject({ prompt: "做一个待办", qaOutcome: "pass", interrupted: false });
    expect(list.find((v) => v.id === v2.id)?.prompt).toHaveLength(81);
    expect(list.find((v) => v.id === v2.id)?.qaOutcome).toBe("rolled_back");
    expect(list.find((v) => v.id === v3.id)).toMatchObject({ prompt: null, qaOutcome: null, interrupted: true });
  });

  it("删除项目级联删除版本和消息", () => {
    const p = createProject({ visitorId: V, prompt: "x" });
    insertMessage({ projectId: p.id, turnId: "t1", role: "user", kind: "text", status: "done" });
    version(p.id);
    deleteProject(p.id);
    expect(listMessages(p.id)).toEqual([]);
    expect(lastOkVersion(p.id)).toBeNull();
    expect(listProjects(V)).toEqual([]);
  });

  it("countUsage 按窗口统计访客、IP、全站", () => {
    insertUsage({ visitorId: V, ip: "1.1.1.1", kind: "generate", now: 1000 });
    insertUsage({ visitorId: V, ip: "1.1.1.1", kind: "fix", now: 5000 });
    insertUsage({ visitorId: "other", ip: "2.2.2.2", kind: "generate", now: 6000 });
    expect(countUsage({ visitorId: V, ip: "1.1.1.1", sinceMs: 0 })).toEqual({ visitor: 2, ip: 2, global: 3 });
    expect(countUsage({ visitorId: V, ip: "1.1.1.1", sinceMs: 2000 })).toEqual({ visitor: 1, ip: 1, global: 2 });
  });
});
