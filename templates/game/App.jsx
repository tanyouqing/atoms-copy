// 小游戏模板（React）。五种玩法：猜数字 / 记忆翻牌 / 贪吃蛇 / 知识问答 / 2048，参数与文案由 APP_CONFIG 驱动。
import { useEffect, useRef, useState } from "react";
import { CONFIG, DARK, PRIMARY, Confirm, Header, Page, Shortcuts, fmtDate, load, makeT, save, toast, usePersistent } from "./kit.jsx";

const TID = "game";
const I18N = {
  "zh-CN": {
    rules: "游戏规则", start: "开始游戏", again: "再来一局", best: "最好成绩", played: "已玩 {n} 局", none: "暂无", newBest: "🎉 新纪录！",
    attempts: "剩余次数", steps: "步数", time: "用时", score: "得分", question: "第 {i}/{n} 题", pause: "暂停", resume: "继续", paused: "已暂停，按空格或点「继续」",
    guessPh: "输入 {min}-{max} 之间的整数", guess: "猜", tooBig: "大了", tooSmall: "小了", correct: "猜中了", rangeErr: "请输入 {min}-{max} 之间的整数", repeatErr: "这个数已经猜过了",
    answerWas: "答案是 {n}", attemptsUnit: "{n} 次", movesUnit: "{n} 步", secUnit: "{n} 秒", pointsUnit: "{n} 分", next: "下一题", finish: "查看结果", right: "回答正确", wrong: "回答错误", timeout: "时间到",
    review: "错题回顾", yourAnswer: "你的答案", rightAnswer: "正确答案", allRight: "全部答对，太厉害了！", noAnswer: "未作答", timeLeft: "剩余时间", quit: "放弃", quitConfirm: "确定放弃本局吗？",
    result: "本局成绩", difficulty: "难度", d_easy: "简单", d_normal: "标准", d_hard: "困难", changeDiff: "换个难度", historyTitle: "我的战绩", clearHistory: "清空战绩",
    clearConfirm: "确定清空所有战绩和最好成绩吗？", cleared: "战绩已清空", games: "局数", winRate: "胜率", avg: "平均成绩", older: "较早", latest: "最近",
    controls: "方向键 / WASD 控制，空格暂停",
  },
  en: {
    rules: "How to play", start: "Start", again: "Play again", best: "Best", played: "{n} games played", none: "—", newBest: "🎉 New record!",
    attempts: "Attempts left", steps: "Moves", time: "Time", score: "Score", question: "Question {i}/{n}", pause: "Pause", resume: "Resume", paused: "Paused. Press Space or Resume",
    guessPh: "Enter a whole number {min}-{max}", guess: "Guess", tooBig: "Too high", tooSmall: "Too low", correct: "Correct", rangeErr: "Enter a whole number between {min} and {max}", repeatErr: "You already tried that number",
    answerWas: "The answer was {n}", attemptsUnit: "{n} tries", movesUnit: "{n} moves", secUnit: "{n}s", pointsUnit: "{n} pts", next: "Next", finish: "See results", right: "Correct", wrong: "Wrong", timeout: "Time's up",
    review: "Review", yourAnswer: "Your answer", rightAnswer: "Correct answer", allRight: "Perfect score!", noAnswer: "No answer", timeLeft: "Time left", quit: "Quit", quitConfirm: "Quit this round?",
    result: "This round", difficulty: "Difficulty", d_easy: "Easy", d_normal: "Normal", d_hard: "Hard", changeDiff: "Change difficulty", historyTitle: "Your record", clearHistory: "Clear record",
    clearConfirm: "Clear all games and best scores?", cleared: "Record cleared", games: "Games", winRate: "Win rate", avg: "Average", older: "Older", latest: "Latest",
    controls: "Arrow keys / WASD to move, Space to pause",
  },
};
const I18N_2048 = {
  "zh-CN": { g2048Hint: "方向键 / WASD 或在棋盘上滑动", resumed: "已恢复上次的棋局", target: "目标", maxTile: "最大方块", noMoves: "没有可以移动的格子了" },
  en: { g2048Hint: "Arrow keys / WASD, or swipe on the board", resumed: "Your last board was restored", target: "Target", maxTile: "Best tile", noMoves: "No moves left" },
};
Object.keys(I18N).forEach((k) => Object.assign(I18N[k], I18N_2048[k]));
const t = makeT(I18N);
const KEY = "app:" + TID + ":data";
const META_KEY = "app:" + TID + ":meta";
const SAVE_2048 = "app:" + TID + ":2048";

const G0 = CONFIG.game || { kind: "guessNumber", min: 1, max: 100, maxAttempts: 7 };
const KIND_EMOJI = { guessNumber: "🔢", memory: "🃏", snake: "🐍", quiz: "🧠", 2048: "🧮" };
// 越小越好：猜数字（次数）、翻牌（步数）；越大越好：贪吃蛇、问答、2048（得分）
const LOWER_BETTER = G0.kind === "guessNumber" || G0.kind === "memory";
const UNIT_KEY = { guessNumber: "attemptsUnit", memory: "movesUnit", snake: "pointsUnit", quiz: "pointsUnit", 2048: "pointsUnit" };
const unit = (n) => t(UNIT_KEY[G0.kind] || "pointsUnit", { n });
/** 难度：只调整参数（次数 / 时限 / 速度 / 对数 / 目标），每档单独记最好成绩。问答没有难度。 */
const DIFFS = G0.kind === "quiz" ? [] : ["easy", "normal", "hard"];
const bestKey = (diff) => (diff === "normal" ? "best" : "best_" + diff);

