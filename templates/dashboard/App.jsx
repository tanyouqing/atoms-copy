// 仪表盘模板（React）。指标卡与环比、自动洞察、Chart.js 图表（切换折线/柱状、放大、下载 PNG）、可排序搜索的明细表、表格式 / JSON 数据编辑。
import { useEffect, useRef, useState } from "react";
import { CONFIG, DARK, EmptyState, Header, LOC, Modal, PRIMARY, Page, Confirm, Shortcuts, downloadFile, fmtDate, load, makeT, pad, save, toCsv, toast } from "./kit.jsx";

const TID = "dashboard";
const I18N = {
  "zh-CN": {
    editData: "编辑数据", reset: "恢复默认", resetConfirm: "确定恢复为默认数据吗？你的修改会丢失。", resetDone: "已恢复默认数据",
    editTitle: "编辑仪表盘数据", editHint: "修改 metrics（指标卡）和 charts（图表）中的数值，保存后立即重绘。", jsonErr: "JSON 格式错误：{m}",
    shapeErr: "数据结构不正确：{m}", vsLast: "环比", currencySign: "¥", edited: "已编辑",
    line: "折线图", bar: "柱状图", zoom: "放大查看", png: "下载图片", insights: "本期看点", bestMove: "表现最好：{m} {d}", watchOut: "需要关注：{m} {d}", total: "合计", totalAvg: "合计 / 均值",
    searchPh: "搜索表格", noMatch: "没有匹配的行", updatedAt: "数据更新于 {d}", metricsLabel: "指标", addRow: "加一行", labelCol: "标签", jsonMode: "JSON 模式", gridErr: "请检查：数值必须是数字，标签不能为空",
  },
  en: {
    editData: "Edit data", reset: "Reset", resetConfirm: "Reset to the default data? Your edits will be lost.", resetDone: "Default data restored",
    editTitle: "Edit dashboard data", editHint: "Change the numbers in metrics and charts. The dashboard redraws as soon as you save.", jsonErr: "Invalid JSON: {m}",
    shapeErr: "Invalid data: {m}", vsLast: "vs last period", currencySign: "$", edited: "Edited",
    line: "Line", bar: "Bar", zoom: "Expand", png: "Download PNG", insights: "Highlights", bestMove: "Best mover: {m} {d}", watchOut: "Watch: {m} {d}", total: "Total", totalAvg: "Total / avg",
    searchPh: "Search table", noMatch: "No matching rows", updatedAt: "Data updated {d}", metricsLabel: "Metrics", addRow: "Add row", labelCol: "Label", jsonMode: "JSON mode", gridErr: "Values must be numbers and labels can't be empty",
  },
};
const t = makeT(I18N);
const KEY = "app:" + TID + ":data";
const META_KEY = "app:" + TID + ":meta";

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
const LINE_COLORS = [PRIMARY[4], "#a59c8a", PRIMARY[2]];
const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

const DEFAULTS = { metrics: CONFIG.metrics || [], charts: CONFIG.charts || [] };
const hash = (s) => {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return String(h);
};
// 存储中的数据只在基于同一份配置时有效；配置被修改（新版本）后以配置为准
const BASE = hash(JSON.stringify(DEFAULTS));
const initData = () => {
  const d = load(KEY, null);
  if (d && d.version === 1 && d.base === BASE && Array.isArray(d.metrics) && Array.isArray(d.charts)) return d;
  const fresh = { version: 1, base: BASE, edited: false, metrics: DEFAULTS.metrics, charts: DEFAULTS.charts };
  save(KEY, fresh);
  return fresh;
};
const TABLE = CONFIG.table && Array.isArray(CONFIG.table.rows) ? CONFIG.table : null;
const num = (v, d) => Number(v).toLocaleString(LOC, { maximumFractionDigits: d === undefined ? 2 : d });
const isRound = (type) => type === "pie" || type === "doughnut";
const deepCopy = (v) => JSON.parse(JSON.stringify(v));

/** 校验编辑后的数据，返回错误文案或空字符串。 */
const checkShape = (v) => {
  if (!v || !Array.isArray(v.metrics) || !Array.isArray(v.charts)) return "metrics / charts";
  for (const m of v.metrics) if (!m || typeof m.label !== "string" || typeof m.value !== "number") return "metrics[].label / value";
  for (const c of v.charts) {
    if (!c || !["line", "bar", "pie", "doughnut"].includes(c.type) || !Array.isArray(c.labels) || !Array.isArray(c.datasets) || !c.datasets.length) return "charts[].type / labels / datasets";
    for (const d of c.datasets) if (!Array.isArray(d.data) || d.data.length !== c.labels.length || d.data.some((x) => typeof x !== "number")) return "datasets[].data";
  }
  return "";
};

