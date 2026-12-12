import React from "react";
import { Composition } from "remotion";
import { KnowledgeVideo, type KnowledgeVideoProps } from "./knowledge/KnowledgeVideo";
import { resolveSceneDurations, totalFrames } from "./knowledge/timing";
import {
  KNOWLEDGE_COMPOSITION_ID,
  KNOWLEDGE_FPS,
  knowledgeDefaultProps,
} from "./knowledge/defaults";

/**
 * 科普线独立 Root（双内容线隔离，见方案 §4.1）：
 * 商品线用 remotion/Root.tsx，科普线用本文件注册 Composition。
 * 渲染科普任务时指定 --entry=remotion/knowledge.index.ts 即可，互不污染商品注册表。
 *
 * 总时长由 calculateMetadata 按真实语音时长动态计算（FR-KV-07）：
 * 有配音时长度 = Σ 各段语音时长，不再固定 30s，避免片尾黑场或截断旁白。
 */
export const KnowledgeRoot: React.FC = () => (
  <Composition
    id={KNOWLEDGE_COMPOSITION_ID}
    component={KnowledgeVideo as unknown as React.FC<Record<string, unknown>>}
    durationInFrames={Math.round(knowledgeDefaultProps.durationSec * KNOWLEDGE_FPS)}
    fps={KNOWLEDGE_FPS}
    width={1080}
    height={1920}
    defaultProps={knowledgeDefaultProps}
    calculateMetadata={({ props }) => {
      const typed = props as unknown as KnowledgeVideoProps;
      const durations = resolveSceneDurations(typed.scenes, typed.sceneAudio);
      return {
        durationInFrames: totalFrames(durations, typed.fps || KNOWLEDGE_FPS),
        props,
      };
    }}
  />
);
