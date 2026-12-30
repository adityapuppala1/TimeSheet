/**
 * The address of a PDF for the browser's own viewer, opened as wide as its frame and without the column of small pages. That column
 * stays open when the window gets narrower or a phone is turned upright, and on 360 px it leaves half of the page out of sight.
 */
export const pdfFrameUrl = (url: string) => `${url}#navpanes=0&view=FitH`;
