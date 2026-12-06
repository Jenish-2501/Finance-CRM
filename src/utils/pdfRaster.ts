import type jsPDF from 'jspdf';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

/**
 * Rasterises a generated PDF so the printer receives a plain image on a white
 * sheet instead of a PDF handed to the Chromium PDF plugin.
 *
 * Why this exists: `printing:printPdf` loads the bytes in a hidden
 * plugins-enabled BrowserWindow and calls `webContents.print` on that window.
 * On several Windows print drivers that prints the PDF *viewer* surface
 * (dark page background, plugin paint) instead of the document, which comes
 * out as a blank sheet or a single black band. Rendering the same PDF pages to
 * images and printing them from a plain white HTML page removes the plugin
 * from the print path entirely. The pixels come from the document itself, so
 * the layout is identical to the preview — nothing is re-drawn.
 */

/** One PDF page as a printable PNG plus its exact on-paper size. */
export interface RasterPage {
  /** `data:image/png;base64,...` */
  dataUrl: string;
  /** Page width in millimetres, taken from the PDF page box. */
  widthMm: number;
  /** Page height in millimetres, taken from the PDF page box. */
  heightMm: number;
}

/**
 * 300 DPI is the usual "office laser" text resolution: it keeps the 7pt challan
 * type crisp on A5 while a page still compresses to a few hundred KB of PNG.
 */
export const PRINT_RASTER_DPI = 300;

const MM_PER_INCH = 25.4;
const PT_PER_INCH = 72;

export const ptToMm = (pt: number): number => (pt * MM_PER_INCH) / PT_PER_INCH;

/** 0.01 mm resolution — enough to make 595.28pt exactly 210mm, not 210.003mm. */
export const roundMm = (mm: number): number => Math.round(mm * 100) / 100;

/**
 * Converts a PDF page box (points) to the millimetres the print page is built
 * from. A jsPDF A5 landscape sheet is 595.28 x 419.53 pt -> 210 x 148 mm.
 */
export function pageSizeMm(widthPt: number, heightPt: number): { widthMm: number; heightMm: number } {
  return { widthMm: roundMm(ptToMm(widthPt)), heightMm: roundMm(ptToMm(heightPt)) };
}

/**
 * Renders every page of `doc` to a PNG at `dpi`, on an opaque white background.
 *
 * pdf.js is imported lazily: it is a ~0.5 MB chunk that only matters when the
 * user actually prints, and dynamic import keeps it out of the app boot path
 * (and out of the jsdom test environment, which has no canvas or worker).
 */
export async function rasterizePdfPages(doc: jsPDF, dpi: number = PRINT_RASTER_DPI): Promise<RasterPage[]> {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

  // Copy the bytes: pdf.js transfers the buffer to its worker, which would
  // detach the jsPDF output ArrayBuffer if we handed it over directly.
  const bytes = new Uint8Array(doc.output('arraybuffer') as ArrayBuffer);
  const loadingTask = pdfjs.getDocument({ data: bytes });
  const pdf = await loadingTask.promise;

  try {
    const scale = dpi / PT_PER_INCH;
    const pages: RasterPage[] = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const pageBox = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale });

      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const context = canvas.getContext('2d');
      if (!context) throw new Error('RASTER_CANVAS_UNAVAILABLE');

      // Paper is white; painting it in makes the output independent of any
      // driver that drops the background.
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: context, viewport, canvas }).promise;

      pages.push({
        dataUrl: canvas.toDataURL('image/png'),
        ...pageSizeMm(pageBox.width, pageBox.height),
      });
      page.cleanup();
    }
    return pages;
  } finally {
    await loadingTask.destroy();
  }
}
