/**
 * 科普视频 V2 —— 脚本 / 分镜 / 核验元数据的内容契约（PRD FR-KV-02/03/04）。
 *
 * 这是 AI 生成层与渲染层之间的唯一真源：
 *   - 场景类型、动画均为白名单枚举，杜绝 AI 输出未知类型导致渲染崩溃（FR-KV-04）；
 *   - 每个字段携带 verification 元数据，承载"内容可信三件套"（FR-KV-03）；
 *   - 时长之和必须等于视频总时长，AI 输出不合规则被拒绝并定位字段（FR-KV-04）。
 *
 * 与商品线的 ProductVideoProps 并存，用 content_kind 区分，互不污染。
 */
import { z } from "zod";

/** 五场景白名单（PRD 定义的 30 秒结构）。 */
export const SCENE_TYPES = [
  "hook",
  "explanation",
  "diagram",
  "highlight",
  "ending",
] as const;
export type SceneType = (typeof SCENE_TYPES)[number];

export const SCENE_TYPE_LABELS: Record<SceneType, string> = {
  hook: "Hook 开场",
  explanation: "Explanation 解释",
  diagram: "Diagram 图示",
  highlight: "Highlight 重点",
  ending: "Ending 结尾",
};

/** 动画白名单：禁止用户/AI 提交任意 Remotion 代码（非功能需求·安全）。 */
export const SCENE_ANIMATIONS = ["fade-in", "slide-up", "draw", "scale-in", "none"] as const;
export type SceneAnimation = (typeof SCENE_ANIMATIONS)[number];

/** 置信度三态。low 表示无来源断言，禁止发布（FR-KV-03）。 */
export const CONFIDENCE = ["high", "medium", "low"] as const;
export type Confidence = (typeof CONFIDENCE)[number];

/** 事实核验元数据：机制覆盖 100%，不等于事实正确率。 */
export const VerificationSchema = z.object({
  needsCheck: z.boolean(),
  sources: z.array(z.string()).default([]),
  confidence: z.enum(CONFIDENCE),
});
export type Verification = z.infer<typeof VerificationSchema>;

/** 单个分镜场景。 */
export const SceneSchema = z.object({
  id: z.string().min(1),
  type: z.enum(SCENE_TYPES),
  text: z.string().min(1, "场景文案不能为空"),
  durationSec: z.number().int().positive("场景时长必须为正整数"),
  animation: z.enum(SCENE_ANIMATIONS),
  verification: VerificationSchema,
});
export type Scene = z.infer<typeof SceneSchema>;

/** 视觉模板白名单（PRD V1.3 子集：科技知识 / 极简知识）。 */
export const KNOWLEDGE_STYLES = ["tech", "minimal"] as const;
export type KnowledgeStyle = (typeof KNOWLEDGE_STYLES)[number];

export const STYLE_LABELS: Record<KnowledgeStyle, string> = {
  tech: "科技知识",
  minimal: "极简知识",
};

/** 受众档位。 */
export const AUDIENCES = ["general", "student", "enthusiast"] as const;
export type Audience = (typeof AUDIENCES)[number];
export const AUDIENCE_LABELS: Record<Audience, string> = {
  general: "普通大众",
  student: "中小学生",
  enthusiast: "发烧友",
};

/** 时长档位（秒）。 */
export const DURATIONS = [15, 30] as const;
export type Duration = (typeof DURATIONS)[number];

// ---------------------------------------------------------------------------
// 请求契约
// ---------------------------------------------------------------------------

/** Step 1 主题输入（FR-KV-01）。 */
export const GenerateRequestSchema = z.object({
  topic: z
    .string()
    .trim()
    .min(1, "主题不能为空")
    .max(120, "主题不能超过 120 字"),
  duration: z.union([z.literal(15), z.literal(30)]),
  audience: z.enum(AUDIENCES).default("general"),
  style: z.enum(KNOWLEDGE_STYLES).default("tech"),
});
export type GenerateRequest = z.infer<typeof GenerateRequestSchema>;

/** 脚本分段（AI 两阶段第一阶段产物）。 */
export const ScriptSectionSchema = z.object({
  key: z.enum(["title", "hook", "explanation", "conclusion", "ending"]),
  label: z.string(),
  text: z.string().min(1),
  verification: VerificationSchema,
});
export type ScriptSection = z.infer<typeof ScriptSectionSchema>;

export const ScriptSchema = z.object({
  title: z.string().min(1),
  sections: z.array(ScriptSectionSchema).min(5).max(5),
});
export type Script = z.infer<typeof ScriptSchema>;

