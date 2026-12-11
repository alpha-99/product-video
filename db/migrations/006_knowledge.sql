-- 科普视频 V2 —— 内容层数据表（方案 §10.1）
-- 幂等设计：本文件可重复执行，不会因已存在对象报错，也不丢失已有数据。
-- 与 prisma/schema.prisma 中的 Knowledge* / VoiceTrack 模型一一对应。
-- 设计约束：独立 knowledge_jobs 表共享渲染管线，用 content_kind 语义与商品线隔离，
--           不改动 video_jobs 的非空 product_id/template_id 约束，保护存量 249 用例。

-- ---------------------------------------------------------------------------
-- 1. 科普脚本（AI 两阶段第一阶段）
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS knowledge_scripts (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  topic             VARCHAR(120) NOT NULL,
  duration          SMALLINT NOT NULL,
  audience          VARCHAR(20) NOT NULL DEFAULT 'general',
  style             VARCHAR(20) NOT NULL DEFAULT 'tech',
  script_json       JSONB NOT NULL,
  verification_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  prompt_version    VARCHAR(40) NOT NULL DEFAULT 'kv-v1',
  model             VARCHAR(120),
  source            VARCHAR(20) NOT NULL DEFAULT 'model',
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_kscripts_user ON knowledge_scripts(user_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- 2. 科普分镜（第二阶段 + 人工核验确认留痕）
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS knowledge_storyboards (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  script_id         UUID NOT NULL REFERENCES knowledge_scripts(id) ON DELETE CASCADE,
  user_id           UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  storyboard_json   JSONB NOT NULL,
  schema_version    VARCHAR(40) NOT NULL DEFAULT 'kv-storyboard-v1',
  confirmed_by_user BOOLEAN NOT NULL DEFAULT false,
  confirmed_at       TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_kstory_user ON knowledge_storyboards(user_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- 3. 科普渲染任务（结构与 video_jobs 对齐，共享 Worker 渲染管线）
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS knowledge_jobs (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content_kind    VARCHAR(20) NOT NULL DEFAULT 'knowledge',
  script_id       UUID REFERENCES knowledge_scripts(id),
  storyboard_id   UUID REFERENCES knowledge_storyboards(id),
  batch_id        UUID,
  status          VARCHAR(20) NOT NULL DEFAULT 'pending',
  input_json      JSONB NOT NULL,
  output_path     TEXT,
  thumbnail_path  TEXT,
  error_message   TEXT,
  attempt         SMALLINT NOT NULL DEFAULT 0,
  idempotency_key VARCHAR(128) NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at    TIMESTAMPTZ,
  CONSTRAINT uq_kjobs_idem UNIQUE (user_id, idempotency_key),
  CONSTRAINT ck_kjobs_status CHECK (status IN ('pending','processing','completed','failed','cancelled')),
  CONSTRAINT ck_kjobs_kind CHECK (content_kind IN ('knowledge','product'))
);
CREATE INDEX IF NOT EXISTS idx_kjobs_user ON knowledge_jobs(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_kjobs_batch ON knowledge_jobs(batch_id);
-- 领取任务的部分索引（Prisma 无法表达，保留在 SQL）
CREATE INDEX IF NOT EXISTS idx_kjobs_claim ON knowledge_jobs(status, created_at) WHERE status = 'pending';

-- ---------------------------------------------------------------------------
-- 4. 音轨（采购 TTS 抽象层；provider/billed_chars 支撑成本归因）
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS voice_tracks (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id        UUID NOT NULL REFERENCES knowledge_jobs(id) ON DELETE CASCADE,
  provider      VARCHAR(40) NOT NULL,
  voice_id      VARCHAR(60) NOT NULL,
  voice         VARCHAR(60) NOT NULL,
  speed         NUMERIC(4,2) NOT NULL DEFAULT 1.00,
  audio_path    TEXT,
  subtitle_path TEXT,
  billed_chars  INTEGER NOT NULL DEFAULT 0,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_voice_job ON voice_tracks(job_id);

-- ---------------------------------------------------------------------------
-- 5. 批量创作批次
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS knowledge_batches (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  topics     JSONB NOT NULL,
  config     JSONB NOT NULL DEFAULT '{}'::jsonb,
  total      SMALLINT NOT NULL,
  succeeded  SMALLINT NOT NULL DEFAULT 0,
  failed     SMALLINT NOT NULL DEFAULT 0,
  status     VARCHAR(20) NOT NULL DEFAULT 'processing',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT ck_kbatch_status CHECK (status IN ('processing','completed','partial_failed'))
);
CREATE INDEX IF NOT EXISTS idx_kbatch_user ON knowledge_batches(user_id, created_at DESC);

-- batch_id 外键（表创建后补，避免顺序依赖）
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_kjobs_batch'
  ) THEN
    ALTER TABLE knowledge_jobs
      ADD CONSTRAINT fk_kjobs_batch FOREIGN KEY (batch_id)
      REFERENCES knowledge_batches(id) ON DELETE SET NULL;
  END IF;
END $$;
