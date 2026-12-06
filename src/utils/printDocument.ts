import type jsPDF from 'jspdf';
import { docToBase64 } from './pdfDocuments';
import { rasterizePdfPages } from './pdfRaster';

export interface PrintOptions {
  deviceName?: string;
  copies?: number;
  silent?: boolean;
  /** Rotate each page 90° so a landscape booklet prints as a portrait sheet. */
  rotate?: boolean;
}

export type PrintResult = { ok: boolean; error?: string };

/**
 * Prints the *exact* PDF the user sees in the preview and that Download saves.
 *
 * The primary path rasterises those PDF bytes to PNG pages and prints the
 * images on white sheets (`printing:printPages`). Sending the PDF itself to the
 * Chromium PDF plugin (`printing:printPdf`) makes several Windows drivers print
 * the plugin surface instead of the document — a blank or black page — which is
 * why people ended up downloading the PDF and printing it manually. Rastering
 * keeps the plugin out of the path while the pixels still come from the same
 * document, so paper and preview cannot drift apart.
 *
 * Returns `null` when there is no desktop print bridge (browser preview).
 */
export async function printPdfDocument(doc: jsPDF, options: PrintOptions = {}): Promise<PrintResult | null> {
  const printing = window.electronAPI?.printing;
  if (!printing) return null;

  try {
    const pages = await rasterizePdfPages(doc);
    if (pages.length > 0 && pages.length <= 40 && typeof printing.printPages === 'function') {
      return await printing.printPages({ pages, ...options });
    }
  } catch {
    // Rasterising needs pdf.js/canvas; if it is unavailable, fall back to the
    // original PDF print path rather than blocking the user.
  }

  return printing.printPdf({ pdfBase64: docToBase64(doc), ...options });
}
