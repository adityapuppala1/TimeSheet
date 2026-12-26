/**
 * Save a blob the browser already has.
 *
 * WHY A HELPER: this is six lines every export in the app needs, and the two that get dropped when
 * it is retyped are `revokeObjectURL` — a leak that only shows up after a long session of exports —
 * and appending the anchor before clicking it, which some browsers require for a programmatic
 * click to do anything at all.
 */
export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // After the click has been handed to the browser; revoking in the same tick can cancel the download.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** The date every export filename carries, so two files downloaded on the same day sort together. */
export function exportStamp(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * A refused download answers with JSON inside a Blob, so its message and code are lost. Returns the error with the body
 * read; anything else comes back as it was.
 */
export async function readBlobRefusal(error: unknown): Promise<unknown> {
  const response = (error as { response?: { status?: number; data?: unknown } } | null)?.response;
  if (!(response?.data instanceof Blob)) return error;
  try {
    return { response: { status: response.status, data: JSON.parse(await blobText(response.data)) as unknown } };
  } catch {
    return error;
  }
}

/** FileReader, not Blob.text(): older Safari and the test DOM have no text(). */
const blobText = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
