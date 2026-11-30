/** 静态检查与预览 runtime 上报的错误（docs/07 §9、docs/09 §4.2）。 */
export interface RuntimeError {
  type: "static" | "error" | "unhandledrejection" | "console";
  message: string;
  /** 源码文件名（React 应用：构建错误或经 source map 映射后的运行时报错） */
  file?: string;
  line?: number;
  col?: number;
  stack?: string;
}
