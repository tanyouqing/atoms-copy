// 表单模板（React）。字段校验、草稿自动保存、可选一题一页、提交成功页、收集结果的列表 / 统计 / 搜索 / 详情 / 删除撤销 / 导出 CSV。
import { useEffect, useState } from "react";
import { CONFIG, EmptyState, FieldBlock, Header, LOC, Modal, Page, Shortcuts, addDays, coerceValues, downloadFile, fmtDate, fmtValue, isEmpty, load, makeT, pad, save, toCsv, today, toast, uid, validateField, validateFields } from "./kit.jsx";

const TID = "form";
const I18N = {
  "zh-CN": {
    fill: "填写", collected: "{title}（{n}）", again: "再填一份", submitted: "已提交", exportCsv: "导出 CSV", exported: "已导出 CSV",
    submittedAt: "提交时间", actions: "操作", noResponses: "还没有收到提交", delConfirm: "确定删除这条提交吗？", requiredHint: "带 * 的为必填项",
    fixErrors: "请检查标红的项目", total: "共 {n} 份", backToForm: "返回填写",
    stepOf: "第 {i} / {n} 题", next: "下一题", back: "上一题", filled: "已填写 {n} / {total} 项", draftHint: "填写内容会自动保存为草稿", yourAnswers: "查看我提交的内容",
    tabList: "列表", tabStats: "统计", searchPh: "搜索提交内容", noMatch: "没有匹配的提交", answered: "{n} 人作答", avgOf: "平均分 · {n} 人评分", avg: "平均", min: "最小", max: "最大",
    last7: "最近 7 天提交", totalShort: "份", detailTitle: "提交详情",
  },
  en: {
    fill: "Fill in", collected: "{title} ({n})", again: "Submit another response", submitted: "Submitted", exportCsv: "Export CSV", exported: "CSV exported",
    submittedAt: "Submitted at", actions: "Actions", noResponses: "No responses yet", delConfirm: "Delete this response?", requiredHint: "Fields marked * are required",
    fixErrors: "Please fix the highlighted fields", total: "{n} responses", backToForm: "Back to form",
    stepOf: "Question {i} of {n}", next: "Next", back: "Back", filled: "{n} of {total} answered", draftHint: "Your answers are saved as a draft", yourAnswers: "Review my answers",
    tabList: "List", tabStats: "Summary", searchPh: "Search responses", noMatch: "No matching responses", answered: "{n} answered", avgOf: "average · {n} ratings", avg: "Average", min: "Min", max: "Max",
    last7: "Last 7 days", totalShort: "total", detailTitle: "Response details",
  },
};
const t = makeT(I18N);
const KEY = "app:" + TID + ":data";
const META_KEY = "app:" + TID + ":meta";

const FIELDS = Array.isArray(CONFIG.fields) ? CONFIG.fields : [];
const ADMIN = CONFIG.adminView || { enabled: false, title: "", exportCsv: false };
const STEPPED = !!CONFIG.stepByStep && FIELDS.length > 1;
const fmtTime = (ts) => {
  const d = new Date(ts);
  return fmtDate(d) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
};
const answered = (f, v) => !isEmpty(v) && v !== false && !(f.type === "rating" && !v);
const filledCount = (vals) => FIELDS.filter((f) => answered(f, vals[f.key])).length;

const seed = () =>
  (CONFIG.seedResponses || []).map((r, i, arr) => {
    const values = {};
    FIELDS.forEach((f) => {
      if (r[f.key] !== undefined) values[f.key] = r[f.key];
    });
    // 示例提交分布在最近几天
    const ts = Date.now() - (arr.length - i) * 86400000 * 0.7 - i * 3600000;
    return { id: uid() + i, submittedAt: Math.round(ts), values };
  });
const loadData = () => {
  const d = load(KEY, null);
  if (d && d.version === 1 && Array.isArray(d.items)) return d;
  const fresh = { version: 1, items: seed() };
  save(KEY, fresh);
  return fresh;
};
const loadMeta = () => {
  const m = load(META_KEY, null);
  return m && typeof m === "object" ? m : {};
};

