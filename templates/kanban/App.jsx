// 看板模板（React）。多列看板：拖拽或菜单换列、卡片自定义字段、每列上限、搜索与标签筛选、逾期与停滞提醒。
import { useEffect, useState } from "react";
import { CONFIG, FieldBlock, Header, Modal, Page, Shortcuts, addDays, chip, fmtValue, load, makeT, pal, save, today, toast, uid, usePersistent, validateFields } from "./kit.jsx";

const TID = "kanban";
const I18N = {
  "zh-CN": {
    addCard: "添加{noun}", addPh: "{noun}标题，回车添加", moveTo: "移到", menu: "更多操作", title: "标题", column: "所在列",
    editCard: "编辑{noun}", newCard: "新建{noun}", delConfirm: "确定删除{noun}「{title}」吗？", moved: "已移到「{col}」", wip: "超出上限 {n}",
    emptyCol: "拖动卡片到这里", noMatchCol: "这一列没有匹配的卡片", searchPh: "搜索{noun}…", allTags: "全部{f}", progress: "已到「{col}」{done}/{total}", lateN: "{n} 张已逾期",
    overdue: "已逾期", dueToday: "今天到期", dueSoon: "明天到期", stale: "在这一列停留 {n} 天", staleHint: "长时间没有移动的卡片", deletedOne: "已删除「{title}」", keySearch: "搜索卡片", total: "共 {n} 张卡片", hint: "拖动卡片可换列和排序，手机上用 ⋯ 菜单移动",
  },
  en: {
    addCard: "Add {noun}", addPh: "{noun} title, press Enter", moveTo: "Move to", menu: "More actions", title: "Title", column: "Column",
    editCard: "Edit {noun}", newCard: "New {noun}", delConfirm: "Delete {noun} \"{title}\"?", moved: "Moved to \"{col}\"", wip: "Over limit of {n}",
    emptyCol: "Drop cards here", noMatchCol: "No matching cards here", searchPh: "Search {noun}s…", allTags: "All {f}", progress: "{done}/{total} in {col}", lateN: "{n} overdue",
    overdue: "Overdue", dueToday: "Due today", dueSoon: "Due tomorrow", stale: "{n} days in this column", staleHint: "Cards that haven't moved for a while", deletedOne: "Deleted \"{title}\"", keySearch: "Search cards", total: "{n} cards", hint: "Drag cards between columns, or use the ⋯ menu on mobile",
  },
};
const t = makeT(I18N);
const KEY = "app:" + TID + ":data";

const COLS = Array.isArray(CONFIG.columns) && CONFIG.columns.length ? CONFIG.columns : [{ id: "todo", label: "To do", color: "slate" }];
const FIELDS = Array.isArray(CONFIG.cardFields) ? CONFIG.cardFields : [];
const SHOW = (CONFIG.showOnCard || []).map((k) => FIELDS.find((f) => f.key === k)).filter(Boolean);
const NOUN = CONFIG.cardNoun || "";
const colOf = (id) => COLS.find((c) => c.id === id);
const FILTER_F = FIELDS.find((f) => f.type === "select");
const DATE_FS = FIELDS.filter((f) => f.type === "date");
const TAG_COLORS = ["rose", "amber", "sky", "emerald", "violet", "teal", "orange", "blue", "indigo", "slate"];
const optColor = (f, v) => TAG_COLORS[Math.max(0, (f.options || []).indexOf(String(v))) % TAG_COLORS.length];
const LAST = COLS[COLS.length - 1];
const daysSince = (ts) => (ts ? Math.floor((Date.now() - ts) / 86400000) : 0);
const shortTitle = (s) => (s.length > 12 ? s.slice(0, 12) + "…" : s);

const seed = () => (CONFIG.seedCards || []).map((c, i) => ({ id: uid() + i, column: c.column, title: c.title, fields: c.fields || {}, movedAt: Date.now() }));
const loadData = () => {
  const d = load(KEY, null);
  const data = d && d.version === 1 && Array.isArray(d.items) ? d : { version: 1, items: seed() };
  if (data !== d) save(KEY, data);
  // 配置改动删掉了某列时，把孤儿卡片放到第一列
  return { ...data, items: data.items.map((c) => (colOf(c.column) ? c : { ...c, column: COLS[0].id })) };
};

