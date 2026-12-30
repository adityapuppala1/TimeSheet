import type { BuddyFileProblem } from "@timesheet/shared";

/** The file itself is the reason, so trying again changes nothing. */
export class FileRefused extends Error {
  constructor(readonly problem: BuddyFileProblem) {
    super(`refused: ${problem}`);
    this.name = "FileRefused";
  }
}
