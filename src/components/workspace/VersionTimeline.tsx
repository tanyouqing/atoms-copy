"use client";

import { Eye, GitCompare, History, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useMounted } from "@/hooks/useMounted";
import { SOURCE_LABELS } from "@/lib/agents";
import { cn } from "@/lib/utils";
import type { VersionSummary } from "@/types/api";

type Tone = "ok" | "bad" | "warn" | "muted";

/** 版本状态的中文说明与颜色（含阶段 2 的回退、中断）。 */
export function versionStatus(v: VersionSummary): { text: string; tone: Tone } {
  if (v.status === "ok") return { text: v.source === "restore" ? "可用" : v.qaOutcome === "fixed" ? "修复后通过" : "检查通过", tone: "ok" };
  if (v.status === "pending") return v.interrupted ? { text: "检查被中断", tone: "warn" } : { text: "检查中", tone: "muted" };
  if (v.interrupted) return { text: "生成被中断", tone: "warn" };
  if (v.qaOutcome === "rolled_back") return { text: "未通过 · 已回退", tone: "bad" };
  return { text: "未通过检查", tone: "bad" };
}

const TONE_CHIP: Record<Tone, string> = {
  ok: "bg-emerald-50 text-emerald-700",
  bad: "bg-red-50 text-[var(--danger)]",
  warn: "bg-amber-50 text-amber-800",
  muted: "bg-zinc-100 text-zinc-600",
};
const TONE_DOT: Record<Tone, string> = { ok: "bg-emerald-500", bad: "bg-[var(--danger)]", warn: "bg-amber-500", muted: "bg-zinc-400" };

function stamp(ms: number) {
  const t = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(t.getMonth() + 1)}-${p(t.getDate())} ${p(t.getHours())}:${p(t.getMinutes())}`;
}

/**
 * 版本时间线（docs/22）：新版本在上。每个版本显示时间、来源、需求原话 / 恢复来源、状态（通过 / 未通过已回退 / 中断）。
 * 操作：预览（只读，不影响当前版本）、对比改动、恢复（需确认，生成新版本）。
 */
export function VersionTimeline(props: {
  versions: VersionSummary[];
  currentId: string | null;
  viewingId: string | null;
  busy: boolean;
  onPreview: (id: string) => void;
  onCompare: (id: string) => void;
  onRestore: (id: string) => void;
}) {
  const mounted = useMounted();
  const seqOf = new Map(props.versions.map((v) => [v.id, v.seq]));
  if (!props.versions.length)
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-sm text-[var(--muted)]">
        <History size={20} />
        <p>还没有版本，生成后会出现在这里</p>
      </div>
    );
  return (
    <div className="h-full overflow-y-auto px-3 py-3 sm:px-4" data-testid="version-timeline">
      <p className="mb-3 text-xs text-[var(--muted)]">共 {props.versions.length} 个版本。恢复会把旧版本复制成一个新版本，当前版本仍保留在历史里，随时可以再恢复回来。</p>
      <ol className="relative space-y-2 border-l border-[var(--border)] pl-4">
        {props.versions.map((v) => {
          const st = versionStatus(v);
          const isCurrent = v.id === props.currentId;
          const isViewing = v.id === props.viewingId;
          const from = v.restoredFromId ? seqOf.get(v.restoredFromId) : undefined;
          const canRestore = !isCurrent && v.status === "ok";
          return (
            <li key={v.id} className="relative" data-testid="timeline-item" data-seq={v.seq}>
              <span className={cn("absolute -left-[21px] top-3.5 h-2.5 w-2.5 rounded-full ring-2 ring-[var(--panel)]", TONE_DOT[st.tone])} aria-hidden />
              <div className={cn("rounded-lg border bg-[var(--panel)] p-2.5 text-sm", isViewing ? "border-[var(--warning)]" : isCurrent ? "border-[var(--brand)]" : "border-[var(--border)]")}>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="rounded-md bg-zinc-900 px-1.5 py-0.5 text-xs font-semibold text-white">v{v.seq}</span>
                  <span className="min-w-0 flex-1 truncate font-medium">{v.label}</span>
                  {isCurrent && <span className="rounded-full bg-[var(--brand-soft)] px-2 py-0.5 text-xs font-medium text-[var(--brand-ink)]">当前</span>}
                  {isViewing && <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs text-amber-800">正在查看</span>}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-[var(--muted)]">
                  <span>{mounted ? stamp(v.createdAt) : ""}</span>
                  <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-zinc-600">{SOURCE_LABELS[v.source]}</span>
                  <span className={cn("rounded-full px-2 py-0.5", TONE_CHIP[st.tone])} data-testid="timeline-status">
                    {st.text}
                  </span>
                </div>
                {v.source === "restore" ? (
                  <p className="mt-1 text-xs text-zinc-600">从 v{from ?? "?"} 恢复{v.parentVersionId && seqOf.get(v.parentVersionId) ? `，替换了当时的 v${seqOf.get(v.parentVersionId)}` : ""}</p>
                ) : v.prompt ? (
                  <p className="mt-1 line-clamp-2 break-words text-xs text-zinc-600" title={v.prompt}>
                    “{v.prompt}”
                  </p>
                ) : v.source === "fix" ? (
                  <p className="mt-1 text-xs text-zinc-600">测试员发现问题后自动修复</p>
                ) : null}
                <div className="mt-2 flex flex-wrap gap-1.5">
                  <Button size="sm" variant="ghost" onClick={() => props.onPreview(v.id)} aria-label={`预览 v${v.seq}`}>
                    <Eye size={14} /> 预览
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => props.onCompare(v.id)} aria-label={`查看 v${v.seq} 的改动`}>
                    <GitCompare size={14} /> 改动
                  </Button>
                  {!isCurrent && (
                    <Button
                      size="sm"
                      onClick={() => props.onRestore(v.id)}
                      disabled={!canRestore || props.busy}
                      title={v.status !== "ok" ? "这个版本没有通过检查，不能恢复" : props.busy ? "团队正在工作，完成后再恢复" : undefined}
                      aria-label={`恢复 v${v.seq}`}
                    >
                      <RotateCcw size={14} /> 恢复
                    </Button>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