const shuffle = (arr) => {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

function applyDiff(diff) {
  const G = Object.assign({}, G0);
  const k = diff === "easy" ? 1 : diff === "hard" ? -1 : 0;
  if (!k) return G;
  if (G.kind === "guessNumber") G.maxAttempts = Math.max(3, Math.min(20, G0.maxAttempts + (k > 0 ? 3 : -2)));
  if (G.kind === "snake") G.speedMs = Math.round(Math.max(60, G0.speedMs * (k > 0 ? 1.35 : 0.7)));
  if (G.kind === "memory") {
    const uniq = new Set(G0.symbols || []).size;
    G.pairs = Math.max(4, Math.min(12, uniq, G0.pairs + (k > 0 ? -2 : 2)));
    if (G0.timeLimitSec) G.timeLimitSec = Math.max(10, Math.round(G0.timeLimitSec * (k > 0 ? 1.5 : 0.7)));
  }
  if (G.kind === "2048") G.target = Math.max(64, Math.min(8192, k > 0 ? G0.target / 2 : G0.target * 2));
  return G;
}

const confetti = () => {
  const bits = ["🎉", "✨", "🎊", "⭐", CONFIG.emoji];
  for (let i = 0; i < 26; i++) {
    const el = document.createElement("span");
    el.className = "confetti";
    el.textContent = bits[i % bits.length];
    el.style.left = Math.random() * 100 + "vw";
    el.style.fontSize = 14 + Math.random() * 16 + "px";
    el.style.animationDelay = Math.random() * 0.5 + "s";
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 2600);
  }
};

function Stat({ label, value, id }) {
  return (
    <div className="min-w-0 rounded-xl surface-2 px-3 py-2 text-center">
      <div className="text-xs t-faint">{label}</div>
      <div className="text-lg font-bold t-strong tabular-nums" id={id}>
        {value}
      </div>
    </div>
  );
}

/** 每 250ms 刷新一次的秒表。 */
function useClock(running, startAt) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!running) return;
    const h = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(h);
  }, [running, startAt]);
  return Math.max(0, Math.floor((now - startAt) / 1000));
}

// ---------- 猜数字 ----------

function GuessGame({ G, onFinish }) {
  const [target] = useState(() => G.min + Math.floor(Math.random() * (G.max - G.min + 1)));
  const [history, setHistory] = useState([]);
  const [err, setErr] = useState("");
  const [value, setValue] = useState("");
  const input = useRef(null);
  useEffect(() => {
    if (input.current) input.current.focus();
  }, [history.length, err]);
  const submit = (e) => {
    e.preventDefault();
    const raw = value.trim();
    const n = Number(raw);
    if (raw === "" || !Number.isInteger(n) || n < G.min || n > G.max) return setErr(t("rangeErr", { min: G.min, max: G.max }));
    if (history.some((h) => h.n === n)) return setErr(t("repeatErr"));
    setErr("");
    setValue("");
    const r = n === target ? 0 : n > target ? 1 : -1;
    const next = history.concat([{ n, r }]);
    setHistory(next);
    if (r === 0) return onFinish(true, next.length);
    if (next.length >= G.maxAttempts) onFinish(false, next.length, t("answerWas", { n: target }));
  };
  return (
    <>
      <div className="grid grid-cols-2 gap-3">
        <Stat label={t("attempts")} value={G.maxAttempts - history.length} />
        <Stat label={t("steps")} value={history.length} />
      </div>
      <form data-submit="guess" className="flex gap-2" noValidate onSubmit={submit}>
        <input ref={input} id="guess" type="number" inputMode="numeric" className="input text-lg" placeholder={t("guessPh", { min: G.min, max: G.max })} value={value} onChange={(e) => setValue(e.target.value)} />
        <button type="submit" className="btn btn-primary shrink-0 px-6">
          {t("guess")}
        </button>
      </form>
      {err && <div className="err-text">{err}</div>}
      <ul className="space-y-2">
        {history
          .slice()
          .reverse()
          .map((h, i) => (
            <li key={h.n} className="flex items-center justify-between rounded-xl surface-2 px-4 py-2.5 text-sm">
              <span className="t-faint">#{history.length - i}</span>
              <span className="text-lg font-bold t-strong">{h.n}</span>
              <span className={"tag " + (h.r === 0 ? "tag-primary" : "tag-muted")}>{h.r > 0 ? "↓ " + t("tooBig") : h.r < 0 ? "↑ " + t("tooSmall") : "🎯 " + t("correct")}</span>
            </li>
          ))}
      </ul>
    </>
  );
}

// ---------- 记忆翻牌 ----------

