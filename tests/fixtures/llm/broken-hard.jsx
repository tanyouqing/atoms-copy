import { useEffect, useRef, useState } from "react";
import { EmptyState, Header, Page, Shortcuts, today, toast, usePersistent } from "./kit.jsx";

const FOCUS = 25 * 60;
const BREAK = 5 * 60;
const fmt = (s) => String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0");

export default function App() {
  const [mode, setMode] = useState("focus");
  const [left, setLeft] = useState(FOCUS);
  const [running, setRunning] = useState(false);
  const [log, setLog] = usePersistent("app:pomodoro:log", () => ({}));
  const timer = useRef(0);
  const done = log[today()] || 0;
  undefinedFunctionCallHard();

  useEffect(() => {
    if (!running) return;
    timer.current = setInterval(() => setLeft((s) => Math.max(0, s - 1)), 1000);
    return () => clearInterval(timer.current);
  }, [running]);

  useEffect(() => {
    if (left > 0) return;
    setRunning(false);
    if (mode === "focus") {
      setLog((l) => ({ ...l, [today()]: (l[today()] || 0) + 1 }));
      toast("完成一个番茄，休息一下吧");
      setMode("break");
      setLeft(BREAK);
    } else {
      toast("休息结束，开始下一轮专注");
      setMode("focus");
      setLeft(FOCUS);
    }
  }, [left, mode]);

  const reset = () => {
    setRunning(false);
    setMode("focus");
    setLeft(FOCUS);
  };
  const total = mode === "focus" ? FOCUS : BREAK;
  const pct = Math.round(((total - left) / total) * 100);
  const keys = [
    { key: " ", label: running ? "暂停" : "开始", fn: () => setRunning((r) => !r) },
    { key: "r", label: "重置", fn: reset },
  ];

  return (
    <Page width="max-w-md">
      <Header emoji="🍅" title="番茄专注钟" subtitle="25 分钟专注，5 分钟休息" />
      <section className="card space-y-5 text-center">
        <div id="mode" className="text-sm font-medium t-primary">{mode === "focus" ? "专注中" : "休息中"}</div>
        <div id="time" className="num text-6xl font-semibold t-strong">{fmt(left)}</div>
        <div className="h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
          <div className="h-full rounded-full bg-[var(--p-500)] transition-all" style={{ width: pct + "%" }} />
        </div>
        <div className="flex justify-center gap-3">
          <button id="start" type="button" className="btn btn-primary" onClick={() => setRunning((r) => !r)}>
            {running ? "暂停" : "开始"}
          </button>
          <button id="reset" type="button" className="btn btn-secondary" onClick={reset}>
            重置
          </button>
        </div>
      </section>
      <section className="card">
        <div className="text-xs t-faint">今日完成</div>
        {done ? <div id="count" className="num mt-1 text-3xl font-semibold t-strong">{done}</div> : <EmptyState emoji="🌱" text="还没有完成的番茄，点开始专注吧" />}
      </section>
      <Shortcuts keys={keys} />
    </Page>
  );
}
