// 记账模板（React）。按月统计收支与预算、分类选择、支出构成与每日趋势图（Chart.js）、流水搜索筛选、编辑与撤销删除、导出 CSV。
import { useEffect, useRef, useState } from "react";
import { CONFIG, DARK, EmptyState, Header, LOC, Modal, PRIMARY, Page, Shortcuts, downloadFile, load, makeT, pad, parseDate, save, toCsv, today, toast, uid } from "./kit.jsx";

const TID = "ledger";
const I18N = {
  "zh-CN": {
    expense: "支出", income: "收入", balance: "结余", monthExpense: "本月支出", monthIncome: "本月收入", monthBalance: "本月结余",
    budget: "本月预算", budgetLeft: "还可以花 {v}", budgetOver: "已超支 {v}", newEntry: "记一笔", amount: "金额", category: "分类", date: "日期",
    submit: "保存这笔", amountErr: "请输入大于 0 的金额", catErr: "请选择分类", monthLabel: "{y} 年 {m} 月", prev: "上个月", next: "下个月", thisMonth: "回到本月",
    records: "流水", emptyMonth: "这个月还没有记录，记下第一笔吧", byCategory: "支出构成", dailyTrend: "每日支出", delConfirm: "确定删除这笔 {v} 的记录吗？",
    noExpense: "本月暂无支出", count: "{n} 笔", week: ["周日", "周一", "周二", "周三", "周四", "周五", "周六"], todayTag: "今天",
    vsPrev: "较上月", perDay: "日均可花 {v}", dailyAvg: "日均 {v}", saveRate: "结余率 {n}%", exportCsv: "导出 CSV", exported: "已导出本月流水", ranking: "支出排行",
    searchPh: "搜索分类、备注或金额", allTypes: "全部", noMatch: "没有符合条件的记录", countOf: "{n} / {total} 笔", editEntry: "编辑记录", deletedEntry: "已删除一笔 {v}",
    typeLabel: "类型", keySearch: "搜索流水",
  },
  en: {
    expense: "Expense", income: "Income", balance: "Balance", monthExpense: "Spent", monthIncome: "Income", monthBalance: "Net",
    budget: "Monthly budget", budgetLeft: "{v} left to spend", budgetOver: "Over budget by {v}", newEntry: "New entry", amount: "Amount", category: "Category", date: "Date",
    submit: "Save entry", amountErr: "Enter an amount greater than 0", catErr: "Pick a category", monthLabel: "{mn} {y}", prev: "Previous month", next: "Next month", thisMonth: "This month",
    records: "Transactions", emptyMonth: "No entries this month yet", byCategory: "Spending by category", dailyTrend: "Daily spending", delConfirm: "Delete this {v} entry?",
    noExpense: "No spending this month", count: "{n} entries", week: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], todayTag: "Today",
    vsPrev: "vs last month", perDay: "{v}/day left", dailyAvg: "{v}/day avg", saveRate: "Saved {n}%", exportCsv: "Export CSV", exported: "Exported this month", ranking: "Top spending",
    searchPh: "Search category, note or amount", allTypes: "All", noMatch: "No matching entries", countOf: "{n} of {total}", editEntry: "Edit entry", deletedEntry: "Deleted a {v} entry",
    typeLabel: "Type", keySearch: "Search entries",
  },
};
const t = makeT(I18N);
const KEY = "app:" + TID + ":data";

