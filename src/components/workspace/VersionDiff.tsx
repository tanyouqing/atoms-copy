"use client";

import { useEffect, useMemo, useState } from "react";
import { SOURCE_LABELS } from "@/lib/agents";
import { diffConfigKeys, diffHunks, type DiffResult } from "@/lib/diff";
import { cn } from "@/lib/utils";
import type { VersionFull, VersionSummary } from "@/types/api";
import { versionStatus } from "./VersionTimeline";

type FileDiff = { name: string; result: DiffResult };

/** 两个版本之间逐文件的差异：React 版本比较 App.jsx / kit.jsx 与配置 JSON；旧版单文件 HTML 比较 HTML。 */
function compareVersions(base: VersionFull, target: VersionFull): FileDiff[] {
  const out: FileDiff[] = [];
  if (base.files && target.files) {
    const names = [...new Set([...Object.keys(base.files), ...Object.keys(target.files)])].sort((a, b) => (a === "App.jsx" ? -1 : b === "App.jsx" ? 1 : a.localeCompare(b)));
    for (const n of names) out.push({ name: n, result: diffHunks(base.files[n] ?? "", target.files[n] ?? "") });
  } else {
    out.push({ name: "HTML", result: diffHunks(base.html, target.html) });
  }
  if (base.config !== null || target.config !== null) out.push({ name: "配置 JSON", result: diffHunks(JSON.stringify(base.config, null, 2) ?? "", JSON.stringify(target.config, null, 2) ?? "") });
  return out;
}

/**
 * 版本改动（docs/22）：改动摘要 + 代码 diff。
 * 两种对比：本版改动（相对它基于的上一版）、与当前版本对比（恢复它会带来什么变化）。
 */
export function VersionDiff(props: { target: VersionSummary | null; versions: VersionSummary[]; currentId: string | null; load: (id: string) => Promise<VersionFull> }) {
  const { target, versions, currentId, load } = props;
  const parent = useMemo(() => {
    if (!target) return null;
    const byId = target.parentVersionId ? versions.find((v) => v.id === target.parentVersionId) : undefined;
    return byId ?? versions.filter((v) => v.seq < target.seq).sort((a, b) => b.seq - a.seq)[0] ?? null;
  }, [target, versions]);
  const current = versions.find((v) => v.id === currentId) ?? null;
  const canVsCurrent = !!target && !!current && current.id !== target.id;
  const [mode, setMode] = useState<"parent" | "current">(canVsCurrent ? "current" : "parent");
  useEffect(() => setMode(canVsCurrent ? "current" : "parent"), [target?.id, canVsCurrent]);
  const base = mode === "current" && canVsCurrent ? current : parent;

  const [pair, setPair] = useState<{ key: string; base: VersionFull; target: VersionFull } | null>(null);
  const [error, setError] = useState(false);
  const key = `${base?.id}:${target?.id}`;
  useEffect(() => {
    if (!base || !target) return;
    let live = true;
    setError(false);
    Promise.all([load(base.id), load(target.id)])
      .then(([b, t]) => live && setPair({ key, base: b, target: t }))
      .catch(() => live && setError(true));
    return () => {
      live = false;
    };
  }, [key, base, target, load]);

  const files = useMemo(() => (pair && pair.key === key ? compareVersions(pair.base, pair.target) : null), [pair, key]);
  const [fileName, setFileName] = useState<string | null>(null);

  if (!target) return <Empty text="还没有版本" />;

  const header = (
    <div className="space-y-2 border-b border-[var(--border)] p-3 text-sm">
      <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="对比方式">
        <ModeButton active={mode === "parent"} disabled={!parent} onClick={() => setMode("parent")}>
          本版改动{parent ? `（相对 v${parent.seq}）` : ""}
        </ModeButton>
        {canVsCurrent && (
          <ModeButton active={mode === "current"} onClick={() => setMode("current")}>
            与当前 v{current?.seq} 对比
          </ModeButton>
        )}
      </div>
      <Summary target={target} base={base} files={files} pair={pair?.key === key ? pair : null} versions={versions} />
    </div>
  );

  if (!base) return <div className="flex h-full flex-col">{header}<Empty text={`v${target.seq} 是第一个版本，没有可以对比的上一版`} /></div>;
  if (error) return <div className="flex h-full flex-col">{header}<Empty text="加载版本失败，请重试" /></div>;
  if (!files) return <div className="flex h-full flex-col">{header}<Empty text="正在计算改动…" /></div>;

  const changed = files.filter((f) => !f.result.identical);
  const shown = changed.find((f) => f.name === fileName) ?? changed[0];
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="version-diff">
      {header}
      {changed.length === 0 ? (
        <Empty text="两个版本的代码完全相同" />
      ) : (
        <>
          <div className="flex shrink-0 gap-1 overflow-x-auto border-b border-[var(--border)] px-3 py-1.5 text-xs">
            {changed.map((f) => (
              <button key={f.name} type="button" onClick={() => setFileName(f.name)} className={cn("shrink-0 rounded-md px-2.5 py-1", f === shown ? "bg-zinc-900 text-white" : "bg-zinc-100 text-zinc-600")}>
                {f.name} <span className={f === shown ? "text-emerald-300" : "text-emerald-700"}>+{f.result.added}</span> <span className={f === shown ? "text-red-300" : "text-[var(--danger)]"}>−{f.result.removed}</span>
              </button>
            ))}
          </div>
          {shown && <Hunks result={shown.result} />}
        </>
      )}
    </div>
  );
}

