/**
 * 批处理执行器测试（FR-KV-10/11，P1-7）。
 *
 * 全部用注入依赖（deps）跑完整管线，不真调腾讯 TTS、不真渲染：
 * 只在内存 store 上验证"逐条回写 / 失败隔离 / 闸口不绕过 / 幂等 / 重试上限"这几条硬约束。
 * 用非 UUID 用户（batch-test-user）保证走内存 store，与演示数据、真实库都互不干扰。
 */
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { generateKnowledge } from "../src/lib/knowledge/ai";
import { runBatch, type BatchRunDeps } from "../src/lib/knowledge/batch-runner";
import {
  MAX_ATTEMPT,
  createBatch,
  createJob,
  getBatch,
  getJob,
  listJobsByBatch,
  markJobFailed,
  resetJobForRetry,
  resetMemoryStore,
} from "../src/lib/knowledge/store";
import { quotaState } from "../src/lib/knowledge/quota";
import type { SynthesizeParams, VoiceTrackResult } from "../src/lib/knowledge/tts";

const USER = "batch-test-user";
const OTHER = "batch-other-user";

interface Calls {
  render: number;
  tts: number;
  generate: number;
}

/** 默认依赖：mock AI（env 传空对象强制走确定性 mock）、假 TTS、假渲染。 */
function makeDeps(overrides: Partial<BatchRunDeps> = {}): { deps: BatchRunDeps; calls: Calls } {
  const calls: Calls = { render: 0, tts: 0, generate: 0 };
  const deps: BatchRunDeps = {
    generate: async (input) => {
      calls.generate += 1;
      // 第二参传 {}：无 AI key → deterministicMock，产出必然过 Schema 的合规分镜。
      return generateKnowledge(input, {});
    },
    tts: () => ({
      synthesize: async (params: SynthesizeParams): Promise<VoiceTrackResult> => {
        calls.tts += 1;
        return {
          provider: "fake-tts",
          voiceId: params.voiceId,
          voice: "测试音色",
          speed: params.speed,
          audioPath: `knowledge/${params.userId}/${params.jobId}/voice.mp3`,
          subtitlePath: `knowledge/${params.userId}/${params.jobId}/subtitle.srt`,
          billedChars: Array.from(params.text).length,
          alignmentErrorSec: 0,
          mock: true,
        };
      },
    }),
    render: async (userId, jobId) => {
      calls.render += 1;
      return { ok: true, outputPath: `knowledge/${userId}/${jobId}/out.mp4` };
    },
    hasVoice: async () => false,
    ...overrides,
  };
  return { deps, calls };
}

async function newBatch(topics: string[], subtitle = false) {
  return createBatch({
    userId: USER,
    topics,
    config: { duration: 30, audience: "general", style: "tech", voice: "female-warm", subtitle },
  });
}

