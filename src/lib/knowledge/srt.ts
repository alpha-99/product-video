/**
 * 字幕工具（FR-KV-08）：SRT 时间格式化、按场景均分兜底、真实时间戳合并。
 *
 * 拆成独立模块的原因：批量/配音/未来渲染都要用，且不能让 tts.ts 与
 * tencent-tts.ts 互相 import 形成运行时环。
 */

export interface SrtCue {
  /** 相对整条音轨的起始毫秒。 */
  startMs: number;
  endMs: number;
  text: string;
}

/** 毫秒 → SRT 时间戳（00:00:00,000）。 */
export function formatSrtTimestamp(ms: number): string {
  const safe = Math.max(0, Math.round(ms));
  const h = String(Math.floor(safe / 3_600_000)).padStart(2, "0");
  const m = String(Math.floor((safe % 3_600_000) / 60_000)).padStart(2, "0");
  const s = String(Math.floor((safe % 60_000) / 1000)).padStart(2, "0");
  const mm = String(safe % 1000).padStart(3, "0");
  return `${h}:${m}:${s},${mm}`;
}

/** 兼容旧签名（秒）。 */
export function formatSrtTime(sec: number): string {
  return formatSrtTimestamp(sec * 1000);
}

function renderCues(cues: SrtCue[]): string {
  return (
    cues
      .filter((cue) => cue.text.trim() && cue.endMs > cue.startMs)
      .map((cue, i) => {
        const text = cue.text.trim();
        return `${i + 1}\n${formatSrtTimestamp(cue.startMs)} --> ${formatSrtTimestamp(
          cue.endMs
        )}\n${text}\n`;
      })
      .join("\n")
  );
}

/**
 * 兜底字幕：按场景时长均分（无真实时间戳时使用，如 Mock 或供应商未返回时间戳）。
 * 保留原有行为，避免无 TTS 环境下配音步骤空转。
 */
export function buildSrt(
  sceneTexts: string[],
  perSceneSec: number[],
  speed: number
): string {
  let cursor = 0;
  const cues: SrtCue[] = sceneTexts.map((text, i) => {
    const dur = (perSceneSec[i] ?? 5) / speed;
    const cue = { startMs: cursor * 1000, endMs: (cursor + dur) * 1000, text };
    cursor += dur;
    return cue;
  });
  return renderCues(cues);
}

export function buildSrtFromCues(cues: SrtCue[]): string {
  return renderCues(cues);
}

export interface RawSubtitleEntry {
  /** 相对该段音频起点的毫秒。 */
  beginMs: number;
  endMs: number;
  text: string;
}

const SENTENCE_END = /[。！？!?…]$/;
const SOFT_BREAK = /[，,；;、：:]$/;

/**
 * 把供应商返回的逐字/逐词时间戳合并成可读字幕行（FR-KV-08）。
 * 断行优先级：句末标点 > 软标点（超过 softLimit 才断）> 长度上限（兜底）。
 *
 * 长度上限必须是兜底而非主策略：中文字幕按字数硬切会把词语劈开
 * （如「…空气分子散 / 射。」），出现只含一两个字的碎片行。
 * 因此 maxChars 只作参考，真正强制断行的阈值是 hardLimit（默认 maxChars+10）。
 */
export function mergeSubtitleEntries(
  entries: RawSubtitleEntry[],
  options: { maxChars?: number; softLimit?: number; hardLimit?: number } = {}
): SrtCue[] {
  const maxChars = options.maxChars ?? 18;
  const softLimit = options.softLimit ?? 10;
  const hardLimit = Math.max(maxChars + 1, options.hardLimit ?? maxChars + 10);
  const cues: SrtCue[] = [];

  let buffer = "";
  let startMs = 0;
  let endMs = 0;

  const flush = () => {
    if (buffer.trim()) {
      cues.push({ startMs, endMs, text: buffer });
    }
    buffer = "";
  };

  for (const entry of entries) {
    const text = entry.text ?? "";
    if (!text.trim()) continue;
    if (!buffer) {
      startMs = entry.beginMs;
      endMs = entry.endMs;
      buffer = text;
    } else {
      buffer += text;
      endMs = Math.max(endMs, entry.endMs);
    }

    const chars = Array.from(buffer).length;
    if (
      SENTENCE_END.test(buffer) ||
      (chars >= softLimit && SOFT_BREAK.test(buffer)) ||
      chars >= hardLimit
    ) {
      flush();
    }
  }
  flush();

  return cues;
}

/** 按长度上限切分文本（腾讯云 TextToVoice 单次中文 150 字 / 英文 500 字母）。 */
export function splitTextByLimit(text: string, limit: number, maxParts = 20): string[] {
  const chars = Array.from(text);
  if (chars.length <= limit) return [text];
  const parts: string[] = [];
  for (let i = 0; i < chars.length && parts.length < maxParts; i += limit) {
    parts.push(chars.slice(i, i + limit).join(""));
  }
  return parts;
}
