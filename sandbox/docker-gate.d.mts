// 类型声明：供 TypeScript 单元测试 import（实现见 docker-gate.mjs）
import type { Server } from "node:http";
export type Decision = { forward: string; body?: string; deny?: undefined; reason?: undefined } | { deny: number; reason: string; forward?: undefined };
export function decide(method: string, rawUrl: string, readBody: () => Promise<string>, opts?: { image?: string; inspect?: (id: string) => Promise<{ ok: boolean; status: number }> }): Promise<Decision>;
export function createGate(opts?: { image?: string }): Server;
