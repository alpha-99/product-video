import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  TencentTtsProvider,
  TtsProviderError,
  buildCanonicalRequest,
  buildTc3Headers,
  readTencentTtsConfig,
  sha256Hex,
  stripId3v2,
  toTencentSpeed,
  type TencentTtsConfig,
} from "../src/lib/knowledge/tencent-tts";
import {
  mergeSubtitleEntries,
  splitTextByLimit,
} from "../src/lib/knowledge/srt";
import { MockTtsProvider, getTtsProvider, isTtsConfigured } from "../src/lib/knowledge/tts";

/**
 * 腾讯云 TTS 接入回归：
 * 1) 签名与官方「签名方法 v3」示例的中间值对齐（payload/canonical 的 SHA256）；
 * 2) 逐场景合成 → 真实时间戳字幕 → 文件落盘路径与计费口径；
 * 3) 错误分类与重试策略（密钥/参数类不重试，瞬时故障重试）；
 * 4) 缺密钥时不静默降级成 mock。
 */

const DOC_PAYLOAD =
  '{"Limit": 1, "Filters": [{"Values": ["\\u672a\\u547d\\u540d"], "Name": "instance-name"}]}';

describe("腾讯云 TC3 签名：与官方示例中间值一致", () => {
  it("payload 的 SHA256 等于文档值 35e9c5b0…", () => {
    assert.equal(
      sha256Hex(DOC_PAYLOAD),
      "35e9c5b0e3ae67532d3c9f17ead6c90222632e5b1ff7f6e89887f1398934f064"
    );
  });

  it("CanonicalRequest 的 SHA256 等于文档值 7019a55b…", () => {
    const canonical = buildCanonicalRequest({
      secretId: "AKIDEXAMPLE",
      secretKey: "SECRETEXAMPLE",
      host: "cvm.tencentcloudapi.com",
      action: "DescribeInstances",
      version: "2017-03-12",
      region: "ap-guangzhou",
      timestamp: 1551113065,
      payload: DOC_PAYLOAD,
    });
    assert.equal(
      sha256Hex(canonical),
      "7019a55be8395899b900fb5564e4200d984910f34794a27cb3fb7d10ff6a1e84"
    );
    // 规范串结构与文档逐行一致（空 query、空行、小写 action）。
    const lines = canonical.split("\n");
    assert.deepEqual(lines.slice(0, 3), ["POST", "/", ""]);
    assert.equal(lines[3], "content-type:application/json; charset=utf-8");
    assert.equal(lines[4], "host:cvm.tencentcloudapi.com");
    assert.equal(lines[5], "x-tc-action:describeinstances");
    assert.equal(lines[6], "");
    assert.equal(lines[7], "content-type;host;x-tc-action");
  });

  it("Authorization 头按 TC3 规范拼装，日期取 UTC", () => {
    const { authorization, headers } = buildTc3Headers({
      secretId: "AKIDEXAMPLE",
      secretKey: "SECRETEXAMPLE",
      host: "tts.tencentcloudapi.com",
      action: "TextToVoice",
      version: "2019-08-23",
      region: "ap-guangzhou",
      timestamp: 1551113065,
      payload: "{}",
    });
    assert.match(
      authorization,
      /^TC3-HMAC-SHA256 Credential=AKIDEXAMPLE\/2019-02-25\/tts\/tc3_request, SignedHeaders=content-type;host;x-tc-action, Signature=[0-9a-f]{64}$/
    );
    assert.equal(headers["x-tc-action"], "TextToVoice");
    assert.equal(headers["x-tc-version"], "2019-08-23");
    assert.equal(headers["x-tc-timestamp"], "1551113065");
    assert.equal(headers["x-tc-region"], "ap-guangzhou");
  });

  it("改密钥/改请求体会改变签名（防回归成固定值）", () => {
    const base = {
      host: "tts.tencentcloudapi.com",
      action: "TextToVoice",
      version: "2019-08-23",
      timestamp: 1700000000,
      payload: '{"Text":"你好"}',
    };
    const a = buildTc3Headers({ ...base, secretId: "id", secretKey: "k1" }).authorization;
    const b = buildTc3Headers({ ...base, secretId: "id", secretKey: "k2" }).authorization;
    const c = buildTc3Headers({
      ...base,
      secretId: "id",
      secretKey: "k1",
      payload: '{"Text":"你好啊"}',
    }).authorization;
    assert.notEqual(a, b);
    assert.notEqual(a, c);
  });
});

