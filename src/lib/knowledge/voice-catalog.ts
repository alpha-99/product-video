/**
 * 音色目录（授权音色白名单，FR-KV-07 / UI Step 3 音色卡）。
 *
 * 与供应商解耦：前端只认 `female-warm` 这类稳定 id，具体 VoiceType 由本目录
 * 映射。替换供应商只改映射，不改契约、不改 UI、不改历史数据。
 * 单价不进前端（服务端定价，避免客户端篡改）。
 */

export interface VoiceOption {
  id: string;
  name: string;
  desc: string;
  tone: string;
  /** 腾讯云语音合成 VoiceType（音色列表 https://cloud.tencent.com/document/product/1073/92668）。 */
  tencentVoiceType: number;
  /** 可覆盖该音色的环境变量名，便于运营不改代码换音色。 */
  envKey: string;
}

export const VOICE_OPTIONS: VoiceOption[] = [
  {
    id: "female-warm",
    name: "知性女声",
    desc: "普通话 · 授权音色",
    tone: "var(--gold)",
    // 101001 智瑜 · 情感女声 · 精品音色（8k/16k）
    tencentVoiceType: 101001,
    envKey: "TENCENT_TTS_VOICE_FEMALE_WARM",
  },
  {
    id: "male-calm",
    name: "沉稳男声",
    desc: "普通话 · 授权音色",
    tone: "var(--brand)",
    // 101004 智云 · 通用男声 · 精品音色（8k/16k）
    tencentVoiceType: 101004,
    envKey: "TENCENT_TTS_VOICE_MALE_CALM",
  },
  {
    id: "female-bright",
    name: "亲和女声",
    desc: "普通话 · 授权音色",
    tone: "var(--info)",
    // 101027 智梅 · 通用女声 · 精品音色（8k/16k）
    tencentVoiceType: 101027,
    envKey: "TENCENT_TTS_VOICE_FEMALE_BRIGHT",
  },
];

export function isVoiceId(id: string): boolean {
  return VOICE_OPTIONS.some((v) => v.id === id);
}

export function findVoice(id: string): VoiceOption {
  return VOICE_OPTIONS.find((v) => v.id === id) ?? VOICE_OPTIONS[0];
}
