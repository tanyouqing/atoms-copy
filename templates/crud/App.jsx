// 通用记录管理模板（React）。一类记录的增删改查：搜索、分组筛选、排序、表格 / 卡片视图、批量操作、CSV 导入导出。
import { useEffect, useRef, useState } from "react";
import { CONFIG, LOC, Confirm, EmptyState, FieldBlock, Header, Modal, Page, Shortcuts, downloadFile, fmtDate, fmtValue, isEmpty, load, makeT, parseCsv, save, toCsv, toast, uid, usePersistent, validateField, validateFields } from "./kit.jsx";

const TID = "crud";
const I18N = {
  "zh-CN": {
    add: "新增{e}", searchPh: "搜索{e}…", allFilter: "全部{f}", sortBy: "排序", table: "表格", cards: "卡片", count: "共 {n} 条", matched: "找到 {n} 条",
    editTitle: "编辑{e}", newTitle: "新增{e}", delConfirm: "确定删除「{t}」吗？此操作无法撤销。", exportCsv: "导出 CSV", importCsv: "导入 CSV", exported: "已导出 {n} 条",
    imported: "已导入 {n} 条", importSkip: "，跳过 {m} 条无效记录", importErr: "没有识别到可导入的记录，请确认第一行是表头", noMatch: "没有找到匹配的{e}", empty: "还没有{e}，点击「新增」添加第一条", newest: "最新添加",
    statTotal: "全部{e}", statSum: "{f}合计", statAvg: "平均{f}", selected: "已选 {n} 条", bulkConfirm: "确定删除选中的 {n} 条{e}吗？", deletedN: "已删除 {n} 条", showMore: "再显示更多（还有 {n} 条）",
    duplicate: "复制一份", copySuffix: "（副本）", createdAt: "添加于 {d}", resetView: "清除筛选", emptyCsv: "也可以用「导入 CSV」一次导入已有表格", keySearch: "搜索", keyView: "切换表格 / 卡片",
  },
  en: {
    add: "New {e}", searchPh: "Search {e}…", allFilter: "All {f}", sortBy: "Sort", table: "Table", cards: "Cards", count: "{n} records", matched: "{n} found",
    editTitle: "Edit {e}", newTitle: "New {e}", delConfirm: "Delete \"{t}\"? This cannot be undone.", exportCsv: "Export CSV", importCsv: "Import CSV", exported: "Exported {n} records",
    imported: "Imported {n} records", importSkip: ", skipped {m} invalid", importErr: "No records found. Make sure the first row is a header", noMatch: "No matching {e}", empty: "No {e} yet. Click New to add one", newest: "Newest",
    statTotal: "All {e}", statSum: "Total {f}", statAvg: "Avg {f}", selected: "{n} selected", bulkConfirm: "Delete {n} selected {e}(s)?", deletedN: "Deleted {n}", showMore: "Show more ({n} left)",
    duplicate: "Duplicate", copySuffix: "(copy)", createdAt: "Added {d}", resetView: "Clear filters", emptyCsv: "Or bring an existing sheet in with Import CSV", keySearch: "Search", keyView: "Toggle table / cards",
  },
};
const t = makeT(I18N);
const KEY = "app:" + TID + ":data";
const META_KEY = "app:" + TID + ":meta";

const FIELDS = Array.isArray(CONFIG.fields) ? CONFIG.fields : [];
const F = (k) => FIELDS.find((f) => f.key === k);
const TITLE = F(CONFIG.titleField) || FIELDS[0];
const SUB = CONFIG.subtitleField ? F(CONFIG.subtitleField) : null;
const SEARCH = (CONFIG.searchFields || []).map(F).filter(Boolean);
const FILTER = CONFIG.filterField && F(CONFIG.filterField) && F(CONFIG.filterField).type === "select" ? F(CONFIG.filterField) : null;
const SORTS = CONFIG.sortOptions && CONFIG.sortOptions.length ? CONFIG.sortOptions : [{ key: "createdAt", label: t("newest"), dir: "desc" }];
const ENT = CONFIG.entity || { singular: "", plural: "" };
const SUM_F = FIELDS.find((f) => f.type === "number");
const AVG_F = FIELDS.find((f) => f.type === "rating");
const PAGE = 30;

