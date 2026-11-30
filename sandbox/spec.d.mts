// 类型声明：供 TypeScript 单元测试 import（实现见 spec.mjs）
export interface Limits { memoryMb: number; cpus: number; pids: number; timeoutMs: number; tmpfsMb: number; nofile: number }
export const LABEL: string;
export const LABEL_VALUE: string;
export const BUILD_CMD: string[];
export const SANDBOX_USER: string;
export const NAME_RE: RegExp;
export const HARD_MAX: { memoryMb: number; cpus: number; pids: number; tmpfsMb: number; nofile: number };
export function readLimits(env?: Record<string, string | undefined>): Limits;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function buildSpec(a: { image: string; input: string; jobId: string; limits: Limits; cmd?: string[] }): any;
export function checkCreate(body: unknown, opts?: { image?: string; query?: string }): string[];
