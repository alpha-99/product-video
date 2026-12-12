/**
 * GET /api/knowledge/jobs/[id]/download?kind=video|audio|subtitle
 *
 * 科普产物的唯一取件通道（FR-KV-13）：校验登录与任务归属后读盘返回，
 * 绝不让 data 目录成为公开静态目录。
 *
 * 路径全部由服务端按 userId + jobId 拼接（jobId 先过 UUID 校验），
 * 客户端只能选 kind，不能传路径，杜绝路径穿越。
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { fail } from "../../../../../../lib/api-response";
import { errors } from "../../../../../../lib/errors";
import { getJob } from "../../../../../../lib/knowledge/store";
import { fileStorage } from "../../../../../../lib/storage";
import { requireUser } from "../../../_shared";

export const runtime = "nodejs";

const KindSchema = z.enum(["video", "audio", "subtitle"]);
type Kind = z.infer<typeof KindSchema>;

interface Artifact {
  /** 站内相对路径；不存在时用 null 表示"该产物尚未生成"。 */
  relativePath: string | null;
  contentType: string;
  ext: string;
  missingMessage: string;
}

async function resolveArtifact(
  kind: Kind,
  userId: string,
  jobId: string
): Promise<Artifact> {
  const base = `knowledge/${userId}/${jobId}`;
  switch (kind) {
    case "video": {
      const job = await getJob(userId, jobId);
      const stillBuilding = !job?.outputPath || job.status !== "completed";
      return {
        relativePath: stillBuilding ? null : job.outputPath,
        contentType: "video/mp4",
        ext: ".mp4",
        missingMessage: stillBuilding ? "成片尚未生成，请等渲染完成后再下载" : "成片文件不存在",
      };
    }
    case "audio":
      return {
        relativePath: `${base}/voice.mp3`,
        contentType: "audio/mpeg",
        ext: ".mp3",
        missingMessage: "该任务还没有配音音轨，请先完成配音",
      };
    case "subtitle":
    default:
      return {
        relativePath: `${base}/subtitle.srt`,
        contentType: "application/x-subrip; charset=utf-8",
        ext: ".srt",
        missingMessage: "该任务还没有字幕文件，请先完成配音",
      };
  }
}

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const userId = requireUser(request);
    // 非法 id 在读取任务前就 400，避免底层异常变 500。
    const jobId = z.string().uuid().parse(params.id);
    const job = await getJob(userId, jobId);
    if (!job) throw errors.notFound("任务不存在或无权访问");

    const kind = KindSchema.parse(request.nextUrl.searchParams.get("kind") ?? "video");
    const artifact = await resolveArtifact(kind, userId, jobId);
    if (!artifact.relativePath) throw errors.notFound(artifact.missingMessage);

    const exists = await fileStorage.exists(artifact.relativePath);
    if (!exists) throw errors.notFound(artifact.missingMessage);

    const file = await fileStorage.read(artifact.relativePath);
    const inline = request.nextUrl.searchParams.get("inline") === "1";
    // 文件名只用服务端可控字段：科普-<jobId 前 8 位>-<kind>，不含用户输入。
    const filename = `knowledge-${jobId.slice(0, 8)}-${kind}${artifact.ext}`;

    return new NextResponse(new Uint8Array(file), {
      status: 200,
      headers: {
        "Content-Type": artifact.contentType,
        "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${filename}"`,
        "Content-Length": String(file.length),
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return fail(error);
  }
}
