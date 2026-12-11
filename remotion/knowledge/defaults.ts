import type { KnowledgeVideoProps } from "./KnowledgeVideo";

/** 科普 Composition 默认 props（五场景合法分镜，时长合计 30s）。 */
export const KNOWLEDGE_FPS = 30;
export const KNOWLEDGE_COMPOSITION_ID = "knowledge-explain";

export const knowledgeDefaultProps: KnowledgeVideoProps = {
  title: "为什么天空是蓝色的？",
  fps: KNOWLEDGE_FPS,
  durationSec: 30,
  style: "tech",
  subtitle: true,
  scenes: [
    { id: "scene-1", type: "hook", text: "晴朗的天空，为什么是蓝色的？", durationSec: 4, animation: "fade-in", verification: { needsCheck: false, sources: [], confidence: "high" } },
    { id: "scene-2", type: "explanation", text: "阳光进入大气时，波长较短的蓝光更容易被空气分子散射。", durationSec: 8, animation: "slide-up", verification: { needsCheck: false, sources: [], confidence: "medium" } },
    { id: "scene-3", type: "diagram", text: "短波蓝光散射强，长波红光穿透力更强。", durationSec: 7, animation: "draw", verification: { needsCheck: false, sources: [], confidence: "high" } },
    { id: "scene-4", type: "highlight", text: "这就是瑞利散射——天空蓝色的来源。", durationSec: 6, animation: "scale-in", verification: { needsCheck: false, sources: [], confidence: "high" } },
    { id: "scene-5", type: "ending", text: "关注我，每天多一点科学好奇心。", durationSec: 5, animation: "none", verification: { needsCheck: false, sources: [], confidence: "high" } },
  ],
};
