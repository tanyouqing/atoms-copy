// 待办清单模板（React）。三种模式：task 任务 / habit 习惯打卡 / checklist 勾选清单。界面由 APP_CONFIG 驱动。
import { useState } from "react";
import { CONFIG, LOC, Confirm, EmptyState, FieldBlock, Header, Modal, Page, Shortcuts, addDays, chip, fmtDate, fmtValue, load, makeT, parseDate, save, today, toast, uid, usePersistent, validateFields } from "./kit.jsx";

const TID = "todo";
const I18N = {
  "zh-CN": {
    addPh: "添加{noun}，回车保存", more: "更多选项", less: "收起", all: "全部", active: "未完成", completed: "已完成",
    clearDone: "清除已完成（{n}）", clearConfirm: "确定清除 {n} 条已完成的{noun}吗？", cleared: "已清除",
    progress: "已完成 {done}/{total}", habitProgress: "今日已打卡 {done}/{total}", streak: "连续 {n} 天", noStreak: "今天开始打卡吧",
    dueDate: "截止日期", priority: "优先级", category: "分类", high: "高", medium: "中", low: "低", none: "无",
    overdue: "已逾期", dueToday: "今天到期", delConfirm: "确定删除「{title}」吗？", noMatch: "没有符合条件的{noun}",
    addFirst: "添加第一条", checkedIn: "打卡成功", unchecked: "已取消打卡", editHint: "点击编辑", total: "共 {n} 条",
    week: ["日", "一", "二", "三", "四", "五", "六"],
    searchPh: "搜索{noun}…", sortBy: "排序", sort_smart: "智能排序", sort_due: "按截止日期", sort_priority: "按优先级", sort_newest: "最新添加", sort_title: "按名称",
    statToday: "今日打卡", statBest: "最长连续", stat30: "近 30 天完成率", statNow: "当前连续", statTotal: "累计打卡", daysN: "{n} 天", timesN: "{n} 次",
    history: "打卡记录", details: "详情", editTitle: "编辑{noun}", titleLabel: "标题", note: "备注", notePh: "补充说明、链接或下一步…", createdAt: "创建于 {d}",
    habitHint: "点格子可以补打卡或取消，未来日期不可打卡。", deletedOne: "已删除「{title}」", shown: "显示 {n} / {total} 条", resetView: "清除筛选",
    allDone: "全部完成，干得漂亮 🎉", keyAdd: "新建{noun}", keySearch: "搜索", keyFilter: "只看{f}",
  },
  en: {
    addPh: "Add a {noun} and press Enter", more: "More options", less: "Less", all: "All", active: "Active", completed: "Done",
    clearDone: "Clear completed ({n})", clearConfirm: "Clear {n} completed {noun}(s)?", cleared: "Cleared",
    progress: "{done}/{total} done", habitProgress: "{done}/{total} checked in today", streak: "{n}-day streak", noStreak: "Start today",
    dueDate: "Due date", priority: "Priority", category: "Category", high: "High", medium: "Medium", low: "Low", none: "None",
    overdue: "Overdue", dueToday: "Due today", delConfirm: "Delete \"{title}\"?", noMatch: "No matching {noun}",
    addFirst: "Add the first one", checkedIn: "Checked in", unchecked: "Check-in removed", editHint: "Click to edit", total: "{n} total",
    week: ["S", "M", "T", "W", "T", "F", "S"],
    searchPh: "Search {noun}s…", sortBy: "Sort", sort_smart: "Smart order", sort_due: "Due date", sort_priority: "Priority", sort_newest: "Newest", sort_title: "Name",
    statToday: "Checked in today", statBest: "Best streak", stat30: "30-day rate", statNow: "Current streak", statTotal: "Total check-ins", daysN: "{n} d", timesN: "{n}",
    history: "History", details: "Details", editTitle: "Edit {noun}", titleLabel: "Title", note: "Notes", notePh: "Details, links or next steps…", createdAt: "Created {d}",
    habitHint: "Tap a day to add or remove a check-in. Future days are locked.", deletedOne: "Deleted \"{title}\"", shown: "Showing {n} of {total}", resetView: "Clear filters",
    allDone: "All done, nice work 🎉", keyAdd: "New {noun}", keySearch: "Search", keyFilter: "Show {f}",
  },
};
const t = makeT(I18N);
const L = t.L;
const KEY = "app:" + TID + ":data";
const META_KEY = "app:" + TID + ":meta";

