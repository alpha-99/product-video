/**
 * AI Provider 适配层：复用现有 OpenAI 兼容客户端（src/lib/ai/client.ts），
 * 对科普生成层暴露稳定的接口，便于测试注入与供应商切换。
 */
import {
  createOpenAiProvider as createClient,
  readAiConfig as readConfig,
  type AiProvider,
  type AiProviderConfig,
} from "../ai/client";
import process from "node:process";

export type AiConfig = AiProviderConfig;
export { AiProviderError } from "../ai/client";

export function readAiConfig(
  env: Record<string, string | undefined> = process.env
): AiConfig {
  return readConfig(env);
}

export function createOpenAiProvider(config: AiConfig): AiProvider {
  return createClient(config);
}
