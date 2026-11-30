"use client";

import { html as htmlLang } from "@codemirror/lang-html";
import { javascript as jsLang } from "@codemirror/lang-javascript";
import { json as jsonLang } from "@codemirror/lang-json";
import CodeMirror, { EditorView } from "@uiw/react-codemirror";
import { Copy } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { copyText } from "@/lib/clipboard";
import { cn } from "@/lib/utils";

type Tab = { id: string; label: string; text: string; lang: "jsx" | "html" | "json"; hint?: string };

/**
 * 只读代码查看（CodeMirror 6）。React 版本按文件分页：App.jsx（应用代码）、kit.jsx（共享组件库，只读）、
 * 配置 JSON（模板应用）、构建产物（沙箱打包后的页面）。旧版单文件 HTML 只显示 HTML。流式时自动滚到底部。
 */
export default function CodeView({ code, files, config, streaming }: { code: string; files: Record<string, string> | null; config: unknown | null; streaming: boolean }) {
  const tabs = useMemo<Tab[]>(() => {
    if (streaming) return [{ id: "stream", label: "App.jsx", text: code, lang: "jsx" }];
    const out: Tab[] = [];
    if (files) {
      for (const name of Object.keys(files).sort((a, b) => (a === "App.jsx" ? -1 : b === "App.jsx" ? 1 : a.localeCompare(b)))) {
        out.push({ id: name, label: name, text: files[name] ?? "", lang: "jsx", hint: name === "App.jsx" ? undefined : "共享组件库（只读，所有应用共用）" });
      }
    }
    if (config !== null) out.push({ id: "config", label: "配置 JSON", text: JSON.stringify(config, null, 2), lang: "json", hint: "模板配置：页面内容由它驱动" });
    out.push({ id: "html", label: files ? "构建产物" : "HTML", text: code, lang: "html", hint: files ? "构建沙箱打包后的单文件页面（预览与分享运行的就是它）" : undefined });
    return out;
  }, [code, files, config, streaming]);

  const [tabId, setTabId] = useState<string>("App.jsx");
  const tab = tabs.find((t) => t.id === tabId) ?? tabs[0]!;
  const viewRef = useRef<EditorView | null>(null);
  const extensions = useMemo(() => [tab.lang === "json" ? jsonLang() : tab.lang === "html" ? htmlLang() : jsLang({ jsx: true }), EditorView.lineWrapping], [tab.lang]);

  useEffect(() => {
    if (!streaming || !viewRef.current) return;
    const v = viewRef.current;
    v.dispatch({ effects: EditorView.scrollIntoView(v.state.doc.length, { y: "end" }) });
  }, [tab.text, streaming]);

  const copy = async () => {
    if (await copyText(tab.text)) toast.success("已复制代码");
    else {
      viewRef.current?.dispatch({ selection: { anchor: 0, head: viewRef.current.state.doc.length } });
      viewRef.current?.focus();
      toast("请手动复制（已全选）");
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b border-[var(--border)] px-3 py-1.5">
        {tabs.length > 1 && (
          <div className="flex min-w-0 overflow-x-auto rounded-lg bg-zinc-100 p-0.5 text-xs" data-testid="code-mode">
            {tabs.map((t) => (
              <button key={t.id} type="button" onClick={() => setTabId(t.id)} title={t.hint} className={cn("shrink-0 rounded-md px-2.5 py-1", tab.id === t.id ? "bg-white font-medium shadow-sm" : "text-zinc-500")}>
                {t.label}
              </button>
            ))}
          </div>
        )}
        {streaming && <span className="text-xs text-[var(--muted)]">Leo 正在编写 App.jsx…</span>}
        {!streaming && tab.hint && <span className="hidden truncate text-xs text-[var(--muted)] lg:inline">{tab.hint}</span>}
        <Button size="sm" variant="ghost" className="ml-auto shrink-0" onClick={() => void copy()}>
          <Copy size={14} /> 复制代码
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-hidden text-[12px]" data-testid="code-view">
        <CodeMirror value={tab.text} readOnly editable={false} height="100%" style={{ height: "100%" }} extensions={extensions} basicSetup={{ foldGutter: false, highlightActiveLine: false }} onCreateEditor={(v) => (viewRef.current = v)} />
      </div>
    </div>
  );
}