const MODE = ["task", "habit", "checklist"].includes(CONFIG.mode) ? CONFIG.mode : "task";
const CATS = Array.isArray(CONFIG.categories) ? CONFIG.categories : [];
const EXTRA = MODE === "task" && Array.isArray(CONFIG.extraFields) ? CONFIG.extraFields : [];
const FEAT = CONFIG.features || {};
const USE_DUE = MODE === "task" && !!FEAT.dueDate;
const USE_PRI = MODE === "task" && !!FEAT.priority;
const NOUN = CONFIG.itemNoun || "";
const PRI_RANK = { high: 0, medium: 1, low: 2 };
const PRI_STYLE = { high: chip("rose"), medium: chip("amber"), low: chip("slate") };
const catOf = (id) => CATS.find((c) => c.id === id);

const seed = () =>
  (CONFIG.seedItems || []).map((s, i) => {
    const n = Math.max(0, Math.min(7, Number(s.checkins) || 0));
    return {
      id: uid() + i,
      title: s.title,
      category: catOf(s.category) ? s.category : "",
      done: !!s.done,
      dueDate: s.dueDate || "",
      priority: s.priority || "",
      extra: s.extra || {},
      checkins: MODE === "habit" ? Array.from({ length: n }, (_, k) => addDays(today(), -k)) : [],
      createdAt: Date.now() + i,
    };
  });

/** 先读存储；键不存在（或结构不对）时用 seed 初始化。 */
const loadData = () => {
  const d = load(KEY, null);
  if (d && d.version === 1 && Array.isArray(d.items)) return d;
  const fresh = { version: 1, items: seed() };
  save(KEY, fresh);
  return fresh;
};

const streak = (item) => {
  const set = new Set(item.checkins || []);
  let d = set.has(today()) ? today() : addDays(today(), -1);
  let n = 0;
  while (set.has(d)) {
    n++;
    d = addDays(d, -1);
  }
  return n;
};
const bestStreak = (item) => {
  let best = 0;
  let cur = 0;
  let prev = "";
  (item.checkins || [])
    .slice()
    .sort()
    .forEach((d) => {
      cur = prev && addDays(prev, 1) === d ? cur + 1 : 1;
      best = Math.max(best, cur);
      prev = d;
    });
  return best;
};
const isOverdue = (i) => USE_DUE && !i.done && !!i.dueDate && i.dueDate < today();
const textOf = (i) =>
  [i.title, i.note]
    .concat(EXTRA.map((f) => fmtValue(f, i.extra && i.extra[f.key])))
    .join(" ")
    .toLowerCase();

const SORTS = {
  smart: (a, b) => (USE_PRI ? (PRI_RANK[a.priority] ?? 3) - (PRI_RANK[b.priority] ?? 3) : 0) || (USE_DUE ? (a.dueDate || "9999").localeCompare(b.dueDate || "9999") : 0) || a.createdAt - b.createdAt,
  due: (a, b) => (a.dueDate || "9999").localeCompare(b.dueDate || "9999") || a.createdAt - b.createdAt,
  priority: (a, b) => (PRI_RANK[a.priority] ?? 3) - (PRI_RANK[b.priority] ?? 3) || a.createdAt - b.createdAt,
  newest: (a, b) => b.createdAt - a.createdAt,
  title: (a, b) => a.title.localeCompare(b.title, LOC),
};
const SORT_KEYS = ["smart"].concat(USE_DUE ? ["due"] : [], USE_PRI ? ["priority"] : [], ["newest", "title"]);

function Labeled({ id, label, children }) {
  return (
    <div className="space-y-1">
      <label className="field-label block" htmlFor={id}>
        {label}
      </label>
      {children}
    </div>
  );
}

function CatSelect({ id, value, onChange }) {
  if (!CATS.length) return null;
  return (
    <select id={id} className="input" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">
        {t("category")}
        {t("colon")}
        {t("none")}
      </option>
      {CATS.map((c) => (
        <option key={c.id} value={c.id}>
          {c.label}
        </option>
      ))}
    </select>
  );
}

