/**
 * A few PDFs are drawn at a time in this process, the rest wait their turn. A drawing holds its whole document in memory and the
 * processor to itself: a hundred at once took 39 seconds and 1.4 GB (review 2027-01). The line is the one the AI calls already use.
 */
import { AppError } from "../middleware/error.js";
import { acquireAiSlot } from "../services/ai-concurrency.service.js";

const AT_ONCE = 3;
const PATIENCE_MS = 20_000;

/** Not for a drawing inside another one: it would wait for the place it holds itself. */
export async function pdfTurn<T>(draw: () => Promise<T>, patienceMs = PATIENCE_MS): Promise<T> {
  const turn = await acquireAiSlot("pdf-drawing", AT_ONCE, patienceMs);
  if (!turn.ok) throw new AppError(503, "Many PDFs are being made right now. Try again in a moment.", { code: "PDF_BUSY" });
  try {
    return await draw();
  } finally {
    turn.release();
  }
}