function MemoryGame({ G, startAt, onFinish }) {
  const [cards, setCards] = useState(() => {
    const syms = shuffle(Array.from(new Set(G.symbols || []))).slice(0, G.pairs);
    return shuffle(syms.concat(syms)).map((s, i) => ({ i, s, open: false, done: false }));
  });
  const [moves, setMoves] = useState(0);
  const picked = useRef([]);
  const lock = useRef(false);
  const ended = useRef(false);
  const sec = useClock(true, startAt);
  const left = G.timeLimitSec ? Math.max(0, G.timeLimitSec - sec) : null;
  useEffect(() => {
    if (left === 0 && !ended.current) {
      ended.current = true;
      onFinish(false, moves);
    }
  }, [left]);

  const flip = (c) => {
    if (lock.current || ended.current || c.open || c.done) return;
    const opened = cards.map((x) => (x.i === c.i ? { ...x, open: true } : x));
    picked.current = picked.current.concat([c]);
    if (picked.current.length < 2) return setCards(opened);
    const [a, b] = picked.current;
    picked.current = [];
    const m = moves + 1;
    setMoves(m);
    if (a.s === b.s) {
      const next = opened.map((x) => (x.i === a.i || x.i === b.i ? { ...x, done: true } : x));
      setCards(next);
      if (next.every((x) => x.done)) {
        ended.current = true;
        setTimeout(() => onFinish(true, m, t("secUnit", { n: Math.floor((Date.now() - startAt) / 1000) })), 500);
      }
    } else {
      setCards(opened);
      lock.current = true;
      setTimeout(() => {
        setCards((xs) => xs.map((x) => (x.i === a.i || x.i === b.i ? { ...x, open: false } : x)));
        lock.current = false;
      }, 800);
    }
  };
  const n = cards.length;
  const cols = n <= 16 ? "grid-cols-4" : n <= 20 ? "grid-cols-5" : "grid-cols-6";
  return (
    <>
      <div className="grid grid-cols-2 gap-3">
        <Stat label={t("steps")} value={moves} id="moves" />
        <Stat label={G.timeLimitSec ? t("timeLeft") : t("time")} value={t("secUnit", { n: G.timeLimitSec ? left : sec })} id="clock" />
      </div>
      <div className={"mx-auto grid max-w-md gap-2 sm:gap-3 " + cols}>
        {cards.map((c) => (
          <button key={c.i} type="button" data-act="flip" data-i={c.i} onClick={() => flip(c)} className="group aspect-square cursor-pointer [perspective:600px]" aria-label="card">
            <div data-inner className={"relative h-full w-full transition duration-500 [transform-style:preserve-3d]" + (c.open || c.done ? " [transform:rotateY(180deg)]" : "")}>
              <div className="absolute inset-0 flex items-center justify-center rounded-xl bg-[var(--p-600)] text-xl text-white/70 shadow-sm [backface-visibility:hidden] group-hover:bg-[var(--p-700)]">?</div>
              <div data-face className={"absolute inset-0 flex items-center justify-center rounded-xl border-2 text-3xl [backface-visibility:hidden] [transform:rotateY(180deg)] sm:text-4xl " + (c.done ? "border-emerald-400 bg-emerald-50 dark:bg-emerald-500/10" : "border-[var(--p-200)] surface")}>
                {c.s}
              </div>
            </div>
          </button>
        ))}
      </div>
    </>
  );
}

// ---------- 贪吃蛇 ----------

const DIRS = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
const OPP = { up: "down", down: "up", left: "right", right: "left" };
const KEYMAP = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right", w: "up", s: "down", a: "left", d: "right", W: "up", S: "down", A: "left", D: "right" };
const mixColor = (w) => {
  const a = PRIMARY[4];
  const b = PRIMARY[2];
  const h = (s, i) => parseInt(s.slice(i, i + 2), 16);
  return "rgb(" + [1, 3, 5].map((i) => Math.round(h(a, i) + (h(b, i) - h(a, i)) * w)).join(",") + ")";
};

