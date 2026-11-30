import { z } from "zod";
import {
  getProjectForVisitor,
  getVersion,
  inTransaction,
  insertMessage,
  listVersionSummaries,
  newId,
  restoreAsNewVersion,
  setCurrentVersion,
  toMessageDTO,
  toVersionFull,
} from "@/lib/db/queries";
import { AppError, notFoundError } from "@/lib/errors";
import { readJson, withApi } from "@/lib/http";
import { isLocked } from "@/lib/locks";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ versionId: z.string().min(1), reason: z.enum(["user", "auto_rollback"]).default("user") });

/**
 * 恢复版本（docs/06、docs/22）。
 * user：用旧版本的代码新建一个版本作为当前版本（非破坏性，原当前版本留在历史里，可以再恢复回去）；
 *       同时写入版本卡片消息和"已恢复到 vX"提示，刷新后仍在。
 * auto_rollback：只移动当前版本指针（自动回退，由 QA 消息说明），不新建版本。
 */
export const POST = withApi<{ id: string }>(async (req, { params, visitorId }) => {
  const body = Body.parse(await readJson(req));
  const project = getProjectForVisitor(params.id, visitorId);
  if (!project) notFoundError();
  if (isLocked(params.id)) throw new AppError("PROJECT_BUSY");
  const v = getVersion(body.versionId);
  if (!v || v.projectId !== params.id) notFoundError();

  if (body.reason === "auto_rollback") {
    setCurrentVersion(params.id, v.id);
    return Response.json({ currentVersion: toVersionFull(v), messages: [], versions: listVersionSummaries(params.id) });
  }

  if (v.id === project.currentVersionId) throw new AppError("BAD_REQUEST", undefined, `v${v.seq} 已经是当前版本`);
  if (v.status !== "ok") throw new AppError("BAD_REQUEST", undefined, `v${v.seq} 没有通过检查，不能恢复`);

  const { version, messages } = inTransaction(() => {
    const prevSeq = project.currentVersionId ? getVersion(project.currentVersionId)?.seq : undefined;
    const r = restoreAsNewVersion({ projectId: params.id, from: v });
    const card = insertMessage({ projectId: params.id, turnId: r.turnId, role: "system", kind: "version", status: "done", content: r.version.label, meta: { seq: r.version.seq, source: "restore", restoredFromSeq: v.seq }, versionId: r.version.id });
    const notice = insertMessage({
      projectId: params.id,
      turnId: r.turnId,
      role: "system",
      kind: "notice",
      status: "done",
      content: `已恢复到 v${v.seq}（新版本 v${r.version.seq}${prevSeq ? `，v${prevSeq} 仍在历史里，可随时恢复` : ""}）`,
      versionId: r.version.id,
    });
    return { version: r.version, messages: [toMessageDTO(card), toMessageDTO(notice)] };
  });
  return Response.json({ currentVersion: toVersionFull(version), messages, versions: listVersionSummaries(params.id) });
});
