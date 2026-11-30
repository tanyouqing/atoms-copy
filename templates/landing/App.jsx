// 落地页模板（React）。吸顶导航与滚动高亮、首屏视觉、按配置渲染的区块（功能 / 数据 / 步骤 / 评价 / 价格 / FAQ / 图集 / 联系）、滚动淡入、邮箱收集与去重导出。
import { useEffect, useRef, useState } from "react";
import { CONFIG, DARK, Modal, PRIMARY, ToastHost, downloadFile, fmtDate, load, makeT, pal, save, toCsv, toast } from "./kit.jsx";

const TID = "landing";
const I18N = {
  "zh-CN": { menu: "菜单", recommended: "推荐", emailPh: "输入你的邮箱", subscribed: "提交成功，我们会尽快联系你", dup: "这个邮箱已经提交过啦", collected: "已有 {n} 人留下了邮箱", thanks: "感谢关注！", rights: "保留所有权利", planPicked: "已选择：{p}", planNoted: "我们已记下你感兴趣的方案：{p}", another: "再提交一个邮箱", leads: "已收集 {n} 个邮箱",
    leadsTitle: "收集到的邮箱", leadsHint: "只保存在当前浏览器里，可导出为 CSV。" },
  en: { menu: "Menu", recommended: "Popular", emailPh: "Enter your email", subscribed: "Thanks! We'll be in touch soon", dup: "This email is already on the list", collected: "{n} people have signed up", thanks: "Thanks for your interest!", rights: "All rights reserved", planPicked: "Selected: {p}", planNoted: "We noted your interest in {p}", another: "Add another email", leads: "{n} sign-ups",
    leadsTitle: "Sign-ups", leadsHint: "Stored only in this browser. Export as CSV." },
};
const t = makeT(I18N);
const KEY = "app:" + TID + ":data";

const HERO = CONFIG.hero || {};
const SECTIONS = Array.isArray(CONFIG.sections) ? CONFIG.sections : [];
const TITLED = SECTIONS.map((s, i) => ({ s, i })).filter((x) => x.s.title);
const NAV = (CONFIG.nav || []).slice(0, TITLED.length).map((label, j) => ({ label, target: "sec-" + TITLED[j].i }));
const findIdx = (type) => SECTIONS.findIndex((s) => s.type === type);
const CONTACT = findIdx("contact");
const CTA_TARGET = CONTACT >= 0 ? "sec-" + CONTACT : findIdx("pricing") >= 0 ? "sec-" + findIdx("pricing") : SECTIONS.length ? "sec-0" : "";
const BRAND = CONFIG.brand || CONFIG.title;
const TILE_PALETTES = [CONFIG.theme && CONFIG.theme.primary, "sky", "violet", "amber", "rose", "emerald", "orange", "teal", "blue"];
const tileBg = (i) => {
  const a = pal(TILE_PALETTES[i % TILE_PALETTES.length]);
  return { background: "linear-gradient(135deg," + (DARK ? a[5] + "," + a[3] : a[1] + "," + a[3]) + ")" };
};
const brandGradient = { background: "linear-gradient(135deg," + PRIMARY[5] + "," + PRIMARY[3] + ")" };
const REDUCED = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
/** 滚动出现：每个区块第一次进入视口时淡入。减弱动效或不支持时直接显示。 */
const REVEAL = "IntersectionObserver" in window && !REDUCED;

const loadData = () => {
  const d = load(KEY, null);
  if (d && d.version === 1 && Array.isArray(d.items)) return d;
  const fresh = { version: 1, items: [] };
  save(KEY, fresh);
  return fresh;
};
const scrollToTarget = (target) => {
  if (target === "top") return window.scrollTo({ top: 0, behavior: "smooth" });
  const sec = document.getElementById(target);
  if (sec) sec.scrollIntoView({ behavior: "smooth", block: "start" });
};

