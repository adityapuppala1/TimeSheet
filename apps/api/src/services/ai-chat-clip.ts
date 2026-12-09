/** One result cap for every Ask AI tool. A tool that returns 40KB of tickets drowns the question.
 *  Its own module so the leave tools can share it without a circular import of ai-chat-tools. */
export const RESULT_CHAR_CAP = 2400;

export const clip = (text: string): string => (text.length > RESULT_CHAR_CAP ? `${text.slice(0, RESULT_CHAR_CAP)}\n…(truncated)` : text);