describe("批处理执行器", () => {
  beforeEach(() => {
    // 每个用例从干净内存库开始；seedDemo 只影响 demo-user，不影响本用例用户。
    resetMemoryStore();
  });

  it("逐条执行并回写批次统计：全部成功 → 批次 completed", async () => {
    const batch = await newBatch(["为什么天空是蓝色的？", "为什么彩虹是弧形的？", "为什么海水是咸的？"]);
    const { deps, calls } = makeDeps();

    const summary = await runBatch(USER, batch.id, { deps });

    assert.equal(summary.total, 3);
    assert.equal(summary.succeeded, 3);
    assert.equal(summary.failed, 0);
    assert.equal(summary.reviewing, 0);
    assert.equal(summary.status, "completed");
    assert.equal(calls.render, 3);
    assert.equal(calls.tts, 3);

    // 批次记录必须落库为最终态，而不是只在返回值里对。
    const stored = await getBatch(USER, batch.id);
    assert.equal(stored?.status, "completed");
    assert.equal(stored?.succeeded, 3);
    assert.equal(stored?.failed, 0);

    const jobs = await listJobsByBatch(USER, batch.id);
    assert.equal(jobs.length, 3);
    assert.deepEqual(jobs.map((j) => j.status), ["completed", "completed", "completed"]);
    // 序号与主题顺序严格对应（前端"第 N 行"靠它对齐）
    assert.deepEqual(jobs.map((j) => Number(j.inputJson.batchIndex)), [1, 2, 3]);
  });

  it("失败隔离：第 2 条生成抛错，1、3 仍完成，批次 partial_failed", async () => {
    const topics = ["为什么天空是蓝色的？", "会失败的主题", "为什么海水是咸的？"];
    const batch = await newBatch(topics);
    const base = makeDeps();
    const { deps } = makeDeps({
      generate: async (input) => {
        if (input.topic === "会失败的主题") throw new Error("AI 超时（模拟）");
        return base.deps.generate(input);
      },
    });

    const summary = await runBatch(USER, batch.id, { deps });

    assert.equal(summary.succeeded, 2);
    assert.equal(summary.failed, 1);
    assert.equal(summary.status, "partial_failed");
    assert.equal(summary.items[1].status, "failed");
    assert.match(summary.items[1].reason, /AI 超时/);

    const jobs = await listJobsByBatch(USER, batch.id);
    const failed = jobs.find((j) => Number(j.inputJson.batchIndex) === 2);
    assert.equal(failed?.status, "failed");
    assert.match(failed?.errorMessage ?? "", /AI 超时/);
    // 失败条没出片，配音也没发生 → billedChars=0，额度不应被吃掉
    assert.equal(failed?.billedChars, 0);
  });

  it("闸口不可绕过：命中敏感词的主题停在 reviewing，不计额度", async () => {
    const topics = ["为什么天空是蓝色的？", "某种疗法的治愈率到底有多高？"];
    const batch = await newBatch(topics);
    const { deps, calls } = makeDeps();

    const summary = await runBatch(USER, batch.id, { deps });

    assert.equal(summary.succeeded, 1);
    assert.equal(summary.reviewing, 1);
    assert.equal(summary.status, "partial_failed");
    // 待核验条绝不配音、绝不渲染
    assert.equal(calls.tts, 1);
    assert.equal(calls.render, 1);

    const jobs = await listJobsByBatch(USER, batch.id);
    const reviewed = jobs.find((j) => Number(j.inputJson.batchIndex) === 2);
    assert.equal(reviewed?.status, "reviewing");
    assert.match(reviewed?.errorMessage ?? "", /待人工核验/);
    // 已出片 1 条 → 额度 1；reviewing 不占额度
    assert.equal((await quotaState(USER)).used, 1);
  });

  it("幂等：同一批次重复执行不新建任务、不重复渲染", async () => {
    const batch = await newBatch(["为什么天空是蓝色的？", "为什么彩虹是弧形的？"]);
    const { deps, calls } = makeDeps();

    await runBatch(USER, batch.id, { deps });
    const afterFirst = { ...calls };
    const jobsFirst = await listJobsByBatch(USER, batch.id);

    const second = await runBatch(USER, batch.id, { deps });

    assert.equal(second.status, "completed");
    assert.equal(second.succeeded, 2);
    assert.equal(calls.render, afterFirst.render, "已完成条不应再触发渲染");
    const jobsSecond = await listJobsByBatch(USER, batch.id);
    assert.deepEqual(
      jobsSecond.map((j) => j.id).sort(),
      jobsFirst.map((j) => j.id).sort(),
      "重复执行不应新建任务"
    );
  });

  it("重试：attempt 上限生效，已成功项拒绝重置", async () => {
    const batch = await newBatch(["为什么天空是蓝色的？"]);
    const { deps } = makeDeps();
    await runBatch(USER, batch.id, { deps });
    const [job] = await listJobsByBatch(USER, batch.id);

    // 已成功：绝不重置（不重复扣费）
    const completedReset = await resetJobForRetry(USER, job.id);
    assert.equal(completedReset.reset, false);
    assert.equal(completedReset.reason, "completed");

    // 人为造失败后连续重置，直到撞上 attempt 上限
    await markJobFailed(USER, job.id, "渲染失败（模拟）");
    for (let i = 0; i < MAX_ATTEMPT; i += 1) {
      const result = await resetJobForRetry(USER, job.id);
      assert.equal(result.reset, true, `第 ${i + 1} 次重置应成功`);
    }
    const exceeded = await resetJobForRetry(USER, job.id);
    assert.equal(exceeded.reset, false);
    assert.equal(exceeded.reason, "attempt_exceeded");
    assert.equal((await getJob(USER, job.id))?.attempt, MAX_ATTEMPT);
  });

  it("重试只跑指定失败项：其余条不受影响，成功后批次转 completed", async () => {
    const topics = ["为什么天空是蓝色的？", "会失败的主题"];
    const batch = await newBatch(topics);
    const base = makeDeps();
    let failOnce = true;
    const { deps, calls } = makeDeps({
      generate: async (input) => {
        if (input.topic === "会失败的主题" && failOnce) {
          failOnce = false;
          throw new Error("首次生成失败（模拟）");
        }
        return base.deps.generate(input);
      },
    });

    const first = await runBatch(USER, batch.id, { deps });
    assert.equal(first.succeeded, 1);
    assert.equal(first.failed, 1);
    assert.equal(calls.render, 1);

    const jobs = await listJobsByBatch(USER, batch.id);
    const failedJob = jobs.find((j) => Number(j.inputJson.batchIndex) === 2);
    assert.ok(failedJob);
    const reset = await resetJobForRetry(USER, failedJob.id);
    assert.equal(reset.reset, true);

    const second = await runBatch(USER, batch.id, { deps, onlyIndexes: [2] });
    assert.equal(second.succeeded, 2);
    assert.equal(second.failed, 0);
    assert.equal(second.status, "completed");
    // 第 1 条已完成 → 本次只多渲染了第 2 条
    assert.equal(calls.render, 2);
    assert.equal((await getBatch(USER, batch.id))?.status, "completed");
  });

  it("越权隔离：他人批次查不到、也跑不了", async () => {
    const batch = await newBatch(["为什么天空是蓝色的？"]);
    const { deps } = makeDeps();

    await assert.rejects(() => runBatch(OTHER, batch.id, { deps }), /批次不存在或无权访问/);
    assert.equal(await getBatch(OTHER, batch.id), null);
    assert.deepEqual(await listJobsByBatch(OTHER, batch.id), []);
  });

  it("未指定 onlyIndexes 时按主题顺序执行，序号越界自动忽略", async () => {
    const batch = await newBatch(["A 主题", "B 主题", "C 主题"]);
    const { deps } = makeDeps();

    const summary = await runBatch(USER, batch.id, { deps, onlyIndexes: [3, 99, 0] });

    assert.equal(summary.items.length, 1);
    assert.equal(summary.items[0].index, 3);
    assert.equal(summary.status, "processing", "只跑 1/3 不应判定为终态");
  });

  it("任务已取消时不重跑", async () => {
    const batch = await newBatch(["为什么天空是蓝色的？"]);
    const { job } = await createJob({
      userId: USER,
      scriptId: null,
      storyboardId: null,
      batchId: batch.id,
      inputJson: { topic: "为什么天空是蓝色的？", batchIndex: 1 },
      idempotencyKey: `batch:${batch.id}:1`,
      voice: "female-warm",
      speed: 1,
      subtitle: false,
    });
    await markJobFailed(USER, job.id, "x");
    // 直接改内存状态模拟取消（store 无 cancel API，这里是执行器的防御性分支）
    const mem = job as unknown as { status: string };
    mem.status = "cancelled";

    const { deps, calls } = makeDeps();
    const summary = await runBatch(USER, batch.id, { deps });

    assert.equal(summary.items[0].status, "cancelled");
    assert.equal(calls.render, 0);
  });
});

// 注：007 迁移的约束放宽在 tests/migration.test.ts 里验证（同一 PGlite 进程，
// 避免并行跑全量时多开一个嵌入式 PG 实例把内存打爆）。