function Wrap({ children }) {
  return <div className="mx-auto max-w-6xl px-4 md:px-8">{children}</div>;
}
function SectionTitle({ title }) {
  return <h2 className="text-center font-display text-2xl font-semibold tracking-tight t-strong md:text-4xl">{title}</h2>;
}
function Goto({ target, className, children, onGo }) {
  return (
    <button type="button" data-act="goto" data-target={target} className={className} onClick={() => onGo(target)}>
      {children}
    </button>
  );
}

/** 统计数字滚动：只对以数字开头的值生效（如 "12万+" "98%"），其余原样显示。 */
function CountUp({ value, run }) {
  const [text, setText] = useState(value);
  useEffect(() => {
    if (!run || REDUCED) return;
    const m = String(value).match(/^([^\d]*)([\d,.]+)(.*)$/);
    if (!m) return;
    const target = Number(m[2].replace(/,/g, ""));
    const dec = (m[2].split(".")[1] || "").length;
    const t0 = performance.now();
    let raf = 0;
    const step = (now) => {
      const k = Math.min(1, (now - t0) / 900);
      const v = target * (1 - Math.pow(1 - k, 3));
      if (k < 1) {
        setText(m[1] + (m[2].includes(",") ? v.toLocaleString("en", { maximumFractionDigits: dec, minimumFractionDigits: dec }) : v.toFixed(dec)) + m[3]);
        raf = requestAnimationFrame(step);
      } else setText(value);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [run, value]);
  return (
    <div className="num text-3xl font-semibold md:text-5xl" data-count={value}>
      {text}
    </div>
  );
}

function HeroVisual() {
  if (HERO.visual === "emojiGrid") {
    const em = (HERO.visualEmojis && HERO.visualEmojis.length ? HERO.visualEmojis : [CONFIG.emoji]).slice(0, 9);
    return (
      <div className="grid grid-cols-3 gap-3 sm:gap-4">
        {em.map((e, i) => (
          <div key={i} className="flex aspect-square items-center justify-center rounded-3xl text-4xl shadow-sm transition hover:-translate-y-1 sm:text-5xl" style={tileBg(i)}>
            {e}
          </div>
        ))}
      </div>
    );
  }
  if (HERO.visual === "mockup") {
    const feats = (SECTIONS.find((s) => s.type === "features") || { items: [] }).items.slice(0, 4);
    return (
      <div className="mx-auto w-64 rounded-[2.5rem] border-8 border-slate-900 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900">
        <div className="mx-auto mt-2 h-1.5 w-16 rounded-full bg-slate-200 dark:bg-slate-700" />
        <div className="space-y-3 p-4">
          <div className="rounded-2xl p-4 text-white" style={{ background: "linear-gradient(135deg," + PRIMARY[4] + "," + PRIMARY[3] + ")" }}>
            <div className="text-2xl">{CONFIG.emoji}</div>
            <div className="mt-2 text-sm font-semibold">{BRAND}</div>
            <div className="mt-1 text-xs opacity-80">{HERO.eyebrow || ""}</div>
          </div>
          {feats.map((f, i) => (
            <div key={i} className="flex items-center gap-3 rounded-xl surface-2 p-3">
              <span className="text-xl">{f.emoji}</span>
              <div className="min-w-0">
                <div className="truncate text-xs font-semibold t-strong">{f.title}</div>
                <div className="mt-1 h-1.5 w-20 rounded-full bg-slate-200 dark:bg-slate-700" />
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }
  return (
    <div className="relative mx-auto aspect-square w-full max-w-sm">
      <div className="absolute inset-6 rounded-full opacity-70 blur-3xl" style={{ background: PRIMARY[3] }} />
      <div className="absolute top-0 right-4 h-40 w-40 rounded-full opacity-60 blur-2xl" style={{ background: pal("sky")[2] }} />
      <div className="absolute bottom-4 left-0 h-44 w-44 rounded-full opacity-60 blur-2xl" style={{ background: pal("violet")[2] }} />
      <div className="absolute inset-0 flex items-center justify-center text-8xl drop-shadow-xl">{CONFIG.emoji}</div>
    </div>
  );
}

function Contact({ s, leads, plan, setPlan, joined, setJoined, onJoin }) {
  const [email, setEmail] = useState("");
  const [err, setErr] = useState("");
  const input = useRef(null);
  const submit = (e) => {
    e.preventDefault();
    const v = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) {
      setErr(t("errEmail"));
      if (input.current) input.current.focus();
      return;
    }
    setErr("");
    if (leads.some((x) => x.email === v)) return toast(t("dup"));
    onJoin(v);
    setEmail("");
  };
  let body;
  if (s.collectEmail && joined)
    body = (
      <div className="rise mx-auto mt-8 max-w-md rounded-2xl bg-white/15 px-6 py-5 backdrop-blur">
        <div className="text-3xl">🎉</div>
        <p className="mt-2 font-semibold">{t("subscribed")}</p>
        {plan && <p className="mt-1 text-sm opacity-90">{t("planNoted", { p: plan })}</p>}
        <button
          type="button"
          data-act="again"
          className="mt-3 cursor-pointer text-xs underline opacity-80 hover:opacity-100"
          onClick={() => {
            setJoined(false);
            setTimeout(() => input.current && input.current.focus(), 0);
          }}
        >
          {t("another")}
        </button>
      </div>
    );
  else if (s.collectEmail)
    body = (
      <>
        {plan && (
          <div className="mt-6 inline-flex items-center gap-2 rounded-full bg-white/20 px-3 py-1 text-xs">
            {t("planPicked", { p: plan })}{" "}
            <button type="button" data-act="unplan" className="cursor-pointer opacity-80 hover:opacity-100" aria-label="clear" onClick={() => setPlan("")}>✕</button>
          </div>
        )}
        <form data-submit="email" className="mx-auto mt-8 flex max-w-md flex-col gap-3 sm:flex-row" noValidate onSubmit={submit}>
          <input id="email" ref={input} type="email" autoComplete="email" className="w-full rounded-xl border-0 bg-white px-4 py-3 text-sm text-slate-900 placeholder:text-slate-400 focus:ring-2 focus:ring-white/60 focus:outline-none" placeholder={t("emailPh")} value={email} onChange={(e) => setEmail(e.target.value)} />
          <button type="submit" className="btn shrink-0 bg-slate-900 px-6 py-3 text-white hover:bg-slate-800">{s.buttonText}</button>
        </form>
        <p id="email-err" className="mt-2 text-xs text-white/90" hidden={!err}>{err}</p>
        {leads.length > 0 && <p className="mt-4 text-xs opacity-80">{t("collected", { n: leads.length })}</p>}
      </>
    );
  else
    body = (
      <button type="button" data-act="contact-btn" className="btn mt-8 bg-white px-6 py-3 text-base text-slate-900 hover:bg-slate-100" onClick={() => toast(t("thanks"))}>
        {s.buttonText}
      </button>
    );
  return (
    <div className="relative overflow-hidden rounded-3xl px-6 py-12 text-center text-white md:px-12 md:py-16" style={brandGradient}>
      <h2 className="text-2xl font-bold md:text-4xl">{s.title}</h2>
      <p className="mx-auto mt-3 max-w-xl text-sm opacity-90 md:text-base">{s.text}</p>
      {body}
    </div>
  );
}

function SectionBody({ s, si, seen, onPhoto, onPlan, contact }) {
  switch (s.type) {
    case "features":
      return (
        <>
          <SectionTitle title={s.title} />
          <div className={"mt-10 grid gap-4 sm:grid-cols-2 " + (s.items.length === 4 ? "" : "lg:grid-cols-3")}>
            {s.items.map((it, i) => (
              <div key={i} className="card transition hover:-translate-y-0.5 hover:shadow-md">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--p-50)] text-2xl dark:bg-[var(--p-700)]/30">{it.emoji}</div>
                <h3 className="mt-4 text-lg font-semibold t-strong">{it.title}</h3>
                <p className="mt-2 text-sm leading-relaxed t-body">{it.desc}</p>
              </div>
            ))}
          </div>
        </>
      );
    case "stats":
      return (
        <div className={"grid grid-cols-2 gap-4 rounded-3xl p-6 md:p-10 " + (s.items.length === 3 ? "md:grid-cols-3" : s.items.length === 4 ? "md:grid-cols-4" : "")} style={brandGradient}>
          {s.items.map((it, i) => (
            <div key={i} className="text-center text-white">
              <CountUp value={it.value} run={!REVEAL || seen} />
              <div className="mt-1 text-sm opacity-80">{it.label}</div>
            </div>
          ))}
        </div>
      );
    case "steps":
      return (
        <>
          <SectionTitle title={s.title} />
          <ol className={"mt-10 grid gap-4 " + ["", "md:grid-cols-1", "md:grid-cols-2", "md:grid-cols-3"][Math.min(s.items.length, 3)]}>
            {s.items.map((it, i) => (
              <li key={i} className="card relative">
                <div className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--p-600)] text-sm font-bold text-white">{i + 1}</div>
                <h3 className="mt-4 text-lg font-semibold t-strong">{it.title}</h3>
                <p className="mt-2 text-sm leading-relaxed t-body">{it.desc}</p>
              </li>
            ))}
          </ol>
        </>
      );
    case "testimonials":
      return (
        <>
          <SectionTitle title={s.title} />
          <div className="mt-10 grid gap-4 md:grid-cols-2">
            {s.items.map((it, i) => (
              <figure key={i} className="card flex flex-col">
                <div className="text-3xl leading-none t-primary">“</div>
                <blockquote className="mt-2 flex-1 text-sm leading-relaxed t-body">{it.quote}</blockquote>
                <figcaption className="mt-5 flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-full text-sm font-bold text-white" style={tileBg(i + 1)}>{String(it.name).slice(0, 1)}</div>
                  <div>
                    <div className="text-sm font-semibold t-strong">{it.name}</div>
                    <div className="text-xs t-muted">{it.role}</div>
                  </div>
                </figcaption>
              </figure>
            ))}
          </div>
        </>
      );
    case "pricing":
      return (
        <>
          <SectionTitle title={s.title} />
          <div className={"mx-auto mt-10 grid max-w-5xl items-stretch gap-4 " + (s.plans.length === 3 ? "md:grid-cols-3" : "md:grid-cols-2")}>
            {s.plans.map((p, i) => (
              <div key={i} className={"relative flex flex-col rounded-2xl border p-6 shadow-sm " + (p.highlight ? "border-[var(--p-500)] bg-white ring-2 ring-[var(--p-500)] dark:bg-slate-900 md:-translate-y-2" : "line surface")}>
                {p.highlight && <span className="absolute -top-3 left-1/2 -translate-x-1/2 rounded-full bg-[var(--p-600)] px-3 py-1 text-xs font-semibold text-white">{t("recommended")}</span>}
                <h3 className="text-lg font-semibold t-strong">{p.name}</h3>
                <div className="mt-3 flex items-baseline gap-1">
                  <span className="text-4xl font-extrabold t-strong">{p.price}</span>
                  <span className="text-sm t-muted">{p.period}</span>
                </div>
                <ul className="mt-6 flex-1 space-y-2">
                  {p.features.map((f, k) => (
                    <li key={k} className="flex gap-2 text-sm t-body">
                      <span className="t-primary">✓</span>
                      {f}
                    </li>
                  ))}
                </ul>
                <button type="button" data-act="plan" data-plan={p.name} className={"btn mt-6 w-full " + (p.highlight ? "btn-primary" : "btn-secondary")} onClick={() => onPlan(p.name)}>
                  {p.cta}
                </button>
              </div>
            ))}
          </div>
        </>
      );
    case "faq":
      return (
        <>
          <SectionTitle title={s.title} />
          <div className="mx-auto mt-10 max-w-3xl space-y-3">
            {s.items.map((it, i) => (
              <details key={i} className="group card p-0 md:p-0">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-5 py-4 text-left font-medium t-strong [&::-webkit-details-marker]:hidden">
                  {it.q}
                  <span className="shrink-0 text-xl t-faint transition group-open:rotate-45">＋</span>
                </summary>
                <p className="px-5 pb-5 text-sm leading-relaxed t-body">{it.a}</p>
              </details>
            ))}
          </div>
        </>
      );
    case "gallery":
      return (
        <>
          <SectionTitle title={s.title} />
          <div className="mt-10 grid grid-cols-2 gap-4 md:grid-cols-3">
            {s.items.map((it, i) => (
              <div key={i} data-act="photo" data-i={i} data-s={si} onClick={() => onPhoto(si, i)} className="group cursor-zoom-in overflow-hidden rounded-2xl border line surface shadow-sm">
                <div className="flex aspect-[4/3] items-center justify-center text-5xl transition group-hover:scale-105" style={tileBg(i)}>{it.emoji}</div>
                <div className="p-4">
                  <h3 className="text-sm font-semibold t-strong">{it.title}</h3>
                  <p className="mt-1 text-xs t-muted">{it.caption}</p>
                </div>
              </div>
            ))}
          </div>
        </>
      );
    case "contact":
      return <Contact s={s} {...contact} />;
    default:
      return null;
  }
}

function Leads({ leads, onClose }) {
  const rows = leads.slice().sort((a, b) => b.at - a.at);
  const exportCsv = () => downloadFile(BRAND + "-emails.csv", toCsv([["email", "plan", "time"]].concat(leads.map((r) => [r.email, r.plan || "", new Date(r.at).toISOString()]))));
  return (
    <Modal onClose={onClose}>
      <div className="space-y-4">
        <div>
          <div className="text-lg font-semibold t-strong">{t("leadsTitle")}</div>
          <p className="text-xs t-faint">{t("leadsHint")}</p>
        </div>
        <ul className="max-h-72 divide-y divide-slate-100 overflow-y-auto text-sm dark:divide-slate-800">
          {rows.map((r) => (
            <li key={r.email} className="flex items-center justify-between gap-3 py-2">
              <span className="min-w-0 truncate t-body">{r.email}</span>
              {r.plan && <span className="tag tag-primary">{r.plan}</span>}
              <span className="shrink-0 text-xs t-faint">{fmtDate(new Date(r.at))}</span>
            </li>
          ))}
        </ul>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn btn-secondary" data-act="modal-close" onClick={onClose}>{t("close")}</button>
          <button type="button" className="btn btn-primary" data-act="leads-csv" onClick={exportCsv}>↓ CSV</button>
        </div>
      </div>
    </Modal>
  );
}

export default function App() {
  const [data, setDataState] = useState(loadData);
  const leads = data.items;
  const [menuOpen, setMenuOpen] = useState(false);
  const [plan, setPlan] = useState("");
  const [joined, setJoined] = useState(false);
  const [seen, setSeen] = useState(() => new Set());
  const [scrolled, setScrolled] = useState(false);
  const [showTop, setShowTop] = useState(false);
  const [active, setActive] = useState("");
  const [photo, setPhoto] = useState(null); // {s, i}
  const [showLeads, setShowLeads] = useState(false);

  // 滚动：导航栏底色、回到顶部按钮、视口上 1/3 处所在区块的导航高亮
  useEffect(() => {
    const onScroll = () => {
      setScrolled(window.scrollY > 8);
      setShowTop(window.scrollY > 600);
      let cur = "";
      if (window.scrollY > 40)
        NAV.forEach((n) => {
          const el = document.getElementById(n.target);
          if (el && el.getBoundingClientRect().top < window.innerHeight / 3) cur = n.target;
        });
      setActive(cur);
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, []);

  // 区块第一次进入视口时淡入（统计数字顺带滚动计数）
  useEffect(() => {
    if (!REVEAL) return;
    const io = new IntersectionObserver(
      (entries) =>
        entries.forEach((en) => {
          if (!en.isIntersecting) return;
          io.unobserve(en.target);
          setSeen((s) => (s.has(en.target.id) ? s : new Set(s).add(en.target.id)));
        }),
      { threshold: 0.12 }
    );
    document.querySelectorAll("[data-reveal]").forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, []);

  const go = (target) => {
    setMenuOpen(false);
    scrollToTarget(target);
  };
  const pickPlan = (name) => {
    setPlan(name);
    if (CONTACT >= 0 && SECTIONS[CONTACT].collectEmail) setJoined(false);
    if (CONTACT >= 0) scrollToTarget("sec-" + CONTACT);
    toast(t("planPicked", { p: name }));
  };
  const join = (email) => {
    const next = { ...data, items: data.items.concat([{ email, at: Date.now(), plan: plan || undefined }]) };
    save(KEY, next);
    setDataState(next);
    setJoined(true);
    toast(t("subscribed"));
  };

  const navOn = scrolled || menuOpen;
  const navLink = (n, mobile) => (
    <Goto
      key={n.target}
      target={n.target}
      onGo={go}
      className={
        mobile
          ? "block w-full cursor-pointer rounded-lg px-3 py-2.5 text-left text-sm font-medium t-body hover:bg-slate-100 dark:hover:bg-slate-800"
          : "cursor-pointer rounded-lg px-3 py-2 text-sm font-medium transition hover:text-[var(--p-600)] " + (active === n.target ? "text-[var(--p-600)] bg-[var(--p-50)] dark:bg-[var(--p-700)]/25" : "t-body")
      }
    >
      {n.label}
    </Goto>
  );
  const photoSec = photo && SECTIONS[photo.s];
  const photoItem = photoSec && photoSec.items[photo.i];

  return (
    <>
      <div id="app">
        <nav id="nav" className={"sticky top-0 z-40 border-b transition " + (navOn ? "line bg-white/85 shadow-sm backdrop-blur dark:bg-slate-950/85" : "border-transparent")}>
          <Wrap>
            <div className="flex h-16 items-center justify-between gap-4">
              <Goto target="top" onGo={go} className="flex cursor-pointer items-center gap-2 text-lg font-bold t-strong">
                <span className="text-2xl">{CONFIG.emoji}</span>
                {BRAND}
              </Goto>
              <div className="hidden items-center gap-1 md:flex">{NAV.map((n) => navLink(n, false))}</div>
              <div className="flex items-center gap-2">
                {CTA_TARGET && (
                  <Goto target={CTA_TARGET} onGo={go} className="btn btn-primary hidden sm:inline-flex">
                    {HERO.primaryCta}
                  </Goto>
                )}
                {NAV.length > 0 && (
                  <button type="button" data-act="menu" className="icon-btn h-10 w-10 text-xl md:hidden" aria-label={t("menu")} onClick={() => setMenuOpen(!menuOpen)}>
                    {menuOpen ? "✕" : "☰"}
                  </button>
                )}
              </div>
            </div>
            {menuOpen && (
              <div className="space-y-1 border-t line pb-4 pt-2 md:hidden">
                {NAV.map((n) => navLink(n, true))}
                {CTA_TARGET && (
                  <Goto target={CTA_TARGET} onGo={go} className="btn btn-primary mt-2 w-full">
                    {HERO.primaryCta}
                  </Goto>
                )}
              </div>
            )}
          </Wrap>
        </nav>

        <header id="sec-top" className="relative overflow-hidden">
          <div className="pointer-events-none absolute inset-x-0 -top-40 h-80 opacity-40 blur-3xl" style={{ background: "radial-gradient(closest-side," + PRIMARY[2] + ",transparent)" }} />
          <Wrap>
            <div className="relative grid items-center gap-12 py-16 md:grid-cols-2 md:py-24">
              <div className="space-y-6 text-center md:text-left">
                {HERO.eyebrow && <span className="tag tag-primary px-3 py-1">{HERO.eyebrow}</span>}
                <h1 className="font-display text-4xl leading-[1.1] font-semibold tracking-tight t-strong md:text-6xl">{HERO.headline}</h1>
                <p className="text-base leading-relaxed t-body md:text-lg">{HERO.subheadline}</p>
                <div className="flex flex-col justify-center gap-3 sm:flex-row md:justify-start">
                  {CTA_TARGET && (
                    <Goto target={CTA_TARGET} onGo={go} className="btn btn-primary px-6 py-3 text-base">
                      {HERO.primaryCta}
                    </Goto>
                  )}
                  {HERO.secondaryCta && SECTIONS.length > 0 && (
                    <Goto target="sec-0" onGo={go} className="btn btn-secondary px-6 py-3 text-base">
                      {HERO.secondaryCta}
                    </Goto>
                  )}
                </div>
              </div>
              <div>
                <HeroVisual />
              </div>
            </div>
          </Wrap>
        </header>

        {SECTIONS.map((s, i) => {
          const id = "sec-" + i;
          const shown = !REVEAL || seen.has(id);
          return (
            <section key={i} id={id} data-reveal className={"scroll-mt-20 py-12 transition duration-700 md:py-20" + (s.type === "testimonials" || s.type === "faq" ? " surface-2" : "") + (shown ? "" : " translate-y-6 opacity-0")}>
              <Wrap>
                <SectionBody s={s} si={i} seen={shown} onPhoto={(si, k) => setPhoto({ s: si, i: k })} onPlan={pickPlan} contact={{ leads, plan, setPlan, joined, setJoined, onJoin: join }} />
              </Wrap>
            </section>
          );
        })}

        <footer className="mt-8 border-t line py-10">
          <Wrap>
            <div className="flex flex-col items-center justify-between gap-4 text-sm t-muted md:flex-row">
              <div className="flex items-center gap-2">
                <span>{CONFIG.emoji}</span>
                <span className="font-semibold t-strong">{BRAND}</span>
                <span>· {(CONFIG.footer && CONFIG.footer.text) || ""}</span>
              </div>
              <div className="flex flex-wrap justify-center gap-4">
                {((CONFIG.footer && CONFIG.footer.links) || []).map((l, i) => (
                  <span key={i} className="cursor-default hover:text-[var(--p-600)]">{l}</span>
                ))}
              </div>
            </div>
            <p className="mt-6 text-center text-xs t-faint">
              © {new Date().getFullYear()} {BRAND} · {t("rights")}
              {leads.length > 0 && (
                <>
                  {" · "}
                  <button type="button" data-act="leads" className="cursor-pointer underline-offset-2 hover:text-[var(--p-600)] hover:underline" onClick={() => setShowLeads(true)}>
                    {t("leads", { n: leads.length })}
                  </button>
                </>
              )}
            </p>
          </Wrap>
        </footer>
        <button type="button" id="to-top" data-act="goto" data-target="top" aria-label="top" onClick={() => go("top")} className={"fixed right-5 bottom-5 z-30 flex h-11 w-11 cursor-pointer items-center justify-center rounded-full border line surface text-lg t-body shadow-lg transition hover:text-[var(--p-600)] " + (showTop ? "" : "pointer-events-none opacity-0")}>
          ↑
        </button>
      </div>

      {photoItem && (
        <Modal onClose={() => setPhoto(null)}>
          <div className="space-y-4">
            <div className="flex aspect-[4/3] items-center justify-center rounded-2xl text-8xl" style={tileBg(photo.i)}>{photoItem.emoji}</div>
            <div>
              <h3 className="text-lg font-semibold t-strong">{photoItem.title}</h3>
              <p className="mt-1 text-sm t-body">{photoItem.caption}</p>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-xs t-faint">{photo.i + 1} / {photoSec.items.length}</span>
              <div className="flex gap-2">
                {photo.i > 0 && <button type="button" className="btn btn-secondary" data-act="photo" onClick={() => setPhoto({ s: photo.s, i: photo.i - 1 })}>←</button>}
                {photo.i < photoSec.items.length - 1 && <button type="button" className="btn btn-secondary" data-act="photo" onClick={() => setPhoto({ s: photo.s, i: photo.i + 1 })}>→</button>}
                <button type="button" className="btn btn-secondary" data-act="modal-close" onClick={() => setPhoto(null)}>{t("close")}</button>
              </div>
            </div>
          </div>
        </Modal>
      )}
      {showLeads && <Leads leads={leads} onClose={() => setShowLeads(false)} />}
      <ToastHost />
    </>
  );
}
