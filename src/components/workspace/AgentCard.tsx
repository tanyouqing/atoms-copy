"use client";

import { Check, ChevronRight, Loader2, Square, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { AgentAvatar } from "@/components/ui/avatar";
import { useMounted } from "@/hooks/useMounted";
import { AGENTS, type AgentRole } from "@/lib/agents";
import { FIX_BUDGET } from "@/lib/qa-limits";
import { TEMPLATES } from "@/lib/templates/registry";
import { STYLE_META, isThemeStyle } from "@/lib/templates/themes";
import { cn, fmtDuration } from "@/lib/utils";
import type { MessageDTO, QaMeta } from "@/types/api";

const STATUS_TEXT = { running: "进行中", done: "完成", error: "失败", stopped: "已停止" } as const;

function StatusIcon({ status }: { status: MessageDTO["status"] }) {
  if (status === "running") return <Loader2 size={14} className="animate-spin text-zinc-400" aria-label="进行中" />;
  if (status === "done") return <Check size={14} className="text-[var(--success)]" aria-label="完成" />;
  if (status === "error") return <X size={14} className="text-[var(--danger)]" aria-label="失败" />;
  return <Square size={12} className="fill-zinc-400 text-zinc-400" aria-label="已停止" />;
}

function Elapsed({ m }: { m: MessageDTO }) {
  const mounted = useMounted();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (m.status !== "running") return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [m.status]);
  const end = m.finishedAt ?? (m.status === "running" ? now : m.startedAt);
  // 运行中的耗时依赖当前时间，服务端与浏览器不一致，挂载后再显示
  const text = m.status === "running" && !mounted ? "" : fmtDuration(Math.max(0, end - m.startedAt));
  return <span className="text-xs tabular-nums text-[var(--muted)]">{text}</span>;
}

function Collapsible({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-2">
      <button type="button" onClick={() => setOpen((o) => !o)} className="inline-flex items-center gap-1 text-xs font-medium text-[var(--brand-ink)] hover:underline">
        <ChevronRight size={14} className={cn("transition-transform", open && "rotate-90")} />
        {label}
      </button>
      {open && <div className="mt-1.5 max-h-60 overflow-auto rounded-lg bg-zinc-50 p-2 font-mono text-[11px] leading-relaxed text-zinc-700">{children}</div>}
    </div>
  );
}

interface PmMeta {
  templateId?: string | null;
  features?: string[];
  appName?: string;
  intent?: string;
  style?: string;
  customTheme?: { name?: string };
}

const INTENT_TEXT: Record<string, string> = { new_app: "新建应用", config_edit: "修改配置", code_patch: "代码补丁", regenerate: "重新生成" };