const pick = (src) => {
  const v = {};
  FIELDS.forEach((f) => {
    if (src[f.key] !== undefined) v[f.key] = src[f.key];
  });
  return v;
};
const seed = () => (CONFIG.seedRecords || []).map((r, i) => ({ id: uid() + i, createdAt: Date.now() - (10 - i) * 60000, values: pick(r) }));
const loadData = () => {
  const d = load(KEY, null);
  if (d && d.version === 1 && Array.isArray(d.items)) return d;
  const fresh = { version: 1, items: seed() };
  save(KEY, fresh);
  return fresh;
};
const titleOf = (r) => String(r.values[TITLE.key] ?? "");
const vw = () => document.documentElement.clientWidth || window.innerWidth;
/** 表格太挤（窄屏或列多）时自动用卡片视图，避免横向滚动。每列至少约 120px。 */
const tableFits = () => vw() >= 640 && vw() - 120 >= (FIELDS.length + 1) * 120;

function Cell({ f, v }) {
  const text = fmtValue(f, v);
  if (!text) return <span className="t-faint">—</span>;
  if (f.type === "select") return <span className="tag tag-primary">{text}</span>;
  if (f.type === "rating") return <span className="text-amber-400">{text}</span>;
  if (f.type === "url")
    return (
      <a href={text} target="_blank" rel="noopener" className="t-primary hover:underline">
        {text.replace(/^https?:\/\//, "")}
      </a>
    );
  if (f.type === "email")
    return (
      <a href={"mailto:" + text} className="t-primary hover:underline">
        {text}
      </a>
    );
  return <>{text}</>;
}

const Avatar = ({ r, big }) => (
  <div className={"flex shrink-0 items-center justify-center rounded-xl bg-[var(--p-50)] font-display font-semibold text-[var(--p-700)] dark:bg-[var(--p-700)]/30 dark:text-[var(--p-200)] " + (big ? "h-11 w-11 text-xl" : "h-10 w-10 text-lg")}>{titleOf(r).slice(0, 1) || CONFIG.emoji}</div>
);

/** 详情：只读查看全部字段，可编辑、复制、删除。 */
function Detail({ r, onEdit, onDup, onDelete, onClose }) {
  return (
    <Modal onClose={onClose}>
      <div className="space-y-4">
        <div className="flex items-start gap-3">
          <Avatar r={r} big />
          <div className="min-w-0">
            <h3 className="text-lg font-semibold break-words t-strong">{titleOf(r)}</h3>
            <div className="text-xs t-faint">{t("createdAt", { d: fmtDate(new Date(r.createdAt)) })}</div>
          </div>
        </div>
        <dl className="divide-y divide-slate-100 text-sm dark:divide-slate-800">
          {FIELDS.filter((f) => f !== TITLE).map((f) => (
            <div key={f.key} className="grid grid-cols-3 gap-3 py-2">
              <dt className="t-faint">{f.label}</dt>
              <dd className="col-span-2 break-words whitespace-pre-line t-body">
                <Cell f={f} v={r.values[f.key]} />
              </dd>
            </div>
          ))}
        </dl>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" data-act="del" data-id={r.id} className="btn btn-ghost !text-rose-600" onClick={() => onDelete(r.id)}>
            🗑 {t("delete")}
          </button>
          <button type="button" data-act="dup" data-id={r.id} className="btn btn-ghost" onClick={onDup}>
            ⧉ {t("duplicate")}
          </button>
          <div className="ml-auto flex gap-2">
            <button type="button" data-act="modal-close" className="btn btn-secondary" onClick={onClose}>
              {t("close")}
            </button>
            <button type="button" data-act="edit" data-id={r.id} className="btn btn-primary" onClick={onEdit}>
              ✎ {t("edit")}
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
}

function Editor({ r, init, onSave, onDelete, onClose }) {
  const [vals, setVals] = useState(() => ({ ...(r ? r.values : init || {}) }));
  const [errs, setErrs] = useState({});
  const submit = (e) => {
    e.preventDefault();
    const res = validateFields(FIELDS, vals, "e-");
    setErrs(res.errors);
    if (res.ok) onSave(res.values);
  };
  return (
    <Modal onClose={onClose}>
      <form data-submit="save" data-id={r ? r.id : ""} className="space-y-4" noValidate onSubmit={submit}>
        <h3 className="text-lg font-semibold t-strong">{t(r ? "editTitle" : "newTitle", { e: ENT.singular })}</h3>
        {FIELDS.map((f) => (
          <FieldBlock key={f.key} f={f} idp="e-" value={vals[f.key]} error={errs[f.key]} onChange={(v) => setVals((x) => ({ ...x, [f.key]: v }))} />
        ))}
        <div className="flex items-center gap-2 pt-2">
          {r && (
            <button type="button" data-act="del" data-id={r.id} className="btn btn-ghost text-rose-600" onClick={() => onDelete(r.id)}>
              🗑 {t("delete")}
            </button>
          )}
          <div className="ml-auto flex gap-2">
            <button type="button" data-act="modal-close" className="btn btn-secondary" onClick={onClose}>
              {t("cancel")}
            </button>
            <button type="submit" className="btn btn-primary">
              {t("save")}
            </button>
          </div>
        </div>
      </form>
    </Modal>
  );
}

export default function App() {
  const [data, setData] = usePersistent(KEY, loadData);
  const [meta, setMeta] = usePersistent(META_KEY, () => {
    const m = load(META_KEY, null);
    return m && typeof m === "object" ? m : {};
  });
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState("");
  const [col, setCol] = useState(null);
  const [sel, setSel] = useState(() => new Set());
  const [limit, setLimit] = useState(PAGE);
  const [modal, setModal] = useState(null); // { type: "detail" | "edit" | "new" | "bulk", id?, init? }
  const [fits, setFits] = useState(tableFits);
  const fileRef = useRef(null);

  useEffect(() => {
    const onResize = () => setFits(tableFits());
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const items = data.items;
  const setItems = (fn) => setData((d) => ({ ...d, items: fn(d.items) }));
  const find = (id) => items.find((r) => r.id === id);
  const sort = Math.min(Number(meta.sort) || 0, SORTS.length - 1);
  const view = meta.view === "cards" || meta.view === "table" ? meta.view : CONFIG.defaultView === "cards" ? "cards" : "table";
  const mode = view === "table" && !fits ? "cards" : view;

  const all = (() => {
    const qq = q.trim().toLowerCase();
    const list = items.filter((r) => (!qq || SEARCH.some((f) => String(r.values[f.key] ?? "").toLowerCase().includes(qq))) && (!filter || r.values[FILTER.key] === filter));
    const s = col || SORTS[sort];
    const f = F(s.key);
    const numeric = !f || f.type === "number" || f.type === "rating";
    const val = (r) => (s.key === "createdAt" && !f ? r.createdAt : r.values[s.key]);
    return list.slice().sort((a, b) => {
      const x = val(a);
      const y = val(b);
      if (isEmpty(x) && !isEmpty(y)) return 1;
      if (!isEmpty(x) && isEmpty(y)) return -1;
      const c = numeric ? Number(x || 0) - Number(y || 0) : String(x ?? "").localeCompare(String(y ?? ""), LOC, { numeric: true });
      return s.dir === "desc" ? -c : c;
    });
  })();
  const list = all.slice(0, limit);
  const filtered = q || filter;

  const removeMany = (ids) => {
    const before = items.slice();
    setItems((xs) => xs.filter((x) => !ids.includes(x.id)));
    setSel((s) => {
      const n = new Set(s);
      ids.forEach((id) => n.delete(id));
      return n;
    });
    setModal(null);
    toast(t("deletedN", { n: ids.length }), () => setItems(() => before));
  };

  const exportRows = (rows0) => {
    const rows = [FIELDS.map((f) => f.label)].concat(rows0.map((r) => FIELDS.map((f) => (f.type === "checkbox" ? (r.values[f.key] ? t("yes") : t("no")) : r.values[f.key] ?? ""))));
    downloadFile((ENT.plural || CONFIG.title || "records") + ".csv", toCsv(rows));
    toast(t("exported", { n: rows.length - 1 }));
  };

  /** 第一行为表头，按 label 或 key 匹配字段；类型转换后按表单规则校验，不通过的行跳过。 */
  const importCsv = (text) => {
    const rows = parseCsv(text);
    if (rows.length < 2) return toast(t("importErr"));
    const cols = rows[0].map((h) => {
      const k = h.trim().toLowerCase();
      return FIELDS.find((f) => f.label.toLowerCase() === k || f.key.toLowerCase() === k) || null;
    });
    if (!cols.some(Boolean)) return toast(t("importErr"));
    let ok = 0;
    let bad = 0;
    const added = [];
    rows.slice(1).forEach((row) => {
      const v = {};
      cols.forEach((f, i) => {
        if (!f) return;
        const raw = (row[i] ?? "").trim();
        if (f.type === "number" || f.type === "rating") v[f.key] = raw === "" ? "" : f.type === "rating" ? (raw.match(/★/g) || []).length || Number(raw) : Number(raw);
        else if (f.type === "checkbox") v[f.key] = /^(1|true|yes|y|是|✓)$/i.test(raw);
        else v[f.key] = raw;
      });
      if (FIELDS.every((f) => !validateField(f, v[f.key]))) {
        added.push({ id: uid() + ok, createdAt: Date.now() + ok, values: v });
        ok++;
      } else bad++;
    });
    setItems((xs) => xs.concat(added));
    toast(t("imported", { n: ok }) + (bad ? t("importSkip", { m: bad }) : ""));
  };

  const onCsv = (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => importCsv(String(reader.result || ""));
    reader.readAsText(file);
    e.target.value = "";
  };

  const setView = (v) => setMeta((m) => ({ ...m, view: v }));
  const toggleSel = (id, on) =>
    setSel((s) => {
      const n = new Set(s);
      if (on) n.add(id);
      else n.delete(id);
      return n;
    });
  const open = (e, id) => {
    if (e.target.closest("a, input, [data-act=del], [data-act=col-sort]")) return;
    setModal({ type: "detail", id });
  };
  const delOne = (e, id) => {
    e.stopPropagation();
    removeMany([id]);
  };

  const fmtN = (n) => (Math.round(n * 100) / 100).toLocaleString(LOC);
  const box = (label, value) => (
    <div key={label} className="min-w-[6.5rem] rounded-xl surface-2 px-3 py-2">
      <div className="num text-xl font-semibold t-strong">{value}</div>
      <div className="truncate text-xs t-muted">{label}</div>
    </div>
  );
  const ratings = AVG_F ? all.map((r) => Number(r.values[AVG_F.key]) || 0).filter(Boolean) : [];

  const arrow = (f) => (col && col.key === f.key ? (col.dir === "asc" ? " ↑" : " ↓") : "");
  const allOn = list.length > 0 && list.every((r) => sel.has(r.id));

  const tableView = (
    <div className="min-w-0">
      <table className="w-full table-fixed text-sm">
        <thead className="text-left text-xs t-faint">
          <tr>
            <th className="w-8 py-2">
              <input
                type="checkbox"
                data-change="sel-all"
                aria-label="select all"
                className="h-4 w-4 cursor-pointer accent-[var(--p-600)]"
                checked={allOn}
                onChange={(e) =>
                  setSel((s) => {
                    const n = new Set(s);
                    list.forEach((r) => (e.target.checked ? n.add(r.id) : n.delete(r.id)));
                    return n;
                  })
                }
              />
            </th>
            {FIELDS.map((f) => (
              <th key={f.key} className="truncate py-2 pr-4 font-medium">
                <button
                  type="button"
                  data-act="col-sort"
                  data-k={f.key}
                  className="max-w-full cursor-pointer truncate hover:text-[var(--p-600)]"
                  onClick={(e) => {
                    e.stopPropagation();
                    setCol({ key: f.key, dir: col && col.key === f.key && col.dir === "asc" ? "desc" : "asc" });
                  }}
                >
                  {f.label}
                  {arrow(f)}
                </button>
              </th>
            ))}
            <th className="w-10 py-2" />
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
          {list.map((r) => (
            <tr key={r.id} data-act="open" data-id={r.id} onClick={(e) => open(e, r.id)} className={"cursor-pointer transition hover:bg-slate-50 dark:hover:bg-slate-800/50" + (sel.has(r.id) ? " bg-[var(--p-50)]/60 dark:bg-[var(--p-700)]/10" : "")}>
              <td className="py-2.5">
                <input type="checkbox" data-change="sel" data-id={r.id} aria-label="select" className="h-4 w-4 cursor-pointer accent-[var(--p-600)]" checked={sel.has(r.id)} onChange={(e) => toggleSel(r.id, e.target.checked)} />
              </td>
              {FIELDS.map((f) => (
                <td key={f.key} className={"truncate py-2.5 pr-4 " + (f === TITLE ? "font-medium t-strong" : "t-body")}>
                  <Cell f={f} v={r.values[f.key]} />
                </td>
              ))}
              <td className="py-2.5 text-right">
                <button type="button" data-act="del" data-id={r.id} className="icon-btn" aria-label={t("delete")} onClick={(e) => delOne(e, r.id)}>
                  🗑
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  const cardsView = (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {list.map((r) => {
        const rest = FIELDS.filter((f) => f !== TITLE && f !== SUB && !isEmpty(r.values[f.key]) && f.type !== "textarea").slice(0, 4);
        return (
          <div key={r.id} data-act="open" data-id={r.id} onClick={(e) => open(e, r.id)} className="group rise cursor-pointer rounded-2xl border line surface p-4 transition hover:-translate-y-0.5 hover:border-[var(--p-200)] hover:shadow-md">
            <div className="flex items-start gap-3">
              <Avatar r={r} />
              <div className="min-w-0 flex-1">
                <div className="truncate font-semibold t-strong">{titleOf(r)}</div>
                {SUB && !isEmpty(r.values[SUB.key]) && <div className="truncate text-xs t-muted">{fmtValue(SUB, r.values[SUB.key])}</div>}
              </div>
              <button type="button" data-act="del" data-id={r.id} className="icon-btn opacity-60 group-hover:opacity-100" aria-label={t("delete")} onClick={(e) => delOne(e, r.id)}>
                🗑
              </button>
            </div>
            {rest.length > 0 && (
              <dl className="mt-3 space-y-1 border-t line pt-3 text-xs">
                {rest.map((f) => (
                  <div key={f.key} className="flex gap-2">
                    <dt className="w-20 shrink-0 truncate t-faint">{f.label}</dt>
                    <dd className="min-w-0 truncate t-body">
                      <Cell f={f} v={r.values[f.key]} />
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </div>
        );
      })}
    </div>
  );

  const current = modal && modal.id ? find(modal.id) : null;

  return (
    <Page width="max-w-6xl">
      <Header>
        <div className="flex flex-wrap gap-2">
          <button type="button" data-act="import" className="btn btn-secondary" onClick={() => fileRef.current && fileRef.current.click()}>
            ↑ <span className="hidden sm:inline">{t("importCsv")}</span>
          </button>
          <button type="button" data-act="export" className="btn btn-secondary" onClick={() => exportRows(all)}>
            ↓ <span className="hidden sm:inline">{t("exportCsv")}</span>
          </button>
          <button type="button" data-act="new" className="btn btn-primary" onClick={() => setModal({ type: "new" })}>
            ＋ {t("add", { e: ENT.singular })}
          </button>
          <input ref={fileRef} id="csv-file" type="file" accept=".csv,text/csv" className="hidden" data-change="csv" onChange={onCsv} />
        </div>
      </Header>
      <section className="card min-w-0 space-y-4">
        {items.length > 0 && (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2">
              {box(t("statTotal", { e: ENT.plural }), items.length)}
              {SUM_F && box(t("statSum", { f: SUM_F.label }), fmtN(all.reduce((s, r) => s + (Number(r.values[SUM_F.key]) || 0), 0)))}
              {AVG_F && box(t("statAvg", { f: AVG_F.label }), ratings.length ? (ratings.reduce((s, v) => s + v, 0) / ratings.length).toFixed(1) + " ★" : "—")}
            </div>
            {FILTER && (
              <div className="flex flex-wrap items-center gap-1.5">
                {[""].concat(FILTER.options || []).map((o) => {
                  const n = o ? items.filter((r) => r.values[FILTER.key] === o).length : items.length;
                  return (
                    <button
                      key={o}
                      type="button"
                      data-act="chip"
                      data-v={o}
                      onClick={() => {
                        setFilter(o);
                        setLimit(PAGE);
                      }}
                      className={"tag cursor-pointer border transition " + (filter === o ? "border-[var(--p-500)] tag-primary" : "line t-muted hover:border-slate-300")}
                    >
                      {o || t("allFilter", { f: FILTER.label })} <span className="num opacity-70">{n}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
        <div className="flex flex-col gap-3 md:flex-row md:items-center">
          <div className="relative flex-1">
            <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm t-faint">⌕</span>
            <input
              id="q"
              data-input="search"
              className="input pl-8"
              autoComplete="off"
              placeholder={t("searchPh", { e: ENT.singular })}
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setLimit(PAGE);
              }}
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <select
              id="sort"
              data-change="sort"
              className="input w-auto"
              aria-label={t("sortBy")}
              value={col ? -1 : sort}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (v < 0) return;
                setCol(null);
                setMeta((m) => ({ ...m, sort: v || 0 }));
              }}
            >
              {col && (
                <option value={-1}>
                  ↕ {F(col.key).label}
                  {col.dir === "asc" ? " ↑" : " ↓"}
                </option>
              )}
              {SORTS.map((s, i) => (
                <option key={i} value={i}>
                  ↕ {s.label}
                </option>
              ))}
            </select>
            {fits && (
              <div className="seg">
                {[
                  ["table", "☰ " + t("table")],
                  ["cards", "▦ " + t("cards")],
                ].map(([v, l]) => (
                  <button key={v} type="button" data-act="view" data-v={v} className={view === v ? "seg-on" : "seg-btn"} onClick={() => setView(v)}>
                    {l}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
        {sel.size > 0 && (
          <div className="flex flex-wrap items-center gap-2 rounded-xl bg-[var(--p-50)] px-3 py-2 text-sm text-[var(--p-700)] dark:bg-[var(--p-700)]/25 dark:text-[var(--p-200)]">
            <span className="font-medium">{t("selected", { n: sel.size })}</span>
            <span className="flex-1" />
            <button type="button" data-act="bulk-export" className="btn btn-ghost py-1" onClick={() => exportRows(items.filter((r) => sel.has(r.id)))}>
              ↓ {t("exportCsv")}
            </button>
            <button type="button" data-act="bulk-del" className="btn btn-ghost py-1 !text-rose-600" onClick={() => setModal({ type: "bulk" })}>
              🗑 {t("delete")}
            </button>
            <button type="button" data-act="bulk-clear" className="btn btn-ghost py-1" onClick={() => setSel(new Set())}>
              {t("cancel")}
            </button>
          </div>
        )}
        <div className="text-xs t-faint">{filtered ? t("matched", { n: all.length }) + " · " + t("count", { n: items.length }) : t("count", { n: items.length })}</div>
        {!items.length ? (
          <EmptyState emoji={CONFIG.emoji} text={t("empty", { e: ENT.singular })}>
            <button type="button" data-act="new" className="btn btn-primary mt-4" onClick={() => setModal({ type: "new" })}>
              ＋ {t("add", { e: ENT.singular })}
            </button>
            <p className="mt-3 text-xs t-faint">{t("emptyCsv")}</p>
          </EmptyState>
        ) : !list.length ? (
          <EmptyState emoji="🔍" text={t("noMatch", { e: ENT.singular })}>
            <button
              type="button"
              data-act="reset"
              className="btn btn-secondary mt-4"
              onClick={() => {
                setQ("");
                setFilter("");
              }}
            >
              {t("resetView")}
            </button>
          </EmptyState>
        ) : (
          <>
            {mode === "cards" ? cardsView : tableView}
            {all.length > list.length && (
              <div className="text-center">
                <button type="button" data-act="more" className="btn btn-secondary" onClick={() => setLimit((n) => n + PAGE)}>
                  {t("showMore", { n: all.length - list.length })}
                </button>
              </div>
            )}
          </>
        )}
      </section>
      <Shortcuts
        keys={[
          { key: "n", label: t("add", { e: ENT.singular }), fn: () => setModal({ type: "new" }) },
          { key: "/", label: t("keySearch"), fn: () => document.getElementById("q").focus() },
          { key: "v", label: t("keyView"), fn: () => setView(view === "table" ? "cards" : "table") },
        ]}
      />
      {modal && modal.type === "detail" && current && (
        <Detail
          r={current}
          onClose={() => setModal(null)}
          onDelete={(id) => removeMany([id])}
          onEdit={() => setModal({ type: "edit", id: current.id })}
          onDup={() => {
            const v = Object.assign({}, current.values);
            v[TITLE.key] = (titleOf(current) + " " + t("copySuffix")).slice(0, 60);
            setModal({ type: "new", init: v });
          }}
        />
      )}
      {modal && (modal.type === "new" || (modal.type === "edit" && current)) && (
        <Editor
          key={modal.type + (modal.id || "")}
          r={modal.type === "edit" ? current : null}
          init={modal.init}
          onClose={() => setModal(null)}
          onDelete={(id) => removeMany([id])}
          onSave={(vals) => {
            if (modal.type === "edit") setItems((xs) => xs.map((x) => (x.id === current.id ? { ...x, values: vals } : x)));
            else setItems((xs) => xs.concat([{ id: uid(), createdAt: Date.now(), values: vals }]));
            setModal(null);
            toast(t(modal.type === "edit" ? "saved" : "added"));
          }}
        />
      )}
      {modal && modal.type === "bulk" && <Confirm text={t("bulkConfirm", { n: sel.size, e: ENT.singular })} onOk={() => removeMany(Array.from(sel))} onClose={() => setModal(null)} />}
    </Page>
  );
}
