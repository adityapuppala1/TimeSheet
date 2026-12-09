-- V21 Ask AI retrieval: the chunk table search_documents reads, and the per-workspace switch.
-- Guarded because it fans out to every tenant database and a re-run must be a no-op.
CREATE TABLE IF NOT EXISTS `AiDocChunk` (
    `id` VARCHAR(191) NOT NULL,
    `sourceType` ENUM('TICKET', 'TICKET_COMMENT', 'HELP_ARTICLE', 'REQUIREMENT_DOC', 'ATTACHMENT') NOT NULL,
    `sourceId` VARCHAR(191) NOT NULL,
    `parentId` VARCHAR(191) NULL,
    `projectId` VARCHAR(191) NULL,
    `chunkIndex` INTEGER NOT NULL,
    `title` VARCHAR(300) NOT NULL,
    `text` TEXT NOT NULL,
    `contentHash` CHAR(64) NOT NULL,
    `embedding` LONGBLOB NULL,
    `embeddingModel` VARCHAR(120) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `AiDocChunk_sourceType_sourceId_chunkIndex_key`(`sourceType`, `sourceId`, `chunkIndex`),
    INDEX `AiDocChunk_sourceType_sourceId_idx`(`sourceType`, `sourceId`),
    INDEX `AiDocChunk_projectId_idx`(`projectId`),
    FULLTEXT INDEX `AiDocChunk_text_idx`(`text`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'GlobalAISettings' AND COLUMN_NAME = 'documentSearchEnabled'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE `GlobalAISettings` ADD COLUMN `documentSearchEnabled` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