function PmBody({ m }: { m: MessageDTO }) {
  const meta = (m.meta ?? {}) as PmMeta;
  if (m.status !== "done") return <p>{m.content}</p>;
  const tpl = meta.templateId ? (TEMPLATES.find((t) => t.id === meta.templateId)?.name ?? meta.templateId) : "自由生成";
  const styleLabel = meta.style === "custom" ? (meta.customTheme?.name ?? null) : isThemeStyle(meta.style) ? STYLE_META[meta.style].name : null;
  return (
    <>
      <p className="text-zinc-800">{m.content}</p>
      <div className="mt-2 flex flex-wrap gap-1.5 text-xs">
        <span className="rounded-full bg-[var(--brand-soft)] px-2 py-0.5 font-medium text-[var(--brand-ink)]">模板：{tpl}</span>
        {meta.intent && <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-zinc-600">{INTENT_TEXT[meta.intent] ?? meta.intent}</span>}
        {styleLabel && <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-zinc-600" data-testid="pm-style">风格：{styleLabel}</span>}
      </div>
      {meta.features && meta.features.length > 0 && (
        <ul className="mt-2 list-disc space-y-0.5 pl-5 text-zinc-600">
          {meta.features.map((f) => (
            <li key={f}>{f}</li>
          ))}
        </ul>
      )}
    </>
  );
}

interface BuildMetaView {
  sandbox?: { kind?: string; fallback?: boolean; image?: string; containerId?: string; ms?: number; retries?: number; busyWaits?: number; timedOut?: boolean; oomKilled?: boolean; limits?: Record<string, string | number | boolean> } | null;
  stats?: { esbuild?: string; node?: string; files?: number; inputBytes?: number; outputBytes?: number } | null;
  errors?: { message: string; file?: string; line?: number }[];
}

const LIMIT_TEXT: Record<string, string> = { network: "网络", memoryMb: "内存上限（MB）", cpus: "CPU", pids: "进程数上限", readOnlyRootfs: "只读根文件系统", user: "运行用户", capDrop: "移除的权限", timeoutMs: "超时（毫秒）", noNewPrivileges: "禁止提权", seccomp: "seccomp", tmpfsMb: "/tmp 容量（MB）", dockerApi: "Docker 访问" };

/** 构建卡片：在哪个沙箱里构建、隔离限制、产物大小（docs/19）。 */
function BuildDetails({ meta }: { meta: BuildMetaView }) {
  const sb = meta.sandbox;
  const st = meta.stats;
  const tag = !sb ? null : sb.kind === "docker" ? "Docker 隔离容器" : sb.fallback ? "本机进程（沙箱不可用）" : "独立构建进程";
  return (
    <>
      <div className="mt-2 flex flex-wrap gap-1.5 text-xs">
        {tag && <span className={cn("rounded-full px-2 py-0.5 font-medium", sb?.kind === "docker" ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700")} data-testid="build-sandbox">{tag}</span>}
        <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-zinc-600">React 18 · esbuild{st?.esbuild ? ` ${st.esbuild}` : ""}</span>
        {sb?.kind === "docker" && sb.limits?.network === "none" && <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-zinc-600">无网络</span>}
        {!!sb?.retries && <span className="rounded-full bg-amber-50 px-2 py-0.5 text-amber-700">沙箱异常后自动重试 {sb.retries} 次</span>}
        {!!sb?.busyWaits && <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-zinc-600">排队 {sb.busyWaits} 次</span>}
      </div>
      {(sb || st) && (
        <Collapsible label="查看构建详情">
          <div className="space-y-0.5">
            {sb?.image && <div>镜像：{sb.image}</div>}
            {sb?.containerId && <div>容器：{sb.containerId.slice(0, 12)}（构建完即删除）</div>}
            {sb?.timedOut && <div>结果：超时被强制停止</div>}
            {sb?.oomKilled && <div>结果：内存超限被终止</div>}
            {sb?.limits &&
              Object.entries(sb.limits).map(([k, v]) => (
                <div key={k}>
                  {LIMIT_TEXT[k] ?? k}：{String(v)}
                </div>
              ))}
            {st?.files !== undefined && <div>源文件：{st.files} 个，{st.inputBytes ?? 0} 字节</div>}
            {st?.outputBytes !== undefined && <div>产物：{st.outputBytes} 字节</div>}
            {st?.node && <div>Node：{st.node}</div>}
          </div>
        </Collapsible>
      )}
      {meta.errors && meta.errors.length > 0 && (
        <ul className="mt-1.5 space-y-0.5">
          {meta.errors.slice(0, 3).map((e, i) => (
            <li key={i} className="truncate font-mono text-[11px] text-zinc-500" title={e.message}>
              {e.line ? `${e.file ?? "App.jsx"}:${e.line} ` : ""}
              {e.message}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function EngineerBody({ m }: { m: MessageDTO }) {
  const meta = (m.meta ?? {}) as { config?: unknown; patches?: { search: string; replace: string }[]; fallback?: string };
  return (
    <>
      <p className={cn(m.status === "error" ? "text-[var(--danger)]" : "text-zinc-800")}>{m.content}</p>
      {m.kind === "engineer_build" && m.status !== "running" && <BuildDetails meta={(m.meta ?? {}) as BuildMetaView} />}
      {m.kind === "engineer_config" && meta.config !== undefined && m.status === "done" && (
        <Collapsible label="查看配置">
          <pre className="whitespace-pre-wrap break-all">{JSON.stringify(meta.config, null, 2)}</pre>
        </Collapsible>
      )}
      {m.kind === "engineer_patch" && meta.patches && meta.patches.length > 0 && (
        <Collapsible label={`查看 ${meta.patches.length} 处修改`}>
          {meta.patches.map((p, i) => (
            <div key={i} className="mb-2 last:mb-0">
              <div className="whitespace-pre-wrap break-all text-red-700">{p.search.split("\n").map((l) => `- ${l}`).join("\n")}</div>
              <div className="whitespace-pre-wrap break-all text-green-700">{p.replace ? p.replace.split("\n").map((l) => `+ ${l}`).join("\n") : "+ （删除）"}</div>
            </div>
          ))}
        </Collapsible>
      )}
    </>
  );
}

function QaBody({ m }: { m: MessageDTO }) {
  const meta = (m.meta ?? {}) as Partial<QaMeta>;
  const errors = meta.errors ?? [];
  const pass = meta.outcome === "pass" || meta.outcome === "fixed";
  return (
    <>
      <p className={cn(pass ? "text-[var(--success)]" : m.status === "error" ? "text-[var(--danger)]" : "text-zinc-800")}>
        {m.content}
        {pass && " ✓"}
      </p>
      {!pass && errors.length > 0 && (
        <ul className="mt-1.5 space-y-0.5">
          {errors.slice(0, 3).map((e, i) => (
            <li key={i} className="truncate font-mono text-[11px] text-zinc-500" title={e.message}>
              {e.line ? `${e.file ?? ""}${e.file ? ":" : "L"}${e.line} ` : ""}
              {e.message}
            </li>
          ))}
          {errors.length > 3 && <li className="text-[11px] text-zinc-400">还有 {errors.length - 3} 条…</li>}
        </ul>
      )}
      {(meta.round ?? 0) > 0 && <p className="mt-1 text-xs text-[var(--muted)]">已修复 {meta.round}/{FIX_BUDGET} 轮</p>}
    </>
  );
}

export function AgentCard({ m }: { m: MessageDTO }) {
  const role = m.role as AgentRole;
  const agent = AGENTS[role];
  const running = m.status === "running";
  return (
    <div
      data-testid={`agent-card-${role}`}
      data-status={m.status}
      className={cn("atoms-in relative overflow-hidden rounded-xl border bg-[var(--panel)] p-3", m.status === "error" ? "border-red-200" : "border-[var(--border)]")}
    >
      <span aria-hidden className={cn("absolute inset-y-0 left-0 w-[3px] transition-opacity", running ? "opacity-100" : "opacity-0")} style={{ background: agent.color }} />
      <div className="flex items-center gap-2.5">
        <AgentAvatar role={role} className="h-9 w-9" active={running} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="text-sm font-semibold">{agent.short}</span>
            <span className="text-xs text-[var(--muted)]">{agent.title}</span>
            <StatusIcon status={m.status} />
            <span className="sr-only">{STATUS_TEXT[m.status]}</span>
          </div>
        </div>
        <Elapsed m={m} />
      </div>
      <div className="mt-2 pl-[46px] text-sm leading-relaxed">
        {role === "pm" ? <PmBody m={m} /> : role === "engineer" ? <EngineerBody m={m} /> : <QaBody m={m} />}
        {m.status === "stopped" && <p className="mt-1 text-xs text-[var(--muted)]">已停止</p>}
      </div>
    </div>
  );
}
