// 模板共享组件库（只读）：配置、主题色、多语言、本地存储、提示条、弹窗、快捷键、表单字段、CSV。
// 所有模板的 App.jsx 都从这里导入；修改应用时只改 App.jsx。
import { useEffect, useRef, useState } from "react";

// ---------- 配置与主题 ----------

export const CONFIG = (() => {
  try {
    return JSON.parse(document.getElementById("app-config").textContent) || {};
  } catch (e) {
    return {};
  }
})();
export const LOC = CONFIG.locale === "en" ? "en" : "zh-CN";
export const DARK = !!(CONFIG.theme && CONFIG.theme.mode === "dark");

const SHADES = [50, 100, 200, 500, 600, 700];
export const PALETTE = {
  indigo: ["#eef2ff", "#e0e7ff", "#c7d2fe", "#6366f1", "#4f46e5", "#4338ca"],
  blue: ["#eff6ff", "#dbeafe", "#bfdbfe", "#3b82f6", "#2563eb", "#1d4ed8"],
  sky: ["#f0f9ff", "#e0f2fe", "#bae6fd", "#0ea5e9", "#0284c7", "#0369a1"],
  teal: ["#f0fdfa", "#ccfbf1", "#99f6e4", "#14b8a6", "#0d9488", "#0f766e"],
  emerald: ["#ecfdf5", "#d1fae5", "#a7f3d0", "#10b981", "#059669", "#047857"],
  amber: ["#fffbeb", "#fef3c7", "#fde68a", "#f59e0b", "#d97706", "#b45309"],
  orange: ["#fff7ed", "#ffedd5", "#fed7aa", "#f97316", "#ea580c", "#c2410c"],
  rose: ["#fff1f2", "#ffe4e6", "#fecdd3", "#f43f5e", "#e11d48", "#be123c"],
  violet: ["#f5f3ff", "#ede9fe", "#ddd6fe", "#8b5cf6", "#7c3aed", "#6d28d9"],
  slate: ["#f8fafc", "#f1f5f9", "#e4ded2", "#7b7364", "#475569", "#334155"],
};
export const pal = (name) => PALETTE[name] || PALETTE.indigo;

// 自定义风格可以带自己的强调色（主题样式里的 --accent-*），否则用主色色板；在首次渲染前写入 CSS 变量
const CSSV = getComputedStyle(document.documentElement);
const ACCENT = SHADES.map((s) => CSSV.getPropertyValue("--accent-" + s).trim());
export const PRIMARY = ACCENT[4] ? ACCENT : pal(CONFIG.theme && CONFIG.theme.primary);
SHADES.forEach((s, i) => document.documentElement.style.setProperty("--p-" + s, PRIMARY[i]));
document.documentElement.lang = LOC;
if (DARK) document.documentElement.classList.add("dark");

/** 彩色标签的内联样式。 */
export const chip = (color) => {
  const c = pal(color);
  return DARK ? { background: c[4] + "33", color: c[2] } : { background: c[0], color: c[5] };
};

// ---------- 多语言 ----------

const BASE_I18N = {
  "zh-CN": { undo: "撤销", undone: "已撤销", shortcuts: "键盘快捷键", confirmTitle: "确认操作", cancel: "取消", delete: "删除", save: "保存", close: "关闭", edit: "编辑", add: "添加", choose: "请选择", saved: "已保存", deleted: "已删除", added: "已添加", errRequired: "此项为必填", errEmail: "邮箱格式不正确", errTel: "请输入 11 位手机号或带 + 号的国际号码", errUrl: "请输入以 http:// 或 https:// 开头的网址", errNumber: "请输入数字", errMin: "不能小于 {n}", errMax: "不能大于 {n}", yes: "是", no: "否", colon: "：" },
  en: { undo: "Undo", undone: "Undone", shortcuts: "Keyboard shortcuts", confirmTitle: "Please confirm", cancel: "Cancel", delete: "Delete", save: "Save", close: "Close", edit: "Edit", add: "Add", choose: "Select…", saved: "Saved", deleted: "Deleted", added: "Added", errRequired: "This field is required", errEmail: "Invalid email address", errTel: "Enter an 11-digit number or an international number starting with +", errUrl: "Enter a URL starting with http:// or https://", errNumber: "Enter a number", errMin: "Must be at least {n}", errMax: "Must be at most {n}", yes: "Yes", no: "No", colon: ": " },
};

/** 合并模板自己的文案，返回 t(key, vars)；t.L 是合并后的文案表。 */
export function makeT(dict) {
  const L = Object.assign({}, BASE_I18N[LOC], dict && dict[LOC]);
  const t = (k, vars) => String(L[k] ?? k).replace(/\{(\w+)\}/g, (_, n) => (vars && vars[n] !== undefined ? vars[n] : ""));
  t.L = L;
  return t;
}
const tb = makeT({});

