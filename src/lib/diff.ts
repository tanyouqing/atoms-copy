/**
 * 版本对比用的行级 diff（docs/22）。纯函数，前后端都可用，不引入依赖。
 * 先去掉公共前缀 / 后缀，中间部分用 LCS 动态规划；中间部分过大（超过 MAX_CELLS）时退化为整段替换，保证不卡界面。
 */

export type DiffLine = { type: "same" | "add" | "del"; text: string; oldNo: number | null; newNo: number | null };
export type DiffHunk = { oldStart: number; newStart: number; lines: DiffLine[] };
export type DiffResult = { added: number; removed: number; hunks: DiffHunk[]; identical: boolean };

const MAX_CELLS = 4_000_000;

const split = (s: string) => (s === "" ? [] : s.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n"));

/** 两段文本的逐行差异（完整序列，含相同行）。 */
export function diffLines(oldText: string, newText: string): DiffLine[] {
  const a = split(oldText);
  const b = split(newText);
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const am = a.slice(pre, a.length - suf);
  const bm = b.slice(pre, b.length - suf);

  const out: DiffLine[] = [];
  for (let i = 0; i < pre; i++) out.push({ type: "same", text: a[i]!, oldNo: i + 1, newNo: i + 1 });

  const n = am.length;
  const m = bm.length;
  if (n * m > MAX_CELLS) {
    am.forEach((t, i) => out.push({ type: "del", text: t, oldNo: pre + i + 1, newNo: null }));
    bm.forEach((t, j) => out.push({ type: "add", text: t, oldNo: null, newNo: pre + j + 1 }));
  } else {
    // lcs[i][j]：am[i..] 与 bm[j..] 的最长公共子序列长度（一维数组按行存）
    const w = m + 1;
    const lcs = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--) lcs[i * w + j] = am[i] === bm[j] ? lcs[(i + 1) * w + j + 1]! + 1 : Math.max(lcs[(i + 1) * w + j]!, lcs[i * w + j + 1]!);
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && am[i] === bm[j]) {
        out.push({ type: "same", text: am[i]!, oldNo: pre + i + 1, newNo: pre + j + 1 });
        i++;
        j++;
      } else if (i < n && (j >= m || lcs[(i + 1) * w + j]! >= lcs[i * w + j + 1]!)) {
        // 同等情况下先出删除行，再出新增行（与 git diff 一致）
        out.push({ type: "del", text: am[i]!, oldNo: pre + i + 1, newNo: null });
        i++;
      } else {
        out.push({ type: "add", text: bm[j]!, oldNo: null, newNo: pre + j + 1 });
        j++;
      }
    }
  }

  for (let k = 0; k < suf; k++) out.push({ type: "same", text: a[a.length - suf + k]!, oldNo: a.length - suf + k + 1, newNo: b.length - suf + k + 1 });
  return out;
}

/** 按 unified diff 的方式切成带上下文的片段。 */
export function diffHunks(oldText: string, newText: string, context = 3): DiffResult {
  const lines = diffLines(oldText, newText);
  const added = lines.filter((l) => l.type === "add").length;
  const removed = lines.filter((l) => l.type === "del").length;
  const hunks: DiffHunk[] = [];
  let cur: DiffLine[] | null = null;
  let lastChange = -Infinity;
  lines.forEach((l, idx) => {
    if (l.type === "same") return;
    const from = Math.max(0, idx - context);
    if (cur && from <= lastChange + context + 1) {
      // 与上一片段相邻：补上中间的相同行
      for (let k = lastChange + 1; k <= idx; k++) cur.push(lines[k]!);
    } else {
      if (cur) closeHunk(cur, lines, lastChange, context);
      cur = lines.slice(from, idx + 1);
      hunks.push({ oldStart: 0, newStart: 0, lines: cur });
    }
    lastChange = idx;
  });
  if (cur) closeHunk(cur, lines, lastChange, context);
  for (const h of hunks) {
    h.oldStart = h.lines.find((l) => l.oldNo !== null)?.oldNo ?? 0;
    h.newStart = h.lines.find((l) => l.newNo !== null)?.newNo ?? 0;
  }
  return { added, removed, hunks, identical: added === 0 && removed === 0 };
}

function closeHunk(cur: DiffLine[], lines: DiffLine[], lastChange: number, context: number) {
  for (let k = lastChange + 1; k <= Math.min(lines.length - 1, lastChange + context); k++) cur.push(lines[k]!);
}

/** 配置 JSON 的变更项（按路径列出，最多 limit 项），用于"改动摘要"。 */
export function diffConfigKeys(oldCfg: unknown, newCfg: unknown, limit = 8): string[] {
  const out: string[] = [];
  const walk = (a: unknown, b: unknown, path: string) => {
    if (out.length >= limit) return;
    if (JSON.stringify(a) === JSON.stringify(b)) return;
    const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
    if (isObj(a) && isObj(b) && path.split(".").length < 3) {
      for (const k of [...new Set([...Object.keys(a), ...Object.keys(b)])]) walk(a[k], b[k], path ? `${path}.${k}` : k);
      return;
    }
    out.push(path || "(全部)");
  };
  walk(oldCfg ?? null, newCfg ?? null, "");
  return out;
}
