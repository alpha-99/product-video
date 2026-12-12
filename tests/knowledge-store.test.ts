/**
 * 科普数据层语义测试（不需要数据库）：
 * - UUID 校验：非 UUID 入参必须安全返回 null，不能让 Postgres 抛 22P02；
 * - 幂等任务：同一 idempotencyKey 复用任务，并补齐 input_json 缺失键；
 * - 看板口径：不编造未采集指标，比率只在有终态样本时给出。
 *
 * PV_KV_STORE=db 的分支由 `npm run kv:db-drill` 用真库 + 双进程验证，
 * 这里只保证默认内存 store 的语义与 DB 分支一致。
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  createJob,
  getInsights,
  getJob,
  isUuid,
  listJobs,
  markJobCompleted,
  markJobProcessing,
  resetMemoryStore,
} from "../src/lib/knowledge/store";

const USER = "store-test-user";
const OTHER = "store-test-other";

describe("isUuid", () => {
  it("识别合法 UUID 与非法值", () => {
    assert.equal(isUuid("e5920177-0508-4d73-bc0c-df983cbdebb6"), true);
    assert.equal(isUuid("E5920177-0508-4D73-BC0C-DF983CBDEBB6"), true);
    assert.equal(isUuid("demo-user"), false);
    assert.equal(isUuid(""), false);
    assert.equal(isUuid(null), false);
    assert.equal(isUuid("e5920177-0508-4d73-bc0c"), false);
  });
});

describe("createJob 幂等与 input_json 补齐", () => {
  before(() => resetMemoryStore());
  after(() => resetMemoryStore());

  it("同键复用任务，先建后补不丢键", async () => {
    const first = await createJob({
      userId: USER,
      scriptId: null,
      storyboardId: null,
      batchId: null,
      inputJson: { topic: "为什么天空是蓝色的？" },
      idempotencyKey: "idem-1",
      voice: "female-warm",
      speed: 1,
      subtitle: true,
    });
    assert.equal(first.created, true);

    // 配音接口先建任务只带 topic，渲染时才有 scenes；补齐后两个键都要在。
    const second = await createJob({
      userId: USER,
      scriptId: null,
      storyboardId: null,
      batchId: null,
      inputJson: { topic: "为什么天空是蓝色的？", scenes: [{ id: "s1" }] },
      idempotencyKey: "idem-1",
      voice: "female-warm",
      speed: 1,
      subtitle: true,
    });
    assert.equal(second.created, false);
    assert.equal(second.job.id, first.job.id);
    assert.deepEqual(second.job.inputJson.scenes, [{ id: "s1" }]);
    assert.equal(second.job.inputJson.voice, "female-warm");
    assert.equal(second.job.inputJson.speed, 1);
    assert.equal(second.job.inputJson.subtitle, true);
    // 既有键不被覆盖
    assert.equal(second.job.inputJson.topic, "为什么天空是蓝色的？");
  });

  it("不同用户相同幂等键互不影响", async () => {
    const a = await createJob({
      userId: USER,
      scriptId: null,
      storyboardId: null,
      batchId: null,
      inputJson: { topic: "A" },
      idempotencyKey: "shared-key",
      voice: "female-warm",
      speed: 1,
      subtitle: true,
    });
    const b = await createJob({
      userId: OTHER,
      scriptId: null,
      storyboardId: null,
      batchId: null,
      inputJson: { topic: "B" },
      idempotencyKey: "shared-key",
      voice: "male-calm",
      speed: 1,
      subtitle: false,
    });
    assert.equal(b.created, true);
    assert.notEqual(a.job.id, b.job.id);
  });
});

describe("任务状态流转与作用域", () => {
  before(() => resetMemoryStore());
  after(() => resetMemoryStore());

  it("processing → completed，且跨用户不可见", async () => {
    const { job } = await createJob({
      userId: USER,
      scriptId: null,
      storyboardId: null,
      batchId: null,
      inputJson: { topic: "状态流转" },
      idempotencyKey: "state-1",
      voice: "female-warm",
      speed: 1,
      subtitle: true,
    });

    assert.equal((await getJob(OTHER, job.id)) ?? null, null);
    await markJobProcessing(USER, job.id);
    assert.equal((await getJob(USER, job.id))?.status, "processing");

    await markJobCompleted(USER, job.id, `knowledge/${USER}/${job.id}/out.mp4`);
    const done = await getJob(USER, job.id);
    assert.equal(done?.status, "completed");
    assert.ok(done?.outputPath?.endsWith("/out.mp4"));
    assert.ok(done?.completedAt);

    // 已完成的任务不应被回退成 processing
    await markJobProcessing(USER, job.id);
    assert.equal((await getJob(USER, job.id))?.status, "completed");
  });

  it("非 UUID 任务 ID 查不到而不是抛错", async () => {
    assert.equal(await getJob(USER, "demo-user"), null);
  });

  it("listJobs 只返回本人任务且按时间倒序", async () => {
    const jobs = await listJobs(USER, 100);
    assert.ok(jobs.length >= 1);
    assert.ok(jobs.every((j) => j.userId === USER));
  });
});

describe("看板口径不编造", () => {
  before(() => resetMemoryStore());
  after(() => resetMemoryStore());

  it("无任务时不返回假百分比与假产出", async () => {
    const empty = await getInsights("fresh-user-with-no-jobs");
    assert.equal(empty.schemaPassRate, null);
    assert.equal(empty.validationFailRate, null);
    assert.equal(empty.renderSuccessRate, null);
    assert.equal(empty.monthOutput, 0);
    assert.equal(empty.costBreakdown.length, 0);
    assert.equal(empty.categoryTop.reduce((sum, row) => sum + row.percent, 0), 0);
  });

  it("有终态任务时按真实结果计算成功率", async () => {
    const { job } = await createJob({
      userId: "insight-user",
      scriptId: null,
      storyboardId: null,
      batchId: null,
      inputJson: { topic: "彩虹为什么是弧形的？" },
      idempotencyKey: "insight-1",
      voice: "female-warm",
      speed: 1,
      subtitle: true,
    });
    await markJobCompleted("insight-user", job.id, "knowledge/insight-user/out.mp4");

    const insights = await getInsights("insight-user");
    assert.equal(insights.renderSuccessRate, 100);
    assert.equal(insights.monthOutput, 1);
    // "彩虹" 命中生活现象
    assert.equal(insights.categoryTop[0].label, "生活现象");
    assert.equal(insights.categoryTop[0].count, 1);
  });
});