function SnakeGame({ G, best, paused, setPaused, onFinish }) {
  const canvas = useRef(null);
  const st = useRef(null);
  const [points, setPoints] = useState(0);
  if (!st.current) {
    const m = Math.floor(G.gridSize / 2);
    st.current = { snake: [[m, m], [m - 1, m], [m - 2, m]], dir: "right", nextDir: "right", points: 0, food: [0, 0], over: false };
  }
  const spawn = () => {
    const s = st.current;
    const free = [];
    for (let x = 0; x < G.gridSize; x++) for (let y = 0; y < G.gridSize; y++) if (!s.snake.some((p) => p[0] === x && p[1] === y)) free.push([x, y]);
    return free[Math.floor(Math.random() * free.length)] || [0, 0];
  };
  const draw = () => {
    const cv = canvas.current;
    const s = st.current;
    if (!cv) return;
    const size = cv.clientWidth;
    const dpr = window.devicePixelRatio || 1;
    if (cv.width !== Math.round(size * dpr)) {
      cv.width = Math.round(size * dpr);
      cv.height = Math.round(size * dpr);
    }
    const ctx = cv.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const cell = size / G.gridSize;
    ctx.clearRect(0, 0, size, size);
    ctx.fillStyle = DARK ? "rgba(255,255,255,0.03)" : "rgba(15,23,42,0.035)";
    for (let x = 0; x < G.gridSize; x++) for (let y = 0; y < G.gridSize; y++) if ((x + y) % 2 === 0) ctx.fillRect(x * cell, y * cell, cell, cell);
    s.snake.forEach((p, i) => {
      ctx.fillStyle = i === 0 ? PRIMARY[5] : mixColor(i / s.snake.length);
      const r = Math.max(2, cell * 0.25);
      const x = p[0] * cell + 1;
      const y = p[1] * cell + 1;
      const w = cell - 2;
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.arcTo(x + w, y, x + w, y + w, r);
      ctx.arcTo(x + w, y + w, x, y + w, r);
      ctx.arcTo(x, y + w, x, y, r);
      ctx.arcTo(x, y, x + w, y, r);
      ctx.fill();
    });
    ctx.font = Math.floor(cell * 0.85) + "px serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(G.foodEmoji || "🍎", s.food[0] * cell + cell / 2, s.food[1] * cell + cell / 2 + 1);
  };
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  useEffect(() => {
    st.current.food = spawn();
    draw();
    const tick = () => {
      const s = st.current;
      if (pausedRef.current || s.over) return;
      s.dir = s.nextDir;
      const d = DIRS[s.dir];
      let x = s.snake[0][0] + d[0];
      let y = s.snake[0][1] + d[1];
      const end = (won) => {
        s.over = true;
        onFinish(won, s.points);
      };
      if (G.wrapWalls) {
        x = (x + G.gridSize) % G.gridSize;
        y = (y + G.gridSize) % G.gridSize;
      } else if (x < 0 || y < 0 || x >= G.gridSize || y >= G.gridSize) return end(false);
      const eat = x === s.food[0] && y === s.food[1];
      const body = eat ? s.snake : s.snake.slice(0, -1);
      if (body.some((p) => p[0] === x && p[1] === y)) return end(false);
      s.snake = [[x, y]].concat(body);
      if (eat) {
        s.points++;
        setPoints(s.points);
        if (s.snake.length >= G.gridSize * G.gridSize) return end(true);
        s.food = spawn();
      }
      draw();
    };
    const timer = setInterval(tick, G.speedMs);
    const onKey = (e) => {
      if (st.current.over || document.getElementById("modal")) return;
      const dir = KEYMAP[e.key];
      if (dir) {
        e.preventDefault();
        if (dir !== OPP[st.current.dir]) st.current.nextDir = dir;
      } else if (e.key === " ") {
        e.preventDefault();
        setPaused((p) => !p);
      }
    };
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", draw);
    return () => {
      clearInterval(timer);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", draw);
    };
  }, []);
  const turn = (dir) => {
    if (dir !== OPP[st.current.dir]) st.current.nextDir = dir;
  };
  return (
    <>
      <div className="grid grid-cols-2 gap-3">
        <Stat label={t("score")} value={points} id="points" />
        <Stat label={t("best")} value={best === undefined ? t("none") : best} />
      </div>
      <div className="relative mx-auto w-full max-w-[420px]">
        <canvas ref={canvas} id="board" className="block aspect-square w-full rounded-2xl border line surface-2" />
        <div id="pause-mask" className="absolute inset-0 flex items-center justify-center rounded-2xl bg-black/40 p-6 text-center text-sm font-medium text-white" hidden={!paused}>
          {t("paused")}
        </div>
      </div>
      <div className="mx-auto grid w-44 grid-cols-3 gap-2 sm:hidden">
        {[["", ""], ["up", "▲"], ["", ""], ["left", "◀"], ["pause", "⏯"], ["right", "▶"], ["", ""], ["down", "▼"], ["", ""]].map(([d, l], i) =>
          d ? (
            <button key={i} type="button" data-act={d === "pause" ? "pause" : "dir"} data-d={d} className="btn btn-secondary h-12 px-0 text-lg" onClick={() => (d === "pause" ? setPaused((p) => !p) : turn(d))}>
              {l}
            </button>
          ) : (
            <span key={i} />
          ),
        )}
      </div>
      <div className="flex flex-wrap items-center justify-center gap-3">
        <p className="hidden text-xs t-faint sm:block">⌨️ {t("controls")}</p>
        <button type="button" data-act="pause" className="btn btn-secondary hidden sm:inline-flex" onClick={() => setPaused((p) => !p)}>
          {paused ? t("resume") : t("pause")}
        </button>
      </div>
    </>
  );
}

// ---------- 知识问答 ----------

