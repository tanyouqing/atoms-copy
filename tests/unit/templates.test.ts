import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { TEMPLATE_IDS, TEMPLATES, type TemplateId } from "@/lib/templates/registry";
import { BUNDLE_PLACEHOLDER } from "@/lib/build/shell";
import { KIT_FILE, loadContract, loadExample, renderTemplate, shiftLedgerDates, templateSource } from "@/lib/templates/render";
import { LedgerConfigSchema, TEMPLATE_SCHEMAS } from "@/lib/templates/schemas";

const FIXTURES = path.join(process.cwd(), "tests/fixtures/templates");
const fixtures = fs
  .readdirSync(FIXTURES)
  .filter((f) => f.endsWith(".json"))
  .map((f) => ({ name: f, id: f.split("-")[0] as TemplateId, config: JSON.parse(fs.readFileSync(path.join(FIXTURES, f), "utf8")) as unknown }));

describe("templates", () => {
  it("registry 与目录一致，共 8 个模板", () => {
    expect(TEMPLATE_IDS).toHaveLength(8);
    expect(TEMPLATES.map((t) => t.id)).toEqual(Object.keys(TEMPLATE_SCHEMAS));
  });

  describe.each(TEMPLATE_IDS)("%s", (id) => {
    it("example.json 通过 schema", () => {
      const r = TEMPLATE_SCHEMAS[id].safeParse(loadExample(id));
      expect(r.success, JSON.stringify(r.error?.issues)).toBe(true);
    });

    it("构建成功：React 外壳完整、打包代码已嵌入", async () => {
      const r = await renderTemplate(id, loadExample(id));
      expect(r.html.startsWith("<!DOCTYPE html>")).toBe(true);
      expect(r.html).not.toContain(BUNDLE_PLACEHOLDER);
      expect(r.html).toContain('<div id="root"></div>');
      expect(r.html).toContain('<script id="app-config" type="application/json">');
      expect(r.html).toMatch(/react\.production\.min\.js/);
      expect(r.build.bundleLine).toBeGreaterThan(1);
      expect(r.build.map.sources).toContain("App.jsx");
      expect(r.source.editable).toEqual(["App.jsx"]);
    }, 30_000);

    it("App.jsx 不超过 1000 行，契约文件存在", () => {
      const app = fs.readFileSync(path.join(process.cwd(), "templates", id, "App.jsx"), "utf8");
      expect(app.split("\n").length).toBeLessThanOrEqual(1000);
      expect(app).toMatch(/export default function App\(\)/);
      expect(loadContract(id)).toContain("interface BaseConfig");
    });
  });

  describe.each(TEMPLATE_IDS)("%s 共享交互件", (id) => {
    const app = fs.readFileSync(path.join(process.cwd(), "templates", id, "App.jsx"), "utf8");
    it("从 kit.jsx 取共享组件，两种语言的文案都在", () => {
      expect(app).toMatch(/from "\.\/kit\.jsx"/);
      expect(app).toMatch(/const I18N = \{\n\s+"zh-CN": \{/);
      expect(app).toMatch(/\n\s+en: \{/);
      // 页面容器自带提示条；落地页自己摆放
      expect(app).toMatch(/<Page\b|<ToastHost \/>/);
    });
    it("只从 react 和 kit.jsx 导入，不调用网络接口，不自己挂载", () => {
      const imports = [...app.matchAll(/^import .* from "([^"]+)";$/gm)].map((m) => m[1]);
      for (const s of imports) expect(["react", "./kit.jsx"]).toContain(s);
      expect(app).not.toMatch(/fetch\(|XMLHttpRequest|createRoot|ReactDOM\.render/);
    });
  });

  it("kit.jsx 只读：模板源码里它不在可修改文件中", () => {
    const src = templateSource("todo", loadExample("todo"));
    expect(Object.keys(src.files).sort()).toEqual(["App.jsx", KIT_FILE]);
    expect(src.editable).toEqual(["App.jsx"]);
  });

  it("form.stepByStep 可选：缺省通过，非布尔值被拒绝", () => {
    const c = loadExample("form") as Record<string, unknown>;
    expect("stepByStep" in c).toBe(false);
    expect(TEMPLATE_SCHEMAS.form.safeParse(c).success).toBe(true);
    expect(TEMPLATE_SCHEMAS.form.safeParse({ ...c, stepByStep: true }).success).toBe(true);
    expect(TEMPLATE_SCHEMAS.form.safeParse({ ...c, stepByStep: "yes" }).success).toBe(false);
    expect(loadContract("form")).toContain("stepByStep?: boolean");
  });

  it("能力清单与新功能一致（PM 据此判断是否走模板）", () => {
    const can = Object.fromEntries(TEMPLATES.map((t) => [t.id, t.can + "｜" + t.cannot]));
    expect(can.form).toContain("一题一页");
    expect(can.form).not.toContain("多步骤/分页表单");
    expect(can.todo).toContain("5 周打卡热力图");
    expect(can.crud).toContain("批量");
    expect(can.game).toContain("难度");
  });

  describe.each(fixtures)("fixture $name", ({ id, config }) => {
    it("通过 schema 并构建成功", async () => {
      const r = await renderTemplate(id, config);
      expect(r.html).toContain('<div id="root"></div>');
    }, 30_000);
  });

  it("title 与配置中的 </script> 被转义，不会提前闭合脚本", async () => {
    const config = { ...(loadExample("todo") as Record<string, unknown>), title: "</script><b>x" };
    const { html } = await renderTemplate("todo", config);
    expect(html).toContain("<title>&lt;/script&gt;&lt;b&gt;x</title>");
    expect(html).toContain("\\u003c/script>\\u003cb>x");
    expect(html.match(/<\/script>/g)?.length).toBe(html.match(/<script\b/g)?.length);
  }, 30_000);

  it("schema 拒绝引用不存在的列 / 分类", () => {
    const kanban = loadExample("kanban") as { seedCards: { column: string }[] };
    kanban.seedCards[0]!.column = "nope";
    expect(TEMPLATE_SCHEMAS.kanban.safeParse(kanban).success).toBe(false);
    const todo = loadExample("todo") as { seedItems: { category?: string }[] };
    todo.seedItems[0]!.category = "nope";
    expect(TEMPLATE_SCHEMAS.todo.safeParse(todo).success).toBe(false);
  });

  it("theme.mode 缺省为 light", () => {
    const c = loadExample("form") as { theme: { primary: string; mode?: string } };
    delete c.theme.mode;
    const parsed = TEMPLATE_SCHEMAS.form.parse(c);
    expect(parsed.theme.mode).toBe("light");
  });

  it("ledger 早于 60 天的日期平移到最近 30 天，其余不变", () => {
    const base = LedgerConfigSchema.parse(loadExample("ledger"));
    const now = new Date(2027, 5, 15);
    const shifted = shiftLedgerDates(base, now);
    for (const e of shifted.seedEntries) {
      const age = (now.getTime() - new Date(e.date + "T00:00:00").getTime()) / 86_400_000;
      expect(age).toBeGreaterThanOrEqual(0);
      expect(age).toBeLessThan(30);
    }
    const recent = shiftLedgerDates(base, new Date(2026, 10, 27));
    expect(recent.seedEntries.map((e) => e.date)).toEqual(base.seedEntries.map((e) => e.date));
  });
});
