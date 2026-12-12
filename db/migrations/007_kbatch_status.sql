-- 科普视频 V2 —— 批处理执行器所需状态放宽（FR-KV-10/11）
--
-- 背景：006 迁移里两个 CHECK 约束是按"批次只入库不执行"的临时口径写的，
--       批处理执行器落地后需要两个新状态：
--   * knowledge_batches.status 补 queued —— 批次已入队、执行器尚未领取。
--     之前用 processing 冒充排队态，会让"正在跑"和"还没跑"在库里无法区分，
--     崩溃恢复时也无法判断该续跑哪些批次。
--   * knowledge_jobs.status 补 reviewing —— 该条内容命中 needsCheck/low，
--     执行器**不得**绕过人工核验闸口（FR-KV-06 红线），只能停在待核验，
--     等用户确认后再重试。reviewing 不计入月度额度（未进入渲染），
--     避免"没出片却扣额度"。
--
-- 幂等：先 DROP IF EXISTS 再 ADD，可重复执行；表不存在时整段跳过（与 006 顺序解耦）。

DO $$
BEGIN
  IF to_regclass('knowledge_batches') IS NOT NULL THEN
    IF EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conname = 'ck_kbatch_status'
        AND conrelid = 'knowledge_batches'::regclass
    ) THEN
      ALTER TABLE knowledge_batches DROP CONSTRAINT ck_kbatch_status;
    END IF;
    ALTER TABLE knowledge_batches
      ADD CONSTRAINT ck_kbatch_status
      CHECK (status IN ('queued', 'processing', 'completed', 'partial_failed'));
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('knowledge_jobs') IS NOT NULL THEN
    IF EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conname = 'ck_kjobs_status'
        AND conrelid = 'knowledge_jobs'::regclass
    ) THEN
      ALTER TABLE knowledge_jobs DROP CONSTRAINT ck_kjobs_status;
    END IF;
    ALTER TABLE knowledge_jobs
      ADD CONSTRAINT ck_kjobs_status
      CHECK (status IN ('pending', 'processing', 'reviewing', 'completed', 'failed', 'cancelled'));
  END IF;
END $$;

-- 执行器按批次领取任务：批次 + 状态过滤（idx_kjobs_batch 已存在，这里只补状态维度）。
CREATE INDEX IF NOT EXISTS idx_kjobs_batch_status ON knowledge_jobs(batch_id, status);