const chartConfig = (c) => {
  const round = isRound(c.type);
  const sets = (round ? c.datasets.slice(0, 1) : c.datasets).map((d, k) => {
    const color = LINE_COLORS[k % LINE_COLORS.length];
    if (round) return { label: d.label, data: d.data, backgroundColor: seriesColors(c.labels.length), borderWidth: 2, borderColor: cssVar("--surface") || "#fffdf9" };
    if (c.type === "line") return { label: d.label, data: d.data, borderColor: color, backgroundColor: k === 0 ? color + "22" : "transparent", fill: k === 0, tension: 0.35, pointRadius: 2.5, borderWidth: 2 };
    return { label: d.label, data: d.data, backgroundColor: color, borderRadius: 6, maxBarThickness: 32 };
  });
  return {
    type: c.type,
    data: { labels: c.labels, datasets: sets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: round || sets.length > 1, position: round ? (window.innerWidth < 640 ? "bottom" : "right") : "top", align: "end", labels: { boxWidth: 10, boxHeight: 10 } } },
      scales: round ? {} : { x: { grid: { display: false }, ticks: { maxRotation: 0, autoSkipPadding: 10 } }, y: { beginAtZero: true } },
      ...(c.type === "doughnut" ? { cutout: "62%" } : {}),
    },
  };
};

/** 一个 Chart.js 图表：数据或类型变化时重画，卸载时销毁。 */
function ChartCanvas({ id, chart, className }) {
  const ref = useRef(null);
  const sig = JSON.stringify(chart);
  useEffect(() => {
    if (typeof window.Chart === "undefined" || !ref.current) return;
    const Chart = window.Chart;
    // 图表颜色和字体跟随风格主题
    Chart.defaults.color = cssVar(DARK ? "--color-slate-400" : "--color-slate-500") || "#7b7364";
    Chart.defaults.borderColor = cssVar(DARK ? "--color-slate-800" : "--color-slate-200") || "#e4ded2";
    Chart.defaults.font.family = cssVar("--font-sans") || "ui-sans-serif, system-ui, sans-serif";
    const inst = new Chart(ref.current, chartConfig(chart));
    return () => {
      try {
        inst.destroy();
      } catch (e) {}
    };
  }, [sig]);
  return (
    <div className={"relative " + (className || "h-[260px]")}>
      <canvas id={id} ref={ref} />
    </div>
  );
}

