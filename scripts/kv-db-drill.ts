/**
 * 科普数据层「切库演练」：证明 PV_KV_STORE=db 下读写对称、进程重启不丢。
 *
 * 为什么要两个进程：
 *   同一进程内的内存 Map 会掩盖"写库读内存"的问题。本脚本分 write / read 两阶段，
 *   read 阶段是**全新的 Node 进程**（新的 Prisma 连接、空的内存 Map），
 *   能读回 write 阶段写入的全部记录，才算真的落库。
 *
 * 用法：
 *   npx tsx scripts/kv-db-drill.ts write        # 写入并打印 ids（JSON 落临时文件）
 *   npx tsx scripts/kv-db-drill.ts read         # 新进程读回校验，然后清理
 *
 * 前置：PV_KV_STORE=db、DATABASE_URL 可用、006_knowledge.sql 已导入；
 *      用户 ID 必须是库里存在的 UUID（默认取 users 表第一条，KV_DRILL_USER 覆盖）。
 * 安全：只读写自己创建的行，结束时按记录的 id 精确清理，不动任何既有数据。
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { db } from "../src/lib/db";
import {
  attachVoice,
  confirmStoryboard,
  createBatch,
  createJob,
  getBatch,
  getInsights,
  getJob,
  getScript,
  getStoryboard,
  isUuid,
  listBatches,
  listJobs,
  markJobCompleted,
  markJobProcessing,
  saveScript,
  saveStoryboard,
  updateBatch,
} from "../src/lib/knowledge/store";
import {
  ScriptSchema,
  StoryboardSchema,
  type Scene,
  type SceneType,
} from "../src/shared/knowledge.schema";

const STATE_FILE = path.join(process.cwd(), ".tmp-kv-drill.json");

let failures = 0;
function check(label: string, condition: boolean, detail?: unknown): void {
  if (condition) {
    console.log(`  ✓ ${label}`);
    return;
  }
  failures += 1;
  console.log(`  ✗ ${label}${detail === undefined ? "" : ` → ${JSON.stringify(detail)}`}`);
}

/**
 * JSONB 会规范化键顺序（短键在前、同长按字典序），所以直接字符串比较必然不等。
 * 用"递归排序键"后的序列化做结构等价判断。
 */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value);
}

function requireDbMode(): void {
  if (process.env.PV_KV_STORE !== "db") {
    console.error("✗ 需要 PV_KV_STORE=db 才能演练（当前未开启）");
    process.exit(2);
  }
  if (!process.env.DATABASE_URL) {
    console.error("✗ 缺少 DATABASE_URL");
    process.exit(2);
  }
}

async function resolveDrillUser(): Promise<string> {
  const fromEnv = process.env.KV_DRILL_USER?.trim();
  if (fromEnv) {
    if (!isUuid(fromEnv)) throw new Error(`KV_DRILL_USER 不是 UUID：${fromEnv}`);
    const row = await db.user.findUnique({ where: { id: fromEnv }, select: { id: true } });
    if (!row) throw new Error(`users 表里没有该用户：${fromEnv}`);
    return fromEnv;
  }
  const row = await db.user.findFirst({ orderBy: { createdAt: "asc" }, select: { id: true } });
  if (!row) throw new Error("users 表为空，无法演练（科普表 user_id 外键到 users）");
  return row.id;
}

function fixtureScript(title: string) {
  return ScriptSchema.parse({
    title,
    sections: (["title", "hook", "explanation", "conclusion", "ending"] as const).map((key) => ({
      key,
      label: key,
      text: `${title}——${key} 段落（数据层演练虚构内容）`,
      verification: { needsCheck: false, sources: [], confidence: "high" },
    })),
  });
}

function fixtureStoryboard(title: string, duration: 30) {
  const types: SceneType[] = ["hook", "explanation", "diagram", "highlight", "ending"];
  const per = [5, 8, 7, 6, 4];
  const scenes: Scene[] = types.map((type, i) => ({
    id: `s${i + 1}`,
    type,
    text: `${title} 第 ${i + 1} 场景（数据层演练虚构内容）`,
    durationSec: per[i],
    animation: "fade-in",
    verification: { needsCheck: false, sources: [], confidence: "high" },
  }));
  return StoryboardSchema.parse({ title, duration, scenes });
}