function QuizGame({ G, startAt, state, setState, onFinish }) {
  const { qs, idx, answers, points } = state;
  const q = qs[idx];
  const ans = answers[idx];
  const [qStart, setQStart] = useState(Date.now());
  useEffect(() => setQStart(Date.now()), [idx]);
  const qSec = useClock(!ans, qStart);
  const total = useClock(!ans, startAt);
  const left = G.timePerQuestionSec ? Math.max(0, G.timePerQuestionSec - qSec) : null;
  const answer = (k) => {
    if (answers[idx]) return;
    const right = k >= 0 && !!q.options[k] && q.options[k].right;
    const next = answers.slice();
    next[idx] = { pick: k, right };
    setState({ ...state, answers: next, points: points + (right ? 1 : 0) });
  };
  useEffect(() => {
    if (left === 0 && !ans) answer(-1);
  }, [left]);
  const nextQ = () => {
    if (idx + 1 >= qs.length) return onFinish(points / qs.length >= 0.6, points, t("pointsUnit", { n: points }) + " / " + qs.length);
    setState({ ...state, idx: idx + 1 });
  };
  const pct = Math.round((idx / qs.length) * 100);
  return (
    <>
      <div className="grid grid-cols-2 gap-3">
        <Stat label={t("question", { i: idx + 1, n: qs.length })} value={t("pointsUnit", { n: points })} />
        <Stat label={G.timePerQuestionSec ? t("timeLeft") : t("time")} value={t("secUnit", { n: G.timePerQuestionSec ? left : total })} id="clock" />
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
        <div className="h-full bg-[var(--p-500)] transition-all" style={{ width: pct + "%" }} />
      </div>
      <h2 className="text-lg font-semibold leading-relaxed t-strong">{q.q}</h2>
      <div className="space-y-2">
        {q.options.map((o, k) => {
          let cls = "line surface hover:border-[var(--p-500)] hover:bg-[var(--p-50)] dark:hover:bg-[var(--p-700)]/20";
          let mark = "";
          if (ans) {
            if (o.right) {
              cls = "border-emerald-500 bg-emerald-50 dark:bg-emerald-500/10";
              mark = "✅";
            } else if (ans.pick === k) {
              cls = "border-rose-500 bg-rose-50 dark:bg-rose-500/10";
              mark = "❌";
            } else cls = "line surface opacity-60";
          }
          return (
            <button key={k} type="button" data-act="answer" data-k={k} disabled={!!ans} onClick={() => answer(k)} className={"flex w-full cursor-pointer items-center gap-3 rounded-xl border-2 px-4 py-3 text-left text-sm transition disabled:cursor-default " + cls}>
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-slate-100 text-xs font-bold t-muted dark:bg-slate-800">{"ABCD"[k]}</span>
              <span className="flex-1 t-strong">{o.text}</span>
              {mark}
            </button>
          );
        })}
      </div>
      {ans && (
        <>
          <div className={"rounded-xl p-4 text-sm " + (ans.right ? "bg-emerald-50 text-emerald-800 dark:bg-emerald-500/10 dark:text-emerald-300" : "bg-rose-50 text-rose-800 dark:bg-rose-500/10 dark:text-rose-300")}>
            <div className="font-semibold">{ans.pick === -1 ? t("timeout") : ans.right ? t("right") : t("wrong")}</div>
            {q.explain && <p className="mt-1 leading-relaxed opacity-90">{q.explain}</p>}
          </div>
          <button type="button" data-act="next-q" className="btn btn-primary w-full" onClick={nextQ}>
            {idx + 1 >= qs.length ? t("finish") : t("next")} →
          </button>
        </>
      )}
    </>
  );
}

function initQuiz(G) {
  const qs = (G.questions || []).map((q) => ({ q: q.q, explain: q.explain || "", options: q.options.map((text, k) => ({ text, right: k === q.answer })) }));
  return { qs: G.shuffle ? shuffle(qs).map((q) => ({ ...q, options: shuffle(q.options) })) : qs, idx: 0, answers: [], points: 0 };
}

function QuizReview({ state }) {
  const wrong = state.qs.map((q, i) => ({ q, a: state.answers[i] })).filter((x) => !x.a || !x.a.right);
  if (!wrong.length) return <p className="text-sm t-primary">🎯 {t("allRight")}</p>;
  return (
    <div className="space-y-3 text-left">
      <h3 className="text-sm font-semibold t-strong">{t("review")}</h3>
      {wrong.map((x, i) => {
        const right = x.q.options.find((o) => o.right);
        const mine = x.a && x.a.pick >= 0 ? x.q.options[x.a.pick] : null;
        return (
          <div key={i} className="rounded-xl surface-2 p-4 text-sm">
            <div className="font-medium t-strong">{x.q.q}</div>
            <div className="mt-2 text-rose-600 dark:text-rose-400">
              {t("yourAnswer")}
              {t("colon")}
              {mine ? mine.text : t("noAnswer")}
            </div>
            <div className="text-emerald-600 dark:text-emerald-400">
              {t("rightAnswer")}
              {t("colon")}
              {right ? right.text : ""}
            </div>
            {x.q.explain && <p className="mt-1 text-xs t-muted">{x.q.explain}</p>}
          </div>
        );
      })}
    </div>
  );
}

// ---------- 2048 ----------

/** 把一行向左合并：返回新行与本次得分。 */
function slideRow(row) {
  const xs = row.filter((v) => v);
  const out = [];
  let gained = 0;
  for (let i = 0; i < xs.length; i++) {
    if (xs[i] === xs[i + 1]) {
      out.push(xs[i] * 2);
      gained += xs[i] * 2;
      i++;
    } else out.push(xs[i]);
  }
  while (out.length < row.length) out.push(0);
  return { row: out, gained };
}

/** 朝某个方向移动整个棋盘：统一转成"向左"处理。 */
function move2048(board, dir) {
  const n = board.length;
  const get = (r, c) => {
    if (dir === "left") return board[r][c];
    if (dir === "right") return board[r][n - 1 - c];
    if (dir === "up") return board[c][r];
    return board[n - 1 - c][r];
  };
  const next = board.map((r) => r.slice());
  let gained = 0;
  let moved = false;
  for (let r = 0; r < n; r++) {
    const line = Array.from({ length: n }, (_, c) => get(r, c));
    const res = slideRow(line);
    gained += res.gained;
    res.row.forEach((v, c) => {
      let rr = r;
      let cc = c;
      if (dir === "right") cc = n - 1 - c;
      if (dir === "up") {
        rr = c;
        cc = r;
      }
      if (dir === "down") {
        rr = n - 1 - c;
        cc = r;
      }
      if (next[rr][cc] !== v) moved = true;
      next[rr][cc] = v;
    });
  }
  return { board: next, gained, moved };
}