/** 分镜文档（AI 两阶段第二阶段产物）。 */
export const StoryboardSchema = z
  .object({
    title: z.string().min(1),
    duration: z.union([z.literal(15), z.literal(30)]),
    scenes: z.array(SceneSchema).min(5).max(5),
  })
  .superRefine((doc, ctx) => {
    // FR-KV-04：场景类型必须是五场景白名单且各出现一次。
    const types = doc.scenes.map((s) => s.type);
    const unique = new Set(types);
    if (unique.size !== SCENE_TYPES.length || types.some((t) => !SCENE_TYPES.includes(t))) {
      ctx.addIssue({
        code: "custom",
        message: "必须包含且仅包含 5 种白名单场景类型",
        path: ["scenes"],
      });
    }
    // FR-KV-04：时长之和必须等于总时长（原型里 29≠30 要被拒绝）。
    const sum = doc.scenes.reduce((acc, s) => acc + s.durationSec, 0);
    if (sum !== doc.duration) {
      ctx.addIssue({
        code: "custom",
        message: `场景时长之和为 ${sum}s，应等于总时长 ${doc.duration}s`,
        path: ["scenes"],
      });
    }
  });
export type Storyboard = z.infer<typeof StoryboardSchema>;

/** 两阶段生成响应。 */
export interface GenerateResult {
  scriptId: string;
  storyboardId: string;
  script: Script;
  storyboard: Storyboard;
  /** 命中的敏感领域（用于前端提示），空数组表示未命中。 */
  sensitiveHits: string[];
  /** AI 是否走了 mock 降级（前端可显示"演示数据"标识）。 */
  mock: boolean;
}

/** 核验确认请求（FR-KV-06）：逐条确认，服务端强制校验。 */
export const ConfirmRequestSchema = z.object({
  storyboardId: z.string().min(1),
  /** 被用户逐条确认过的场景 ID 列表。 */
  confirmedSceneIds: z.array(z.string()),
});
export type ConfirmRequest = z.infer<typeof ConfirmRequestSchema>;

/** 提交渲染请求（FR-KV-07/13）。 */
export const RenderRequestSchema = z.object({
  storyboardId: z.string().min(1),
  voice: z.enum(["female-warm", "male-calm", "female-bright"]).default("female-warm"),
  speed: z.number().min(0.6).max(1.4).default(1),
  subtitle: z.boolean().default(true),
  idempotencyKey: z.string().min(1),
});
export type RenderRequest = z.infer<typeof RenderRequestSchema>;

/** 批量创作请求（FR-KV-10）：1≤N≤30。 */
export const BatchRequestSchema = z.object({
  topics: z
    .array(z.string().trim().min(1).max(120))
    .min(1, "至少输入 1 个主题")
    .max(30, "单次最多 30 个主题"),
  duration: z.union([z.literal(15), z.literal(30)]),
  audience: z.enum(AUDIENCES).default("general"),
  style: z.enum(KNOWLEDGE_STYLES).default("tech"),
  voice: z.enum(["female-warm", "male-calm", "female-bright"]).default("female-warm"),
  subtitle: z.boolean().default(true),
  idempotencyKey: z.string().min(1),
});
export type BatchRequest = z.infer<typeof BatchRequestSchema>;

/** 看板指标（FR-KV-12）。 */
export interface InsightsDto {
  /**
   * 分镜一次通过率 / Schema 校验失败率：需要"首次生成即过门禁"的逐次埋点，
   * 当前没有采集，返回 null 由前端显示「—」，不编造百分比。
   */
  schemaPassRate: number | null;
  validationFailRate: number | null;
  /** 渲染成功率 = completed / (completed + failed)；无终态任务时为 null。 */
  renderSuccessRate: number | null;
  monthOutput: number;
  categoryTop: Array<{ label: string; count: number; percent: number }>;
  /** 单条成本归因；未配置单价或无用量的维度不出现，避免伪造占比。 */
  costBreakdown: Array<{ label: string; value: number; tone: string }>;
}

/** 审核态汇总（前端 Step 2 用）。 */
export interface ReviewStateDto {
  storyboardId: string;
  storyboard: Storyboard;
  script: Script;
  confirmed: boolean;
  confirmedSceneIds: string[];
  needsCheckSceneIds: string[];
  lowConfidenceSceneIds: string[];
  confirmedBy: string | null;
  confirmedAt: string | null;
}
