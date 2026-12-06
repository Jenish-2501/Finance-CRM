// Pure helpers behind `printing:printPages`. No Electron imports so the layout
// maths and the generated HTML can be unit-tested in plain Node.
//
// The challan/invoice print path renders the PDF pages to PNGs (see
// `src/utils/pdfRaster.ts`) and hands them here. We build a one-image-per-page
// white document and print that: the printer then receives a plain raster on a
// white sheet, so it never has to interpret the PDF plugin's surface or the
// document's transparency groups. Nothing about the document design changes —
// the pixels are the PDF's own.

/** One sheet: an image source the page can load plus its exact paper size. */
export interface PrintImagePage {
  /** Relative file name inside the temp folder, or any URL the page can load. */
  src: string;
  widthMm: number;
  heightMm: number;
}

export interface PrintSheets {
  /** CSS/print box for one sheet, in millimetres. */
  sheetWidthMm: number;
  sheetHeightMm: number;
  /** Same size in microns, the unit `webContents.print()` takes. */
  pageWidthMicrons: number;
  pageHeightMicrons: number;
  /** Complete self-contained HTML document, one `.sheet` per PDF page. */
  html: string;
}

export const mmToMicrons = (mm: number): number => Math.round(mm * 1000);

/** Standard Chromium/Electron paper names, portrait dimensions in millimetres. */
export type PrintPaperName = 'A3' | 'A4' | 'A5' | 'A6' | 'Letter' | 'Legal' | 'Tabloid';

const STANDARD_PAPER_MM: ReadonlyArray<{ name: PrintPaperName; width: number; height: number }> = [
  { name: 'A3', width: 297, height: 420 },
  { name: 'A4', width: 210, height: 297 },
  { name: 'A5', width: 148, height: 210 },
  { name: 'A6', width: 105, height: 148 },
  { name: 'Letter', width: 216, height: 279 },
  { name: 'Legal', width: 216, height: 356 },
  { name: 'Tabloid', width: 279, height: 432 },
];

/** Paper sizes are compared loosely: PDF points -> mm rounding is not exact. */
const PAPER_TOLERANCE_MM = 2;

export interface PrintPaper {
  /** Electron `pageSize`: a standard name when we recognise the sheet. */
  pageSize: PrintPaperName | { width: number; height: number };
  landscape: boolean;
}

/**
 * Maps a sheet size to an Electron paper choice.
 *
 * Recognised sizes use the driver's own paper name ('A5') instead of a custom
 * micron size, because Windows drivers only map named media to the right tray.
 * A 210 x 148 mm sheet is A5 in landscape, which is what the challan booklet
 * is: two copies side by side.
 */
export function resolvePrintPaper(widthMm: number, heightMm: number): PrintPaper {
  const near = (a: number, b: number): boolean => Math.abs(a - b) <= PAPER_TOLERANCE_MM;
  for (const paper of STANDARD_PAPER_MM) {
    if (near(widthMm, paper.width) && near(heightMm, paper.height)) {
      return { pageSize: paper.name, landscape: false };
    }
    if (near(widthMm, paper.height) && near(heightMm, paper.width)) {
      return { pageSize: paper.name, landscape: true };
    }
  }
  return {
    pageSize: { width: mmToMicrons(widthMm), height: mmToMicrons(heightMm) },
    landscape: false,
  };
}

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/** Trims trailing zeros so the CSS reads `210mm`, not `210.00mm`. */
const cssMm = (mm: number): string => `${Number(mm.toFixed(2))}mm`;

/**
 * Builds the print document.
 *
 * Pagination uses `break-before` on every sheet after the first (never
 * `break-after` on the last), so a trailing blank page cannot appear. Sheets
 * are exactly one page box tall and clip overflow, which keeps Chromium from
 * spilling a stray pixel row onto a second page.
 *
 * All sheets share the first page's size: a jsPDF document uses one page
 * format for every page, so they are always identical.
 */
export function buildPrintSheets(
  pages: PrintImagePage[],
  options: { rotate?: boolean } = {}
): PrintSheets {
  if (pages.length === 0) throw new Error('PRINT_NO_PAGES');
  const first = pages[0];
  if (!Number.isFinite(first.widthMm) || !Number.isFinite(first.heightMm)) {
    throw new Error('PRINT_INVALID_PAGE_SIZE');
  }

  // Rotating the booklet turns its A5 landscape page (210 x 148) into an A5
  // PORTRAIT sheet (148 x 210) with the two copies stacked one above the
  // other. The same pixels are printed — only the sheet orientation changes.
  const rotate = options.rotate === true;
  const sheetWidthMm = rotate ? first.heightMm : first.widthMm;
  const sheetHeightMm = rotate ? first.widthMm : first.heightMm;
  const sheetCss = `${cssMm(sheetWidthMm)} ${cssMm(sheetHeightMm)}`;

  const sheets = pages
    .map((page) => `<div class="sheet"><img src="${escapeHtml(page.src)}" alt="" /></div>`)
    .join('\n    ');

  const html = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Print</title>
    <style>
      @page { size: ${sheetCss}; margin: 0; }
      html, body { margin: 0; padding: 0; background: #ffffff; }
      .sheet {
        position: relative;
        width: ${cssMm(sheetWidthMm)};
        height: ${cssMm(sheetHeightMm)};
        overflow: hidden;
        background: #ffffff;
      }
      .sheet + .sheet { break-before: page; page-break-before: always; }
      ${rotate
        ? `.sheet img { position: absolute; left: 50%; top: 50%; display: block; width: ${cssMm(first.widthMm)}; height: ${cssMm(first.heightMm)}; transform: translate(-50%, -50%) rotate(90deg); transform-origin: center; }`
        : '.sheet img { display: block; width: 100%; height: 100%; }'}
    </style>
  </head>
  <body>
    ${sheets}
  </body>
</html>`;

  return {
    sheetWidthMm,
    sheetHeightMm,
    pageWidthMicrons: mmToMicrons(sheetWidthMm),
    pageHeightMicrons: mmToMicrons(sheetHeightMm),
    html,
  };
}