function addTile(board) {
  const free = [];
  board.forEach((row, r) => row.forEach((v, c) => !v && free.push([r, c])));
  if (!free.length) return { board, at: null };
  const [r, c] = free[Math.floor(Math.random() * free.length)];
  const next = board.map((x) => x.slice());
  next[r][c] = Math.random() < 0.9 ? 2 : 4;
  return { board: next, at: r + "-" + c };
}

const canMove = (board) => ["left", "right", "up", "down"].some((d) => move2048(board, d).moved);

function new2048(G) {
  let b = Array.from({ length: G.size }, () => Array(G.size).fill(0));
  b = addTile(b).board;
  return { board: addTile(b).board, score: 0, moves: 0, at: null, target: G.target, size: G.size };
}

/** 方块颜色：小数字用中性色，越大越接近主色深色，超过 1024 用琥珀色。 */
function tileStyle(v) {
  if (!v) return { className: "bg-slate-200/60 dark:bg-slate-800/70" };
  const lg = Math.log2(v);
  if (lg <= 1) return { className: "surface t-strong shadow-sm" };
  if (lg === 2) return { className: "bg-[var(--p-50)] t-strong shadow-sm dark:bg-[var(--p-700)]/30" };
  if (lg <= 4) return { className: "bg-[var(--p-100)] text-[var(--p-700)] shadow-sm dark:bg-[var(--p-700)]/50 dark:text-white" };
  if (lg <= 6) return { className: "bg-[var(--p-200)] text-[var(--p-700)] shadow-sm dark:bg-[var(--p-600)] dark:text-white" };
  if (lg <= 8) return { className: "bg-[var(--p-500)] text-white shadow" };
  if (lg <= 10) return { className: "bg-[var(--p-700)] text-white shadow-md" };
  return { className: "bg-amber-400 text-white shadow-lg" };
}