/** 窗口宽度够放下整张表时用表格，否则用卡片列表。 */
const fitsTable = () => {
  const w = document.documentElement.clientWidth || window.innerWidth;
  return w >= 640 && w - 160 >= (FIELDS.length + 1) * 120;
};
function useFitsTable() {
  const [fits, setFits] = useState(fitsTable);
  useEffect(() => {
    const onResize = () => setFits(fitsTable());
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return fits;
}

function ProgressBar({ pct, label }) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-xs t-faint">
        <span id="fill-label">{label}</span>
        <span id="fill-pct" className="num">{pct}%</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
        <div id="fill-bar" className="h-full rounded-full bg-[var(--p-500)] transition-all duration-300" style={{ width: pct + "%" }} />
      </div>
    </div>
  );
}

function Bar({ label, count, total }) {
  const pct = total ? Math.round((count / total) * 100) : 0;
  return (
    <li>
      <div className="flex items-center justify-between gap-3 text-sm">
        <span className="min-w-0 truncate t-body">{label}</span>
        <span className="num shrink-0 t-strong">
          {count} <span className="text-xs t-faint">{pct}%</span>
        </span>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
        <div className="h-full rounded-full bg-[var(--p-500)]" style={{ width: pct + "%" }} />
      </div>
    </li>
  );
}

/** 单个字段的汇总：选择题看分布，评分看均值，数字看均值/最小/最大，文本看最近的回答。 */
function FieldStats({ f, items }) {
  const vals = items.map((r) => r.values[f.key]).filter((v) => !isEmpty(v));
  const total = items.length;
  let body;
  if (f.type === "select") {
    const opts = (f.options || []).slice();
    vals.forEach((v) => {
      if (!opts.includes(String(v))) opts.push(String(v));
    });
    body = (
      <ul className="space-y-2.5">
        {opts.map((o) => (
          <Bar key={o} label={o} count={vals.filter((v) => String(v) === o).length} total={vals.length} />
        ))}
      </ul>
    );
  } else if (f.type === "checkbox") {
    const yes = vals.filter((v) => v === true || v === "true").length;
    body = (
      <ul className="space-y-2.5">
        <Bar label={t("yes")} count={yes} total={total} />
        <Bar label={t("no")} count={total - yes} total={total} />
      </ul>
    );
  } else if (f.type === "rating") {
    const nums = vals.map(Number).filter((v) => v > 0);
    const avg = nums.length ? (nums.reduce((s, v) => s + v, 0) / nums.length).toFixed(1) : "—";
    body = (
      <>
        <div className="mb-3 flex items-baseline gap-2">
          <span className="num text-3xl font-semibold t-strong">{avg}</span>
          <span className="text-amber-400">★</span>
          <span className="text-xs t-faint">{t("avgOf", { n: nums.length })}</span>
        </div>
        <ul className="space-y-2">
          {[5, 4, 3, 2, 1].map((s) => (
            <Bar key={s} label={"★".repeat(s)} count={nums.filter((v) => v === s).length} total={nums.length} />
          ))}
        </ul>
      </>
    );
  } else if (f.type === "number") {
    const nums = vals.map(Number).filter((v) => !isNaN(v));
    const fmt = (v) => (Math.round(v * 100) / 100).toLocaleString(LOC);
    const cells = [
      ["avg", nums.reduce((s, v) => s + v, 0) / (nums.length || 1)],
      ["min", Math.min.apply(null, nums)],
      ["max", Math.max.apply(null, nums)],
    ];
    body = (
      <div className="grid grid-cols-3 gap-2">
        {cells.map(([l, v]) => (
          <div key={l} className="rounded-xl surface-2 px-3 py-2">
            <div className="num text-lg font-semibold t-strong">{nums.length ? fmt(v) : "—"}</div>
            <div className="text-xs t-muted">{t(l)}</div>
          </div>
        ))}
      </div>
    );
  } else {
    const recent = items.slice().sort((a, b) => b.submittedAt - a.submittedAt).map((r) => r.values[f.key]).filter((v) => !isEmpty(v)).slice(0, 3);
    body = recent.length ? (
      <ul className="space-y-1.5 text-sm t-body">
        {recent.map((v, i) => (
          <li key={i} className="truncate rounded-lg surface-2 px-3 py-1.5">{fmtValue(f, v)}</li>
        ))}
      </ul>
    ) : (
      <p className="text-sm t-faint">—</p>
    );
  }
  return (
    <section className="card min-w-0 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="truncate text-sm font-semibold t-strong">{f.label}</h3>
        <span className="shrink-0 text-xs t-faint">{t("answered", { n: vals.length })}</span>
      </div>
      {body}
    </section>
  );
}

