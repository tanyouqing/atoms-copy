/**
 * 把预览里的报错位置映射回源码（docs/17 §5）。构建产物不压缩，source map 只含 mappings（不含源码内容），
 * 这里实现 Source Map v3 的 VLQ 解码与按行列查找，不引入额外依赖。纯函数，客户端与服务端都可用。
 */
export interface CompactMap {
  sources: string[];
  mappings: string;
}

export interface BuildPosition {
  /** 打包代码在 HTML 中的起始行（1 起） */
  bundleLine: number;
  bundleLines: number;
  map: CompactMap;
}

export interface SourcePos {
  file: string;
  line: number;
  col: number;
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_INDEX = new Map([...B64].map((c, i) => [c, i]));

/** 解码一段 VLQ（一个 segment），返回各字段的增量。 */
function decodeSegment(seg: string): number[] {
  const out: number[] = [];
  let value = 0;
  let shift = 0;
  for (const ch of seg) {
    const digit = B64_INDEX.get(ch);
    if (digit === undefined) return out;
    value += (digit & 31) << shift;
    if (digit & 32) {
      shift += 5;
    } else {
      out.push(value & 1 ? -(value >>> 1) : value >>> 1);
      value = 0;
      shift = 0;
    }
  }
  return out;
}

type Segment = [genCol: number, src: number, line: number, col: number];

/** 解码为每个生成行的 segment 列表（列 0 起，行 0 起）。 */
export function decodeMappings(mappings: string): Segment[][] {
  const lines: Segment[][] = [];
  let src = 0;
  let line = 0;
  let col = 0;
  for (const l of mappings.split(";")) {
    const segs: Segment[] = [];
    let genCol = 0;
    if (l) {
      for (const s of l.split(",")) {
        const f = decodeSegment(s);
        if (!f.length) continue;
        genCol += f[0]!;
        if (f.length >= 4) {
          src += f[1]!;
          line += f[2]!;
          col += f[3]!;
          segs.push([genCol, src, line, col]);
        }
      }
    }
    lines.push(segs);
  }
  return lines;
}

/** 生成代码的 (行, 列)（都从 1 起）→ 源码位置。找不到返回 null。 */
export function originalPosition(map: CompactMap, genLine: number, genCol: number): SourcePos | null {
  const lines = decodeMappings(map.mappings);
  const segs = lines[genLine - 1];
  if (!segs || !segs.length) return null;
  let best: Segment | null = null;
  for (const s of segs) {
    if (s[0] <= genCol - 1) best = s;
    else break;
  }
  best ??= segs[0]!;
  const file = map.sources[best[1]];
  if (!file || file.startsWith("global:") || file === "__entry__.jsx") return null;
  return { file, line: best[2] + 1, col: best[3] + 1 };
}

/** HTML 中的位置 → 源码位置（不在打包代码范围内返回 null）。 */
export function mapHtmlPosition(b: BuildPosition, line: number, col = 1): SourcePos | null {
  const rel = line - b.bundleLine + 1;
  if (rel < 1 || rel > b.bundleLines) return null;
  return originalPosition(b.map, rel, col);
}

/** 从错误栈里取出所有 (行, 列)，按出现顺序。兼容 Chrome「at fn (about:srcdoc:12:5)」与 Firefox「fn@about:srcdoc:12:5」。 */
export function stackPositions(stack: string | undefined): { line: number; col: number }[] {
  if (!stack) return [];
  const out: { line: number; col: number }[] = [];
  for (const l of stack.split("\n")) {
    if (/\/vendor\//.test(l)) continue;
    const m = /:(\d+):(\d+)\)?\s*$/.exec(l.trim());
    if (m) out.push({ line: Number(m[1]), col: Number(m[2]) });
  }
  return out;
}

interface MappableError {
  line?: number;
  col?: number;
  stack?: string;
  file?: string;
}

/**
 * 预览上报的报错位置（HTML 行列 / 调用栈）→ 源码位置。优先取 App.jsx 里的位置（模型能改的文件），
 * 其次取第一个能映射的位置；位置落在外壳或第三方库里时去掉行号，避免把模型引到无关代码上。
 */
export function mapRuntimeErrors<T extends MappableError>(errors: T[], b: BuildPosition, mainFile = "App.jsx"): T[] {
  return errors.map((e) => {
    if (e.file) return e;
    const candidates = [...(e.line ? [{ line: e.line, col: e.col ?? 1 }] : []), ...stackPositions(e.stack)];
    const mapped = candidates.map((p) => mapHtmlPosition(b, p.line, p.col)).filter((p): p is SourcePos => !!p);
    const pick = mapped.find((p) => p.file === mainFile) ?? mapped[0];
    if (pick) return { ...e, file: pick.file, line: pick.line, col: pick.col };
    const { line: _l, col: _c, ...rest } = e;
    return rest as T;
  });
}
