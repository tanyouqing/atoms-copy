import "server-only";
import { z } from "zod";

const num = (def: number) => z.coerce.number().int().positive().default(def);
const price = (def: number) => z.coerce.number().nonnegative().default(def);

const EnvSchema = z
  .object({
    LLM_MOCK: z.enum(["0", "1"]).default("0"),
    DEEPSEEK_API_KEY: z.string().trim().optional(),
    DEEPSEEK_BASE_URL: z.string().url().default("https://api.deepseek.com"),
    DEEPSEEK_MODEL: z.string().trim().min(1).default("deepseek-flash"),
    DATABASE_PATH: z.string().trim().min(1).default("./data/app.db"),
    RATE_LIMIT_VISITOR_PER_DAY: num(40),
    RATE_LIMIT_IP_PER_DAY: num(80),
    RATE_LIMIT_GLOBAL_PER_DAY: num(1000),
    LLM_PRICE_INPUT_PER_M: price(0.15),
    LLM_PRICE_CACHED_INPUT_PER_M: price(0.003),
    LLM_PRICE_OUTPUT_PER_M: price(0.6),
  })
  .refine((e) => e.LLM_MOCK === "1" || !!e.DEEPSEEK_API_KEY, {
    message: "缺少 DEEPSEEK_API_KEY（或设置 LLM_MOCK=1 使用模拟模型）",
    path: ["DEEPSEEK_API_KEY"],
  });

export type Env = z.infer<typeof EnvSchema> & { mock: boolean };

let cached: Env | null = null;

/** 惰性解析环境变量（构建阶段不触发）。校验失败抛出列出全部问题的错误。 */
export function getEnv(): Env {
  if (cached) return cached;
  const raw = Object.fromEntries(Object.entries(process.env).map(([k, v]) => [k, v === "" ? undefined : v]));
  const r = EnvSchema.safeParse(raw);
  if (!r.success) {
    const lines = r.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`环境变量配置有误：\n${lines}\n请参考 .env.example。`);
  }
  cached = { ...r.data, mock: r.data.LLM_MOCK === "1" };
  return cached;
}

// 生成应用的构建（docs/17）：单独解析，不依赖模型 Key（模板自检脚本、单元测试也要构建）
const BuildEnvSchema = z.object({
  // docker = 交给 runner 服务在一次性容器里构建；local = 本机子进程（开发 / CI / E2E）
  BUILD_MODE: z.enum(["docker", "local"]).default("local"),
  BUILD_RUNNER_URL: z.string().url().default("http://runner:7070"),
  // runner 不可用时是否退回本机子进程构建（保证主流程可用；界面会标出"本机构建"）
  BUILD_FALLBACK: z.enum(["local", "off"]).default("local"),
  BUILD_TIMEOUT_MS: num(30_000),
  RUNNER_TOKEN: z.string().trim().optional(),
});
export type BuildEnv = z.infer<typeof BuildEnvSchema>;
let cachedBuild: BuildEnv | null = null;

export function getBuildEnv(): BuildEnv {
  if (cachedBuild) return cachedBuild;
  const raw = Object.fromEntries(Object.entries(process.env).map(([k, v]) => [k, v === "" ? undefined : v]));
  const r = BuildEnvSchema.safeParse(raw);
  if (!r.success) throw new Error(`构建相关环境变量有误：${r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("；")}`);
  cachedBuild = r.data;
  return cachedBuild;
}

/** 仅测试使用：清除缓存以便重新读取 process.env。 */
export function resetEnvForTests() {
  cached = null;
  cachedBuild = null;
}