async function writePhase(): Promise<void> {
  const userId = await resolveDrillUser();
  const stamp = new Date().toISOString();
  const title = `DB 演练 ${stamp}`;
  console.log(`写入阶段 · user=${userId} · store=db`);

  const script = fixtureScript(title);
  const saved = await saveScript({
    userId,
    topic: "数据层读写对称演练",
    duration: 30,
    audience: "general",
    style: "tech",
    script,
    promptVersion: "kv-drill",
    model: "drill",
    source: "manual",
  });
  const scriptBack = await getScript(userId, saved.id);
  check("saveScript → getScript（库读回）", Boolean(scriptBack && scriptBack.topic === saved.topic));
  check("脚本 JSON 往返一致", canonicalJson(scriptBack?.script) === canonicalJson(script));

  const storyboard = fixtureStoryboard(title, 30);
  const sb = await saveStoryboard({ userId, scriptId: saved.id, storyboard });
  const sbBack = await getStoryboard(userId, sb.id);
  check("saveStoryboard → getStoryboard（库读回）", Boolean(sbBack && sbBack.id === sb.id));
  check("分镜 JSON 往返一致", canonicalJson(sbBack?.storyboard) === canonicalJson(storyboard));

  const confirmed = await confirmStoryboard(userId, sb.id, "drill-user");
  check("confirmStoryboard 返回分镜（不再回内存找）", Boolean(confirmed?.confirmedByUser));
  const sbConfirmed = await getStoryboard(userId, sb.id);
  check("确认留痕落库", sbConfirmed?.confirmedByUser === true, sbConfirmed?.confirmedAt);

  const key = `drill-${Date.now()}`;
  const first = await createJob({
    userId,
    scriptId: saved.id,
    storyboardId: sb.id,
    batchId: null,
    inputJson: { topic: title },
    idempotencyKey: key,
    voice: "female-warm",
    speed: 1,
    subtitle: true,
  });
  check("createJob 建任务", first.created && Boolean(first.job.id));

  const second = await createJob({
    userId,
    scriptId: saved.id,
    storyboardId: sb.id,
    batchId: null,
    inputJson: { topic: title, scenes: storyboard.scenes, style: "tech" },
    idempotencyKey: key,
    voice: "female-warm",
    speed: 1,
    subtitle: true,
  });
  check("幂等键复用同一任务", !second.created && second.job.id === first.job.id);
  check(
    "幂等命中补齐 input_json",
    Array.isArray(second.job.inputJson.scenes) && second.job.inputJson.style === "tech",
    Object.keys(second.job.inputJson)
  );

  await attachVoice(userId, first.job.id, {
    provider: "drill-tts",
    billedChars: 123,
    voice: "female-warm",
    voiceId: "101001",
    speed: 1,
    audioPath: `knowledge/${userId}/${first.job.id}/voice.mp3`,
    subtitlePath: `knowledge/${userId}/${first.job.id}/subtitle.srt`,
  });
  const afterVoice = await getJob(userId, first.job.id);
  check(
    "attachVoice 落 voice_tracks（provider / billed_chars 读得回）",
    afterVoice?.provider === "drill-tts" && afterVoice?.billedChars === 123,
    { provider: afterVoice?.provider, billedChars: afterVoice?.billedChars }
  );

  await markJobProcessing(userId, first.job.id);
  check("markJobProcessing 状态可见", (await getJob(userId, first.job.id))?.status === "processing");
  await markJobCompleted(userId, first.job.id, `knowledge/${userId}/${first.job.id}/out.mp4`);
  const done = await getJob(userId, first.job.id);
  check("markJobCompleted 产物路径可见", done?.status === "completed" && Boolean(done?.outputPath));

  const jobs = await listJobs(userId, 100);
  check("listJobs 含新任务", jobs.some((j) => j.id === first.job.id));

  const batch = await createBatch({
    userId,
    topics: ["DB 演练主题 A", "DB 演练主题 B"],
    config: { duration: 30, voice: "female-warm" },
  });
  check(
    "createBatch 入库（状态用 DB 允许值 processing，succeeded=failed=0）",
    batch.status === "processing" && batch.total === 2 && batch.succeeded === 0
  );
  check("getBatch 读回", (await getBatch(userId, batch.id))?.id === batch.id);
  check("listBatches 含新批次", (await listBatches(userId, 20)).some((b) => b.id === batch.id));
  const patched = await updateBatch(userId, batch.id, { succeeded: 1, status: "processing" });
  check("updateBatch 更新可见", patched?.succeeded === 1 && patched?.status === "processing");

  const insights = await getInsights(userId);
  check("看板渲染成功率由真实终态派生", insights.renderSuccessRate === 100, insights.renderSuccessRate);
  check("看板本月产出计数真实", insights.monthOutput >= 1, insights.monthOutput);
  check("未采集指标不编造（null）", insights.schemaPassRate === null && insights.validationFailRate === null);

  // 越权读：他人作用域必须读不到
  const other = await getJob("00000000-0000-4000-8000-000000000000", first.job.id);
  check("跨用户读取返回 null", other === null);
  // 非 UUID 入参不触发 22P02
  check("非 UUID 入参安全返回 null", (await getJob(userId, "demo-user")) === null);

  writeFileSync(
    STATE_FILE,
    JSON.stringify({
      userId,
      scriptId: saved.id,
      storyboardId: sb.id,
      jobId: first.job.id,
      batchId: batch.id,
      idempotencyKey: key,
      title,
    }),
    "utf8"
  );
  console.log(`\nids 已写入 ${path.basename(STATE_FILE)}`);
}

