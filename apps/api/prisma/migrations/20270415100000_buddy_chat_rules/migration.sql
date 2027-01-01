-- Rules for Buddy Chat that each person accepts before their first message (packages/shared/src/buddy-rules.ts).
--
-- What: `BuddyRulesAccepted`, one row a person: which version of the text they accepted, and when. No row means: not yet.
-- No foreign key, as with the other tables of Buddy Chat: services/buddy/subject-record.ts removes it with the person.
--
-- Additive.
-- @rerunnable: a table is created only when missing

CREATE TABLE IF NOT EXISTS `BuddyRulesAccepted` (
  `userId` VARCHAR(191) NOT NULL,
  `version` INTEGER NOT NULL,
  `acceptedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