function MetricCard({ m }) {
  let delta = null;
  if (typeof m.delta === "number") {
    const up = m.delta >= 0;
    const good = (m.goodWhen || "up") === "up" ? up : !up;
    delta = (
      <div className="mt-2 flex items-center gap-1 text-xs">
        <span className={"font-semibold " + (m.delta === 0 ? "t-muted" : good ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400")}>
          {(up ? "▲" : "▼") + " " + num(Math.abs(m.delta), 1)}%
        </span>
        <span className="t-faint">{t("vsLast")}</span>
      </div>
    );
  }
  return (
    <div className="card rise min-w-0 p-4 md:p-5">
      <div className="truncate text-xs t-faint">{m.label}</div>
      <div className="mt-1 flex items-baseline gap-1">
        <span className="num truncate text-2xl font-semibold t-strong md:text-3xl">{num(m.value)}</span>
        {m.unit ? <span className="text-sm t-muted">{m.unit}</span> : null}
      </div>
      {delta}
    </div>
  );
}

/** 自动洞察：环比变化最好和最差的指标各一条。 */
function Insights({ metrics }) {
  const ms = metrics.filter((m) => typeof m.delta === "number" && m.delta !== 0).map((m) => ({ m, score: ((m.goodWhen || "up") === "up" ? 1 : -1) * m.delta }));
  if (!ms.length) return null;
  ms.sort((a, b) => b.score - a.score);
  const best = ms[0];
  const worst = ms[ms.length - 1];
  const line = (x, good) => (
    <div className="flex min-w-0 items-center gap-2">
      <span className={"flex h-7 w-7 shrink-0 items-center justify-center rounded-full " + (good ? "bg-emerald-50 text-emerald-600 dark:bg-emerald-500/15" : "bg-rose-50 text-rose-600 dark:bg-rose-500/15")}>{good ? "↗" : "⚠"}</span>
      <span className="min-w-0 truncate t-body">{t(good ? "bestMove" : "watchOut", { m: x.m.label, d: (x.m.delta > 0 ? "▲" : "▼") + num(Math.abs(x.m.delta), 1) + "%" })}</span>
    </div>
  );
  return (
    <section className="card flex flex-col gap-3 py-4 text-sm sm:flex-row sm:items-center sm:gap-8 md:py-4">
      <span className="shrink-0 text-xs font-semibold tracking-wide t-faint uppercase">{t("insights")}</span>
      {best.score > 0 && line(best, true)}
      {worst.score < 0 && line(worst, false)}
    </section>
  );
}

const fmtCell = (col, v) => {
  if (v === undefined || v === null || v === "") return "—";
  if (typeof v !== "number") return String(v);
  if (col.format === "percent") return num(v, 1) + "%";
  if (col.format === "currency") return t("currencySign") + num(v);
  return num(v);
};
const numeric = (c) => !!c.format && c.format !== "text";

function DataTable({ q, setQ, sort, onSort, qRef }) {
  const ql = q.trim().toLowerCase();
  const rows = TABLE.rows.filter((r) => !ql || TABLE.columns.some((c) => String(r[c.key] ?? "").toLowerCase().includes(ql)));
  if (sort.key)
    rows.sort((a, b) => {
      const x = a[sort.key];
      const y = b[sort.key];
      return (typeof x === "number" && typeof y === "number" ? x - y : String(x ?? "").localeCompare(String(y ?? ""), LOC)) * sort.dir;
    });
  const numCols = TABLE.columns.filter(numeric);
  const exportCsv = () => downloadFile(TABLE.title + ".csv", toCsv([TABLE.columns.map((c) => c.label)].concat(TABLE.rows.map((r) => TABLE.columns.map((c) => r[c.key])))));
  return (
    <section className="card min-w-0">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h2 className="min-w-0 flex-1 text-sm font-semibold t-strong">{TABLE.title}</h2>
        <div className="relative w-full sm:w-52">
          <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm t-faint">⌕</span>
          <input id="q" ref={qRef} data-input="q" className="input py-1.5 pl-8" autoComplete="off" placeholder={t("searchPh")} value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <button type="button" data-act="table-csv" className="btn btn-secondary py-1.5" onClick={exportCsv}>↓ CSV</button>
      </div>
      <div className="min-w-0">
        <table className="w-full text-xs sm:text-sm">
          <thead className="text-left text-xs t-faint">
            <tr>
              {TABLE.columns.map((c) => (
                <th key={c.key} className={"py-2 pr-2 font-medium break-words sm:pr-4 sm:whitespace-nowrap " + (numeric(c) ? "text-right" : "")}>
                  <button type="button" data-act="sort" data-key={c.key} onClick={() => onSort(c.key)} className="cursor-pointer hover:text-[var(--p-600)]">
                    {c.label + (sort.key === c.key ? (sort.dir > 0 ? " ▲" : " ▼") : "")}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {rows.map((r, ri) => (
              <tr key={ri}>
                {TABLE.columns.map((c, i) => (
                  <td key={c.key} className={"py-2.5 pr-2 break-words sm:pr-4 sm:whitespace-nowrap " + (numeric(c) ? "text-right tabular-nums " : "") + (i === 0 ? "font-medium t-strong" : "t-body")}>
                    {fmtCell(c, r[c.key])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
          {rows.length > 1 && numCols.length > 0 && (
            <tfoot className="border-t-2 line">
              <tr>
                {TABLE.columns.map((c, i) => {
                  if (i === 0) return <td key={c.key} className="py-2.5 pr-4 text-xs font-semibold t-muted">{t(numCols.some((x) => x.format === "percent") ? "totalAvg" : "total")}</td>;
                  if (!numeric(c)) return <td key={c.key} />;
                  const vs = rows.map((r) => r[c.key]).filter((v) => typeof v === "number");
                  const v = c.format === "percent" ? vs.reduce((s, x) => s + x, 0) / (vs.length || 1) : vs.reduce((s, x) => s + x, 0);
                  return <td key={c.key} className="num py-2.5 pr-2 text-right font-semibold sm:pr-4 sm:whitespace-nowrap t-strong">{fmtCell(c, Math.round(v * 100) / 100)}</td>;
                })}
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      {!rows.length && <EmptyState emoji="🔍" text={t("noMatch")} />}
    </section>
  );
}

/** 表格式编辑器：指标逐项改数值，图表按"行=标签、列=数据系列"编辑；输入框保存字符串，保存时再转数字。 */
function GridEditor({ data, onSave, onJson, onClose }) {
  const [d, setD] = useState(() => {
    const x = deepCopy({ metrics: data.metrics, charts: data.charts });
    x.metrics.forEach((m) => {
      m.value = String(m.value);
      if (typeof m.delta === "number") m.delta = String(m.delta);
    });
    x.charts.forEach((c) => c.datasets.forEach((ds) => (ds.data = ds.data.map(String))));
    return x;
  });
  const [err, setErr] = useState("");
  const edit = (fn) =>
    setD((x) => {
      const y = deepCopy(x);
      fn(y);
      return y;
    });
  const toNum = (v) => (String(v).trim() === "" ? NaN : Number(String(v).trim()));
  const submit = (e) => {
    e.preventDefault();
    const out = deepCopy(d);
    out.metrics.forEach((m) => {
      m.value = toNum(m.value);
      if (m.delta !== undefined) m.delta = toNum(m.delta);
    });
    out.charts.forEach((c) => c.datasets.forEach((ds) => (ds.data = ds.data.map(toNum))));
    const bad = out.metrics.some((m) => !isFinite(m.value) || (m.delta !== undefined && !isFinite(m.delta))) || out.charts.some((c) => c.labels.some((l) => !String(l).trim()) || c.datasets.some((ds) => ds.data.some((x) => !isFinite(x))));
    if (bad) return setErr(t("gridErr"));
    onSave(out);
  };
  const cell = (props, v, cls, onChange) => <input {...props} className={"input px-2 py-1 text-xs " + (cls || "")} value={v} onChange={(e) => onChange(e.target.value)} />;
  return (
    <Modal onClose={onClose} wide>
      <form data-submit="save-grid" className="space-y-5" noValidate onSubmit={submit}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-lg font-semibold t-strong">{t("editTitle")}</h3>
          <button type="button" data-act="edit-json" className="btn btn-ghost py-1 text-xs" onClick={onJson}>{"{ } " + t("jsonMode")}</button>
        </div>
        <div className="space-y-2">
          <div className="text-sm font-semibold t-strong">{t("metricsLabel")}</div>
          <div className="grid gap-2 sm:grid-cols-2">
            {d.metrics.map((m, i) => (
              <div key={i} className="flex items-center gap-2 rounded-xl surface-2 px-3 py-2">
                <span className="min-w-0 flex-1 truncate text-xs t-body">{m.label}</span>
                {cell({ "data-input": "g", "data-m": String(i), "data-f": "value", inputMode: "decimal", "aria-label": m.label }, m.value, "num w-24 text-right", (v) => edit((y) => (y.metrics[i].value = v)))}
                {m.delta !== undefined && (
                  <>
                    {cell({ "data-input": "g", "data-m": String(i), "data-f": "delta", inputMode: "decimal", "aria-label": t("vsLast") }, m.delta, "w-16 text-right", (v) => edit((y) => (y.metrics[i].delta = v)))}
                    <span className="text-xs t-faint">%</span>
                  </>
                )}
              </div>
            ))}
          </div>
        </div>
        {d.charts.map((c, ci) => (
          <div key={ci} className="space-y-2">
            <div className="flex items-center justify-between">
              <div className="text-sm font-semibold t-strong">{c.title}</div>
              <button
                type="button"
                data-act="g-add"
                data-c={ci}
                className="btn btn-ghost py-1 text-xs"
                disabled={c.labels.length >= 31}
                onClick={() =>
                  edit((y) => {
                    const yc = y.charts[ci];
                    yc.labels.push(String(yc.labels.length + 1));
                    yc.datasets.forEach((ds) => ds.data.push("0"));
                  })
                }
              >
                ＋ {t("addRow")}
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="t-faint">
                  <tr>
                    <th className="py-1 pr-2 text-left font-medium">{t("labelCol")}</th>
                    {c.datasets.map((ds, k) => (
                      <th key={k} className="py-1 pr-2 text-right font-medium">{ds.label}</th>
                    ))}
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {c.labels.map((l, r) => (
                    <tr key={r}>
                      <td className="py-0.5 pr-2">{cell({ "data-input": "g", "data-c": String(ci), "data-r": String(r), "data-f": "label", "aria-label": t("labelCol") }, l, "min-w-20", (v) => edit((y) => (y.charts[ci].labels[r] = v)))}</td>
                      {c.datasets.map((ds, k) => (
                        <td key={k} className="py-0.5 pr-2">
                          {cell({ "data-input": "g", "data-c": String(ci), "data-r": String(r), "data-k": String(k), inputMode: "decimal", "aria-label": ds.label }, ds.data[r], "num min-w-16 text-right", (v) => edit((y) => (y.charts[ci].datasets[k].data[r] = v)))}
                        </td>
                      ))}
                      <td>
                        <button
                          type="button"
                          data-act="g-del"
                          data-c={ci}
                          data-r={r}
                          className="icon-btn h-7 w-7"
                          disabled={c.labels.length <= 2}
                          aria-label={t("delete")}
                          onClick={() =>
                            edit((y) => {
                              y.charts[ci].labels.splice(r, 1);
                              y.charts[ci].datasets.forEach((ds) => ds.data.splice(r, 1));
                            })
                          }
                        >
                          ✕
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ))}
        <div id="grid-err" className="err-text" hidden={!err}>{err}</div>
        <div className="flex justify-end gap-2">
          <button type="button" data-act="modal-close" className="btn btn-secondary" onClick={onClose}>{t("cancel")}</button>
          <button type="submit" className="btn btn-primary">{t("save")}</button>
        </div>
      </form>
    </Modal>
  );
}

function JsonEditor({ data, onSave, onClose }) {
  const [text, setText] = useState(() => JSON.stringify({ metrics: data.metrics, charts: data.charts }, null, 2));
  const [err, setErr] = useState("");
  const submit = (e) => {
    e.preventDefault();
    let v;
    try {
      v = JSON.parse(text);
    } catch (ex) {
      return setErr(t("jsonErr", { m: ex.message }));
    }
    const bad = checkShape(v);
    if (bad) return setErr(t("shapeErr", { m: bad }));
    onSave(v);
  };
  return (
    <Modal onClose={onClose} wide>
      <form data-submit="save-data" className="space-y-4" noValidate onSubmit={submit}>
        <h3 className="text-lg font-semibold t-strong">{t("editTitle")}</h3>
        <p className="text-sm t-muted">{t("editHint")}</p>
        <textarea id="json" rows={16} spellCheck={false} className="input font-mono text-xs leading-relaxed" value={text} onChange={(e) => setText(e.target.value)} />
        <div id="json-err" className="err-text" hidden={!err}>{err}</div>
        <div className="flex justify-end gap-2">
          <button type="button" data-act="modal-close" className="btn btn-secondary" onClick={onClose}>{t("cancel")}</button>
          <button type="submit" className="btn btn-primary">{t("save")}</button>
        </div>
      </form>
    </Modal>
  );
}

export default function App() {
  const [data, setDataState] = useState(initData);
  const setData = (next) => {
    save(KEY, next);
    setDataState(next);
  };
  const [types, setTypes] = useState(() => {
    const m = load(META_KEY, null);
    return m && m.base === BASE && m.types ? m.types : {};
  });
  const [sort, setSort] = useState({ key: null, dir: 1 });
  const [q, setQ] = useState("");
  const [modal, setModal] = useState(null); // grid | json | reset | {zoom: i}
  const qRef = useRef(null);

  const typeOf = (c, i) => types[i] || c.type;
  const setType = (i, v) => {
    const next = { ...types, [i]: v };
    setTypes(next);
    save(META_KEY, { base: BASE, types: next });
  };
  const saveEdited = (v) => {
    setData({ version: 1, base: BASE, edited: true, at: Date.now(), metrics: v.metrics, charts: v.charts });
    setModal(null);
    toast(t("saved"));
  };
  const onSort = (k) => setSort((s) => (s.key === k ? { key: k, dir: -s.dir } : { key: k, dir: -1 }));
  const png = (i) => {
    const cv = document.getElementById("chart-" + i);
    if (!cv) return;
    const a = document.createElement("a");
    a.href = cv.toDataURL("image/png");
    a.download = data.charts[i].title + ".png";
    document.body.appendChild(a);
    a.click();
    setTimeout(() => document.body.removeChild(a), 500);
  };

  const n = data.metrics.length;
  const at = data.at ? new Date(data.at) : null;
  const keys = [];
  if (CONFIG.editable) keys.push({ key: "e", label: t("editData"), fn: () => setModal("grid") });
  if (TABLE) keys.push({ key: "/", label: t("searchPh"), fn: () => qRef.current && qRef.current.focus() });
  const zoomI = modal && typeof modal === "object" ? modal.zoom : -1;

  return (
    <Page width="max-w-6xl">
      <Header>
        <div className="flex flex-wrap items-center gap-2">
          <span className="tag tag-primary px-3 py-1">📅 {CONFIG.periodLabel}</span>
          {data.edited && <span className="tag tag-muted">{t("edited")}</span>}
          {CONFIG.editable && (
            <>
              <button type="button" data-act="edit-data" className="btn btn-secondary" onClick={() => setModal("grid")}>✏️ {t("editData")}</button>
              {data.edited && <button type="button" data-act="reset" className="btn btn-ghost" onClick={() => setModal("reset")}>↺ {t("reset")}</button>}
            </>
          )}
        </div>
      </Header>
      <div className={"grid grid-cols-2 gap-3 md:gap-4 " + (n % 3 === 0 ? "lg:grid-cols-3" : n >= 4 ? "lg:grid-cols-4" : "")}>
        {data.metrics.map((m, i) => (
          <MetricCard key={i} m={m} />
        ))}
      </div>
      <Insights metrics={data.metrics} />
      <div className="grid gap-4 md:grid-cols-2">
        {data.charts.map((c, i) => {
          const cur = typeOf(c, i);
          return (
            <section key={i} className={"card min-w-0 " + (c.span === 2 ? "md:col-span-2" : "")}>
              <div className="mb-3 flex items-center gap-2">
                <h2 className="min-w-0 flex-1 truncate text-sm font-semibold t-strong">{c.title}</h2>
                {!isRound(c.type) && (
                  <div className="seg p-0.5">
                    {["line", "bar"].map((k) => (
                      <button key={k} type="button" data-act="ctype" data-i={i} data-v={k} onClick={() => setType(i, k)} className={(cur === k ? "seg-on" : "seg-btn") + " px-2 py-1 text-xs"} aria-label={t(k)}>
                        {k === "line" ? "⌇" : "▥"}
                      </button>
                    ))}
                  </div>
                )}
                <button type="button" data-act="zoom" data-i={i} className="icon-btn h-7 w-7" aria-label={t("zoom")} onClick={() => setModal({ zoom: i })}>⤢</button>
                <button type="button" data-act="png" data-i={i} className="icon-btn h-7 w-7" aria-label={t("png")} onClick={() => png(i)}>↓</button>
              </div>
              <ChartCanvas id={"chart-" + i} chart={{ ...c, type: cur }} />
            </section>
          );
        })}
      </div>
      {TABLE && <DataTable q={q} setQ={setQ} sort={sort} onSort={onSort} qRef={qRef} />}
      {data.edited && at && <p className="text-center text-xs t-faint">{t("updatedAt", { d: fmtDate(at) + " " + pad(at.getHours()) + ":" + pad(at.getMinutes()) })}</p>}
      <Shortcuts keys={keys} />

      {modal === "grid" && <GridEditor data={data} onSave={saveEdited} onJson={() => setModal("json")} onClose={() => setModal(null)} />}
      {modal === "json" && <JsonEditor data={data} onSave={saveEdited} onClose={() => setModal(null)} />}
      {modal === "reset" && (
        <Confirm
          text={t("resetConfirm")}
          okText={t("reset")}
          onClose={() => setModal(null)}
          onOk={() => {
            setData({ version: 1, base: BASE, edited: false, metrics: DEFAULTS.metrics, charts: DEFAULTS.charts });
            toast(t("resetDone"));
          }}
        />
      )}
      {zoomI >= 0 && data.charts[zoomI] && (
        <Modal onClose={() => setModal(null)} wide="max-w-4xl">
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-semibold t-strong">{data.charts[zoomI].title}</h3>
              <button type="button" data-act="modal-close" className="icon-btn" aria-label={t("close")} onClick={() => setModal(null)}>✕</button>
            </div>
            <ChartCanvas id="chart-zoom" chart={{ ...data.charts[zoomI], type: typeOf(data.charts[zoomI], zoomI) }} className="h-[60vh]" />
          </div>
        </Modal>
      )}
    </Page>
  );
}
