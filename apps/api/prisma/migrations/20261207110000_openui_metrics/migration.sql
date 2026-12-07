-- OpenUI metrics (render outcome, fallback reason, click-through action names) on the existing Ask AI
-- exchange and AI capture rows. Additive and nullable; guarded because it fans out to every tenant db.
SET @c1 := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'AiAskExchange' AND COLUMN_NAME = 'openUi');
SET @s1 := IF(@c1 = 0, 'ALTER TABLE `AiAskExchange` ADD COLUMN `openUi` JSON NULL', 'SELECT 1');
PREPARE st1 FROM @s1;
EXECUTE st1;
DEALLOCATE PREPARE st1;

SET @c2 := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'AIInteraction' AND COLUMN_NAME = 'openUi');
SET @s2 := IF(@c2 = 0, 'ALTER TABLE `AIInteraction` ADD COLUMN `openUi` JSON NULL', 'SELECT 1');
PREPARE st2 FROM @s2;
EXECUTE st2;
DEALLOCATE PREPARE st2;
