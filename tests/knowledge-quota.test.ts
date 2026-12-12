/**
 * 额度回归（FR-KV-10）。
 *
 * 口径盯住三件事：
 *  1) pending 不计额度（配音接口会先用同一幂等键建占位任务，不能重复扣）；
 *  2) failed 只在**已产生配音计费**（billedChars>0）时计额度 —— 那证明任务真的走到了配音/渲染；
 *     生成阶段就失败（billedChars=0）不出片也不扣，否则批量里 AI 抖动一次就把额度吃掉；
 *  3) reviewing（待人工核验）不计额度 —— 没出片，等用户确认后重跑。
 */
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  attachVoice,
  markJobReviewing,
  resetMemoryStore,
  createJob,
  markJobCompleted,
  markJobFailed,
  markJobProcessing,
} from "../src/lib/knowledge/store";
import {
  assertQuotaAvailable,
  monthlyQuota,
  monthStart,
  quotaState,
  usedThisMonth,
} from "../src/lib/knowledge/quota";

const USER = "quota-test-user";

async function makeJob(key: string): Promise<string> {
  const { job } = await createJob({
    userId: USER,
    scriptId: null,
    storyboardId: null,
    batchId: null,
    inputJson: { topic: key },
    idempotencyKey: key,
    voice: "female-warm",
    speed: 1,
    subtitle: true,
  });
  return job.id;
}

afterEach(() => {
  delete process.env.KV_MONTHLY_QUOTA;
  resetMemoryStore();
});

describe("额度派生口径", () => {
  it("pending 不占额度，进入渲染后才计一次", async () => {
    resetMemoryStore();
    const a = await makeJob("q-a");
    const b = await makeJob("q-b");
    assert.equal(await usedThisMonth(USER), 0);

    await markJobProcessing(USER, a);
    assert.equal(await usedThisMonth(USER), 1);

    await markJobCompleted(USER, b, "knowledge/x/out.mp4");
    assert.equal(await usedThisMonth(USER), 2);
  });

  it("生成阶段失败（未配音）不计额度", async () => {
    resetMemoryStore();
    const a = await makeJob("q-fail-gen");
    await markJobFailed(USER, a, "AI 超时");
    assert.equal(await usedThisMonth(USER), 0);
  });

  it("已配音后渲染失败仍计额度（真实渲染尝试）", async () => {
    resetMemoryStore();
    const a = await makeJob("q-fail-render");
    await attachVoice(USER, a, {
      provider: "mock-tts",
      billedChars: 120,
      voice: "female-warm",
    });
    await markJobFailed(USER, a, "渲染超时");
    assert.equal(await usedThisMonth(USER), 1);
  });

  it("待核验（reviewing）不计额度", async () => {
    resetMemoryStore();
    const a = await makeJob("q-review");
    await markJobReviewing(USER, a, "待人工核验：存在 1 处待核验内容");
    assert.equal(await usedThisMonth(USER), 0);
  });

  it("月度上限取 KV_MONTHLY_QUOTA，非法值回落默认 20", () => {
    assert.equal(monthlyQuota(), 20);
    process.env.KV_MONTHLY_QUOTA = "3";
    assert.equal(monthlyQuota(), 3);
    process.env.KV_MONTHLY_QUOTA = "abc";
    assert.equal(monthlyQuota(), 20);
    process.env.KV_MONTHLY_QUOTA = "-5";
    assert.equal(monthlyQuota(), 20);
  });

  it("额度不足时抛 QUOTA_EXCEEDED，且不产生部分提交", async () => {
    resetMemoryStore();
    process.env.KV_MONTHLY_QUOTA = "2";
    const a = await makeJob("q-1");
    const b = await makeJob("q-2");
    await markJobCompleted(USER, a, "k/1.mp4");
    await markJobCompleted(USER, b, "k/2.mp4");

    const state = await quotaState(USER);
    assert.deepEqual(
      { limit: state.limit, used: state.used, remaining: state.remaining },
      { limit: 2, used: 2, remaining: 0 }
    );

    await assert.rejects(
      () => assertQuotaAvailable(USER, 1),
      (error: unknown) => {
        assert.equal((error as { code?: string }).code, "QUOTA_EXCEEDED");
        return true;
      }
    );
  });

  it("额度充足时返回快照并标明周期起点", async () => {
    resetMemoryStore();
    const state = await assertQuotaAvailable(USER, 1);
    assert.equal(state.remaining, monthlyQuota());
    assert.equal(new Date(state.periodStart).getTime(), monthStart().getTime());
  });
});
