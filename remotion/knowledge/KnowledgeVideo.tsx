import React from "react";
import {
  AbsoluteFill,
  Audio,
  interpolate,
  Sequence,
  useCurrentFrame,
} from "remotion";
import type { Scene, SceneType } from "../../src/shared/knowledge.schema";
import {
  resolveSceneDurations,
  toFramePlan,
  type SceneAudioClip,
} from "./timing";

/**
 * 科普五场景 Composition（PRD 五场景 / 方案 §6A）。
 *
 * 单个组件消费分镜 JSON 的 scenes[]，用 Sequence 顺序排布，场景类型决定版式，
 * animation 决定入场动效（白名单，来自分镜契约）。字幕轨道可开关。
 *
 * 音画对齐（FR-KV-07）：传入 sceneAudio 时场景时长改由**真实语音时长**决定，
 * 分镜 durationSec 只作无配音时的兜底；音频以 data URL 注入，不依赖 public 目录。
 */

export type { SceneAudioClip };

/** 科普视频 props（时长与帧位换算见 ./timing.ts）。 */
export interface KnowledgeVideoProps {
  title: string;
  scenes: Scene[];
  fps: number;
  durationSec: number;
  style: "tech" | "minimal";
  subtitle: boolean;
  /** 逐场景语音；缺省表示无配音，按分镜规划时长排版。 */
  sceneAudio?: SceneAudioClip[];
}

const PALETTE = {
  tech: { bg1: "oklch(28% .05 250)", bg2: "oklch(16% .035 155)", accent: "#7dd3fc", text: "#f8fafc" },
  minimal: { bg1: "oklch(32% .02 70)", bg2: "oklch(18% .015 70)", accent: "#fbbf24", text: "#fafaf9" },
} as const;

/** 入场动效：输入为 Sequence 内相对帧。 */
function animStyle(frame: number, animation: Scene["animation"]): React.CSSProperties {
  const opacity = interpolate(frame, [0, 14], [0, 1], {
    extrapolateRight: "clamp",
    extrapolateLeft: "clamp",
  });
  const y = interpolate(frame, [0, 18], [40, 0], {
    extrapolateRight: "clamp",
    extrapolateLeft: "clamp",
  });
  const scale = interpolate(frame, [0, 20], [0.92, 1], {
    extrapolateRight: "clamp",
    extrapolateLeft: "clamp",
  });
  switch (animation) {
    case "slide-up":
      return { opacity, transform: `translateY(${y}px)` };
    case "scale-in":
      return { opacity, transform: `scale(${scale})` };
    case "draw":
      return { opacity, clipPath: `inset(0 ${Math.max(0, 100 - frame * 6)}% 0 0)` };
    case "none":
      return { opacity: 1 };
    case "fade-in":
    default:
      return { opacity };
  }
}

const SCENE_BADGE: Record<SceneType, string> = {
  hook: "01 · HOOK",
  explanation: "02 · 解释",
  diagram: "03 · 图示",
  highlight: "04 · 重点",
  ending: "05 · ENDING",
};

const SingleScene: React.FC<{
  scene: Scene;
  palette: (typeof PALETTE)[keyof typeof PALETTE];
  subtitle: boolean;
  isEnding: boolean;
}> = ({ scene, palette, subtitle, isEnding }) => {
  const frame = useCurrentFrame();
  const anim = animStyle(frame, scene.animation);
  const badgeOpacity = interpolate(frame, [0, 10], [0, 0.85], {
    extrapolateRight: "clamp",
    extrapolateLeft: "clamp",
  });

  return (
    <AbsoluteFill
      style={{
        background: `linear-gradient(160deg, ${palette.bg1}, ${palette.bg2})`,
        color: palette.text,
        fontFamily: "system-ui, -apple-system, 'PingFang SC', sans-serif",
        padding: "110px 90px 150px",
        justifyContent: "center",
      }}
    >
      <div style={{ opacity: badgeOpacity, fontSize: 26, letterSpacing: 3, color: palette.accent, fontWeight: 700 }}>
        {SCENE_BADGE[scene.type]}
      </div>
      <div
        style={{
          ...anim,
          marginTop: 28,
          fontSize: isEnding ? 62 : scene.type === "hook" ? 72 : 52,
          lineHeight: 1.35,
          fontWeight: isEnding || scene.type === "hook" ? 700 : 500,
          maxWidth: 860,
        }}
      >
        {scene.text}
      </div>
      {scene.type === "diagram" && (
        <div
          style={{
            ...anim,
            marginTop: 44,
            height: 6,
            width: `${Math.min(90, 30 + frame * 2)}%`,
            borderRadius: 999,
            background: `linear-gradient(90deg, ${palette.accent}, transparent)`,
          }}
        />
      )}
      {subtitle && (
        <div
          style={{
            position: "absolute",
            left: 90,
            right: 90,
            bottom: 120,
            textAlign: "center",
            fontSize: 30,
            lineHeight: 1.4,
            padding: "14px 22px",
            borderRadius: 16,
            background: "rgba(0,0,0,0.45)",
          }}
        >
          {scene.text}
        </div>
      )}
      <div style={{ position: "absolute", left: 90, bottom: 56, fontSize: 22, letterSpacing: 2, opacity: 0.6 }}>
        KNOWLEDGE · 每天学一点
      </div>
    </AbsoluteFill>
  );
};

export const KnowledgeVideo: React.FC<KnowledgeVideoProps> = ({
  scenes,
  fps,
  style,
  subtitle,
  sceneAudio,
}) => {
  const palette = PALETTE[style] ?? PALETTE.tech;
  const durations = resolveSceneDurations(scenes, sceneAudio);
  // 帧位按累计秒数取整，避免逐段 round 的误差累积成音画漂移。
  const plan = toFramePlan(durations, fps);
  return (
    <AbsoluteFill style={{ backgroundColor: palette.bg2 }}>
      {scenes.map((scene, i) => {
        const clip = sceneAudio?.[i];
        return (
          <Sequence
            key={scene.id}
            from={plan[i].from}
            durationInFrames={plan[i].durationInFrames}
            layout="none"
          >
            {/* 语音与场景同生命周期：Sequence 结束即静音，天然对齐。 */}
            {clip?.src ? <Audio src={clip.src} /> : null}
            <SingleScene
              scene={scene}
              palette={palette}
              subtitle={subtitle}
              isEnding={scene.type === "ending"}
            />
          </Sequence>
        );
      })}
    </AbsoluteFill>
  );
};
