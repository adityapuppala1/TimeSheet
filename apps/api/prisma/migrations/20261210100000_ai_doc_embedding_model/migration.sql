-- V24: the embeddings model Ask AI document search uses, per workspace (Settings -> AI).
-- Guarded because it fans out to every tenant database and a re-run must be a no-op.
SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'GlobalAISettings' AND COLUMN_NAME = 'documentSearchEmbeddingModel'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `GlobalAISettings` ADD COLUMN `documentSearchEmbeddingModel` VARCHAR(120) NOT NULL DEFAULT ''text-embedding-3-small''',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
