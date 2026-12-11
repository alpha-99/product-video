/**
 * 科普内容敏感领域词库 v1（PRD §10.3 / FR-KV-03）。
 *
 * 命中词库的断言强制 needsCheck=true，进入人工核验闸口。
 * 这是"内容可信三件套"第一道机制——无词库时降级为全量人工确认（方案 §12.1）。
 * 词库为运营可配置数据的代码内置基线；生产可由 DB/配置中心覆盖（此处预留接口）。
 */
import type { Confidence, Verification } from "../../shared/knowledge.schema";

export interface SensitiveCategory {
  key: string;
  label: string;
  /** 命中即强制 needsCheck。 */
  terms: string[];
}

/** 四类敏感领域（健康/金融/法律/科学争议），对应 PRD §10.3。 */
export const SENSITIVE_CATEGORIES: SensitiveCategory[] = [
  {
    key: "health",
    label: "健康医疗",
    terms: [
      "治疗", "治愈", "治愈率", "疗效", "药效", "临床", "确诊", "诊断",
      "癌症", "肿瘤", "疫苗", "副作用", "禁忌", "康复", "病菌", "病毒",
    ],
  },
  {
    key: "finance",
    label: "金融投资",
    terms: [
      "收益率", "回报率", "稳赚", "保本", "投资建议", "股价", "涨跌",
      "基金", "理财", "年化", "估值", "财报", "杠杆", "套利",
    ],
  },
  {
    key: "legal",
    label: "法律合规",
    terms: ["违法", "犯罪", "判决", "量刑", "赔偿", "合同", "维权", "诉讼", "法规", "条例"],
  },
  {
    key: "science-debate",
    label: "科学争议",
    terms: ["争议", "尚未定论", "学界认为", "假说", "推测", "可能致癌", "尚无共识"],
  },
];

/** 绝对化用语：命中则置信度不得为 high，并提示改写（PRD §10.3）。 */
const ABSOLUTE_TERMS = ["100%", "绝对", "完全", "一定", "必然", "百分百", "永不", "根治"];

/** 扫描文本，返回命中的敏感领域 key 列表（去重）。 */
export function scanSensitive(text: string): string[] {
  const hits = new Set<string>();
  for (const category of SENSITIVE_CATEGORIES) {
    for (const term of category.terms) {
      if (text.includes(term)) {
        hits.add(category.key);
        break;
      }
    }
  }
  return Array.from(hits);
}

/** 是否含绝对化用语。 */
export function hasAbsoluteTerm(text: string): boolean {
  return ABSOLUTE_TERMS.some((term) => text.includes(term));
}

/**
 * 基于文本与敏感命中，合成核验元数据（FR-KV-03）。
 * 规则：
 *   - 命中敏感领域 或 含绝对化用语 → needsCheck=true
 *   - 无来源（sources 空）且涉及具体数字 → confidence=low
 *   - 命中敏感领域 → confidence 上限 medium
 */
export function buildVerification(
  text: string,
  sources: string[] = []
): { verification: Verification; sensitiveHits: string[] } {
  const sensitiveHits = scanSensitive(text);
  const absolute = hasAbsoluteTerm(text);
  const needsCheck = sensitiveHits.length > 0 || absolute;
  const hasNumber = /\d/.test(text);

  let confidence: Confidence = "high";
  if (sources.length === 0 && hasNumber) confidence = "low";
  else if (sensitiveHits.length > 0 || absolute) confidence = "medium";

  return {
    verification: { needsCheck, sources, confidence },
    sensitiveHits,
  };
}

/** 词库版本（写入 meta 便于审计）。 */
export const SENSITIVE_DICT_VERSION = "sensitive-v1";
