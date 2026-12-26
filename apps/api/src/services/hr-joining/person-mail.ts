/**
 * Whose mail a row of the email log is (programme phase 5 D33). The address on it may no longer be theirs when they are erased, so each
 * mail to a private address carries the id of its joiner, or of the employee who left. A leaf: the senders and the eraser import it.
 */
import type { Prisma } from "@prisma/client";

export const hrPersonMail = (personId: string) => ({ hrPersonId: personId });
export const hrPersonMailWhere = (personIds: readonly string[]): Prisma.EmailLogWhereInput[] => personIds.map((id) => ({ metadata: { path: "$.hrPersonId", equals: id } }));