function PriSelect({ id, value, onChange }) {
  return (
    <select id={id} className="input" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{t("none")}</option>
      {["high", "medium", "low"].map((p) => (
        <option key={p} value={p}>
          {t(p)}
        </option>
      ))}
    </select>
  );
}

function StatBox({ label, value, filter, tone, active, onFilter }) {
  return (
    <button
      type="button"
      data-act={filter ? "filter" : undefined}
      data-v={filter}
      disabled={!filter}
      onClick={() => filter && onFilter(filter)}
      className={"rounded-xl surface-2 px-3 py-2.5 text-left transition " + (filter ? "cursor-pointer hover:ring-1 hover:ring-[var(--p-500)]" + (active ? " ring-1 ring-[var(--p-500)]" : "") : "cursor-default")}
    >
      <div className={"num text-2xl font-semibold " + (tone || "t-strong")}>{value}</div>
      <div className="mt-0.5 text-xs t-muted">{label}</div>
    </button>
  );
}

function HabitCell({ item, d, small, onCheckin }) {
  const on = (item.checkins || []).includes(d);
  const isToday = d === today();
  const future = d > today();
  return (
    <button
      type="button"
      data-act="checkin"
      data-id={item.id}
      data-d={d}
      title={d}
      disabled={future}
      onClick={() => onCheckin(item.id, d)}
      className={
        "flex " +
        (small ? "h-8 w-full" : "h-9 w-8 sm:w-9") +
        " cursor-pointer flex-col items-center justify-center rounded-lg text-[10px] leading-tight transition disabled:cursor-default disabled:opacity-30 " +
        (on ? "bg-[var(--p-600)] text-white" : "bg-slate-100 t-muted hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700") +
        (isToday ? " ring-2 ring-[var(--p-500)] ring-offset-1 dark:ring-offset-slate-900" : "")
      }
    >
      {!small && <span>{L.week[parseDate(d).getDay()]}</span>}
      <span className="font-semibold">{parseDate(d).getDate()}</span>
    </button>
  );
}

