import type { BuildSummary } from "@/lib/build";
import type { PmOutput } from "@/lib/agent/schemas";
import type { RuntimeError } from "./runtime";

/** 接口 DTO（docs/06 §3）。 */
export type VersionSource = "template" | "config_edit" | "free" | "patch" | "fix" | "manual" | "restore";
export type VersionStatus = "pending" | "ok" | "error";
export type MessageRole = "user" | "pm" | "engineer" | "qa" | "system";
export type MessageStatus = "running" | "done" | "error" | "stopped";

export interface ProjectSummary {
  id: string;
  title: string;
  templateId: string | null;
  currentSeq: number | null;
  isPublic: boolean;
  updatedAt: number;
}

export interface VersionSummary {
  id: string;
  seq: number;
  label: string;
  source: VersionSource;
  templateId: string | null;
  status: VersionStatus;
  createdAt: number;
  /** 基于哪个版本修改而来（恢复版本：恢复前的当前版本） */
  parentVersionId: string | null;
  /** 恢复版本：恢复的是哪个历史版本 */
  restoredFromId: string | null;
  /** 产生这个版本的那句需求（同一 turn 的用户消息，截断）；修复 / 恢复版本为 null */
  prompt: string | null;
  /** 测试员结论：pass / fixed / rolled_back（未通过，已回退）/ failed；还没有结论为 null */
  qaOutcome: QaMeta["outcome"] | null;
  /** 检查过程中服务重启，这一轮被中断 */
  interrupted: boolean;
}

export interface VersionFull extends VersionSummary {
  html: string;
  config: unknown | null;
  plan: PmOutput | null;
  errors: RuntimeError[] | null;
  /** React 源码（App.jsx、kit.jsx）；旧版单文件 HTML 版本为 null */
  files: Record<string, string> | null;
  /** 构建摘要：在哪个沙箱里构建、耗时、产物大小 */
  build: BuildSummary | null;
}

export interface MessageDTO {
  id: string;
  turnId: string;
  role: MessageRole;
  kind: string;
  status: MessageStatus;
  content: string;
  meta: unknown | null;
  versionId: string | null;
  startedAt: number;
  finishedAt: number | null;
  createdAt: number;
}

export interface ProjectDetail {
  project: ProjectSummary & { initialPrompt: string; currentVersionId: string | null };
  messages: MessageDTO[];
  versions: VersionSummary[];
  currentVersion: VersionFull | null;
  busy: boolean;
}

/** qa_report 消息的 meta（docs/05 §2.4）。 */
export interface QaMeta {
  phase: "static" | "runtime";
  errors: RuntimeError[];
  round: number;
  outcome: "pass" | "fixing" | "fixed" | "rolled_back" | "failed";
}

export interface ApiErrorBody {
  error: { code: string; message: string };
}
