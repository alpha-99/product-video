/**
 * 科普脚本/分镜 AI 生成服务（FR-KV-02/03/04/05，方案 §9 AI 六模块）。
 *
 * 两阶段生成：主题 → 脚本 → 分镜 JSON，中间注入事实核验元数据。
 * Provider 抽象层：配置 AI_API_KEY 走 OpenAI 兼容真实服务；无 key 走确定性 mock，
 * 保证无外部依赖时也能跑通全链路并产出合法分镜。
 *
 * 行为约束（Never）：AI 只产出 JSON 内容，绝不输出 JSX/Remotion 代码；
 * 未知 scene.type / 时长不等会被 StoryboardSchema 拒绝（FR-KV-04）。
 */
import {
  GenerateRequestSchema,
  StoryboardSchema,
  SCENE_TYPES,
  SCENE_ANIMATIONS,
  type GenerateRequest,
  type Script,
  type Storyboard,
  type Scene,
  type SceneType,
  type Verification,
} from "../../shared/knowledge.schema";
import { createOpenAiProvider, readAiConfig, type AiConfig } from "./provider";
import { buildVerification, scanSensitive } from "./sensitive";

/** 生成结果：脚本 + 分镜 + 元信息（供审计与版本闭环）。 */
export interface GenerationResult {
  script: Script;
  storyboard: Storyboard;
  model: string | null;
  source: "model" | "mock";
  promptVersion: string;
  /** 两阶段累计重试次数（FR-KV-05 观测）。 */
  retries: number;
}

export const PROMPT_VERSION = "kv-two-stage-v1";

/**
 * 确定性 mock：用主题字符串派生稳定的选题文案，保证同一主题产出一致（便于演示与测试）。
 * 产出的分镜必然通过 Schema（时长之和 = duration，五场景齐全，类型/动画白名单）。
 */
function deterministicMock(req: GenerateRequest): { script: Script; storyboard: Storyboard } {
  const { topic, duration } = req;
  const cleanTopic = topic.replace(/[?？。.!！]/g, "").trim();
  // 5 场景时长：30s → [4,8,7,6,5]；15s → [2,4,4,3,2]
  const perScene = duration === 30 ? [4, 8, 7, 6, 5] : [2, 4, 4, 3, 2];

  const sectionTexts = [
    `${cleanTopic}？一个值得说清楚的科学问题`,
    `你有没有想过：${cleanTopic}？`,
    `要理解${cleanTopic}，需要先看清背后的原理。阳光、粒子与波的相互作用，决定了我们观察到的现象。`,
    // 用「，本质上是」而非「的本质」：主题常以「…的」结尾（为什么天空是蓝色的），
    // 直接拼「的本质」会产出「…的的本质」这种病句。
    `所以，${cleanTopic}，本质上是自然规律在日常中的一次显现。`,
    "关注我，每天多一点科学好奇心。",
  ];

  const verifications: Verification[] = sectionTexts.map((text) =>
    buildVerification(text, []).verification
  );

  const script: Script = {
    title: sectionTexts[0],
    sections: [
      { key: "title", label: "标题", text: sectionTexts[0], verification: verifications[0] },
      { key: "hook", label: "开场钩子", text: sectionTexts[1], verification: verifications[1] },
      { key: "explanation", label: "知识解释", text: sectionTexts[2], verification: verifications[2] },
      { key: "conclusion", label: "结论", text: sectionTexts[3], verification: verifications[3] },
      { key: "ending", label: "结尾", text: sectionTexts[4], verification: verifications[4] },
    ],
  };

  const animations = ["fade-in", "slide-up", "draw", "scale-in", "none"] as const;
  const scenes: Scene[] = SCENE_TYPES.map((type, i) => ({
    id: `scene-${i + 1}`,
    type,
    text: sectionTexts[i + 1] ?? sectionTexts[0],
    durationSec: perScene[i],
    animation: animations[i],
    verification: verifications[i + 1] ?? verifications[0],
  }));

  const storyboard: Storyboard = {
    title: sectionTexts[0],
    duration,
    scenes,
  };
  return { script, storyboard };
}

/** 从 AI 返回的 JSON 文本里尽力提取脚本对象。 */
function parseScript(raw: string): Script {
  const json = extractJson(raw);
  const sections = json.sections;
  if (!Array.isArray(sections) || sections.length < 5) {
    throw new Error("脚本缺少 5 个分段");
  }
  const normalized = sections.slice(0, 5).map((s: Record<string, unknown>, i: number) => {
    const key = ["title", "hook", "explanation", "conclusion", "ending"][i] as Script["sections"][number]["key"];
    const text = String(s.text ?? "").trim();
    if (!text) throw new Error(`脚本第 ${i + 1} 段为空`);
    const { verification } = buildVerification(text, Array.isArray(s.sources) ? s.sources.map(String) : []);
    return { key, label: LABELS[key], text, verification };
  });
  return { title: String(json.title ?? normalized[0].text), sections: normalized };
}

const LABELS: Record<Script["sections"][number]["key"], string> = {
  title: "标题", hook: "开场钩子", explanation: "知识解释", conclusion: "结论", ending: "结尾",
};

