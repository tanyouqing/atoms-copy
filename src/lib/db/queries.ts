import "server-only";
import { and, asc, desc, eq, gte, inArray, max, ne, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import type { PmOutput } from "@/lib/agent/schemas";
import { summarizeBuild, type AppSource, type BuildMeta } from "@/lib/build";
import type { MessageDTO, MessageRole, MessageStatus, ProjectDetail, ProjectSummary, QaMeta, VersionFull, VersionSource, VersionStatus, VersionSummary } from "@/types/api";
import type { RuntimeError } from "@/types/runtime";
import { getDb } from "./index";
import { llmCalls, messages, projects, usageEvents, versions, visitors } from "./schema";

/** 所有数据库访问集中在这里（docs/05 §4、docs/11 §7）。 */

export type ProjectRow = typeof projects.$inferSelect;
export type VersionRow = typeof versions.$inferSelect;
export type MessageRow = typeof messages.$inferSelect;

export const newId = () => nanoid(12);

function parseJson<T>(text: string | null): T | null {
  if (text === null) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

const json = (v: unknown) => (v === null || v === undefined ? null : JSON.stringify(v));

// ---------- 映射 ----------

export function toProjectSummary(p: ProjectRow, currentSeq: number | null): ProjectSummary {
  return { id: p.id, title: p.title, templateId: p.templateId, currentSeq, isPublic: p.isPublic, updatedAt: p.updatedAt };
}

type VersionHead = Omit<VersionRow, "html" | "configJson" | "planJson" | "errorsJson" | "filesJson" | "buildJson">;

/** 时间线附加信息（需求原话、测试员结论、是否被中断），由 listVersionSummaries 从消息表补齐。 */
export type VersionTimelineInfo = Pick<VersionSummary, "prompt" | "qaOutcome" | "interrupted">;

const NO_TIMELINE_INFO: VersionTimelineInfo = { prompt: null, qaOutcome: null, interrupted: false };

export function toVersionSummary(v: VersionHead, info: VersionTimelineInfo = NO_TIMELINE_INFO): VersionSummary {
  return {
    id: v.id,
    seq: v.seq,
    label: v.label,
    source: v.source,
    templateId: v.templateId,
    status: v.status,
    createdAt: v.createdAt,
    parentVersionId: v.parentVersionId,
    restoredFromId: v.restoredFromId,
    ...info,
  };
}

export function toVersionFull(v: VersionRow): VersionFull {
  return {
    ...toVersionSummary(v),
    html: v.html,
    config: parseJson<unknown>(v.configJson),
    plan: parseJson<PmOutput>(v.planJson),
    errors: parseJson<RuntimeError[]>(v.errorsJson),
    files: parseJson<AppSource>(v.filesJson)?.files ?? null,
    build: summarizeBuild(parseJson<BuildMeta>(v.buildJson)),
  };
}

export function toMessageDTO(m: MessageRow): MessageDTO {
  return {
    id: m.id,
    turnId: m.turnId,
    role: m.role,
    kind: m.kind,
    status: m.status,
    content: m.content,
    meta: parseJson<unknown>(m.metaJson),
    versionId: m.versionId,
    startedAt: m.startedAt,
    finishedAt: m.finishedAt,
    createdAt: m.createdAt,
  };
}

// ---------- 访客 ----------

const SEEN_INTERVAL = 10 * 60 * 1000;

export function upsertVisitor(id: string, now = Date.now()) {
  getDb()
    .insert(visitors)
    .values({ id, createdAt: now, lastSeenAt: now })
    .onConflictDoUpdate({ target: visitors.id, set: { lastSeenAt: now }, setWhere: sql`${visitors.lastSeenAt} < ${now - SEEN_INTERVAL}` })
    .run();
}

export function visitorExists(id: string): boolean {
  return !!getDb().select({ id: visitors.id }).from(visitors).where(eq(visitors.id, id)).get();
}

// ---------- 项目 ----------

function seqOf(versionId: string | null): number | null {
  if (!versionId) return null;
  return getDb().select({ seq: versions.seq }).from(versions).where(eq(versions.id, versionId)).get()?.seq ?? null;
}

export function listProjects(visitorId: string): ProjectSummary[] {
  const rows = getDb()
    .select({ p: projects, seq: versions.seq })
    .from(projects)
    .leftJoin(versions, eq(versions.id, projects.currentVersionId))
    .where(eq(projects.visitorId, visitorId))
    .orderBy(desc(projects.updatedAt))
    .all();
  return rows.map((r) => toProjectSummary(r.p, r.seq ?? null));
}

export function getProjectById(id: string): ProjectRow | null {
  return getDb().select().from(projects).where(eq(projects.id, id)).get() ?? null;
}

export function getProjectForVisitor(id: string, visitorId: string): ProjectRow | null {
  return getDb().select().from(projects).where(and(eq(projects.id, id), eq(projects.visitorId, visitorId))).get() ?? null;
}

export function projectSummary(p: ProjectRow): ProjectSummary {
  return toProjectSummary(p, seqOf(p.currentVersionId));
}

const PROMPT_SUMMARY_LEN = 80;

/**
 * 版本时间线（docs/22）：版本摘要 + 每个版本的需求原话、测试员结论、是否被服务重启中断。
 * 需求原话取同一 turn 的用户消息；结论取该版本最新的 qa_report 消息；中断看同一 turn 有没有 INTERRUPTED 错误。
 */
export function listVersionSummaries(projectId: string): VersionSummary[] {
  const db = getDb();
  const msgs = db
    .select({ turnId: messages.turnId, role: messages.role, kind: messages.kind, content: messages.content, metaJson: messages.metaJson, versionId: messages.versionId })
    .from(messages)
    .where(and(eq(messages.projectId, projectId), inArray(messages.role, ["user", "qa", "system"])))
    .orderBy(asc(messages.createdAt))
    .all();
  const prompts = new Map<string, string>();
  const outcomes = new Map<string, QaMeta["outcome"]>();
  const interruptedTurns = new Set<string>();
  for (const m of msgs) {
    if (m.role === "user" && !prompts.has(m.turnId)) prompts.set(m.turnId, m.content.length > PROMPT_SUMMARY_LEN ? `${m.content.slice(0, PROMPT_SUMMARY_LEN)}…` : m.content);
    else if (m.role === "qa" && m.versionId) {
      const o = parseJson<Partial<QaMeta>>(m.metaJson)?.outcome;
      if (o) outcomes.set(m.versionId, o);
    } else if (m.role === "system" && m.kind === "error" && parseJson<{ code?: string }>(m.metaJson)?.code === "INTERRUPTED") interruptedTurns.add(m.turnId);
  }
  return listVersionHeads(projectId).map((v) =>
    toVersionSummary(v, {
      prompt: v.source === "restore" ? null : (prompts.get(v.turnId) ?? null),
      qaOutcome: outcomes.get(v.id) ?? null,
      interrupted: interruptedTurns.has(v.turnId),
    }),
  );
}

function listVersionHeads(projectId: string): VersionHead[] {
  return getDb()
    .select({
      id: versions.id,
      projectId: versions.projectId,
      seq: versions.seq,
      turnId: versions.turnId,
      label: versions.label,
      source: versions.source,
      templateId: versions.templateId,
      status: versions.status,
      parentVersionId: versions.parentVersionId,
      restoredFromId: versions.restoredFromId,
      createdAt: versions.createdAt,
    })
    .from(versions)
    .where(eq(versions.projectId, projectId))
    .orderBy(desc(versions.seq))
    .all();
}

export function listMessages(projectId: string): MessageDTO[] {
  return getDb().select().from(messages).where(eq(messages.projectId, projectId)).orderBy(asc(messages.createdAt), asc(messages.id)).all().map(toMessageDTO);
}

export function getProjectDetail(id: string, visitorId: string, busy: boolean): ProjectDetail | null {
  const p = getProjectForVisitor(id, visitorId);
  if (!p) return null;
  // 没有正在进行的生成却还有 running 消息：上一轮被重启 / 崩溃打断，先收尾再返回（不会一直转圈）
  if (!busy) recoverInterruptedTurns(id);
  const current = p.currentVersionId ? getVersion(p.currentVersionId) : null;
  return {
    project: { ...toProjectSummary(p, current?.seq ?? null), initialPrompt: p.initialPrompt, currentVersionId: p.currentVersionId },
    messages: listMessages(id),
    versions: listVersionSummaries(id),
    currentVersion: current ? toVersionFull(current) : null,
    busy,
  };
}

export function createProject(input: { visitorId: string; prompt: string; now?: number }): ProjectRow {
  const now = input.now ?? Date.now();
  const row: ProjectRow = {
    id: newId(),
    visitorId: input.visitorId,
    title: "新应用",
    titleLocked: false,
    initialPrompt: input.prompt,
    currentVersionId: null,
    templateId: null,
    isPublic: false,
    createdAt: now,
    updatedAt: now,
  };
  getDb().insert(projects).values(row).run();
  return row;
}

export function updateProject(id: string, patch: Partial<Pick<ProjectRow, "title" | "titleLocked" | "isPublic">>): ProjectRow | null {
  getDb()
    .update(projects)
    .set({ ...patch, updatedAt: Date.now() })
    .where(eq(projects.id, id))
    .run();
  return getProjectById(id);
}

export function touchProject(id: string, now = Date.now()) {
  getDb().update(projects).set({ updatedAt: now }).where(eq(projects.id, id)).run();
}

export function deleteProject(id: string) {
  getDb().delete(projects).where(eq(projects.id, id)).run();
}

// ---------- 版本 ----------

export interface CreateVersionInput {
  projectId: string;
  turnId: string;
  label: string;
  source: VersionSource;
  templateId: string | null;
  config: unknown | null;
  html: string;
  /** React 源码与外壳参数（docs/19）；旧版单文件 HTML 为 null */
  files?: AppSource | null;
  build?: BuildMeta | null;
  plan: PmOutput | null;
  status: VersionStatus;
  errors: RuntimeError[] | null;
  parentVersionId: string | null;
  restoredFromId?: string | null;
  now?: number;
}

/** 事务内计算 seq = max(seq)+1，插入版本并设为当前版本。 */
export function createVersion(input: CreateVersionInput): VersionRow {
  const db = getDb();
  return db.transaction((tx) => {
    const now = input.now ?? Date.now();
    const top = tx.select({ m: max(versions.seq) }).from(versions).where(eq(versions.projectId, input.projectId)).get();
    const row: VersionRow = {
      id: newId(),
      projectId: input.projectId,
      seq: (top?.m ?? 0) + 1,
      turnId: input.turnId,
      label: input.label.slice(0, 16),
      source: input.source,
      templateId: input.templateId,
      configJson: json(input.config),
      html: input.html,
      filesJson: json(input.files ?? null),
      buildJson: json(input.build ?? null),
      planJson: json(input.plan),
      status: input.status,
      errorsJson: input.errors && input.errors.length ? JSON.stringify(input.errors) : null,
      parentVersionId: input.parentVersionId,
      restoredFromId: input.restoredFromId ?? null,
      createdAt: now,
    };
    tx.insert(versions).values(row).run();
    tx.update(projects).set({ currentVersionId: row.id, templateId: row.templateId, updatedAt: now }).where(eq(projects.id, input.projectId)).run();
    return row;
  });
}

export function getVersion(id: string): VersionRow | null {
  return getDb().select().from(versions).where(eq(versions.id, id)).get() ?? null;
}

export function getVersionBySeq(projectId: string, seq: number): VersionRow | null {
  return getDb().select().from(versions).where(and(eq(versions.projectId, projectId), eq(versions.seq, seq))).get() ?? null;
}

export function setCurrentVersion(projectId: string, versionId: string) {
  const v = getVersion(versionId);
  if (!v || v.projectId !== projectId) throw new Error("版本不属于该项目");
  getDb().update(projects).set({ currentVersionId: versionId, templateId: v.templateId, updatedAt: Date.now() }).where(eq(projects.id, projectId)).run();
}

/**
 * 恢复历史版本（docs/22）：不移动指针，而是用旧版本的代码新建一个版本作为当前版本（source=restore），
 * 原来的当前版本留在历史里，所以恢复本身也能再恢复回去（可撤销）。
 * 旧版本已经通过检查，产物（构建后的 HTML）原样复用，不重新构建，新版本直接记为 ok。
 */
export function restoreAsNewVersion(input: { projectId: string; from: VersionRow; now?: number }): { version: VersionRow; turnId: string } {
  const { from } = input;
  const project = getProjectById(input.projectId);
  const turnId = newId();
  const version = createVersion({
    projectId: input.projectId,
    turnId,
    label: `恢复 v${from.seq}`,
    source: "restore",
    templateId: from.templateId,
    config: parseJson<unknown>(from.configJson),
    html: from.html,
    files: parseJson<AppSource>(from.filesJson),
    build: parseJson<BuildMeta>(from.buildJson),
    plan: parseJson<PmOutput>(from.planJson),
    status: "ok",
    errors: null,
    parentVersionId: project?.currentVersionId ?? null,
    restoredFromId: from.id,
    now: input.now,
  });
  return { version, turnId };
}

export function lastOkVersion(projectId: string, excludeId?: string): VersionRow | null {
  const conds = [eq(versions.projectId, projectId), eq(versions.status, "ok" as const)];
  if (excludeId) conds.push(ne(versions.id, excludeId));
  return getDb()
    .select()
    .from(versions)
    .where(and(...conds))
    .orderBy(desc(versions.seq))
    .limit(1)
    .get() ?? null;
}

export function updateVersionStatus(id: string, status: VersionStatus, errors?: RuntimeError[] | null) {
  const set: Partial<VersionRow> = { status };
  if (errors !== undefined) set.errorsJson = errors && errors.length ? JSON.stringify(errors) : null;
  getDb().update(versions).set(set).where(eq(versions.id, id)).run();
}

// ---------- 消息 ----------

export interface InsertMessageInput {
  projectId: string;
  turnId: string;
  role: MessageRole;
  kind: string;
  status: MessageStatus;
  content?: string;
  meta?: unknown;
  versionId?: string | null;
  now?: number;
}

// 同一毫秒插入多条消息时保证 created_at 严格递增，排序稳定
let lastCreatedAt = 0;
function monotonicNow(now: number) {
  lastCreatedAt = Math.max(now, lastCreatedAt + 1);
  return lastCreatedAt;
}

export function insertMessage(input: InsertMessageInput): MessageRow {
  const now = input.now ?? Date.now();
  const created = monotonicNow(now);
  const row: MessageRow = {
    id: newId(),
    projectId: input.projectId,
    turnId: input.turnId,
    role: input.role,
    kind: input.kind,
    status: input.status,
    content: input.content ?? "",
    metaJson: json(input.meta),
    versionId: input.versionId ?? null,
    startedAt: now,
    finishedAt: input.status === "running" ? null : now,
    createdAt: created,
  };
  getDb().insert(messages).values(row).run();
  touchProject(input.projectId, now);
  return row;
}

export interface MessagePatch {
  status?: MessageStatus;
  content?: string;
  meta?: unknown;
  versionId?: string | null;
}

/** 更新消息；状态变为非 running 时自动写 finished_at。返回更新后的行。 */
export function updateMessage(id: string, patch: MessagePatch, now = Date.now()): MessageRow | null {
  const set: Partial<MessageRow> = {};
  if (patch.status !== undefined) {
    set.status = patch.status;
    set.finishedAt = patch.status === "running" ? null : now;
  }
  if (patch.content !== undefined) set.content = patch.content;
  if (patch.meta !== undefined) set.metaJson = json(patch.meta);
  if (patch.versionId !== undefined) set.versionId = patch.versionId;
  if (Object.keys(set).length) getDb().update(messages).set(set).where(eq(messages.id, id)).run();
  return getMessage(id);
}

export function getMessage(id: string): MessageRow | null {
  return getDb().select().from(messages).where(eq(messages.id, id)).get() ?? null;
}

/** 该版本对应的 qa_report 消息（最新一条）。 */
export function findQaMessageForVersion(versionId: string): MessageRow | null {
  return (
    getDb()
      .select()
      .from(messages)
      .where(and(eq(messages.versionId, versionId), eq(messages.role, "qa")))
      .orderBy(desc(messages.createdAt))
      .limit(1)
      .get() ?? null
  );
}

/** 把项目中仍为 running 的消息置为指定状态（停止、异常时使用）。 */
export function finishRunningMessages(projectId: string, turnId: string, status: MessageStatus): MessageRow[] {
  const db = getDb();
  const running = db
    .select()
    .from(messages)
    .where(and(eq(messages.projectId, projectId), eq(messages.turnId, turnId), eq(messages.status, "running")))
    .all();
  if (!running.length) return [];
  db.update(messages)
    .set({ status, finishedAt: Date.now() })
    .where(inArray(messages.id, running.map((m) => m.id)))
    .run();
  return running.map((m) => ({ ...m, status }));
}

/** 最近 n 条 user / pm 消息（PM 提示词的"最近对话"）。 */
export function recentChat(projectId: string, n = 6): { role: "user" | "pm"; content: string }[] {
  return getDb()
    .select({ role: messages.role, content: messages.content })
    .from(messages)
    .where(and(eq(messages.projectId, projectId), inArray(messages.role, ["user", "pm"]), eq(messages.status, "done")))
    .orderBy(desc(messages.createdAt))
    .limit(n)
    .all()
    .reverse() as { role: "user" | "pm"; content: string }[];
}

export function hasUserMessage(projectId: string): boolean {
  return !!getDb().select({ id: messages.id }).from(messages).where(and(eq(messages.projectId, projectId), eq(messages.role, "user"))).limit(1).get();
}

// ---------- 限流 ----------

export function countUsage(input: { visitorId: string; ip: string; sinceMs: number }) {
  const db = getDb();
  const since = gte(usageEvents.createdAt, input.sinceMs);
  const c = (where: ReturnType<typeof and>) => db.select({ n: sql<number>`count(*)` }).from(usageEvents).where(where).get()?.n ?? 0;
  return {
    visitor: c(and(since, eq(usageEvents.visitorId, input.visitorId))),
    ip: c(and(since, eq(usageEvents.ip, input.ip))),
    global: c(and(since)),
  };
}

export function insertUsage(input: { visitorId: string; ip: string; kind: "generate" | "fix"; now?: number }) {
  getDb()
    .insert(usageEvents)
    .values({ visitorId: input.visitorId, ip: input.ip, kind: input.kind, createdAt: input.now ?? Date.now() })
    .run();
}

// ---------- 模型调用记录 ----------

export type LlmCallInput = Omit<typeof llmCalls.$inferInsert, "id" | "createdAt"> & { createdAt?: number };

export function recordLlmCall(input: LlmCallInput) {
  getDb()
    .insert(llmCalls)
    .values({ ...input, createdAt: input.createdAt ?? Date.now() })
    .run();
}

export function usageSummary() {
  return getDb()
    .select({
      step: llmCalls.step,
      calls: sql<number>`count(*)`,
      ok: sql<number>`sum(${llmCalls.ok})`,
      input: sql<number>`coalesce(sum(${llmCalls.inputTokens}), 0)`,
      cached: sql<number>`coalesce(sum(${llmCalls.cachedInputTokens}), 0)`,
      output: sql<number>`coalesce(sum(${llmCalls.outputTokens}), 0)`,
      avgMs: sql<number>`avg(${llmCalls.durationMs})`,
    })
    .from(llmCalls)
    .groupBy(llmCalls.step)
    .all();
}

export function turnCount(): number {
  return getDb().select({ n: sql<number>`count(distinct ${llmCalls.turnId})` }).from(llmCalls).get()?.n ?? 0;
}

// ---------- 其他 ----------

/** 同步事务：fn 中调用的其他查询函数共享同一连接，处于同一事务内。 */
export function inTransaction<T>(fn: () => T): T {
  return getDb().transaction(() => fn());
}

export function pingDb(): boolean {
  return getDb().get<{ ok: number }>(sql`select 1 as ok`)?.ok === 1;
}

export const INTERRUPTED_TEXT = "服务重启，上一轮生成被中断。当前版本没有变化，可以点重试重新发送。";

/**
 * 清理被服务重启（或进程崩溃）打断的 turn（docs/20 §5）：
 * 生成过程只在内存里持有项目锁，进程退出后这些 turn 不会再有人推进，消息会一直停在 running（界面上一直转圈）。
 * 这里把它们置为 error，并给每个被打断的 turn 补一条可重试的系统错误消息。
 * 例外：pending 版本的"正在检查运行情况"消息由浏览器端继续（刷新后重新跑运行时检查），保持不动。
 * 只能在确认项目没有正在进行的生成时调用（启动时、或 isLocked 为 false 时）。返回处理的 turn 数。
 */
export function recoverInterruptedTurns(projectId?: string, now = Date.now()): number {
  const db = getDb();
  const running = db
    .select({ id: messages.id, projectId: messages.projectId, turnId: messages.turnId, role: messages.role, versionId: messages.versionId, versionStatus: versions.status })
    .from(messages)
    .leftJoin(versions, eq(messages.versionId, versions.id))
    .where(projectId ? and(eq(messages.status, "running"), eq(messages.projectId, projectId)) : eq(messages.status, "running"))
    .all()
    .filter((m) => !(m.role === "qa" && m.versionStatus === "pending"));
  if (!running.length) return 0;
  const turns = new Map<string, string>();
  db.transaction((tx) => {
    tx.update(messages)
      .set({ status: "error", finishedAt: now })
      .where(inArray(messages.id, running.map((m) => m.id)))
      .run();
    for (const m of running) turns.set(m.turnId, m.projectId);
  });
  for (const [turnId, pid] of turns) insertMessage({ projectId: pid, turnId, role: "system", kind: "error", status: "error", content: INTERRUPTED_TEXT, meta: { code: "INTERRUPTED", retryable: true }, now });
  return turns.size;
}