function Game2048({ G, best, game, setGame, onFinish }) {
  const ended = useRef(false);
  const touch = useRef(null);
  const ref = useRef(game);
  ref.current = game;
  const go = (dir) => {
    const g = ref.current;
    if (ended.current || document.getElementById("modal")) return;
    const r = move2048(g.board, dir);
    if (!r.moved) return;
    const added = addTile(r.board);
    const next = { ...g, board: added.board, score: g.score + r.gained, moves: g.moves + 1, at: added.at };
    ref.current = next;
    setGame(next);
    if (next.board.some((row) => row.some((v) => v >= G.target))) {
      ended.current = true;
      setTimeout(() => onFinish(true, next.score, t("maxTile") + t("colon") + G.target), 250);
    } else if (!canMove(next.board)) {
      ended.current = true;
      setTimeout(() => onFinish(false, next.score, t("noMoves")), 250);
    }
  };
  useEffect(() => {
    const onKey = (e) => {
      const dir = KEYMAP[e.key];
      if (!dir) return;
      e.preventDefault();
      go(dir);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  const onStart = (e) => {
    const p = e.touches ? e.touches[0] : e;
    touch.current = [p.clientX, p.clientY];
  };
  const onEnd = (e) => {
    if (!touch.current) return;
    const p = e.changedTouches ? e.changedTouches[0] : e;
    const dx = p.clientX - touch.current[0];
    const dy = p.clientY - touch.current[1];
    touch.current = null;
    if (Math.max(Math.abs(dx), Math.abs(dy)) < 24) return;
    go(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "right" : "left") : dy > 0 ? "down" : "up");
  };
  const maxTile = Math.max(...game.board.flat());
  const n = game.board.length;
  const font = n <= 4 ? "text-2xl sm:text-3xl" : n === 5 ? "text-xl sm:text-2xl" : "text-lg sm:text-xl";
  return (
    <>
      <div className="grid grid-cols-3 gap-3">
        <Stat label={t("score")} value={game.score} id="score" />
        <Stat label={t("steps")} value={game.moves} id="moves" />
        <Stat label={t("best")} value={best === undefined ? t("none") : best} />
      </div>
      <div className="flex items-center justify-between text-xs t-muted">
        <span>
          {t("target")}
          {t("colon")}
          <b className="t-strong">{G.target}</b>
        </span>
        <span>
          {t("maxTile")}
          {t("colon")}
          <b className="t-strong">{maxTile}</b>
        </span>
      </div>
      <div
        id="board2048"
        className="mx-auto grid w-full max-w-[420px] touch-none gap-2 rounded-2xl bg-slate-300/50 p-2 select-none sm:gap-3 sm:p-3 dark:bg-slate-800"
        style={{ gridTemplateColumns: "repeat(" + n + ", minmax(0, 1fr))" }}
        onTouchStart={onStart}
        onTouchEnd={onEnd}
        onMouseDown={onStart}
        onMouseUp={onEnd}
      >
        {game.board.flatMap((row, r) =>
          row.map((v, c) => {
            const s = tileStyle(v);
            const fresh = game.at === r + "-" + c;
            return (
              <div key={r + "-" + c + "-" + v + (fresh ? "-new" : "")} data-tile={v} className={"flex aspect-square items-center justify-center rounded-xl font-bold tabular-nums transition " + font + " " + s.className + (fresh ? " pop" : "")}>
                {v || ""}
              </div>
            );
          }),
        )}
      </div>
      <div className="mx-auto grid w-44 grid-cols-3 gap-2 sm:hidden">
        {[["", ""], ["up", "▲"], ["", ""], ["left", "◀"], ["", ""], ["right", "▶"], ["", ""], ["down", "▼"], ["", ""]].map(([d, l], i) =>
          d ? (
            <button key={i} type="button" data-act="dir" data-d={d} className="btn btn-secondary h-12 px-0 text-lg" onClick={() => go(d)}>
              {l}
            </button>
          ) : (
            <span key={i} />
          ),
        )}
      </div>
      <p className="text-center text-xs t-faint">⌨️ {t("g2048Hint")}</p>
    </>
  );
}

// ---------- 页面 ----------

function History({ games, onClear }) {
  if (!games.length) return null;
  const wins = games.filter((g) => g.won).length;
  const recent = games.slice(-12);
  const max = Math.max(1, ...recent.map((g) => g.score));
  const minWon = Math.max(1, Math.min(...recent.filter((g) => g.won).map((g) => g.score).concat([max])));
  const avg = games.reduce((s, g) => s + g.score, 0) / games.length;
  const cell = (label, value) => (
    <div className="rounded-xl surface-2 px-3 py-2">
      <div className="num text-xl font-semibold t-strong">{value}</div>
      <div className="text-xs t-muted">{label}</div>
    </div>
  );
  return (
    <section className="card space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold t-strong">{t("historyTitle")}</h3>
        <button type="button" data-act="clear-history" className="text-xs t-faint hover:text-rose-600" onClick={onClear}>
          {t("clearHistory")}
        </button>
      </div>
      <div className="grid grid-cols-3 gap-2">
        {cell(t("games"), games.length)}
        {cell(t("winRate"), Math.round((wins / games.length) * 100) + "%")}
        {cell(t("avg"), unit(Math.round(avg * 10) / 10))}
      </div>
      <div className="flex h-20 items-end gap-1.5">
        {Array.from({ length: 12 - recent.length }, (_, i) => (
          <div key={"e" + i} className="h-1 flex-1 rounded-full bg-slate-100 dark:bg-slate-800" />
        ))}
        {recent.map((g, i) => {
          const h = LOWER_BETTER ? (g.won ? Math.max(0.15, minWon / Math.max(1, g.score)) : 0.08) : Math.max(0.08, g.score / max);
          return <div key={i} className={"flex-1 rounded-t-md " + (g.won ? "bg-[var(--p-500)]" : "bg-slate-300 dark:bg-slate-700")} style={{ height: Math.round(h * 100) + "%" }} title={(g.won ? "✓ " : "✗ ") + unit(g.score) + " · " + fmtDate(new Date(g.at))} />;
        })}
      </div>
      <div className="flex justify-between text-[10px] t-faint">
        <span>{t("older")}</span>
        <span>{t("latest")}</span>
      </div>
    </section>
  );
}

export default function App() {
  const [data, setData] = usePersistent(KEY, () => {
    const d = load(KEY, null);
    if (d && d.version === 1 && Array.isArray(d.items)) return d;
    return { version: 1, items: [] };
  });
  const [meta, setMeta] = usePersistent(META_KEY, () => {
    const m = load(META_KEY, null);
    return m && typeof m === "object" ? m : {};
  });
  const diff = DIFFS.includes(meta.diff) ? meta.diff : "normal";
  const best = meta[bestKey(diff)];
  // 2048 的棋局实时保存，刷新后接着玩
  const saved2048 = G0.kind === "2048" ? load(SAVE_2048, null) : null;
  const [S, setS] = useState(() => (saved2048 && saved2048.board ? { phase: "play", startAt: saved2048.startAt || Date.now(), G: applyDiff(saved2048.diff || diff), game: saved2048, resumed: true } : { phase: "start" }));
  const [paused, setPaused] = useState(false);
  const [modal, setModal] = useState(null);

  useEffect(() => {
    if (S.resumed) toast(t("resumed"));
  }, []);
  useEffect(() => {
    if (G0.kind !== "2048") return;
    if (S.phase === "play" && S.game) save(SAVE_2048, { ...S.game, startAt: S.startAt, diff });
    else
      try {
        localStorage.removeItem(SAVE_2048);
      } catch (e) {}
  }, [S]);

  const start = () => {
    const G = applyDiff(diff);
    setPaused(false);
    setS({ phase: "play", startAt: Date.now(), G, quiz: G.kind === "quiz" ? initQuiz(G) : null, game: G.kind === "2048" ? new2048(G) : null, key: Date.now() });
  };

  const finish = (won, score, extra) => {
    const key = bestKey(diff);
    const better = meta[key] === undefined || (LOWER_BETTER ? score < meta[key] : score > meta[key]);
    // 猜数字 / 翻牌只有获胜时才计入最好成绩
    const newBest = (LOWER_BETTER ? won : true) && better && (!LOWER_BETTER || won);
    if (newBest) setMeta((m) => ({ ...m, [key]: score }));
    const time = Math.floor((Date.now() - S.startAt) / 1000);
    setData((d) => ({ ...d, items: d.items.concat([{ at: Date.now(), won, score, time, diff }]).slice(-50) }));
    setS((s) => ({ ...s, phase: "end", won, score, extra: extra || "", newBest, time }));
    if (won) setTimeout(confetti, 50);
  };

  const clearHistory = () => {
    const before = { items: data.items.slice(), meta: Object.assign({}, meta) };
    setData((d) => ({ ...d, items: [] }));
    setMeta((m) => {
      const next = { ...m };
      ["best", "best_easy", "best_hard"].forEach((k) => delete next[k]);
      return next;
    });
    toast(t("cleared"), () => {
      setData((d) => ({ ...d, items: before.items }));
      setMeta(before.meta);
    });
  };

  const quit = () => {
    const wasPaused = paused;
    setPaused(true);
    setModal({ type: "quit", wasPaused });
  };

  const bestLine = (
    <div className="flex flex-wrap items-center justify-center gap-3 text-sm t-muted">
      <span className="tag tag-primary px-3 py-1">
        🏆 {t("best")}
        {t("colon")}
        {best === undefined ? t("none") : unit(best)}
      </span>
      <span>{t("played", { n: data.items.length })}</span>
    </div>
  );

  let body;
  if (S.phase === "start") {
    body = (
      <>
        <section className="card space-y-6 py-10 text-center">
          <div className="text-6xl">{KIND_EMOJI[G0.kind] || CONFIG.emoji}</div>
          <div className="mx-auto max-w-md space-y-2">
            <h2 className="text-lg font-semibold t-strong">{t("rules")}</h2>
            <p className="text-sm leading-relaxed whitespace-pre-line t-body">{CONFIG.rulesText}</p>
          </div>
          {DIFFS.length > 0 && (
            <div className="inline-flex flex-col items-center gap-1.5">
              <span className="text-xs t-faint">{t("difficulty")}</span>
              <div className="seg">
                {DIFFS.map((d) => (
                  <button key={d} type="button" data-act="diff" data-v={d} className={diff === d ? "seg-on" : "seg-btn"} onClick={() => setMeta((m) => ({ ...m, diff: d }))}>
                    {t("d_" + d)}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div>
            <button type="button" data-act="start" className="btn btn-primary px-8 py-3 text-base" onClick={start}>
              ▶ {t("start")}
            </button>
            <p className="mt-2 text-xs t-faint">
              <span className="kbd">Enter</span> {t("start")}
            </p>
          </div>
          {bestLine}
        </section>
        <History games={data.items} onClear={() => setModal({ type: "clear" })} />
      </>
    );
  } else if (S.phase === "play") {
    const G = S.G;
    body = (
      <section className="card space-y-5">
        {G.kind === "memory" ? (
          <MemoryGame key={S.key} G={G} startAt={S.startAt} onFinish={finish} />
        ) : G.kind === "snake" ? (
          <SnakeGame key={S.key} G={G} best={best} paused={paused} setPaused={setPaused} onFinish={finish} />
        ) : G.kind === "quiz" ? (
          <QuizGame key={S.key} G={G} startAt={S.startAt} state={S.quiz} setState={(quiz) => setS((s) => ({ ...s, quiz }))} onFinish={finish} />
        ) : G.kind === "2048" ? (
          <Game2048 key={S.key} G={G} best={best} game={S.game} setGame={(game) => setS((s) => ({ ...s, game }))} onFinish={finish} />
        ) : (
          <GuessGame key={S.key} G={G} onFinish={finish} />
        )}
        <div className="text-center">
          <button type="button" data-act="quit" className="text-xs t-faint hover:text-rose-600" onClick={quit}>
            {t("quit")}
          </button>
        </div>
      </section>
    );
  } else {
    body = (
      <>
        <section className="card space-y-5 py-10 text-center">
          <div className="text-6xl">{S.won ? "🏆" : "💥"}</div>
          <h2 className="text-2xl font-bold t-strong">{S.won ? CONFIG.winText : CONFIG.loseText}</h2>
          {S.newBest && <div className="tag tag-primary px-3 py-1 text-sm">{t("newBest")}</div>}
          <div className="mx-auto grid max-w-xs grid-cols-2 gap-3">
            <Stat label={t("result")} value={unit(S.score)} />
            <Stat label={t("time")} value={t("secUnit", { n: S.time })} />
          </div>
          {S.extra && <p className="text-sm t-muted">{S.extra}</p>}
          {G0.kind === "quiz" && S.quiz && (
            <div className="mx-auto max-w-xl">
              <QuizReview state={S.quiz} />
            </div>
          )}
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button type="button" data-act="start" className="btn btn-primary px-8 py-3 text-base" onClick={start}>
              🔄 {t("again")}
            </button>
            {DIFFS.length > 0 && (
              <button type="button" data-act="home" className="btn btn-secondary px-5 py-3 text-base" onClick={() => setS({ phase: "start" })}>
                {t("changeDiff")}
              </button>
            )}
          </div>
          {bestLine}
        </section>
        <History games={data.items} onClear={() => setModal({ type: "clear" })} />
      </>
    );
  }

  return (
    <Page>
      <Header>
        {DIFFS.length > 0 && S.phase !== "start" && (
          <span className="tag tag-muted self-center">
            {t("difficulty")}
            {t("colon")}
            {t("d_" + diff)}
          </span>
        )}
      </Header>
      {body}
      <Shortcuts keys={[{ key: "Enter", label: t("start"), fn: () => S.phase !== "play" && start() }]} />
      {modal && modal.type === "clear" && <Confirm text={t("clearConfirm")} okText={t("clearHistory")} onOk={clearHistory} onClose={() => setModal(null)} />}
      {modal && modal.type === "quit" && (
        <Confirm
          text={t("quitConfirm")}
          okText={t("quit")}
          onOk={() => setS({ phase: "start" })}
          onClose={() => {
            setModal(null);
            setPaused(modal.wasPaused);
          }}
        />
      )}
    </Page>
  );
}