/** 看板列数：按可用宽度（每列至少 200px）决定一行放几列，多行时尽量均分，不需要横向滚动。 */
const boardCols = () => {
  const vw = document.documentElement.clientWidth || window.innerWidth;
  const w = Math.min(vw, 1152) - (vw >= 768 ? 64 : 32);
  const per = Math.max(1, Math.min(COLS.length, Math.floor((w + 16) / 216)));
  return Math.ceil(COLS.length / Math.ceil(COLS.length / per));
};

/** 把卡片移到某列（beforeId 之前，或列尾）。返回新数组。 */
function moveCard(items, id, colId, beforeId) {
  const card = items.find((c) => c.id === id);
  if (!card || !colOf(colId)) return items;
  const rest = items.filter((c) => c.id !== id);
  const moved = { ...card, column: colId, movedAt: card.column !== colId ? Date.now() : card.movedAt };
  const idx = beforeId ? rest.findIndex((c) => c.id === beforeId) : -1;
  if (idx >= 0) rest.splice(idx, 0, moved);
  else rest.push(moved);
  return rest;
}

function CardEditor({ card, colId, onSave, onDelete, onClose }) {
  const isNew = !card;
  const c = card || { title: "", column: colId || COLS[0].id, fields: {} };
  const [title, setTitle] = useState(c.title);
  const [column, setColumn] = useState(c.column);
  const [vals, setVals] = useState({ ...(c.fields || {}) });
  const [errs, setErrs] = useState({});
  const [titleErr, setTitleErr] = useState(false);
  const submit = (e) => {
    e.preventDefault();
    const tt = title.trim();
    setTitleErr(!tt);
    const r = validateFields(FIELDS, vals, "e-");
    setErrs(r.errors);
    if (!tt) return document.getElementById("e-title").focus();
    if (!r.ok) return;
    onSave({ title: tt, column, fields: r.values });
  };
  return (
    <Modal onClose={onClose}>
      <form id="card-form" data-submit="save-card" data-id={isNew ? "" : c.id} className="space-y-4" noValidate onSubmit={submit}>
        <h3 className="text-lg font-semibold t-strong">{t(isNew ? "newCard" : "editCard", { noun: NOUN })}</h3>
        <div className="space-y-1">
          <label className="field-label block" htmlFor="e-title">
            {t("title")} <span className="text-rose-500">*</span>
          </label>
          <input id="e-title" className="input" maxLength={40} value={title} onChange={(e) => setTitle(e.target.value)} />
          <div className="err-text" id="err-title" hidden={!titleErr}>
            {t("errRequired")}
          </div>
        </div>
        <div className="space-y-1">
          <label className="field-label block" htmlFor="e-col">
            {t("column")}
          </label>
          <select id="e-col" className="input" value={column} onChange={(e) => setColumn(e.target.value)}>
            {COLS.map((col) => (
              <option key={col.id} value={col.id}>
                {col.label}
              </option>
            ))}
          </select>
        </div>
        {FIELDS.map((f) => (
          <FieldBlock key={f.key} f={f} idp="e-" value={vals[f.key]} error={errs[f.key]} onChange={(v) => setVals((x) => ({ ...x, [f.key]: v }))} />
        ))}
        <div className="flex items-center gap-2 pt-2">
          {!isNew && (
            <button type="button" data-act="del" data-id={c.id} className="btn btn-ghost text-rose-600" onClick={() => onDelete(c.id)}>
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
  const [menu, setMenu] = useState(null);
  const [adding, setAdding] = useState(null);
  const [quick, setQuick] = useState("");
  const [dragId, setDragId] = useState(null);
  const [dropCol, setDropCol] = useState(null);
  const [q, setQ] = useState("");
  const [tag, setTag] = useState("");
  const [editor, setEditor] = useState(null); // { id } | { colId }
  const [cols, setCols] = useState(boardCols);

  const items = data.items;
  const setItems = (fn) => setData((d) => ({ ...d, items: fn(d.items) }));
  const find = (id) => items.find((c) => c.id === id);

  useEffect(() => {
    const onResize = () => setCols(boardCols());
    const onClick = (e) => {
      if (!e.target.closest("[data-act=menu]") && !e.target.closest("[data-menu]")) setMenu(null);
    };
    window.addEventListener("resize", onResize);
    document.addEventListener("click", onClick);
    return () => {
      window.removeEventListener("resize", onResize);
      document.removeEventListener("click", onClick);
    };
  }, []);

  const textOf = (c) => (c.title + " " + FIELDS.map((f) => fmtValue(f, c.fields && c.fields[f.key])).join(" ")).toLowerCase();
  const visibleCard = (c) => (!q.trim() || textOf(c).includes(q.trim().toLowerCase())) && (!tag || (c.fields && String(c.fields[FILTER_F.key]) === tag));

  const move = (id, colId, beforeId) => {
    const from = find(id);
    setItems((xs) => moveCard(xs, id, colId, beforeId));
    if (from && from.column !== colId) toast(t("moved", { col: colOf(colId).label }));
  };

  const del = (id) => {
    const idx = items.findIndex((c) => c.id === id);
    if (idx < 0) return;
    const c = items[idx];
    setMenu(null);
    setEditor(null);
    setItems((xs) => xs.filter((x) => x.id !== id));
    toast(t("deletedOne", { title: shortTitle(c.title) }), () =>
      setItems((xs) => {
        const copy = xs.slice();
        copy.splice(Math.min(idx, copy.length), 0, c);
        return copy;
      }),
    );
  };

  const quickAdd = (e, colId) => {
    e.preventDefault();
    const title = quick.trim();
    if (!title) return document.getElementById("quick-" + colId).focus();
    setItems((xs) => xs.concat([{ id: uid(), column: colId, title, fields: {}, movedAt: Date.now() }]));
    setQuick("");
    toast(t("added"));
  };

  const onDrop = (e, colId) => {
    if (!dragId) return;
    e.preventDefault();
    // 落点：鼠标下方第一张卡片之前
    const sec = e.currentTarget;
    const before = Array.from(sec.querySelectorAll("[data-card]")).find((li) => {
      const r = li.getBoundingClientRect();
      return li.getAttribute("data-card") !== dragId && e.clientY < r.top + r.height / 2;
    });
    move(dragId, colId, before ? before.getAttribute("data-card") : null);
    setDragId(null);
    setDropCol(null);
  };

  const card = (c) => {
    const vals = SHOW.map((f) => {
      const v = fmtValue(f, c.fields && c.fields[f.key]);
      if (!v) return null;
      if (f.type === "select")
        return (
          <span key={f.key} className="tag" style={chip(optColor(f, v))}>
            {v}
          </span>
        );
      if (f.type === "date" && c.column !== LAST.id && v <= addDays(today(), 1))
        return (
          <span key={f.key} className={"text-xs font-medium " + (v < today() ? "text-rose-600 dark:text-rose-400" : "text-amber-600")}>
            📅 {v} · {t(v < today() ? "overdue" : v === today() ? "dueToday" : "dueSoon")}
          </span>
        );
      return (
        <span key={f.key} className="text-xs t-muted">
          {f.type === "rating" ? (
            <span className="text-amber-400">{v}</span>
          ) : (
            <>
              {f.label}
              {t("colon")}
              {v}
            </>
          )}
        </span>
      );
    }).filter(Boolean);
    const stale = daysSince(c.movedAt);
    return (
      <li
        key={c.id}
        draggable="true"
        data-card={c.id}
        onDragStart={(e) => {
          setDragId(c.id);
          e.dataTransfer.effectAllowed = "move";
          try {
            e.dataTransfer.setData("text/plain", c.id);
          } catch (err) {}
        }}
        onDragEnd={() => {
          setDragId(null);
          setDropCol(null);
        }}
        className={"group relative cursor-grab rounded-xl border line surface p-3 shadow-sm transition hover:border-[var(--p-200)] hover:shadow active:cursor-grabbing" + (dragId === c.id ? " opacity-40" : "")}
      >
        <div className="flex items-start gap-2">
          <button type="button" data-act="open" data-id={c.id} onClick={() => (setMenu(null), setEditor({ id: c.id }))} className="min-w-0 flex-1 cursor-pointer text-left text-sm font-medium break-words t-strong">
            {c.title}
          </button>
          <button type="button" data-act="menu" data-id={c.id} onClick={() => setMenu(menu === c.id ? null : c.id)} className="icon-btn -mt-1 -mr-1 h-7 w-7 shrink-0" aria-label={t("menu")}>
            ⋯
          </button>
        </div>
        {vals.length > 0 && <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">{vals}</div>}
        {stale >= 3 && c.column !== LAST.id && (
          <div className="mt-2 text-[11px] t-faint" title={t("staleHint")}>
            ⏳ {t("stale", { n: stale })}
          </div>
        )}
        {menu === c.id && (
          <div data-menu className="absolute top-9 right-2 z-20 w-44 rounded-xl border line surface p-1 shadow-lg">
            <div className="px-3 py-1.5 text-xs t-faint">{t("moveTo")}</div>
            {COLS.filter((col) => col.id !== c.column).map((col) => (
              <button
                key={col.id}
                type="button"
                data-act="move"
                data-id={c.id}
                data-col={col.id}
                onClick={() => {
                  setMenu(null);
                  move(c.id, col.id);
                }}
                className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-3 py-1.5 text-left text-sm t-body hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <span className="h-2 w-2 rounded-full" style={{ background: pal(col.color)[3] }} />
                {col.label}
              </button>
            ))}
            <div className="my-1 border-t line" />
            <button type="button" data-act="open" data-id={c.id} onClick={() => (setMenu(null), setEditor({ id: c.id }))} className="w-full cursor-pointer rounded-lg px-3 py-1.5 text-left text-sm t-body hover:bg-slate-100 dark:hover:bg-slate-800">
              ✏️ {t("edit")}
            </button>
            <button type="button" data-act="del" data-id={c.id} onClick={() => del(c.id)} className="w-full cursor-pointer rounded-lg px-3 py-1.5 text-left text-sm text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10">
              🗑 {t("delete")}
            </button>
          </div>
        )}
      </li>
    );
  };

  const column = (col) => {
    const all = items.filter((c) => c.column === col.id);
    const cards = all.filter(visibleCard);
    const over = col.wipLimit && all.length > col.wipLimit;
    const isDrop = dropCol === col.id;
    return (
      <section
        key={col.id}
        data-col={col.id}
        className="flex min-w-0 flex-col rounded-2xl border line bg-slate-100/70 p-3 dark:bg-slate-900/60"
        onDragOver={(e) => {
          if (!dragId) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
          if (dropCol !== col.id) setDropCol(col.id);
        }}
        onDrop={(e) => onDrop(e, col.id)}
      >
        <div className="mb-3 flex items-center gap-2 px-1">
          <span className="h-2.5 w-2.5 rounded-full" style={{ background: pal(col.color)[3] }} />
          <h2 className="text-sm font-semibold t-strong">{col.label}</h2>
          <span className={"ml-auto rounded-full px-2 py-0.5 text-xs font-medium " + (over ? "bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300" : "bg-white t-muted dark:bg-slate-800")} title={over ? t("wip", { n: col.wipLimit }) : undefined}>
            {cards.length !== all.length ? cards.length + "/" : ""}
            {all.length}
            {col.wipLimit ? " / " + col.wipLimit : ""}
          </span>
        </div>
        <ul data-drop={col.id} className={"flex min-h-24 flex-1 flex-col gap-2 rounded-xl transition" + (isDrop ? " bg-[var(--p-50)] ring-2 ring-[var(--p-200)] dark:bg-[var(--p-700)]/20" : "")}>
          {cards.length ? cards.map(card) : <li className="flex flex-1 items-center justify-center rounded-xl border-2 border-dashed line py-6 text-xs t-faint">{t(all.length ? "noMatchCol" : "emptyCol")}</li>}
        </ul>
        {adding === col.id ? (
          <form data-submit="quick-add" data-col={col.id} className="mt-2 space-y-2" onSubmit={(e) => quickAdd(e, col.id)}>
            <input
              id={"quick-" + col.id}
              data-keydown="quick-key"
              className="input"
              maxLength={40}
              autoFocus
              placeholder={t("addPh", { noun: NOUN })}
              value={quick}
              onChange={(e) => setQuick(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  setAdding(null);
                }
              }}
            />
            <div className="flex gap-2">
              <button type="submit" className="btn btn-primary flex-1 py-1.5">
                {t("add")}
              </button>
              <button type="button" data-act="cancel-add" className="btn btn-secondary py-1.5" onClick={() => setAdding(null)}>
                {t("cancel")}
              </button>
            </div>
          </form>
        ) : (
          <button
            type="button"
            data-act="start-add"
            data-col={col.id}
            onClick={() => {
              setAdding(col.id);
              setQuick("");
              setMenu(null);
            }}
            className="mt-2 w-full cursor-pointer rounded-xl px-3 py-2 text-left text-sm t-muted transition hover:bg-white hover:text-slate-800 dark:hover:bg-slate-800 dark:hover:text-slate-100"
          >
            ＋ {t("addCard", { noun: NOUN })}
          </button>
        )}
      </section>
    );
  };

  const total = items.length;
  const done = items.filter((c) => c.column === LAST.id).length;
  const pct = total ? Math.round((done / total) * 100) : 0;
  const late = items.filter((c) => c.column !== LAST.id && DATE_FS.some((f) => { const v = c.fields && c.fields[f.key]; return v && v < today(); })).length;
  const editing = editor && editor.id ? find(editor.id) : null;

  return (
    <Page width="max-w-6xl">
      <Header>
        <span className="self-center text-xs t-faint">{t("total", { n: total })}</span>
      </Header>
      {total > 0 && (
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative w-full sm:w-64">
            <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm t-faint">⌕</span>
            <input id="q" data-input="q" className="input pl-8" autoComplete="off" placeholder={t("searchPh", { noun: NOUN })} value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          {FILTER_F && (
            <div className="flex flex-wrap gap-1.5">
              {[""].concat(FILTER_F.options || []).map((o) => (
                <button key={o} type="button" data-act="tag" data-v={o} onClick={() => setTag(o)} className={"tag cursor-pointer border transition " + (tag === o ? "border-[var(--p-500)] tag-primary" : "line t-muted hover:border-slate-300")} style={o && tag !== o ? chip(optColor(FILTER_F, o)) : undefined}>
                  {o || t("allTags", { f: FILTER_F.label })}
                </button>
              ))}
            </div>
          )}
          <div className="flex min-w-[12rem] flex-1 items-center gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex justify-between text-xs t-faint">
                <span>{t("progress", { col: LAST.label, done, total })}</span>
                <span className="num">{pct}%</span>
              </div>
              <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-200/70 dark:bg-slate-800">
                <div className="h-full rounded-full bg-[var(--p-500)] transition-all duration-500" style={{ width: pct + "%" }} />
              </div>
            </div>
            {late > 0 && <span className="tag bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">{t("lateN", { n: late })}</span>}
          </div>
        </div>
      )}
      <p className="hidden text-xs t-faint sm:block">💡 {t("hint")}</p>
      <div className="grid items-start gap-4 pb-4" style={{ gridTemplateColumns: "repeat(" + cols + ",minmax(0,1fr))" }}>
        {COLS.map(column)}
      </div>
      <Shortcuts
        keys={[
          { key: "n", label: t("addCard", { noun: NOUN }), fn: () => (setAdding(COLS[0].id), setQuick("")) },
          { key: "/", label: t("keySearch"), fn: () => document.getElementById("q") && document.getElementById("q").focus() },
        ]}
      />
      {editor && (editor.colId || editing) && (
        <CardEditor
          card={editing}
          colId={editor.colId}
          onClose={() => setEditor(null)}
          onDelete={del}
          onSave={(v) => {
            if (editing)
              setItems((xs) => {
                const next = xs.map((c) => (c.id === editing.id ? { ...c, title: v.title, fields: v.fields } : c));
                return v.column !== editing.column ? moveCard(next, editing.id, v.column) : next;
              });
            else setItems((xs) => xs.concat([{ id: uid(), column: v.column, title: v.title, fields: v.fields, movedAt: Date.now() }]));
            setEditor(null);
            toast(t("saved"));
          }}
        />
      )}
    </Page>
  );
}