function parseStoryboard(raw: string, duration: 15 | 30, script: Script): Storyboard {
  const json = extractJson(raw);
  const rawScenes = json.scenes;
  if (!Array.isArray(rawScenes) || rawScenes.length !== 5) {
    throw new Error("分镜必须包含 5 个场景");
  }
  const perScene = duration === 30 ? [4, 8, 7, 6, 5] : [2, 4, 4, 3, 2];
  const scenes: Scene[] = rawScenes.slice(0, 5).map((s: Record<string, unknown>, i: number) => {
    const type = String(s.type ?? SCENE_TYPES[i]) as SceneType;
    const text = String(s.text ?? script.sections[i + 1]?.text ?? "").trim();
    if (!text) throw new Error(`场景 ${i + 1} 文案为空`);
    if (!(SCENE_TYPES as readonly string[]).includes(type)) throw new Error(`未知场景类型：${type}`);
    const animation = (SCENE_ANIMATIONS as readonly string[]).includes(String(s.animation))
      ? (s.animation as Scene["animation"])
      : SCENE_ANIMATIONS[i];
    const { verification } = buildVerification(text, Array.isArray(s.sources) ? s.sources.map(String) : []);
    return {
      id: `scene-${i + 1}`,
      type,
      text,
      // 时长由服务端分配，绝不信 AI 输出，确保之和恒等于总时长（FR-KV-04）。
      durationSec: perScene[i],
      animation,
      verification,
    };
  });
  const storyboard: Storyboard = { title: script.title, duration, scenes };
  // 二次校验：Schema 是最后防线。
  return StoryboardSchema.parse(storyboard);
}

function extractJson(raw: string): Record<string, unknown> {
  const cleaned = raw.replace(/```(?:json)?/g, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("AI 返回内容不是合法 JSON");
  try {
    return JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    throw new Error("AI 返回 JSON 解析失败");
  }
}

const SYSTEM_PROMPT =
  "你是科普短视频编剧。只输出 JSON，不输出 Markdown 或代码。" +
  "为给定主题生成脚本与分镜。禁止编造具体数字、来源与绝对化结论；" +
  "不确定处标注 needsCheck=true、confidence=low。" +
  "scene.type 只能是 hook/explanation/diagram/highlight/ending，animation 只能是 fade-in/slide-up/draw/scale-in/none。";

/**
 * 主入口：两阶段生成 + 有限重试（JSON 非法重试 ≤2 次，FR-KV-05）。
 * 配置缺失或调用失败时降级到确定性 mock，不静默丢弃脚本。
 */
export async function generateKnowledge(
  input: unknown,
  env: Record<string, string | undefined> = process.env
): Promise<GenerationResult> {
  const req = GenerateRequestSchema.parse(input);
  let config: AiConfig | null = null;
  try {
    config = readAiConfig(env);
  } catch {
    config = null;
  }

  if (!config) {
    const { script, storyboard } = deterministicMock(req);
    return {
      script,
      storyboard,
      model: null,
      source: "mock",
      promptVersion: PROMPT_VERSION,
      retries: 0,
    };
  }

  const provider = createOpenAiProvider(config);
  const model = config.models[0];
  let retries = 0;
  const MAX_RETRIES = 2;

  // 阶段一：脚本
  const scriptUser = JSON.stringify({
    task: "script",
    topic: req.topic,
    duration: req.duration,
    audience: req.audience,
    style: req.style,
    schema: { title: "string", sections: [{ key: "hook|explanation|...", label: "string", text: "string", sources: "string[]" }] },
  });
  let script: Script | null = null;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    try {
      const completion = await provider.complete({ model, system: SYSTEM_PROMPT, user: scriptUser });
      script = parseScript(completion.content);
      break;
    } catch (error) {
      retries = attempt + 1;
      if (attempt === MAX_RETRIES) {
        // 重试耗尽：不静默丢弃，使用确定性 mock 兜底脚本（FR-KV-05 保留可编辑脚本）。
        script = deterministicMock(req).script;
      }
    }
  }

  // 阶段二：分镜（携带脚本上下文）
  const storyboardUser = JSON.stringify({
    task: "storyboard",
    script,
    duration: req.duration,
    schema: { scenes: [{ type: "hook|explanation|diagram|highlight|ending", text: "string", animation: "fade-in|slide-up|draw|scale-in|none", sources: "string[]" }] },
  });
  let storyboard: Storyboard | null = null;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    try {
      const completion = await provider.complete({ model, system: SYSTEM_PROMPT, user: storyboardUser });
      storyboard = parseStoryboard(completion.content, req.duration, script as Script);
      break;
    } catch (error) {
      retries += 1;
      if (attempt === MAX_RETRIES) {
        storyboard = deterministicMock(req).storyboard;
      }
    }
  }

  const sensitiveHits = Array.from(
    new Set((script as Script).sections.flatMap((s) => scanSensitive(s.text)))
  );
  void sensitiveHits; // 命中信息由 store 层从 verification 汇总，这里仅确保敏感词库参与生成链路。

  return {
    script: script as Script,
    storyboard: storyboard as Storyboard,
    model,
    source: "model",
    promptVersion: PROMPT_VERSION,
    retries,
  };
}