// ---------- 本地存储与日期 ----------

export const load = (key, fallback) => {
  try {
    const v = localStorage.getItem(key);
    return v ? JSON.parse(v) : fallback;
  } catch (e) {
    return fallback;
  }
};
export const save = (key, val) => {
  try {
    localStorage.setItem(key, JSON.stringify(val));
  } catch (e) {}
};
export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
export const pad = (n) => String(n).padStart(2, "0");
export const fmtDate = (d) => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
export const parseDate = (s) => {
  const p = String(s || "").split("-").map(Number);
  return new Date(p[0] || 1970, (p[1] || 1) - 1, p[2] || 1);
};
export const today = () => fmtDate(new Date());
export const addDays = (date, n) => {
  const d = parseDate(date);
  d.setDate(d.getDate() + n);
  return fmtDate(d);
};

/** 持久化状态：首次用 init() 读取，之后每次变化写回 localStorage。 */
export function usePersistent(key, init) {
  const [value, setValue] = useState(init);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      if (load(key, null) !== null) return;
    }
    save(key, value);
  }, [key, value]);
  return [value, setValue];
}

// ---------- 提示条（可撤销） ----------

let showToast = null;
/** 轻提示；传 onUndo 时显示「撤销」按钮，5 秒内可撤销。 */
export const toast = (msg, onUndo) => {
  if (showToast) showToast(msg, onUndo || null);
};

export function ToastHost() {
  const [s, setS] = useState({ msg: "", undo: null, on: false });
  const timer = useRef(0);
  useEffect(() => {
    showToast = (msg, undo) => {
      clearTimeout(timer.current);
      setS({ msg, undo, on: true });
      timer.current = setTimeout(() => setS((x) => ({ ...x, undo: null, on: false })), undo ? 5000 : 2000);
    };
    return () => {
      showToast = null;
    };
  }, []);
  const doUndo = () => {
    const fn = s.undo;
    clearTimeout(timer.current);
    setS({ msg: "", undo: null, on: false });
    if (fn) {
      fn();
      toast(tb("undone"));
    }
  };
  return (
    <div id="toast" className={"fixed bottom-6 left-1/2 z-[60] flex max-w-[calc(100%-2rem)] -translate-x-1/2 items-center gap-3 rounded-xl bg-slate-900 px-4 py-2 text-sm text-white shadow-lg transition dark:bg-slate-100 dark:text-slate-900" + (s.undo ? "" : " pointer-events-none")} style={{ opacity: s.on ? 1 : 0 }}>
      <span id="toast-msg">{s.msg}</span>
      <button type="button" id="toast-undo" onClick={doUndo} className={"shrink-0 cursor-pointer font-semibold text-[var(--p-200)] hover:underline dark:text-[var(--p-700)]" + (s.undo ? "" : " hidden")}>
        {tb("undo")}
      </button>
    </div>
  );
}

// ---------- 弹窗 ----------

/** 弹窗：点遮罩或按 Esc 关闭；打开时聚焦第一个输入框。wide 为 true 时 max-w-2xl，也可传宽度类名。 */
export function Modal({ onClose, children, wide }) {
  const body = useRef(null);
  useEffect(() => {
    const first = body.current && body.current.querySelector("input:not([type=hidden]), textarea, select");
    const h = setTimeout(() => first && first.focus(), 30);
    const onKey = (e) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      clearTimeout(h);
      document.removeEventListener("keydown", onKey);
    };
  }, []);
  return (
    <div id="modal" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4 backdrop-blur-[2px]" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div id="modal-body" ref={body} className={"max-h-[90vh] w-full overflow-y-auto rounded-2xl bg-[var(--surface)] p-6 shadow-xl " + (wide === true ? "max-w-2xl" : wide || "max-w-md")}>
        {children}
      </div>
    </div>
  );
}

/** 确认弹窗。 */
export function Confirm({ text, okText, onOk, onClose }) {
  return (
    <Modal onClose={onClose}>
      <div className="space-y-4">
        <div className="text-lg font-semibold t-strong">{tb("confirmTitle")}</div>
        <p className="text-sm t-body">{text}</p>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn btn-secondary" data-act="modal-close" onClick={onClose}>
            {tb("cancel")}
          </button>
          <button
            type="button"
            className="btn btn-danger"
            id="confirm-ok"
            onClick={() => {
              onClose();
              onOk();
            }}
          >
            {okText || tb("delete")}
          </button>
        </div>
      </div>
    </Modal>
  );
}

