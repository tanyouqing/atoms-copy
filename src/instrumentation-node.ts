import { log } from "@/lib/log";
import { recoverInterruptedTurns } from "@/lib/db/queries";

/**
 * 只在 Node.js 运行时执行的启动任务（instrumentation.ts 按 NEXT_RUNTIME 动态引入，避免把 SQLite 打进 edge 包）。
 * 上次进程退出时还在进行的生成不会再继续：启动时统一标记为中断（docs/20 §5）。
 * 失败不影响启动：打开项目时还会按项目再做一次同样的清理。
 */
export function recoverOnStart() {
  try {
    const n = recoverInterruptedTurns();
    log.info("server.recover_interrupted", { turns: n });
  } catch (e) {
    log.warn("server.recover_interrupted_failed", { err: String(e instanceof Error ? e.message : e).slice(0, 200) });
  }
}