function ModeButton({ active, disabled, onClick, children }: { active: boolean; disabled?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" role="tab" aria-selected={active} disabled={disabled} onClick={onClick} className={cn("rounded-full border px-2.5 py-1 text-xs", active ? "border-zinc-900 bg-zinc-900 text-white" : "border-[var(--border)] text-zinc-600 disabled:opacity-40")}>
      {children}
    </button>
  );
}

function Summary({ target, base, files, pair, versions }: { target: VersionSummary; base: VersionSummary | null; files: FileDiff[] | null; pair: { base: VersionFull; target: VersionFull } | null; versions: VersionSummary[] }) {
  const st = versionStatus(target);
  const added = files?.filter((f) => f.name !== "配置 JSON").reduce((n, f) => n + f.result.added, 0) ?? 0;
  const removed = files?.filter((f) => f.name !== "配置 JSON").reduce((n, f) => n + f.result.removed, 0) ?? 0;
  const cfgKeys = pair ? diffConfigKeys(pair.base.config, pair.target.config) : [];
  const from = target.restoredFromId ? versions.find((v) => v.id === target.restoredFromId)?.seq : undefined;
  const items: string[] = [];
  if (base && files) {
    items.push(added || removed ? `代码 +${added} / −${removed} 行` : "代码没有变化");
    if (cfgKeys.length) items.push(`配置改了 ${cfgKeys.join("、")}`);
    if (pair && pair.base.templateId !== pair.target.templateId) items.push(`模板 ${pair.base.templateId ?? "无"} → ${pair.target.templateId ?? "无"}`);
  }
  return (
    <div className="rounded-lg bg-zinc-50 p-2.5 text-xs text-zinc-700" data-testid="diff-summary">
      <p className="font-medium text-zinc-900">
        {base ? `v${base.seq} → v${target.seq}` : `v${target.seq}`} · {target.label}
      </p>
      <p className="mt-0.5 text-[var(--muted)]">
        {SOURCE_LABELS[target.source]} · {st.text}
        {target.source === "restore" && from ? ` · 从 v${from} 恢复` : ""}
      </p>
      {target.prompt && <p className="mt-1 break-words">需求：“{target.prompt}”</p>}
      {items.length > 0 && (
        <ul className="mt-1 list-inside list-disc">
          {items.map((t) => (
            <li key={t} className="break-words">
              {t}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Hunks({ result }: { result: DiffResult }) {
  return (
    <div className="min-h-0 flex-1 overflow-auto font-mono text-[12px] leading-5" data-testid="diff-lines">
      {result.hunks.map((h, i) => (
        <div key={i} className="min-w-max border-b border-[var(--border)]">
          <div className="sticky left-0 bg-sky-50 px-3 py-0.5 text-sky-800">
            @@ −{h.oldStart} +{h.newStart} @@
          </div>
          {h.lines.map((l, k) => (
            <div key={k} className={cn("flex", l.type === "add" && "bg-emerald-50", l.type === "del" && "bg-red-50")} data-diff={l.type}>
              <span className="w-10 shrink-0 select-none pr-1 text-right text-zinc-400">{l.oldNo ?? ""}</span>
              <span className="w-10 shrink-0 select-none pr-1 text-right text-zinc-400">{l.newNo ?? ""}</span>
              <span className={cn("w-4 shrink-0 select-none text-center", l.type === "add" ? "text-emerald-700" : l.type === "del" ? "text-[var(--danger)]" : "text-zinc-300")}>{l.type === "add" ? "+" : l.type === "del" ? "−" : " "}</span>
              <span className="whitespace-pre pr-4">{l.text}</span>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

function Empty({ text }: { text: string }) {
  return <div className="flex flex-1 items-center justify-center p-6 text-center text-sm text-[var(--muted)]">{text}</div>;
}