// ---------- 快捷键 ----------

const KEY_NAMES = { " ": "Space", ArrowLeft: "←", ArrowRight: "→", ArrowUp: "↑", ArrowDown: "↓", Enter: "Enter" };
export const isTyping = (e) => {
  const tag = e.target && e.target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || !!(e.target && e.target.isContentEditable);
};
const modalOpen = () => !!document.getElementById("modal");

/**
 * 单键快捷键（docs/08 §5.2）：焦点在输入框或弹窗打开时不触发；按 ? 查看全部。
 * keys: [{ key, label, fn }]，fn 每次渲染更新，总是读到最新状态。渲染页脚的「? 键盘快捷键」入口。
 */
export function Shortcuts({ keys }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(keys);
  ref.current = keys;
  useEffect(() => {
    const onKey = (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing || modalOpen() || isTyping(e)) return;
      if (e.key === "?" && ref.current.length) {
        e.preventDefault();
        setOpen(true);
        return;
      }
      const k = ref.current.find((x) => x.key === e.key);
      if (k) {
        e.preventDefault();
        k.fn(e);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  if (!keys.length) return null;
  const all = keys.concat([{ key: "?", label: tb("shortcuts") }, { key: "Esc", label: tb("close") }]);
  return (
    <>
      <footer className="pt-2 text-center text-xs t-faint">
        <button type="button" data-act="keys" onClick={() => setOpen(true)} className="cursor-pointer hover:text-[var(--p-600)]">
          <span className="kbd">?</span> {tb("shortcuts")}
        </button>
      </footer>
      {open && (
        <Modal onClose={() => setOpen(false)}>
          <div className="space-y-4">
            <div className="text-lg font-semibold t-strong">{tb("shortcuts")}</div>
            <ul className="space-y-2 text-sm t-body">
              {all.map((k) => (
                <li key={k.key + k.label} className="flex items-center justify-between gap-4">
                  <span>{k.label}</span>
                  <span className="kbd">{KEY_NAMES[k.key] || k.key.toUpperCase()}</span>
                </li>
              ))}
            </ul>
            <div className="flex justify-end">
              <button type="button" className="btn btn-secondary" data-act="modal-close" onClick={() => setOpen(false)}>
                {tb("close")}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}

// ---------- 页面骨架 ----------

/** 标题区：emoji + 应用名 + 副标题（默认取配置），children 放在右侧。 */
export function Header({ emoji, title, subtitle, children }) {
  const e = emoji ?? CONFIG.emoji;
  const sub = subtitle ?? CONFIG.subtitle;
  return (
    <header className="flex flex-wrap items-start justify-between gap-4">
      <div className="flex items-center gap-3">
        {e ? <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[var(--p-50)] text-2xl dark:bg-[var(--p-700)]/30">{e}</div> : null}
        <div className="min-w-0">
          <h1 className="font-display text-[1.65rem] leading-tight font-semibold tracking-tight t-strong">{title ?? CONFIG.title}</h1>
          {sub ? <p className="mt-0.5 text-sm t-muted">{sub}</p> : null}
        </div>
      </div>
      {children}
    </header>
  );
}

export function EmptyState({ emoji, text, children }) {
  return (
    <div className="py-12 text-center">
      <div className="text-4xl">{emoji}</div>
      <p className="mt-2 text-sm t-muted">{text}</p>
      {children}
    </div>
  );
}

// ---------- 表单字段（Field 契约，docs/08 §4.0） ----------

const INPUT_TYPES = { text: "text", email: "email", tel: "tel", url: "url", number: "number", date: "date" };
export const isEmpty = (v) => v === undefined || v === null || v === "";

/** 受控字段控件。value 为原始值，onChange(newValue)。 */
export function FieldControl({ f, value, onChange, idp }) {
  const id = idp + f.key;
  const v = isEmpty(value) ? "" : value;
  if (f.type === "textarea") return <textarea id={id} name={f.key} rows={3} className="input" placeholder={f.placeholder} value={v} onChange={(e) => onChange(e.target.value)} />;
  if (f.type === "select")
    return (
      <select id={id} name={f.key} className="input" value={v} onChange={(e) => onChange(e.target.value)}>
        <option value="">{tb("choose")}</option>
        {(f.options || []).map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    );
  if (f.type === "checkbox")
    return (
      <label className="inline-flex cursor-pointer items-center gap-2 text-sm t-body">
        <input type="checkbox" id={id} name={f.key} className="h-4 w-4 accent-[var(--p-600)]" checked={v === true || v === "true"} onChange={(e) => onChange(e.target.checked)} /> {f.placeholder || f.label}
      </label>
    );
  if (f.type === "rating") {
    const n = Number(v) || 0;
    return (
      <div className="flex gap-1" data-rating>
        {[1, 2, 3, 4, 5].map((i) => (
          <button key={i} type="button" data-act="rate" data-v={i} aria-label={String(i)} onClick={() => onChange(i)} className={"cursor-pointer text-2xl leading-none transition " + (i <= n ? "text-amber-400" : "text-slate-300 dark:text-slate-600")}>
            ★
          </button>
        ))}
        <input type="hidden" id={id} name={f.key} value={n || ""} />
      </div>
    );
  }
  const num = f.type === "number" ? { step: "any", min: f.min, max: f.max } : {};
  return <input type={INPUT_TYPES[f.type] || "text"} id={id} name={f.key} className="input" value={v} placeholder={f.placeholder} onChange={(e) => onChange(e.target.value)} {...num} />;
}

export function FieldBlock({ f, value, onChange, idp, error }) {
  return (
    <div className="space-y-1">
      <label className="field-label block" htmlFor={idp + f.key}>
        {f.label}
        {f.required && <span className="text-rose-500"> *</span>}
      </label>
      <FieldControl f={f} value={value} onChange={onChange} idp={idp} />
      <div className="err-text" data-err={f.key} hidden={!error}>
        {error}
      </div>
    </div>
  );
}

/** 把表单原始值转成存储值：数字 / 评分转 number，文本去首尾空格。 */
export const coerceValues = (fields, raw) => {
  const out = {};
  fields.forEach((f) => {
    const v = raw ? raw[f.key] : undefined;
    if (f.type === "checkbox") out[f.key] = v === true || v === "true";
    else if (f.type === "number" || f.type === "rating") out[f.key] = isEmpty(v) || String(v).trim() === "" ? "" : Number(v);
    else out[f.key] = isEmpty(v) ? "" : String(v).trim();
  });
  return out;
};

export const validateField = (f, v) => {
  if (isEmpty(v) || (f.type === "checkbox" && v === false) || (f.type === "rating" && !v)) return f.required ? tb("errRequired") : "";
  const s = String(v);
  if (f.type === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) return tb("errEmail");
  if (f.type === "tel" && !/^(\d{11}|\+\d[\d\s-]{5,19})$/.test(s)) return tb("errTel");
  if (f.type === "url" && !/^https?:\/\/[^\s.]+\.\S+$/.test(s)) return tb("errUrl");
  if (f.type === "number") {
    if (typeof v !== "number" || isNaN(v)) return tb("errNumber");
    if (f.min !== undefined && v < f.min) return tb("errMin", { n: f.min });
    if (f.max !== undefined && v > f.max) return tb("errMax", { n: f.max });
  }
  return "";
};

/** 校验一组字段：返回 { values, errors, ok }；不通过时聚焦第一个出错的字段（idp 为控件 id 前缀）。 */
export const validateFields = (fields, raw, idp) => {
  const values = coerceValues(fields, raw);
  const errors = {};
  let first = null;
  fields.forEach((f) => {
    const msg = validateField(f, values[f.key]);
    if (msg) {
      errors[f.key] = msg;
      if (!first) first = f;
    }
  });
  if (first && idp !== undefined) {
    const el = document.getElementById(idp + first.key);
    if (el && el.type !== "hidden") setTimeout(() => el.focus(), 0);
  }
  return { values, errors, ok: !first };
};

export const fmtValue = (f, v) => {
  if (!f || isEmpty(v)) return "";
  if (f.type === "checkbox") return v === true || v === "true" ? "✓" : "";
  if (f.type === "rating") return "★".repeat(Math.max(0, Math.min(5, Number(v) || 0)));
  return String(v);
};

// ---------- CSV 与下载 ----------

const csvCell = (v) => {
  const s = String(v ?? "");
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
export const toCsv = (rows) => rows.map((r) => r.map(csvCell).join(",")).join("\r\n");
export const parseCsv = (text) => {
  const rows = [];
  let row = [];
  let cell = "";
  let q = false;
  const s = String(text).replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"' && s[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
};
export const downloadFile = (name, text, type) => {
  const blob = new Blob(["﻿" + text], { type: type || "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    document.body.removeChild(a);
  }, 1000);
};

/** 页面容器：内容 + 提示条。 */
export function Page({ width, children }) {
  return (
    <>
      <div id="app" className={"mx-auto space-y-6 px-4 py-8 md:px-8 " + (width || "max-w-3xl")}>
        {children}
      </div>
      <ToastHost />
    </>
  );
}