const CUR = CONFIG.currency || "¥";
const CATS = { expense: (CONFIG.categories && CONFIG.categories.expense) || [], income: (CONFIG.categories && CONFIG.categories.income) || [] };
const ALL_CATS = CATS.expense.concat(CATS.income);
const BUDGET = typeof CONFIG.monthlyBudget === "number" && CONFIG.monthlyBudget > 0 ? CONFIG.monthlyBudget : null;
const CHARTS = Array.isArray(CONFIG.charts) ? CONFIG.charts : [];
const catOf = (id) => ALL_CATS.find((c) => c.id === id) || { id, label: id, emoji: "💸" };
const money = (n) => CUR + Number(n || 0).toLocaleString(LOC, { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const round2 = (n) => Math.round(n * 100) / 100;
const ym = (d) => String(d).slice(0, 7);
const shiftMonth = (m, n) => {
  const p = m.split("-").map(Number);
  const d = new Date(p[0], p[1] - 1 + n, 1);
  return d.getFullYear() + "-" + pad(d.getMonth() + 1);
};
const monthName = (m) => {
  const p = m.split("-").map(Number);
  return t("monthLabel", { y: p[0], m: p[1], mn: new Date(p[0], p[1] - 1, 1).toLocaleString("en", { month: "long" }) });
};
const sum = (list, type) => round2(list.filter((e) => e.type === type).reduce((s, e) => s + e.amount, 0));
const shortMoney = (n) => (Math.abs(n) >= 100000 ? CUR + (n / (LOC === "en" ? 1000 : 10000)).toFixed(1) + (LOC === "en" ? "k" : "万") : money(n));
const firstCat = (type) => (CATS[type][0] || {}).id || "";
const byCategory = (list) => {
  const m = {};
  list.filter((e) => e.type === "expense").forEach((e) => {
    m[e.category] = round2((m[e.category] || 0) + e.amount);
  });
  return m;
};

const seed = () =>
  (CONFIG.seedEntries || []).map((e, i) => ({
    id: uid() + i, type: e.type === "income" ? "income" : "expense", amount: round2(Number(e.amount) || 0),
    category: e.category, date: e.date || today(), note: e.note || "", createdAt: Date.now() + i,
  }));
const loadData = () => {
  const d = load(KEY, null);
  if (d && d.version === 1 && Array.isArray(d.items)) return d;
  const fresh = { version: 1, items: seed() };
  save(KEY, fresh);
  return fresh;
};

// ---- Chart.js 辅助：颜色取主色系不同深浅 + slate ----
const hexRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const mixHex = (a, b, w) => "#" + hexRgb(a).map((x, i) => Math.round(x + (hexRgb(b)[i] - x) * w).toString(16).padStart(2, "0")).join("");
/** n 个颜色：从主色 700 渐变到 200；超过 6 个时穿插 slate。 */
const seriesColors = (n) =>
  Array.from({ length: n }, (_, i) => {
    const w = n <= 1 ? 0 : i / (n - 1);
    const c = mixHex(PRIMARY[5], PRIMARY[2], w);
    return n > 6 && i % 2 === 1 ? mixHex(c, "#7b7364", 0.45) : c;
  });
const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** 在 canvas 上画一个 Chart.js 图表，组件卸载或数据变化时销毁。 */
function ChartCanvas({ id, config, sig }) {
  const ref = useRef(null);
  useEffect(() => {
    if (typeof window.Chart === "undefined" || !ref.current) return;
    const Chart = window.Chart;
    // 图表颜色和字体跟随风格主题
    Chart.defaults.color = cssVar(DARK ? "--color-slate-400" : "--color-slate-500") || "#7b7364";
    Chart.defaults.borderColor = cssVar(DARK ? "--color-slate-800" : "--color-slate-200") || "#e4ded2";
    Chart.defaults.font.family = cssVar("--font-sans") || "ui-sans-serif, system-ui, sans-serif";
    const chart = new Chart(ref.current, config());
    return () => {
      try {
        chart.destroy();
      } catch (e) {}
    };
  }, [sig]);
  return (
    <div className="relative h-56">
      <canvas id={id} ref={ref} />
    </div>
  );
}

function StatCard({ label, value, cls, sub }) {
  return (
    <div className="card min-w-0 p-3 sm:p-5">
      <div className="truncate text-xs t-faint">{label}</div>
      <div className={"num mt-1 truncate text-lg font-semibold sm:text-3xl " + cls} title={value}>
        {value}
      </div>
      {sub ? <div className="mt-1 truncate text-[11px] t-faint">{sub}</div> : null}
    </div>
  );
}

function CatPicker({ type, current, onPick }) {
  return (
    <div className="flex flex-wrap gap-2">
      {CATS[type].map((c) => (
        <button
          key={c.id}
          type="button"
          data-act="pick"
          data-v={c.id}
          onClick={() => onPick(c.id)}
          className={
            "inline-flex cursor-pointer items-center gap-1 rounded-xl border px-3 py-1.5 text-sm transition " +
            (current === c.id ? "border-[var(--p-500)] bg-[var(--p-50)] font-medium text-[var(--p-700)] dark:bg-[var(--p-700)]/30 dark:text-[var(--p-200)]" : "line t-body hover:border-slate-300")
          }
        >
          {c.emoji} {c.label}
        </button>
      ))}
    </div>
  );
}

function TypeSeg({ value, onChange, act }) {
  return (
    <div className="seg">
      {["expense", "income"].map((k) => (
        <button key={k} type="button" data-act={act} data-v={k} onClick={() => onChange(k)} className={value === k ? "seg-on" : "seg-btn"}>
          {t(k)}
        </button>
      ))}
    </div>
  );
}

/** 编辑弹窗：可改类型、金额、分类、日期、备注。 */
function EditEntry({ item, onSave, onDelete, onClose }) {
  const [d, setD] = useState({ type: item.type, category: item.category, amount: String(item.amount), date: item.date, note: item.note });
  const [err, setErr] = useState("");
  const set = (patch) => setD((x) => ({ ...x, ...patch }));
  const submit = (e) => {
    e.preventDefault();
    const amount = round2(Number(d.amount));
    if (!(amount > 0)) {
      setErr(t("amountErr"));
      document.getElementById("e-amount").focus();
      return;
    }
    onSave({ type: d.type, category: d.category, amount, date: d.date || item.date, note: String(d.note || "").trim().slice(0, 30) });
  };
  return (
    <Modal onClose={onClose}>
      <form data-submit="save-edit" data-id={item.id} className="space-y-4" noValidate onSubmit={submit}>
        <div className="flex items-center justify-between gap-3">
          <div className="text-lg font-semibold t-strong">{t("editEntry")}</div>
          <TypeSeg act="type-edit" value={d.type} onChange={(type) => set({ type, category: CATS[type].some((c) => c.id === d.category) ? d.category : firstCat(type) })} />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <label className="field-label block" htmlFor="e-amount">{t("amount")}</label>
            <input id="e-amount" type="number" step="0.01" min="0" className="input num text-lg font-semibold" value={d.amount} onChange={(e) => set({ amount: e.target.value })} />
            <div className="err-text" id="err-e-amount" hidden={!err}>{err}</div>
          </div>
          <div className="space-y-1">
            <label className="field-label block" htmlFor="e-date">{t("date")}</label>
            <input id="e-date" type="date" className="input" value={d.date} onChange={(e) => set({ date: e.target.value })} />
          </div>
        </div>
        <div className="space-y-1">
          <div className="field-label">{t("category")}</div>
          <CatPicker type={d.type} current={d.category} onPick={(category) => set({ category })} />
        </div>
        <input id="e-note" className="input" maxLength={30} placeholder={CONFIG.noteLabel || ""} value={d.note} onChange={(e) => set({ note: e.target.value })} />
        <div className="flex items-center justify-between gap-2">
          <button type="button" className="btn btn-ghost !text-rose-600" data-act="del" data-id={item.id} onClick={onDelete}>
            🗑 {t("delete")}
          </button>
          <div className="flex gap-2">
            <button type="button" className="btn btn-secondary" data-act="modal-close" onClick={onClose}>{t("cancel")}</button>
            <button type="submit" className="btn btn-primary">{t("save")}</button>
          </div>
        </div>
      </form>
    </Modal>
  );
}

function Ranking({ list, onFind }) {
  const byCat = byCategory(list);
  const total = sum(list, "expense");
  if (!total) return null;
  const keys = Object.keys(byCat).sort((a, b) => byCat[b] - byCat[a]).slice(0, 5);
  return (
    <ul className="space-y-2.5">
      {keys.map((k) => {
        const pct = Math.round((byCat[k] / total) * 100);
        return (
          <li key={k}>
            <button type="button" data-act="find-cat" data-v={k} onClick={() => onFind(k)} className="block w-full cursor-pointer text-left">
              <div className="flex items-center justify-between text-sm">
                <span className="t-body">{catOf(k).emoji} {catOf(k).label}</span>
                <span className="num t-strong">
                  {money(byCat[k])} <span className="text-xs t-faint">{pct}%</span>
                </span>
              </div>
              <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                <div className="h-full rounded-full bg-[var(--p-500)]" style={{ width: pct + "%" }} />
              </div>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function Charts({ list, month, onFind }) {
  const hasExp = list.some((e) => e.type === "expense");
  if (!CHARTS.length)
    return hasExp ? (
      <section className="card">
        <h2 className="mb-3 text-sm font-semibold t-strong">{t("ranking")}</h2>
        <Ranking list={list} onFind={onFind} />
      </section>
    ) : null;
  const catConfig = () => {
    const byCat = byCategory(list);
    const keys = Object.keys(byCat).sort((a, b) => byCat[b] - byCat[a]);
    return {
      type: "doughnut",
      data: { labels: keys.map((k) => catOf(k).emoji + " " + catOf(k).label), datasets: [{ data: keys.map((k) => byCat[k]), backgroundColor: seriesColors(keys.length), borderWidth: 2, borderColor: cssVar("--surface") || "#fffdf9" }] },
      options: { responsive: true, maintainAspectRatio: false, cutout: "62%", plugins: { legend: { position: window.innerWidth < 640 ? "bottom" : "right", labels: { boxWidth: 10, boxHeight: 10 } }, tooltip: { callbacks: { label: (c) => " " + c.label + " " + money(c.raw) } } } },
    };
  };
  const dailyConfig = () => {
    const p = month.split("-").map(Number);
    const days = new Date(p[0], p[1], 0).getDate();
    const daily = Array.from({ length: days }, () => 0);
    list.filter((e) => e.type === "expense").forEach((e) => {
      const d = Number(e.date.slice(8, 10));
      if (d >= 1 && d <= days) daily[d - 1] = round2(daily[d - 1] + e.amount);
    });
    return {
      type: "bar",
      data: { labels: daily.map((_, i) => String(i + 1)), datasets: [{ data: daily, backgroundColor: PRIMARY[3], hoverBackgroundColor: PRIMARY[5], borderRadius: 4, maxBarThickness: 18 }] },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { display: false }, tooltip: { callbacks: { title: (c) => month + "-" + pad(c[0].label), label: (c) => " " + money(c.raw) } } },
        scales: { x: { grid: { display: false }, ticks: { maxRotation: 0, autoSkipPadding: 8 } }, y: { beginAtZero: true, ticks: { callback: (v) => CUR + v } } },
      },
    };
  };
  // 只有数据变化时才重画图表，避免输入时闪动
  const sig = month + "|" + list.map((e) => e.id + e.type + e.amount + e.category + e.date).join(",");
  return (
    <div className={"grid items-start gap-4 " + (CHARTS.length > 1 ? "md:grid-cols-2" : "")}>
      {CHARTS.map((c) => {
        const isCat = c === "expenseByCategory";
        return (
          <section key={c} className="card min-w-0">
            <h2 className="mb-3 text-sm font-semibold t-strong">{isCat ? t("byCategory") : t("dailyTrend")}</h2>
            {hasExp ? (
              <>
                <ChartCanvas id={isCat ? "chart-cat" : "chart-daily"} config={isCat ? catConfig : dailyConfig} sig={sig} />
                {isCat && (
                  <div className="mt-4 border-t line pt-4">
                    <Ranking list={list} onFind={onFind} />
                  </div>
                )}
              </>
            ) : (
              <EmptyState emoji="📊" text={t("noExpense")} />
            )}
          </section>
        );
      })}
    </div>
  );
}

export default function App() {
  const [data, setData] = useState(loadData);
  const items = data.items;
  const setItems = (fn) =>
    setData((d) => {
      const next = { ...d, items: fn(d.items) };
      save(KEY, next);
      return next;
    });
  // 本月没有记录时，默认打开最近一个有记录的月份
  const [month, setMonth] = useState(() => {
    const latest = items.reduce((m, e) => (e.date > m ? e.date : m), "");
    return items.some((e) => ym(e.date) === ym(today())) || !latest ? ym(today()) : ym(latest);
  });
  const [type, setType] = useState("expense");
  const [category, setCategory] = useState(firstCat("expense"));
  const [view, setView] = useState("all");
  const [q, setQ] = useState("");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(today);
  const [note, setNote] = useState("");
  const [errAmount, setErrAmount] = useState(false);
  const [errCat, setErrCat] = useState(false);
  const [editing, setEditing] = useState(null);
  const amountRef = useRef(null);
  const qRef = useRef(null);
  const pendingSearchScroll = useRef(false);

  const list = items.filter((e) => ym(e.date) === month);
  const isNow = month === ym(today());
  const out = sum(list, "expense");
  const inc = sum(list, "income");
  const bal = round2(inc - out);
  const prevOut = sum(items.filter((e) => ym(e.date) === shiftMonth(month, -1)), "expense");
  const delta = prevOut > 0 ? Math.round(((out - prevOut) / prevOut) * 100) : null;
  const p = month.split("-").map(Number);
  const monthDays = new Date(p[0], p[1], 0).getDate();
  /** 剩余天数：本月含今天；过去的月份为 0。 */
  const daysLeft = isNow ? monthDays - new Date().getDate() + 1 : 0;
  const daysElapsed = isNow ? new Date().getDate() : monthDays;

  useEffect(() => {
    if (!pendingSearchScroll.current) return;
    pendingSearchScroll.current = false;
    if (qRef.current) qRef.current.scrollIntoView({ behavior: "smooth", block: "center" });
  });

  const focusAmount = () => {
    if (!amountRef.current) return;
    amountRef.current.focus();
    amountRef.current.scrollIntoView({ behavior: "smooth", block: "center" });
  };
  const changeType = (k) => {
    setType(k);
    setCategory(firstCat(k));
  };
  const findCat = (k) => {
    setQ(catOf(k).label);
    setView("expense");
    pendingSearchScroll.current = true;
  };

  const add = (e) => {
    e.preventDefault();
    const a = round2(Number(amount));
    setErrAmount(!(a > 0));
    setErrCat(!category);
    if (!(a > 0)) return amountRef.current && amountRef.current.focus();
    if (!category) return;
    const d = date || today();
    setItems((xs) => xs.concat([{ id: uid(), type, amount: a, category, date: d, note: note.trim().slice(0, 30), createdAt: Date.now() }]));
    setAmount("");
    setNote("");
    setMonth(ym(d));
    if (amountRef.current) amountRef.current.focus();
    toast(t("saved") + " · " + (type === "income" ? "+" : "-") + money(a));
  };
  const del = (item) => {
    setEditing(null);
    const idx = items.findIndex((x) => x.id === item.id);
    if (idx < 0) return;
    setItems((xs) => xs.filter((x) => x.id !== item.id));
    toast(t("deletedEntry", { v: money(item.amount) }), () =>
      setItems((xs) => {
        const next = xs.slice();
        next.splice(Math.min(idx, next.length), 0, item);
        return next;
      })
    );
  };
  const saveEdit = (patch) => {
    const id = editing.id;
    setItems((xs) => xs.map((x) => (x.id === id ? { ...x, ...patch } : x)));
    setEditing(null);
    setMonth(ym(patch.date));
    toast(t("saved"));
  };
  const exportCsv = () => {
    const rows = [[t("date"), t("typeLabel"), t("category"), t("amount"), CONFIG.noteLabel || "note"]].concat(
      list.slice().sort((a, b) => a.date.localeCompare(b.date)).map((e) => [e.date, t(e.type), catOf(e.category).label, e.type === "income" ? e.amount : -e.amount, e.note])
    );
    downloadFile(CONFIG.title + "-" + month + ".csv", toCsv(rows));
    toast(t("exported"));
  };

  // ---- 预算 ----
  let budget = null;
  if (BUDGET && isNow) {
    const ratio = out / BUDGET;
    const pct = Math.min(100, Math.round(ratio * 100));
    const bar = ratio > 1 ? "bg-rose-500" : ratio > 0.8 ? "bg-orange-500" : "bg-[var(--p-500)]";
    budget = (
      <section className="card space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <div className="text-xs t-faint">{t("budget")}</div>
            <div className="num mt-1 text-xl font-semibold t-strong">
              {money(out)} <span className="text-sm font-normal t-faint">/ {money(BUDGET)}</span>
            </div>
          </div>
          <div className={"text-sm " + (ratio > 1 ? "font-medium text-rose-600" : ratio > 0.8 ? "font-medium text-orange-600" : "t-muted")}>
            {ratio > 1 ? t("budgetOver", { v: money(round2(out - BUDGET)) }) : t("budgetLeft", { v: money(round2(BUDGET - out)) })}
            {ratio < 1 && daysLeft ? <span className="t-faint"> · {t("perDay", { v: money(round2((BUDGET - out) / daysLeft)) })}</span> : null}
          </div>
        </div>
        <div className="h-2.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
          <div className={"h-full rounded-full transition-all duration-500 " + bar} style={{ width: pct + "%" }} />
        </div>
      </section>
    );
  }
  const deltaSub =
    delta === null ? null : (
      <>
        <span className={delta > 0 ? "text-rose-600 dark:text-rose-400" : "text-emerald-600 dark:text-emerald-400"}>
          {delta > 0 ? "↑" : "↓"}
          {Math.abs(delta)}%
        </span>{" "}
        {t("vsPrev")}
      </>
    );
  const avg = out ? t("dailyAvg", { v: shortMoney(round2(out / Math.max(1, daysElapsed))) }) : "";

  // ---- 流水 ----
  const ql = q.trim().toLowerCase();
  const shown = list.filter((e) => (view === "all" || e.type === view) && (!ql || (catOf(e.category).label + " " + e.note + " " + e.amount).toLowerCase().includes(ql)));
  const groups = {};
  shown.forEach((e) => {
    (groups[e.date] = groups[e.date] || []).push(e);
  });
  const dates = Object.keys(groups).sort().reverse();

  const keys = [
    { key: "n", label: t("newEntry"), fn: focusAmount },
    { key: "/", label: t("keySearch"), fn: () => qRef.current && qRef.current.focus() },
    { key: "ArrowLeft", label: t("prev"), fn: () => setMonth((m) => shiftMonth(m, -1)) },
    { key: "ArrowRight", label: t("next"), fn: () => setMonth((m) => shiftMonth(m, 1)) },
  ];

  return (
    <Page>
      <Header />
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <button type="button" data-act="month" data-n="-1" className="icon-btn" aria-label={t("prev")} onClick={() => setMonth(shiftMonth(month, -1))}>‹</button>
          <div className="min-w-28 text-center font-display text-xl font-semibold t-strong">{monthName(month)}</div>
          <button type="button" data-act="month" data-n="1" className="icon-btn" aria-label={t("next")} onClick={() => setMonth(shiftMonth(month, 1))}>›</button>
        </div>
        <div className="flex items-center gap-1">
          {!isNow && (
            <button type="button" data-act="month" data-n="0" className="btn btn-ghost" onClick={() => setMonth(ym(today()))}>{t("thisMonth")}</button>
          )}
          {list.length > 0 && (
            <button type="button" data-act="export" className="btn btn-ghost" onClick={exportCsv}>
              ↓ <span className="hidden sm:inline">{t("exportCsv")}</span>
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2 sm:gap-3">
        <StatCard label={t("monthExpense")} value={shortMoney(out)} cls="t-strong" sub={deltaSub || avg} />
        <StatCard label={t("monthIncome")} value={shortMoney(inc)} cls="text-emerald-600 dark:text-emerald-400" />
        <StatCard label={t("monthBalance")} value={(bal < 0 ? "-" : "") + shortMoney(Math.abs(bal))} cls={bal < 0 ? "text-rose-600" : "t-strong"} sub={inc > 0 ? t("saveRate", { n: Math.round((bal / inc) * 100) }) : ""} />
      </div>
      {budget}

      <section className="card space-y-4">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-semibold t-strong">✍️ {t("newEntry")}</h2>
          <TypeSeg act="type" value={type} onChange={changeType} />
        </div>
        <form id="entry-form" data-submit="add" className="space-y-4" noValidate onSubmit={add}>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label className="field-label block" htmlFor="f-amount">{t("amount")}</label>
              <div className="relative">
                <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm t-faint">{CUR}</span>
                <input id="f-amount" ref={amountRef} type="number" inputMode="decimal" step="0.01" min="0" className="input num pl-12 text-lg font-semibold" placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value)} />
              </div>
              <div className="err-text" id="err-amount" hidden={!errAmount}>{t("amountErr")}</div>
            </div>
            <div className="space-y-1">
              <label className="field-label block" htmlFor="f-date">{t("date")}</label>
              <input id="f-date" type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} />
            </div>
          </div>
          <div className="space-y-1">
            <div className="field-label">{t("category")}</div>
            <CatPicker type={type} current={category} onPick={setCategory} />
            <div className="err-text" id="err-cat" hidden={!errCat}>{t("catErr")}</div>
          </div>
          <div className="flex flex-col gap-3 sm:flex-row">
            <input id="f-note" className="input" maxLength={30} placeholder={CONFIG.noteLabel || ""} value={note} onChange={(e) => setNote(e.target.value)} />
            <button type="submit" className="btn btn-primary shrink-0">💾 {t("submit")}</button>
          </div>
        </form>
      </section>

      <Charts list={list} month={month} onFind={findCat} />

      {!list.length ? (
        <section className="card">
          <EmptyState emoji="🧾" text={t("emptyMonth")}>
            <button type="button" data-act="focus-amount" className="btn btn-primary mt-4" onClick={focusAmount}>✍️ {t("newEntry")}</button>
          </EmptyState>
        </section>
      ) : (
        <section className="card space-y-5">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-semibold t-strong">{t("records")}</h2>
            <span className="text-xs t-faint">{shown.length === list.length ? t("count", { n: list.length }) : t("countOf", { n: shown.length, total: list.length })}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[9rem] flex-1">
              <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm t-faint">⌕</span>
              <input id="q" ref={qRef} data-input="q" className="input pl-8" autoComplete="off" placeholder={t("searchPh")} value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
            <div className="seg">
              {["all", "expense", "income"].map((k) => (
                <button key={k} type="button" data-act="view" data-v={k} onClick={() => setView(k)} className={view === k ? "seg-on" : "seg-btn"}>
                  {t(k === "all" ? "allTypes" : k)}
                </button>
              ))}
            </div>
          </div>
          {!shown.length ? (
            <EmptyState emoji="🔍" text={t("noMatch")} />
          ) : (
            dates.map((d) => {
              const g = groups[d].slice().sort((a, b) => b.createdAt - a.createdAt);
              const gOut = sum(g, "expense");
              const gInc = sum(g, "income");
              return (
                <div key={d}>
                  <div className="mb-1 flex items-center justify-between text-xs t-faint">
                    <span>
                      {d.slice(5)} {t.L.week[parseDate(d).getDay()]}
                      {d === today() ? " · " + t("todayTag") : ""}
                    </span>
                    <span>
                      {gOut ? t("expense") + " " + money(gOut) : ""}
                      {gOut && gInc ? " · " : ""}
                      {gInc ? t("income") + " " + money(gInc) : ""}
                    </span>
                  </div>
                  <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                    {g.map((e) => {
                      const c = catOf(e.category);
                      return (
                        <li key={e.id} className="group flex items-center gap-1">
                          <button type="button" data-act="open" data-id={e.id} onClick={() => setEditing(e)} className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-xl py-2.5 pr-2 text-left transition hover:bg-slate-50 dark:hover:bg-slate-800/50">
                            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-lg dark:bg-slate-800">{c.emoji}</span>
                            <span className="min-w-0 flex-1">
                              <span className="block text-sm font-medium t-strong">{c.label}</span>
                              {e.note ? <span className="block truncate text-xs t-muted">{e.note}</span> : null}
                            </span>
                            <span className={"num shrink-0 text-base font-semibold " + (e.type === "income" ? "text-emerald-600 dark:text-emerald-400" : "t-strong")}>
                              {(e.type === "income" ? "+" : "-") + money(e.amount)}
                            </span>
                          </button>
                          <button type="button" data-act="del" data-id={e.id} onClick={() => del(e)} className="icon-btn shrink-0 sm:opacity-50 sm:group-hover:opacity-100" aria-label={t("delete")}>🗑</button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              );
            })
          )}
        </section>
      )}

      <Shortcuts keys={keys} />
      {editing && <EditEntry key={editing.id} item={editing} onSave={saveEdit} onDelete={() => del(editing)} onClose={() => setEditing(null)} />}
    </Page>
  );
}