describe("文本与音频工具", () => {
  it("按 150 字上限切分长文本", () => {
    const text = "科".repeat(320);
    const parts = splitTextByLimit(text, 150);
    assert.equal(parts.length, 3);
    assert.equal(Array.from(parts[0]).length, 150);
    assert.equal(Array.from(parts[2]).length, 20);
    assert.equal(parts.join(""), text);
  });

  it("剥离 ID3v2 头，避免多段 MP3 拼接出现噪声", () => {
    const body = Buffer.from([0xff, 0xfb, 0x90, 0x00]);
    // ID3v2.3 头 + 同步安全长度（10 字节）
    const size = 10;
    const header = Buffer.from([
      0x49, 0x44, 0x33, 0x03, 0x00, 0x00,
      0x00, 0x00, 0x00, size,
    ]);
    const tagged = Buffer.concat([header, Buffer.alloc(size, 0x41), body]);
    assert.deepEqual(stripId3v2(tagged), body);
    assert.deepEqual(stripId3v2(body), body);
  });

  it("逐字时间戳合并为可读字幕行，句末断行", () => {
    const text = "天空是蓝色的。因为散射。";
    const entries = Array.from(text).map((ch, i) => ({
      beginMs: i * 200,
      endMs: (i + 1) * 200,
      text: ch,
    }));
    const cues = mergeSubtitleEntries(entries);
    assert.equal(cues.length, 2);
    assert.equal(cues[0].text, "天空是蓝色的。");
    assert.equal(cues[0].startMs, 0);
    assert.equal(cues[0].endMs, 1400);
    assert.equal(cues[1].text, "因为散射。");
  });

  it("超长句不在词语中间硬切（回归：曾把「散射」切成「散/射。」）", () => {
    const text = "天空之所以是蓝色的，是因为阳光中的蓝光更容易被空气分子散射。";
    const entries = Array.from(text).map((ch, i) => ({
      beginMs: i * 150,
      endMs: (i + 1) * 150,
      text: ch,
    }));
    const cues = mergeSubtitleEntries(entries);
    // 逗号处断开，后半句整句留在同一行，不产生碎片行
    assert.equal(cues.length, 2);
    assert.equal(cues[0].text, "天空之所以是蓝色的，");
    assert.equal(cues[1].text, "是因为阳光中的蓝光更容易被空气分子散射。");
    for (const cue of cues) assert.ok(Array.from(cue.text).length >= 4, "不应出现碎片字幕行");
  });

  it("整段无标点时仍受 hardLimit 兜底，不会无限累积", () => {
    const text = "蓝光波长更短瑞利散射强度与波长四次方成反比因此天空呈蓝色而日落偏红";
    const entries = Array.from(text).map((ch, i) => ({
      beginMs: i * 100,
      endMs: (i + 1) * 100,
      text: ch,
    }));
    const cues = mergeSubtitleEntries(entries);
    assert.ok(cues.length >= 2);
    for (const cue of cues) assert.ok(Array.from(cue.text).length <= 28);
  });

  it("语速换算到腾讯云 Speed 区间（0→1x, 1.2→1）", () => {
    assert.equal(toTencentSpeed(1), 0);
    assert.equal(toTencentSpeed(1.2), 1);
    assert.equal(toTencentSpeed(0.6), -2);
    assert.equal(toTencentSpeed(1.4), 2);
  });
});

// ---------------------------------------------------------------------------
// Provider 行为：注入假 fetch / 假存储
// ---------------------------------------------------------------------------