function Trend({ items }) {
  const days = Array.from({ length: 7 }, (_, k) => addDays(today(), k - 6));
  const counts = days.map((d) => items.filter((r) => fmtDate(new Date(r.submittedAt)) === d).length);
  const max = Math.max(1, ...counts);
  return (
    <section className="card space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold t-strong">{t("last7")}</h3>
        <span className="num text-2xl font-semibold t-strong">
          {items.length} <span className="font-sans text-xs font-normal t-faint">{t("totalShort")}</span>
        </span>
      </div>
      <div className="flex h-24 items-end gap-2">
        {counts.map((c, i) => (
          <div key={days[i]} className="flex flex-1 flex-col items-center gap-1">
            <span className="text-[10px] t-faint">{c || ""}</span>
            <div className="w-full rounded-md bg-[var(--p-500)]" style={{ height: Math.max(3, (c / max) * 64) + "px", opacity: c ? 1 : 0.25 }} />
            <span className="text-[10px] t-faint">{days[i].slice(5)}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

function Recap({ vals }) {
  return (
    <details className="mx-auto mt-6 max-w-md rounded-xl surface-2 px-4 py-3 text-left">
      <summary className="cursor-pointer text-sm font-medium t-body">{t("yourAnswers")}</summary>
      <dl className="mt-3 space-y-2 text-sm">
        {FIELDS.map((f) => (
          <div key={f.key} className="flex gap-3">
            <dt className="w-28 shrink-0 t-faint">{f.label}</dt>
            <dd className="min-w-0 break-words t-body">{fmtValue(f, vals[f.key]) || "—"}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

function Detail({ r, onDelete, onClose }) {
  return (
    <Modal onClose={onClose}>
      <div className="space-y-4">
        <div>
          <div className="text-lg font-semibold t-strong">{t("detailTitle")}</div>
          <div className="text-xs t-faint">{fmtTime(r.submittedAt)}</div>
        </div>
        <dl className="divide-y divide-slate-100 text-sm dark:divide-slate-800">
          {FIELDS.map((f) => (
            <div key={f.key} className="grid grid-cols-3 gap-3 py-2">
              <dt className="t-faint">{f.label}</dt>
              <dd className="col-span-2 break-words whitespace-pre-line t-body">{fmtValue(f, r.values[f.key]) || "—"}</dd>
            </div>
          ))}
        </dl>
        <div className="flex justify-between gap-2">
          <button type="button" className="btn btn-ghost !text-rose-600" data-act="del" data-id={r.id} onClick={onDelete}>🗑 {t("delete")}</button>
          <button type="button" className="btn btn-secondary" data-act="modal-close" onClick={onClose}>{t("close")}</button>
        </div>
      </div>
    </Modal>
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
  const [meta, setMetaState] = useState(loadMeta);
  const setMeta = (patch) =>
    setMetaState((m) => {
      const next = { ...m, ...patch };
      Object.keys(next).forEach((k) => next[k] === undefined && delete next[k]);
      save(META_KEY, next);
      return next;
    });
  const view = meta.view === "admin" && ADMIN.enabled ? "admin" : "form";
  const tab = meta.tab || "list";
  const [done, setDone] = useState(() => !CONFIG.allowMultiple && !!meta.submitted);
  const [last, setLast] = useState(null);
  const [step, setStep] = useState(0);
  const [errors, setErrors] = useState({});
  const [q, setQ] = useState("");
  const [detail, setDetail] = useState(null);
  const fits = useFitsTable();
  const draft = meta.draft && typeof meta.draft === "object" ? meta.draft : {};

  /** 草稿：输入时实时保存。 */
  const setField = (key, v) => {
    setMeta({ draft: { ...draft, [key]: v } });
    if (errors[key]) setErrors((e) => ({ ...e, [key]: "" }));
  };
  const goView = (v) => setMeta({ view: v });
  const focusFirst = () =>
    setTimeout(() => {
      const n = document.querySelector("#main-form input:not([type=hidden]), #main-form textarea, #main-form select");
      if (n) n.focus();
    }, 0);

  const submit = (e) => {
    e.preventDefault();
    if (STEPPED) {
      const f = FIELDS[step];
      const one = validateFields([f], draft, "f-");
      setErrors(one.errors);
      if (!one.ok) return;
      if (step < FIELDS.length - 1) {
        setStep(step + 1);
        focusFirst();
        return;
      }
      const vals = coerceValues(FIELDS, draft);
      const bad = FIELDS.findIndex((x) => validateField(x, vals[x.key]));
      if (bad >= 0) {
        setStep(bad);
        setErrors({ [FIELDS[bad].key]: validateField(FIELDS[bad], vals[FIELDS[bad].key]) });
        return;
      }
      return finish(vals);
    }
    const r = validateFields(FIELDS, draft, "f-");
    setErrors(r.errors);
    if (!r.ok) {
      toast(t("fixErrors"));
      return;
    }
    finish(r.values);
  };
  const finish = (vals) => {
    setItems((xs) => xs.concat([{ id: uid(), submittedAt: Date.now(), values: vals }]));
    setMeta({ draft: undefined, submitted: CONFIG.allowMultiple ? meta.submitted : true });
    setDone(true);
    setLast(vals);
    setErrors({});
    window.scrollTo(0, 0);
    toast(CONFIG.successTitle);
  };
  const again = () => {
    setDone(false);
    setStep(0);
    setLast(null);
    window.scrollTo(0, 0);
  };
  const del = (r) => {
    setDetail(null);
    const idx = items.findIndex((x) => x.id === r.id);
    if (idx < 0) return;
    setItems((xs) => xs.filter((x) => x.id !== r.id));
    toast(t("deleted"), () =>
      setItems((xs) => {
        const next = xs.slice();
        next.splice(Math.min(idx, next.length), 0, r);
        return next;
      })
    );
  };
  const exportCsv = () => {
    const rows = [FIELDS.map((f) => f.label).concat(t("submittedAt"))].concat(
      items.map((r) => FIELDS.map((f) => (f.type === "checkbox" ? (r.values[f.key] ? t("yes") : t("no")) : r.values[f.key] ?? "")).concat(fmtTime(r.submittedAt)))
    );
    downloadFile((CONFIG.title || "form") + ".csv", toCsv(rows));
    toast(t("exported"));
  };

  // ---- 填写页 ----
  const formView = () => {
    if (done)
      return (
        <section className="card rise py-12 text-center">
          <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-[var(--p-50)] text-3xl dark:bg-[var(--p-700)]/30">✅</div>
          <h2 className="mt-4 font-display text-2xl font-semibold t-strong">{CONFIG.successTitle}</h2>
          <p className="mx-auto mt-2 max-w-md text-sm t-body">{CONFIG.successText}</p>
          {last && <Recap vals={last} />}
          {CONFIG.allowMultiple ? (
            <button type="button" data-act="again" className="btn btn-primary mt-6" onClick={again}>📝 {t("again")}</button>
          ) : (
            <div className="mt-6">
              <span className="tag tag-primary">{t("submitted")}</span>
            </div>
          )}
        </section>
      );
    const intro = CONFIG.intro ? <p className="text-sm leading-relaxed whitespace-pre-line t-body">{CONFIG.intro}</p> : null;
    if (STEPPED) {
      const i = Math.min(step, FIELDS.length - 1);
      const isLast = i === FIELDS.length - 1;
      const f = FIELDS[i];
      return (
        <section className="card space-y-6">
          {i === 0 && intro}
          <ProgressBar pct={Math.round((i / FIELDS.length) * 100)} label={t("stepOf", { i: i + 1, n: FIELDS.length })} />
          <form id="main-form" key={i} data-submit="submit" className="rise space-y-5" noValidate onSubmit={submit}>
            <div className="text-base">
              <FieldBlock f={f} value={draft[f.key]} onChange={(v) => setField(f.key, v)} idp="f-" error={errors[f.key]} />
            </div>
            <div className="flex items-center justify-between gap-3 border-t line pt-5">
              {i > 0 ? (
                <button type="button" data-act="step-back" className="btn btn-secondary" onClick={() => setStep(Math.max(0, i - 1))}>← {t("back")}</button>
              ) : (
                <span />
              )}
              <button type="submit" className="btn btn-primary px-6">{isLast ? CONFIG.submitText : t("next") + " →"}</button>
            </div>
          </form>
        </section>
      );
    }
    const n = filledCount(coerceValues(FIELDS, draft));
    const hasReq = FIELDS.some((f) => f.required);
    return (
      <section className="card space-y-6">
        {intro}
        {FIELDS.length > 3 && <ProgressBar pct={Math.round((n / FIELDS.length) * 100)} label={t("filled", { n, total: FIELDS.length })} />}
        <form id="main-form" data-submit="submit" className="space-y-5" noValidate onSubmit={submit}>
          {FIELDS.map((f) => (
            <FieldBlock key={f.key} f={f} value={draft[f.key]} onChange={(v) => setField(f.key, v)} idp="f-" error={errors[f.key]} />
          ))}
          <div className="flex flex-col-reverse items-stretch gap-3 border-t line pt-5 sm:flex-row sm:items-center sm:justify-between">
            <span className="text-xs t-faint">{(hasReq ? t("requiredHint") + " · " : "") + t("draftHint")}</span>
            <button type="submit" className="btn btn-primary px-6">{CONFIG.submitText}</button>
          </div>
        </form>
      </section>
    );
  };

  // ---- 已收集 ----
  const adminView = () => {
    const all = items.slice().sort((a, b) => b.submittedAt - a.submittedAt);
    const ql = q.trim().toLowerCase();
    const rows = ql ? all.filter((r) => FIELDS.some((f) => String(fmtValue(f, r.values[f.key])).toLowerCase().includes(ql))) : all;
    const head = (
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold t-strong">{ADMIN.title}</h2>
          <p className="text-xs t-faint">{t("total", { n: all.length })}</p>
        </div>
        <div className="flex items-center gap-2">
          {all.length > 0 && (
            <div className="seg">
              {[["list", t("tabList")], ["stats", t("tabStats")]].map(([v, l]) => (
                <button key={v} type="button" data-act="tab" data-v={v} onClick={() => setMeta({ tab: v })} className={tab === v ? "seg-on" : "seg-btn"}>{l}</button>
              ))}
            </div>
          )}
          {ADMIN.exportCsv && all.length > 0 && (
            <button type="button" data-act="export" className="btn btn-secondary" onClick={exportCsv}>
              ↓ <span className="hidden sm:inline">{t("exportCsv")}</span>
            </button>
          )}
        </div>
      </div>
    );
    if (!all.length)
      return (
        <section className="card space-y-4">
          {head}
          <EmptyState emoji="📭" text={t("noResponses")}>
            <button type="button" data-act="view" data-v="form" className="btn btn-primary mt-4" onClick={() => goView("form")}>{t("backToForm")}</button>
          </EmptyState>
        </section>
      );
    if (tab === "stats")
      return (
        <>
          <section className="card">{head}</section>
          <div className="space-y-4">
            <Trend items={items} />
            <div className="grid gap-4 md:grid-cols-2">
              {FIELDS.map((f) => (
                <FieldStats key={f.key} f={f} items={items} />
              ))}
            </div>
          </div>
        </>
      );
    const cell = (f, r) => fmtValue(f, r.values[f.key]) || <span className="t-faint">—</span>;
    const delBtn = (r, cls) => (
      <button type="button" data-act="del" data-id={r.id} className={"icon-btn " + (cls || "")} aria-label={t("delete")} onClick={(e) => { e.stopPropagation(); del(r); }}>🗑</button>
    );
    let table;
    if (!rows.length) table = <EmptyState emoji="🔍" text={t("noMatch")} />;
    else if (!fits)
      table = (
        <ul className="space-y-2">
          {rows.map((r) => (
            <li key={r.id} data-act="detail" data-id={r.id} onClick={() => setDetail(r)} className="flex cursor-pointer items-start gap-3 rounded-xl border line p-3 transition hover:bg-slate-50 dark:hover:bg-slate-800/50">
              <div className="min-w-0 flex-1 space-y-1 text-sm">
                {FIELDS.slice(0, 3).map((f, i) => (
                  <div key={f.key} className="flex gap-2">
                    <span className="w-20 shrink-0 truncate text-xs t-faint">{f.label}</span>
                    <span className={"min-w-0 truncate " + (i ? "t-body" : "font-medium t-strong")}>{cell(f, r)}</span>
                  </div>
                ))}
                <div className="text-xs t-faint">{fmtTime(r.submittedAt)}</div>
              </div>
              {delBtn(r, "shrink-0")}
            </li>
          ))}
        </ul>
      );
    else
      table = (
        <div className="min-w-0">
          <table className="w-full table-fixed text-sm">
            <thead className="text-left text-xs t-faint">
              <tr>
                {FIELDS.map((f) => (
                  <th key={f.key} className="truncate py-2 pr-4 font-medium">{f.label}</th>
                ))}
                <th className="w-36 py-2 pr-4 font-medium">{t("submittedAt")}</th>
                <th className="w-10 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {rows.map((r) => (
                <tr key={r.id} data-act="detail" data-id={r.id} onClick={() => setDetail(r)} className="cursor-pointer transition hover:bg-slate-50 dark:hover:bg-slate-800/50">
                  {FIELDS.map((f) => (
                    <td key={f.key} className="truncate py-2.5 pr-4 t-body" title={fmtValue(f, r.values[f.key])}>{cell(f, r)}</td>
                  ))}
                  <td className="truncate py-2.5 pr-4 text-xs t-faint">{fmtTime(r.submittedAt)}</td>
                  <td className="py-2.5 text-right">{delBtn(r)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    return (
      <section className="card min-w-0 space-y-4">
        {head}
        <div className="relative">
          <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm t-faint">⌕</span>
          <input id="q" data-input="q" className="input pl-8" autoComplete="off" placeholder={t("searchPh")} value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        {table}
      </section>
    );
  };

  const keys = ADMIN.enabled
    ? [
        { key: "f", label: t("fill"), fn: () => goView("form") },
        { key: "a", label: ADMIN.title, fn: () => goView("admin") },
        {
          key: "/",
          label: t("searchPh"),
          fn: () => {
            if (view !== "admin" || tab !== "list") setMeta({ view: "admin", tab: "list" });
            setTimeout(() => {
              const el = document.getElementById("q");
              if (el) el.focus();
            }, 0);
          },
        },
      ]
    : [];

  return (
    <Page>
      <Header>
        {ADMIN.enabled && (
          <div className="seg">
            {[["form", t("fill")], ["admin", t("collected", { title: ADMIN.title, n: items.length })]].map(([v, label]) => (
              <button key={v} type="button" data-act="view" data-v={v} onClick={() => goView(v)} className={view === v ? "seg-on" : "seg-btn"}>{label}</button>
            ))}
          </div>
        )}
      </Header>
      {view === "admin" ? adminView() : formView()}
      <Shortcuts keys={keys} />
      {detail && <Detail r={detail} onDelete={() => del(detail)} onClose={() => setDetail(null)} />}
    </Page>
  );
}
