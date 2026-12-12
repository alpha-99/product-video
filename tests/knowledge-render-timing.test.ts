/**
 * 音画时长换算回归（FR-KV-07）。
 *
 * 重点守两件事：
 *  1) 有语音时场景时长必须由语音决定，不能被分镜规划值覆盖；
 *  2) 帧位用累计秒数取整，逐段 round 的误差不能随场景数累积。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  resolveSceneDurations,
  toFramePlan,
  totalDurationSec,
  totalFrames,
} from "../remotion/knowledge/timing";

const scenes = [{ durationSec: 4 }, { durationSec: 8 }, { durationSec: 7 }];

describe("resolveSceneDurations", () => {
  it("无配音时用分镜规划时长", () => {
    assert.deepEqual(resolveSceneDurations(scenes), [4, 8, 7]);
  });

  it("有配音时用真实语音时长", () => {
    const audio = [
      { src: "data:audio/mpeg;base64,AA", durationSec: 3.56 },
      { src: "data:audio/mpeg;base64,BB", durationSec: 9.52 },
      { src: "data:audio/mpeg;base64,CC", durationSec: 6.37 },
    ];
    assert.deepEqual(resolveSceneDurations(scenes, audio), [3.56, 9.52, 6.37]);
    // 总和以语音为准，不可能仍是 19s 的规划值
    assert.equal(totalDurationSec(scenes, audio), 19.45);
  });

  it("语音时长非法（0/负/缺失）时回落分镜值，避免 0 帧场景", () => {
    const audio = [
      { src: "x", durationSec: 0 },
      { src: "x", durationSec: -1 },
      { src: "x", durationSec: Number.NaN },
    ];
    assert.deepEqual(resolveSceneDurations(scenes, audio), [4, 8, 7]);
  });
});

describe("toFramePlan / totalFrames", () => {
  it("帧位连续且不重叠", () => {
    const plan = toFramePlan([1, 2, 1.5], 30);
    assert.deepEqual(plan, [
      { from: 0, durationInFrames: 30 },
      { from: 30, durationInFrames: 60 },
      { from: 90, durationInFrames: 45 },
    ]);
    assert.equal(totalFrames([1, 2, 1.5], 30), 135);
  });

  it("1/3 秒 × 3 段不产生累积漂移（应为整 30 帧而非 33）", () => {
    const durations = [1 / 3, 1 / 3, 1 / 3];
    assert.equal(totalFrames(durations, 30), 30);
  });

  it("总帧数与总时长一致（真实配音场景）", () => {
    const durations = [3.56, 9.52, 6.37, 3.2, 5.14];
    const sec = durations.reduce((a, b) => a + b, 0);
    const frames = totalFrames(durations, 30);
    assert.equal(frames, Math.round(Math.round(sec * 1000) / 1000 * 30));
  });

  it("空场景列表返回 1 帧，不产出 0 时长成片", () => {
    assert.equal(totalFrames([], 30), 1);
  });
});
