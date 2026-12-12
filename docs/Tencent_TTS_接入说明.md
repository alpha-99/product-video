# 腾讯云语音合成（TTS）接入说明

| 项 | 内容 |
|----|------|
| 接入日期 | 2026-12-12 |
| 供应商 | 腾讯云语音合成（基础语音合成 `TextToVoice`，v20190823） |
| 依据 | PRD §0.6 采购决策 + `docs/KnowledgeVideo_V2产品设计方案_V1.0.md` FR-KV-07/08 |
| 状态 | 代码已接入并通过单测；**待填真实密钥联调**（未填时保持 mock，不静默降级） |
| 依赖 | 无新增 npm 包（TC3 签名用 `node:crypto` 实现） |

## 1. 开通清单（控制台侧）

1. 开通语音合成服务：https://console.cloud.tencent.com/tts （未开通会返回 `UnsupportedOperation.ServerNotOpen`）。
2. 建议用子账号 + CAM 最小权限：`QcloudTTSFullAccess`（或仅语音合成相关接口），只发 SecretId/SecretKey。
3. 音色：默认用精品音色（101001 智瑜 / 101004 智云 / 101027 智梅），单字价格低于大模型音色；如需更自然可换大模型音色（501xxx）并把采样率调到 24000。
4. 确认资源包余量与后付费状态，欠费会返回 `UnsupportedOperation.AccountArrears`。

## 2. 环境变量

```bash
TTS_PROVIDER=tencent            # mock（默认）| tencent
TENCENT_TTS_SECRET_ID=
TENCENT_TTS_SECRET_KEY=
TENCENT_TTS_REGION=ap-guangzhou # 可选
TENCENT_TTS_SAMPLE_RATE=16000   # 精品音色仅 8000/16000
TENCENT_TTS_CODEC=mp3
TENCENT_TTS_MODEL_TYPE=1
TENCENT_TTS_TIMEOUT_MS=20000
# 音色覆盖（留空用内置映射）
TENCENT_TTS_VOICE_FEMALE_WARM=
TENCENT_TTS_VOICE_MALE_CALM=
TENCENT_TTS_VOICE_FEMALE_BRIGHT=
```

> 密钥只读服务端环境变量，前端拿不到；`.env.example` 与 `deploy/env.production.example` 已同步。

## 3. 自检与联调

```bash
npm run tts:check                                   # 默认音色合成一句
npm run tts:check -- --voice male-calm --text "自定义文本"
```

输出会打印 provider、计费字符数、音频/字幕落盘绝对路径（可直接试听）与降级警告；失败时打印可读错误与错误码。会产生少量合成费用。

## 4. 实现要点

| 关注点 | 落地方式 |
|--------|----------|
| 文本长度 | 接口单次中文 150 字上限，超长按 150 字切分后拼接同场景音频 |
| 时间轴 | `EnableSubtitle=true` 取逐字 `BeginTime/EndTime`，按句末标点合并成字幕行，场景间累加偏移 → 真实音画对齐，不再按字数均分 |
| 场景对齐 | **逐场景合成**（一次请求/场景），产出 `voice/scene-N.mp3`，渲染层可直接按 Sequence 挂载 |
| 失败处理 | 瞬时故障（InternalError/LimitExceeded/网络）重试 3 次；鉴权/参数/资源包类不重试，映射为 401/400/402/503 的可读提示 |
| 不静默降级 | `TTS_PROVIDER=tencent` 但缺密钥 → 直接 503 明确报错，不会悄悄生成演示音轨 |
| 计费归因 | `provider` + `billedChars`（实际发送字符数）写库，单位成本可算 |
| 文件 | `knowledge/{userId}/{jobId}/voice/scene-N.mp3`、`voice.mp3`、`subtitle.srt`、`voice/timing.json`；均为受控相对路径，下载走鉴权 |
| MP3 拼接 | 逐段剥离 ID3v2 头后按帧拼接，避免多段拼接出现标签噪声；精确时长以 `timing.json` 为准 |

## 5. 尚未完成（与渲染链路的衔接）

1. **Remotion 尚未消费音轨**：`remotion/knowledge/KnowledgeVideo.tsx` 目前无 `<Audio>`；需按 `sceneAudio`/`timing.json` 给每个 Sequence 挂音频并让画面时长跟随真实语音时长（当前仍按分镜 `durationSec`）。
2. **音色商用授权范围**（是否允许对外发布）需与法务/腾讯云确认，授权不明前不要对外发布成片。
3. **单价与月度预算上限**未定：建议先在控制台设预算告警，用 `billedChars` 出单条成本看板。
4. 若后续换供应商，只需实现 `TtsProvider` 接口并加一个 `getTtsProvider` 的 case，契约/API/前端不动。