/** 详情编辑弹窗：标题、分类、截止日期、优先级、扩展字段和备注一次改完。 */
function DetailModal({ item, onSave, onClose }) {
  const [f, setF] = useState({ title: item.title, category: item.category || "", priority: item.priority || "", dueDate: item.dueDate || "", note: item.note || "", extra: { ...(item.extra || {}) } });
  const [errs, setErrs] = useState({});
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v }));
  const submit = (e) => {
    e.preventDefault();
    const title = f.title.trim();
    if (!title) return document.getElementById("d-title").focus();
    let extra = item.extra || {};
    if (EXTRA.length) {
      const r = validateFields(EXTRA, f.extra, "d-x-");
      setErrs(r.errors);
      if (!r.ok) return;
      extra = r.values;
    }
    onSave({ ...item, title, extra, note: f.note.trim(), category: CATS.length ? f.category : item.category, priority: USE_PRI ? f.priority : item.priority, dueDate: USE_DUE ? f.dueDate : item.dueDate });
  };
  return (
    <Modal onClose={onClose}>
      <form data-submit="save-detail" data-id={item.id} className="space-y-4" noValidate onSubmit={submit}>
        <div className="text-lg font-semibold t-strong">{t("editTitle", { noun: NOUN })}</div>
        <Labeled id="d-title" label={t("titleLabel")}>
          <input id="d-title" className="input" maxLength={80} value={f.title} onChange={(e) => set("title")(e.target.value)} />
        </Labeled>
        <div className="grid gap-3 sm:grid-cols-2">
          {CATS.length > 0 && (
            <Labeled id="d-cat" label={t("category")}>
              <CatSelect id="d-cat" value={f.category} onChange={set("category")} />
            </Labeled>
          )}
          {USE_PRI && (
            <Labeled id="d-pri" label={t("priority")}>
              <PriSelect id="d-pri" value={f.priority} onChange={set("priority")} />
            </Labeled>
          )}
          {USE_DUE && (
            <Labeled id="d-due" label={t("dueDate")}>
              <input id="d-due" type="date" className="input" value={f.dueDate} onChange={(e) => set("dueDate")(e.target.value)} />
            </Labeled>
          )}
          {EXTRA.map((fd) => (
            <FieldBlock key={fd.key} f={fd} idp="d-x-" value={f.extra[fd.key]} error={errs[fd.key]} onChange={(v) => setF((x) => ({ ...x, extra: { ...x.extra, [fd.key]: v } }))} />
          ))}
        </div>
        <Labeled id="d-note" label={t("note")}>
          <textarea id="d-note" rows={3} maxLength={500} className="input" placeholder={t("notePh")} value={f.note} onChange={(e) => set("note")(e.target.value)} />
        </Labeled>
        <div className="flex items-center justify-between gap-2 pt-1">
          <span className="text-xs t-faint">{t("createdAt", { d: fmtDate(new Date(item.createdAt)) })}</span>
          <div className="flex gap-2">
            <button type="button" className="btn btn-secondary" data-act="modal-close" onClick={onClose}>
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

/** 习惯详情：最近 5 周的打卡热力图，可补打卡。 */
function HabitModal({ item, onCheckin, onClose }) {
  const start = addDays(today(), -34 - parseDate(addDays(today(), -34)).getDay());
  const days = [];
  for (let d = start; days.length < 42 && (days.length % 7 !== 0 || d <= today()); d = addDays(d, 1)) days.push(d);
  const total = (item.checkins || []).length;
  const stat = (v, l) => (
    <div className="rounded-xl surface-2 px-3 py-2">
      <div className="num text-xl font-semibold t-strong">{v}</div>
      <div className="text-xs t-muted">{l}</div>
    </div>
  );
  return (
    <Modal onClose={onClose}>
      <div className="space-y-4">
        <div className="text-lg font-semibold t-strong">{item.title}</div>
        <div className="grid grid-cols-3 gap-2">
          {stat(t("daysN", { n: streak(item) }), t("statNow"))}
          {stat(t("daysN", { n: bestStreak(item) }), t("statBest"))}
          {stat(t("timesN", { n: total }), t("statTotal"))}
        </div>
        <div className="grid grid-cols-7 gap-1 text-center text-[10px] t-faint">
          {L.week.map((w, i) => (
            <div key={i}>{w}</div>
          ))}
        </div>
        <div className="grid grid-cols-7 gap-1">
          {days.map((d) => (
            <HabitCell key={d} item={item} d={d} small onCheckin={onCheckin} />
          ))}
        </div>
        <p className="text-xs t-faint">{t("habitHint")}</p>
        <div className="flex justify-end">
          <button type="button" className="btn btn-secondary" data-act="modal-close" onClick={onClose}>
            {t("close")}
          </button>
        </div>
      </div>
    </Modal>
  );
}

export default function App() {
  const [data, setData] = usePersistent(KEY, loadData);
  const [meta, setMeta] = usePersistent(META_KEY, () => {
    const m = load(META_KEY, null);
    return m && typeof m === "object" ? m : {};
  });
  const filter = meta.filter || "all";
  const cat = meta.cat || "";
  const sort = meta.sort || "smart";
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState(null);
  const [expanded, setExpanded] = useState(false);
  const [modal, setModal] = useState(null); // { type: "detail" | "habit" | "clear", id? }
  const [draft, setDraft] = useState({ title: "", category: "", dueDate: "", priority: "medium", extra: {} });
  const [draftErrs, setDraftErrs] = useState({});

  const items = data.items;
  const setItems = (fn) => setData((d) => ({ ...d, items: fn(d.items) }));
  const setView = (patch) => setMeta((m) => ({ ...m, ...patch }));
  const find = (id) => items.find((i) => i.id === id);

  const visible = (() => {
    const qq = q.trim().toLowerCase();
    let list = items.filter((i) => !qq || textOf(i).includes(qq));
    if (cat) list = list.filter((i) => i.category === cat);
    if (MODE !== "habit") {
      if (filter === "active") list = list.filter((i) => !i.done);
      if (filter === "done") list = list.filter((i) => i.done);
      if (filter === "overdue") list = list.filter(isOverdue);
    }
    if (MODE === "checklist") list.sort((a, b) => a.done - b.done || a.createdAt - b.createdAt);
    if (MODE === "task") list.sort((a, b) => a.done - b.done || (SORTS[sort] || SORTS.smart)(a, b));
    return list;
  })();

  const focusAdd = () => {
    window.scrollTo({ top: 0, behavior: "smooth" });
    const el = document.getElementById("new-title");
    if (el) el.focus();
  };

  const add = (e) => {
    e.preventDefault();
    const title = draft.title.trim();
    if (!title) return focusAdd();
    const item = { id: uid(), title, category: draft.category, done: false, dueDate: "", priority: "", extra: {}, note: "", checkins: [], createdAt: Date.now() };
    if (MODE === "task" && expanded) {
      if (USE_DUE) item.dueDate = draft.dueDate;
      if (USE_PRI) item.priority = draft.priority;
      if (EXTRA.length) {
        const r = validateFields(EXTRA, draft.extra, "new-x-");
        setDraftErrs(r.errors);
        if (!r.ok) return;
        item.extra = r.values;
      }
    }
    setItems((xs) => [...xs, item]);
    setExpanded(false);
    setDraft({ title: "", category: draft.category, dueDate: "", priority: "medium", extra: {} });
    setDraftErrs({});
    document.getElementById("new-title").focus();
    toast(t("added"));
  };

  const toggle = (id) => {
    const next = items.map((i) => (i.id === id ? { ...i, done: !i.done } : i));
    setItems(() => next);
    const item = next.find((i) => i.id === id);
    if (item && item.done && FEAT.progressBar && next.every((i) => i.done)) toast(t("allDone"));
  };

  const commitEdit = (id, value) => {
    setEditing(null);
    const v = (value || "").trim();
    if (v) setItems((xs) => xs.map((i) => (i.id === id ? { ...i, title: v } : i)));
  };

  /** 删除不弹确认，改为 5 秒内可撤销（原位置恢复）。 */
  const del = (id) => {
    const idx = items.findIndex((i) => i.id === id);
    if (idx < 0) return;
    const item = items[idx];
    setItems((xs) => xs.filter((i) => i.id !== id));
    toast(t("deletedOne", { title: item.title.length > 12 ? item.title.slice(0, 12) + "…" : item.title }), () =>
      setItems((xs) => {
        const copy = xs.slice();
        copy.splice(Math.min(idx, copy.length), 0, item);
        return copy;
      }),
    );
  };

  const checkin = (id, d) => {
    if (d > today()) return;
    const item = find(id);
    if (!item) return;
    const set = new Set(item.checkins || []);
    const on = !set.has(d);
    if (on) set.add(d);
    else set.delete(d);
    setItems((xs) => xs.map((i) => (i.id === id ? { ...i, checkins: Array.from(set).sort() } : i)));
    toast(t(on ? "checkedIn" : "unchecked"));
  };

  const clearDone = () => {
    const before = items.slice();
    setItems((xs) => xs.filter((i) => !i.done));
    toast(t("cleared"), () => setItems(() => before));
  };

  const resetView = () => {
    setQ("");
    setView({ cat: "", filter: "all" });
  };

  // ---- 统计 ----
  const total = items.length;
  const doneCount = items.filter((i) => i.done).length;
  const todayDone = MODE === "habit" ? items.filter((i) => (i.checkins || []).includes(today())).length : doneCount;
  const pct = total ? Math.round((todayDone / total) * 100) : 0;
  const rate30 = () => {
    if (!total) return 0;
    const from = addDays(today(), -29);
    const hits = items.reduce((s, i) => s + (i.checkins || []).filter((d) => d >= from && d <= today()).length, 0);
    return Math.round((hits / (total * 30)) * 100);
  };
  let boxes = [];
  if (total) {
    if (MODE === "habit") {
      const best = items.reduce((m, i) => Math.max(m, bestStreak(i)), 0);
      boxes = [
        FEAT.progressBar ? { label: t("statTotal"), value: t("timesN", { n: items.reduce((s, i) => s + (i.checkins || []).length, 0) }) } : { label: t("statToday"), value: todayDone + "/" + total },
        { label: t("statBest"), value: t("daysN", { n: best }) },
        { label: t("stat30"), value: rate30() + "%" },
      ];
    } else {
      const over = items.filter(isOverdue).length;
      boxes = [
        { label: t("all"), value: total, filter: "all" },
        { label: t("active"), value: total - doneCount, filter: "active" },
        { label: t("completed"), value: doneCount, filter: "done" },
      ];
      if (USE_DUE) boxes.push({ label: t("overdue"), value: over, filter: "overdue", tone: over ? "text-rose-600 dark:text-rose-400" : "" });
    }
  }

  const hasMore = MODE === "task" && (USE_DUE || USE_PRI || CATS.length || EXTRA.length);
  const setD = (k) => (v) => setDraft((x) => ({ ...x, [k]: v }));

  const keys = [
    { key: "n", label: t("keyAdd", { noun: NOUN }), fn: focusAdd },
    { key: "/", label: t("keySearch"), fn: () => document.getElementById("q") && document.getElementById("q").focus() },
  ].concat(
    MODE !== "habit"
      ? [
          ["1", "all", "all"],
          ["2", "active", "active"],
          ["3", "done", "completed"],
        ].map(([k, v, label]) => ({ key: k, label: t("keyFilter", { f: t(label) }), fn: () => setView({ filter: v }) }))
      : [],
  );

  const tools = (item) => (
    <div className="flex shrink-0 items-center sm:opacity-60 sm:group-hover:opacity-100">
      <button type="button" data-act={MODE === "habit" ? "habit" : "open"} data-id={item.id} className="icon-btn" aria-label={t(MODE === "habit" ? "history" : "details")} onClick={() => setModal({ type: MODE === "habit" ? "habit" : "detail", id: item.id })}>
        {MODE === "habit" ? "▦" : "✎"}
      </button>
      <button type="button" data-act="del" data-id={item.id} className="icon-btn hover:!text-rose-600" aria-label={t("delete")} onClick={() => del(item.id)}>
        🗑
      </button>
    </div>
  );

  const title = (item) =>
    editing === item.id ? (
      <input
        id="edit-input"
        data-keydown="edit-key"
        className="input py-1"
        maxLength={80}
        defaultValue={item.title}
        autoFocus
        onFocus={(e) => e.target.setSelectionRange(e.target.value.length, e.target.value.length)}
        onBlur={(e) => commitEdit(item.id, e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commitEdit(item.id, e.target.value);
          }
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            setEditing(null);
          }
        }}
      />
    ) : (
      <button type="button" data-act="edit" data-id={item.id} title={t("editHint")} onClick={() => setEditing(item.id)} className={"block w-full cursor-text truncate text-left text-sm font-medium " + (item.done ? "t-faint line-through" : "t-strong")}>
        {item.title}
      </button>
    );

  const metaRow = (item) => {
    const c = catOf(item.category);
    const late = isOverdue(item);
    const isToday = !item.done && item.dueDate === today();
    const extras = EXTRA.map((f) => ({ f, v: fmtValue(f, item.extra && item.extra[f.key]) })).filter((x) => x.v);
    const any = c || (USE_PRI && item.priority) || (USE_DUE && item.dueDate) || extras.length;
    return (
      <>
        {any ? (
          <div className="mt-1 flex flex-wrap items-center gap-2">
            {c && (
              <span className="tag" style={chip(c.color)}>
                {c.label}
              </span>
            )}
            {USE_PRI && item.priority && (
              <span className="tag" style={PRI_STYLE[item.priority]}>
                {t(item.priority)}
              </span>
            )}
            {USE_DUE && item.dueDate && (
              <span className={"text-xs " + (late ? "font-medium text-rose-600 dark:text-rose-400" : isToday ? "font-medium text-amber-600" : "t-faint")}>
                📅 {item.dueDate}
                {late ? " · " + t("overdue") : isToday ? " · " + t("dueToday") : ""}
              </span>
            )}
            {extras.map(({ f, v }) => (
              <span key={f.key} className="text-xs t-muted">
                {f.label}
                {t("colon")}
                {v}
              </span>
            ))}
          </div>
        ) : null}
        {item.note && <p className="mt-1 line-clamp-2 text-xs whitespace-pre-line t-muted">{item.note}</p>}
      </>
    );
  };

  const row = (item) => {
    if (MODE === "habit") {
      const n = streak(item);
      const c = catOf(item.category);
      return (
        <li key={item.id} className="group rise flex flex-col gap-3 py-3 sm:flex-row sm:items-center">
          <div className="min-w-0 flex-1">
            {title(item)}
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <span className={"text-xs " + (n ? "font-medium t-primary" : "t-faint")}>🔥 {n ? t("streak", { n }) : t("noStreak")}</span>
              {c && (
                <span className="tag" style={chip(c.color)}>
                  {c.label}
                </span>
              )}
            </div>
          </div>
          <div className="flex items-center justify-between gap-2">
            <div className="flex gap-1">
              {Array.from({ length: 7 }, (_, k) => addDays(today(), k - 6)).map((d) => (
                <HabitCell key={d} item={item} d={d} onCheckin={checkin} />
              ))}
            </div>
            {tools(item)}
          </div>
        </li>
      );
    }
    return (
      <li key={item.id} className="group rise flex items-start gap-3 py-3">
        <button
          type="button"
          data-act="toggle"
          data-id={item.id}
          aria-label="toggle"
          onClick={() => toggle(item.id)}
          className={"mt-0.5 flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-full border-2 text-[11px] text-white transition " + (item.done ? "border-[var(--p-600)] bg-[var(--p-600)]" : "border-slate-300 hover:border-[var(--p-500)] dark:border-slate-600")}
        >
          {item.done ? "✓" : ""}
        </button>
        <div className="min-w-0 flex-1">
          {title(item)}
          {metaRow(item)}
        </div>
        {tools(item)}
      </li>
    );
  };

  const modalItem = modal && modal.id ? find(modal.id) : null;

  return (
    <Page>
      <Header />

      {total > 0 && (
        <section className="card space-y-4">
          {FEAT.progressBar && (
            <>
              <div className="flex items-end justify-between">
                <div className="text-sm t-muted">{t(MODE === "habit" ? "habitProgress" : "progress", { done: todayDone, total })}</div>
                <div className="num text-3xl font-semibold t-strong">{pct}%</div>
              </div>
              <div className="h-2.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                <div className="h-full rounded-full bg-[var(--p-500)] transition-all duration-500" style={{ width: pct + "%" }} />
              </div>
            </>
          )}
          <div className={"grid gap-2 " + (boxes.length === 4 ? "grid-cols-2 sm:grid-cols-4" : "grid-cols-3")}>
            {boxes.map((b) => (
              <StatBox key={b.label} {...b} active={filter === b.filter} onFilter={(v) => setView({ filter: v })} />
            ))}
          </div>
        </section>
      )}

      <section className="card space-y-4">
        <form id="add-form" data-submit="add" className="flex gap-2" noValidate onSubmit={add}>
          <input id="new-title" className="input" maxLength={80} autoComplete="off" placeholder={t("addPh", { noun: NOUN })} value={draft.title} onChange={(e) => setD("title")(e.target.value)} />
          {MODE !== "task" && CATS.length > 0 && (
            <div className="w-32 shrink-0 sm:w-36">
              <CatSelect id="new-cat" value={draft.category} onChange={setD("category")} />
            </div>
          )}
          <button type="submit" className="btn btn-primary shrink-0">
            ＋ <span className="hidden sm:inline">{t("add")}</span>
          </button>
        </form>
        {hasMore ? (
          <button type="button" data-act="toggle-more" onClick={() => setExpanded((x) => !x)} className="text-xs font-medium t-primary hover:underline">
            {expanded ? t("less") : t("more")} {expanded ? "▲" : "▼"}
          </button>
        ) : null}
        {hasMore && expanded ? (
          <div className="grid gap-3 border-t line pt-4 sm:grid-cols-2">
            {USE_DUE && (
              <Labeled id="new-due" label={t("dueDate")}>
                <input id="new-due" type="date" className="input" value={draft.dueDate} onChange={(e) => setD("dueDate")(e.target.value)} />
              </Labeled>
            )}
            {USE_PRI && (
              <Labeled id="new-pri" label={t("priority")}>
                <PriSelect id="new-pri" value={draft.priority} onChange={setD("priority")} />
              </Labeled>
            )}
            {CATS.length > 0 && (
              <Labeled id="new-cat" label={t("category")}>
                <CatSelect id="new-cat" value={draft.category} onChange={setD("category")} />
              </Labeled>
            )}
            {EXTRA.map((f) => (
              <FieldBlock key={f.key} f={f} idp="new-x-" value={draft.extra[f.key]} error={draftErrs[f.key]} onChange={(v) => setDraft((x) => ({ ...x, extra: { ...x.extra, [f.key]: v } }))} />
            ))}
          </div>
        ) : null}
      </section>

      {total > 0 && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[10rem] flex-1">
              <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm t-faint">⌕</span>
              <input id="q" data-input="q" className="input pl-8" autoComplete="off" placeholder={t("searchPh", { noun: NOUN })} value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
            {MODE === "task" && (
              <select id="sort" data-change="sort" className="input w-auto" aria-label={t("sortBy")} value={sort} onChange={(e) => setView({ sort: e.target.value })}>
                {SORT_KEYS.map((k) => (
                  <option key={k} value={k}>
                    {t("sort_" + k)}
                  </option>
                ))}
              </select>
            )}
            {MODE !== "habit" && (
              <div className="seg">
                {[
                  ["all", "all"],
                  ["active", "active"],
                  ["done", "completed"],
                ].map(([v, k]) => (
                  <button key={v} type="button" data-act="filter" data-v={v} onClick={() => setView({ filter: v })} className={filter === v ? "seg-on" : "seg-btn"}>
                    {t(k)}
                  </button>
                ))}
              </div>
            )}
          </div>
          {CATS.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {[{ id: "", label: t("all") }].concat(CATS).map((c) => (
                <button
                  key={c.id}
                  type="button"
                  data-act="cat"
                  data-v={c.id}
                  onClick={() => setView({ cat: c.id })}
                  className={"tag cursor-pointer border transition " + (cat === c.id ? "border-[var(--p-500)] tag-primary" : "line t-muted hover:border-slate-300")}
                  style={c.color && cat !== c.id ? chip(c.color) : undefined}
                >
                  {c.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <section className="card">
        {!total ? (
          <EmptyState emoji={CONFIG.emoji} text={CONFIG.emptyText}>
            <button type="button" data-act="focus-add" className="btn btn-primary mt-4" onClick={focusAdd}>
              ＋ {t("addFirst")}
            </button>
            <p className="mt-3 text-xs t-faint">
              <span className="kbd">N</span> {t("keyAdd", { noun: NOUN })}
            </p>
          </EmptyState>
        ) : !visible.length ? (
          <EmptyState emoji="🔍" text={t("noMatch", { noun: NOUN })}>
            <button type="button" data-act="reset-view" className="btn btn-secondary mt-4" onClick={resetView}>
              {t("resetView")}
            </button>
          </EmptyState>
        ) : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">{visible.map(row)}</ul>
        )}
        {total > 0 && (
          <div className="mt-2 flex items-center justify-between border-t line pt-3 text-xs t-faint">
            <span>{visible.length === total ? t("total", { n: total }) : t("shown", { n: visible.length, total })}</span>
            {MODE !== "habit" && doneCount > 0 && (
              <button type="button" data-act="clear-done" className="font-medium hover:text-rose-600" onClick={() => setModal({ type: "clear" })}>
                {t("clearDone", { n: doneCount })}
              </button>
            )}
          </div>
        )}
      </section>

      <Shortcuts keys={keys} />

      {modal && modal.type === "detail" && modalItem && (
        <DetailModal
          item={modalItem}
          onClose={() => setModal(null)}
          onSave={(next) => {
            setItems((xs) => xs.map((i) => (i.id === next.id ? next : i)));
            setModal(null);
            toast(t("saved"));
          }}
        />
      )}
      {modal && modal.type === "habit" && modalItem && <HabitModal item={modalItem} onCheckin={checkin} onClose={() => setModal(null)} />}
      {modal && modal.type === "clear" && <Confirm text={t("clearConfirm", { n: doneCount, noun: NOUN })} okText={t("clearDone", { n: doneCount })} onOk={clearDone} onClose={() => setModal(null)} />}
    </Page>
  );
}
