import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PmOutputSchema } from "@/lib/agent/schemas";
import { applyStyle, decideStyle, styleOfVersion } from "@/lib/agent/style";
import { buildSrcdoc } from "@/lib/preview/build-srcdoc";
import { TEMPLATE_IDS } from "@/lib/templates/registry";
import { buildShell } from "@/lib/build/shell";
import { loadExample, renderTemplate, restyleSource, templateSource } from "@/lib/templates/render";
import { TEMPLATE_SCHEMAS } from "@/lib/templates/schemas";
import { THEME_STYLES, buildThemeCss, buildThemeHead, contrast, resolveTheme, safeCustom, type CustomTheme } from "@/lib/templates/themes";
import { PIXEL_FONT_CSS, VENDOR_STYLES, toLocalVendor } from "@/lib/vendor";

const CYBER: CustomTheme = { name: "赛博朋克", base: "bright", bg: "#0b0b1a", surface: "#15152e", text: "#e6f1ff", accent: "#ff2bd6", font: "mono" };
const withTheme = (cfg: unknown, theme: Record<string, unknown>) => {
  const c = cfg as { theme: Record<string, unknown> };
  return { ...c, theme: { ...c.theme, ...theme } };
};

describe("风格主题", () => {
  const variants: [string, Record<string, unknown>][] = [...THEME_STYLES.map((s) => [s, { style: s }] as [string, Record<string, unknown>]), ["custom", { custom: CYBER }]];

  describe.each(TEMPLATE_IDS)("%s", (id) => {
    it.each(variants)("%s 风格：主题样式只占外壳里的一行，外壳行数不随风格变化", (_name, theme) => {
      const shell = buildShell(templateSource(id, withTheme(loadExample(id), theme)).shell);
      expect(shell).toMatch(/<style id="app-theme">[^\n]+<\/style>/);
      // 行号稳定：换风格不改变打包代码的起始行（修复时的行号映射依赖它）
      const plain = buildShell(templateSource(id, loadExample(id)).shell);
      expect(shell.split("\n").length).toBe(plain.split("\n").length);
    });
  });

  it("换风格只改外壳：源码不变，配置里的 theme 与主题样式同步更新", () => {
    const src = templateSource("todo", loadExample("todo"));
    const next = restyleSource(src, { style: "pixel" });
    expect(next.files).toBe(src.files);
    expect((next.shell.config as { theme: { style: string } }).theme.style).toBe("pixel");
    expect(next.shell.themeHead).toContain(PIXEL_FONT_CSS);
    expect(next.shell.themeHead).not.toBe(src.shell.themeHead);
  });

  it("缺省风格是暖纸墨色；非法风格回退默认、非法自定义颜色被丢弃", () => {
    const base = loadExample("todo");
    expect(TEMPLATE_SCHEMAS.todo.parse(base).theme.style).toBe("paper");
    expect(TEMPLATE_SCHEMAS.todo.parse(withTheme(base, { style: "neon" })).theme.style).toBe("paper");
    const bad = TEMPLATE_SCHEMAS.todo.parse(withTheme(base, { style: "pixel", custom: { name: "x", base: "pixel", bg: "red" } }));
    expect(bad.theme.style).toBe("pixel");
    expect(bad.theme.custom).toBeUndefined();
  });

  it("深色自定义背景自动切到深色模式，style 跟随 base", () => {
    const t = TEMPLATE_SCHEMAS.todo.parse(withTheme(loadExample("todo"), { mode: "light", style: "paper", custom: CYBER })).theme;
    expect(t.mode).toBe("dark");
    expect(t.style).toBe("bright");
  });

  it("自定义颜色对比度不够时自动修正", () => {
    const c = safeCustom({ name: "雾", base: "paper", bg: "#f0f0f0", surface: "#ffffff", text: "#d0d0d0", accent: "#fde047" });
    expect(contrast(c.text, c.bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(c.text, c.surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#ffffff", c.accent!)).toBeGreaterThanOrEqual(4);
    // 深色背景配白卡片：文字无法同时满足，卡片改成背景的变体
    const d = safeCustom({ name: "夜", base: "bright", bg: "#000000", surface: "#ffffff", text: "#ffffff" });
    expect(contrast(d.text, d.surface)).toBeGreaterThanOrEqual(4.5);
  });

  it("像素风带字体样式表，其他风格不带；主题样式不含换行", () => {
    expect(buildThemeHead({ style: "pixel" })).toContain(`<link rel="stylesheet" href="${PIXEL_FONT_CSS}">`);
    expect(buildThemeHead({ style: "bright" })).not.toContain("<link");
    expect(buildThemeHead({ custom: { ...CYBER, font: "pixel" } })).toContain(PIXEL_FONT_CSS);
    for (const s of THEME_STYLES) expect(buildThemeCss({ style: s })).not.toContain("\n");
    expect(buildThemeCss({ custom: CYBER })).toContain("--accent-600:");
    expect(resolveTheme({ style: "pixel", mode: "dark" })).toMatchObject({ style: "pixel", mode: "dark", custom: null });
  });

  it("像素字体预览时换成本站地址，注入运行时不改变行数", async () => {
    const { html } = await renderTemplate("todo", withTheme(loadExample("todo"), { style: "pixel" }));
    expect(html).toContain(PIXEL_FONT_CSS);
    const local = toLocalVendor(html, "http://1.2.3.4");
    expect(local).toContain(`http://1.2.3.4${VENDOR_STYLES[0].local}`);
    expect(buildSrcdoc({ html, channel: "c", storage: {}, origin: "http://h" }).split("\n").length).toBe(html.split("\n").length);
    expect(fs.existsSync(path.join(process.cwd(), "public", VENDOR_STYLES[0].local))).toBe(true);
  }, 30_000);
});

describe("风格决策", () => {
  const pm = (o: Record<string, unknown> = {}) => o as { style?: "paper" | "pixel" | "bright" | "custom"; customTheme?: CustomTheme };

  it("新建：卡片选择优先，其次 PM，最后默认；文字描述的自定义风格最优先", () => {
    expect(decideStyle({ pm: pm({ style: "bright" }), picked: "pixel", current: null, isNew: true })).toEqual({ style: "pixel" });
    expect(decideStyle({ pm: pm({ style: "bright" }), picked: null, current: null, isNew: true })).toEqual({ style: "bright" });
    expect(decideStyle({ pm: pm(), picked: null, current: null, isNew: true })).toEqual({ style: "paper" });
    expect(decideStyle({ pm: pm({ style: "custom", customTheme: CYBER }), picked: "pixel", current: null, isNew: true })).toEqual({ style: "bright", custom: CYBER });
  });

  it("修改：PM 没说换风格时保持当前（包括自定义）", () => {
    const cur = { style: "bright" as const, custom: CYBER };
    expect(decideStyle({ pm: pm(), picked: null, current: cur, isNew: false })).toEqual(cur);
    expect(decideStyle({ pm: pm({ style: "pixel" }), picked: null, current: { style: "paper" }, isNew: false })).toEqual({ style: "pixel" });
    expect(decideStyle({ pm: pm({ style: "bright" }), picked: null, current: cur, isNew: false })).toEqual({ style: "bright" });
  });

  it("applyStyle 写入 theme 并清掉旧的自定义颜色；styleOfVersion 读回", () => {
    const cfg = withTheme(loadExample("todo"), { custom: CYBER });
    const next = applyStyle(cfg, { style: "pixel" }) as { theme: Record<string, unknown> };
    expect(next.theme.style).toBe("pixel");
    expect(next.theme.custom).toBeUndefined();
    expect(styleOfVersion(next, null)).toEqual({ style: "pixel" });
    expect(styleOfVersion(cfg, null)).toEqual({ style: "bright", custom: CYBER });
    expect(styleOfVersion(null, { style: "bright" })).toEqual({ style: "bright" });
  });

  it("PM 输出的风格字段写错时不影响整体解析", () => {
    const base = { intent: "new_app", templateId: "todo", appName: "a", versionLabel: "b", reply: "c", features: ["d"], changes: [], language: "zh-CN", themeColor: "indigo" };
    const r = PmOutputSchema.parse({ ...base, style: "vaporwave", customTheme: { name: "x" }, styleOnly: "yes" });
    expect(r.style).toBeUndefined();
    expect(r.customTheme).toBeUndefined();
    expect(r.styleOnly).toBeUndefined();
    expect(PmOutputSchema.parse({ ...base, style: "custom", customTheme: CYBER }).customTheme).toEqual(CYBER);
  });
});
