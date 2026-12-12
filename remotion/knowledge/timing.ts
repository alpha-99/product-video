/**
 * 音画时长换算（FR-KV-07）——纯函数，供 Remotion 组件与渲染层共用。
 *
 * 单独成文件的原因：这些规则要能被 Node 单测直接跑，
 * 而 KnowledgeVideo 是 tsx 且依赖 remotion 运行时，测试里导入代价太大。
 */
import type { Scene } from "../../src/shared/knowledge.schema";

export interface SceneAudioClip {
  /** 可直接给 <Audio> 用的地址（渲染层注入 data URL）。 */
  src: string;
  /** 该段语音的真实时长，决定本场景的帧数。 */
  durationSec: number;
}

/** 逐场景实际时长：有语音用语音时长，否则用分镜规划值。 */
export function resolveSceneDurations(
  scenes: Pick<Scene, "durationSec">[],
  sceneAudio?: SceneAudioClip[]
): number[] {
  return scenes.map((scene, i) => {
    const voiced = sceneAudio?.[i]?.durationSec;
    return typeof voiced === "number" && voiced > 0 ? voiced : scene.durationSec;
  });
}

/** 总秒数（保留 3 位小数，避免累加浮点误差传到帧数）。 */
export function totalDurationSec(
  scenes: Pick<Scene, "durationSec">[],
  sceneAudio?: SceneAudioClip[]
): number {
  const sum = resolveSceneDurations(scenes, sceneAudio).reduce((a, b) => a + b, 0);
  return Math.round(sum * 1000) / 1000;
}

/**
 * 按累计时长换算每段的起始帧与帧数。
 * 必须用累计值取整（round(累计秒 × fps)），逐段 round 会让误差随场景数累积。
 */
export function toFramePlan(
  durations: number[],
  fps: number
): Array<{ from: number; durationInFrames: number }> {
  let elapsed = 0;
  const plan: Array<{ from: number; durationInFrames: number }> = [];
  for (const duration of durations) {
    const from = Math.round(elapsed * fps);
    const durationInFrames = Math.max(1, Math.round((elapsed + duration) * fps) - from);
    plan.push({ from, durationInFrames });
    elapsed += duration;
  }
  return plan;
}

/** 总帧数 = 末尾场景结束帧。 */
export function totalFrames(durations: number[], fps: number): number {
  const plan = toFramePlan(durations, fps);
  if (plan.length === 0) return 1;
  const last = plan[plan.length - 1];
  return last.from + last.durationInFrames;
}