interface RecordedCall {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

function fakeFetch(handler: (call: RecordedCall, index: number) => unknown) {
  const calls: RecordedCall[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    const call = { url: String(input), headers, body };
    calls.push(call);
    const payload = handler(call, calls.length - 1) as Record<string, unknown>;
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

function successPayload(text: string, perCharMs = 200) {
  const chars = Array.from(text);
  return {
    Response: {
      Audio: Buffer.from(`mp3:${text}`).toString("base64"),
      SessionId: "s",
      Subtitles: chars.map((ch, i) => ({
        BeginTime: i * perCharMs,
        EndTime: (i + 1) * perCharMs,
        Text: ch,
      })),
      RequestId: "req",
    },
  };
}

const CONFIG: TencentTtsConfig = {
  secretId: "AKIDTEST",
  secretKey: "SECRETTEST",
  region: "ap-guangzhou",
  endpoint: "https://tts.tencentcloudapi.com",
  sampleRate: 16000,
  codec: "mp3",
  modelType: 1,
  timeoutMs: 5000,
  voiceTypeMap: { "female-warm": 101001, "male-calm": 101004, "female-bright": 101027 },
};

function makeProvider(handler: (call: RecordedCall, index: number) => unknown) {
  const { impl, calls } = fakeFetch(handler);
  const saved: Array<{ path: string; data: Buffer }> = [];
  const provider = new TencentTtsProvider(
    CONFIG,
    {
      fetchImpl: impl,
      save: async (data, relativePath) => {
        saved.push({ path: relativePath, data });
        return relativePath;
      },
      now: () => new Date("2026-12-12T00:00:00Z"),
      sessionId: () => "session-fixed",
    },
    { retryDelayMs: 0 }
  );
  return { provider, calls, saved };
}

const SCENES = ["天空为什么是蓝色？", "因为空气散射蓝光。", "短波更容易被散射。", "所以白天天空是蓝的。", "关注我，每天学一点。"];

describe("腾讯云 TTS Provider：逐场景合成与落盘", () => {
  it("五个场景各发一次请求，产出场景音轨/整轨/字幕/时间轴", async () => {
    const { provider, calls, saved } = makeProvider((call) =>
      successPayload(String(call.body.Text ?? ""))
    );

    const result = await provider.synthesize({
      text: SCENES.join(""),
      voiceId: "female-warm",
      speed: 1,
      sceneTexts: SCENES,
      sceneDurations: [5, 5, 5, 5, 5],
      userId: "user-1",
      jobId: "job-1",
    });

    assert.equal(calls.length, 5);
    assert.equal(result.provider, "tencent-tts");
    assert.equal(result.mock, false);
    assert.equal(result.voice, "知性女声");
    assert.equal(result.billedChars, SCENES.join("").length);
    assert.equal(result.audioPath, "knowledge/user-1/job-1/voice.mp3");
    assert.equal(result.subtitlePath, "knowledge/user-1/job-1/subtitle.srt");
    assert.equal(result.timingPath, "knowledge/user-1/job-1/voice/timing.json");
    assert.equal(result.sceneAudio?.length, 5);
    assert.equal(result.sceneAudio?.[0].audioPath, "knowledge/user-1/job-1/voice/scene-1.mp3");

    // 请求体符合接口契约
    assert.equal(calls[0].url, "https://tts.tencentcloudapi.com");
    assert.equal(calls[0].body.VoiceType, 101001);
    assert.equal(calls[0].body.EnableSubtitle, true);
    assert.equal(calls[0].body.Codec, "mp3");
    assert.equal(calls[0].body.SampleRate, 16000);
    assert.equal(calls[0].body.Speed, 0);
    assert.equal(calls[0].body.SessionId, "session-fixed");
    assert.match(
      calls[0].headers.authorization ?? "",
      /^TC3-HMAC-SHA256 Credential=AKIDTEST\/2026-12-12\/tts\/tc3_request/
    );
    // host 不显式发送（undici 会按 URL 自动写入）
    assert.equal(calls[0].headers.host, undefined);
    assert.equal(calls[0].headers["x-tc-action"], "TextToVoice");

    // 场景时长来自真实时间戳：9 字 × 200ms = 1.8s
    assert.equal(result.sceneAudio?.[0].durationSec, 1.8);
    // 字幕按场景累加偏移，第二场景从 1.8s 开始
    assert.ok(result.srt?.includes("00:00:01,800 -->"), result.srt);
    assert.ok(result.srt?.includes("因为空气散射蓝光。"));
    // 对齐误差 = |1.8 - 5| = 3.2s
    assert.equal(result.alignmentErrorSec, 3.2);
    assert.deepEqual(result.warnings, []);

    const paths = saved.map((s) => s.path);
    for (let i = 1; i <= 5; i++) {
      assert.ok(paths.includes(`knowledge/user-1/job-1/voice/scene-${i}.mp3`), paths.join(","));
    }
    assert.ok(paths.includes("knowledge/user-1/job-1/voice.mp3"));
    assert.ok(paths.includes("knowledge/user-1/job-1/subtitle.srt"));
    assert.ok(paths.includes("knowledge/user-1/job-1/voice/timing.json"));
    const timing = JSON.parse(
      saved.find((s) => s.path.endsWith("timing.json"))!.data.toString("utf8")
    );
    assert.equal(timing.totalSec, 9.4);
    assert.equal(timing.scenes.length, 5);
  });

  it("供应商未返回时间戳时按字数估算并显式警告", async () => {
    const { provider } = makeProvider((call) => ({
      Response: { Audio: Buffer.from("mp3").toString("base64"), Subtitles: [] },
    }));
    const result = await provider.synthesize({
      text: "短文本",
      voiceId: "male-calm",
      speed: 1,
      sceneTexts: ["短文本"],
      userId: "u",
      jobId: "j",
    });
    assert.equal(result.warnings?.length, 1);
    assert.match(result.warnings![0], /未返回时间戳/);
    assert.ok(result.srt?.includes("短文本"));
  });

  it("参数类错误不重试，直接给可读错误", async () => {
    const { provider, calls } = makeProvider(() => ({
      Response: { Error: { Code: "InvalidParameterValue.VoiceType", Message: "音色非法" } },
    }));
    await assert.rejects(
      () =>
        provider.synthesize({
          text: "你好",
          voiceId: "female-warm",
          speed: 1,
          sceneTexts: ["你好"],
          userId: "u",
          jobId: "j",
        }),
      (err: unknown) => {
        assert.ok(err instanceof TtsProviderError);
        assert.equal(err.code, "TEXT_INVALID");
        assert.match(err.message, /配音文本/);
        return true;
      }
    );
    assert.equal(calls.length, 1);
  });

  it("瞬时故障重试后成功", async () => {
    const { provider, calls } = makeProvider((call, index) =>
      index === 0
        ? { Response: { Error: { Code: "InternalError.ErrorGetRoute", Message: "路由错误" } } }
        : successPayload(String(call.body.Text ?? ""))
    );
    const result = await provider.synthesize({
      text: "你好",
      voiceId: "female-warm",
      speed: 1,
      sceneTexts: ["你好"],
      userId: "u",
      jobId: "j",
    });
    assert.equal(calls.length, 2);
    assert.equal(result.mock, false);
  });

  it("资源包用尽映射为额度类不可重试错误", async () => {
    const { provider, calls } = makeProvider(() => ({
      Response: { Error: { Code: "UnsupportedOperation.PkgExhausted", Message: "资源包余量已用尽" } },
    }));
    await assert.rejects(
      () =>
        provider.synthesize({
          text: "你好",
          voiceId: "female-warm",
          speed: 1,
          sceneTexts: ["你好"],
          userId: "u",
          jobId: "j",
        }),
      (err: unknown) => (err as TtsProviderError).code === "QUOTA_EXCEEDED"
    );
    assert.equal(calls.length, 1);
  });
});

describe("供应商工厂与配置", () => {
  it("默认 mock；tencent 缺密钥时抛 CONFIG_MISSING（不静默降级）", () => {
    assert.equal(getTtsProvider({}).id, "mock-tts");
    assert.ok(new MockTtsProvider().id === "mock-tts");
    assert.throws(
      () => getTtsProvider({ TTS_PROVIDER: "tencent" }),
      (err: unknown) => (err as TtsProviderError).code === "CONFIG_MISSING"
    );
  });

  it("密钥齐全时创建腾讯云 Provider，且音色可被环境变量覆盖", () => {
    const env = {
      TTS_PROVIDER: "tencent",
      TENCENT_TTS_SECRET_ID: "AKIDTEST",
      TENCENT_TTS_SECRET_KEY: "SECRETTEST",
      TENCENT_TTS_VOICE_FEMALE_WARM: "101027",
    };
    const config = readTencentTtsConfig(env);
    assert.equal(config.voiceTypeMap["female-warm"], 101027);
    assert.equal(config.voiceTypeMap["male-calm"], 101004);
    assert.equal(getTtsProvider(env).id, "tencent-tts");
    assert.equal(isTtsConfigured(env), true);
    assert.equal(isTtsConfigured({ TTS_PROVIDER: "tencent" }), false);
  });

  it("非法采样率回落到 16k（精品音色只支持 8k/16k）", () => {
    const config = readTencentTtsConfig({
      TENCENT_TTS_SECRET_ID: "a",
      TENCENT_TTS_SECRET_KEY: "b",
      TENCENT_TTS_SAMPLE_RATE: "44100",
    });
    assert.equal(config.sampleRate, 16000);
  });
});