async function readPhase(): Promise<void> {
  const state = JSON.parse(readFileSync(STATE_FILE, "utf8")) as {
    userId: string;
    scriptId: string;
    storyboardId: string;
    jobId: string;
    batchId: string;
    idempotencyKey: string;
    title: string;
  };
  console.log(`读取阶段（新进程）· user=${state.userId}`);

  const script = await getScript(state.userId, state.scriptId);
  check("新进程读回脚本", Boolean(script));
  check("脚本标题一致", script?.promptVersion === "kv-drill", script?.promptVersion);

  const sb = await getStoryboard(state.userId, state.storyboardId);
  check("新进程读回分镜", Boolean(sb));
  check("分镜 5 场景与总时长一致", sb?.storyboard.scenes.length === 5 && sb?.storyboard.duration === 30);
  check("人工确认留痕持久化", sb?.confirmedByUser === true);

  const job = await getJob(state.userId, state.jobId);
  check("新进程读回任务", Boolean(job));
  check("任务终态与产物持久化", job?.status === "completed" && Boolean(job?.outputPath));
  check("音轨计费持久化", job?.provider === "drill-tts" && job?.billedChars === 123);
  check("input_json 补齐内容持久化", Array.isArray(job?.inputJson.scenes), Object.keys(job?.inputJson ?? {}));

  const batch = await getBatch(state.userId, state.batchId);
  check("新进程读回批次", Boolean(batch));
  check("批次更新持久化", batch?.succeeded === 1 && batch?.status === "processing");

  // 清理：只删自己建的行
  await db.knowledgeJob.deleteMany({ where: { id: state.jobId } });
  await db.knowledgeStoryboard.deleteMany({ where: { id: state.storyboardId } });
  await db.knowledgeScript.deleteMany({ where: { id: state.scriptId } });
  await db.knowledgeBatch.deleteMany({ where: { id: state.batchId } });
  const gone = await getJob(state.userId, state.jobId);
  check("演练数据已清理", gone === null);
}

async function main(): Promise<void> {
  requireDbMode();
  const mode = process.argv[2] ?? "write";
  if (mode === "write") await writePhase();
  else if (mode === "read") await readPhase();
  else {
    console.error("用法：tsx scripts/kv-db-drill.ts [write|read]");
    process.exit(2);
  }

  await db.$disconnect();
  if (failures > 0) {
    console.error(`\n✗ 演练失败：${failures} 项未通过`);
    process.exit(1);
  }
  console.log("\n✅ 演练通过");
}

main().catch(async (error) => {
  console.error(`✗ 演练异常：${error instanceof Error ? error.message : String(error)}`);
  await db.$disconnect().catch(() => undefined);
  process.exit(1);
});
