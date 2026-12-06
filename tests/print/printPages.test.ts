import { describe, it, expect } from 'vitest';
import {
  buildPrintSheets,
  mmToMicrons,
  resolvePrintPaper,
} from '../../electron/utils/printPages';

// ---------------------------------------------------------------------------
// Challan paper contract.
//
// The challan booklet is A5 LANDSCAPE (210 x 148 mm): two copies side by side.
// The print handler must ask the driver for A5 landscape by name, because
// Windows drivers only map a named media to the matching tray; a custom micron
// size falls back to whatever is loaded. These tests pin that mapping, the
// one-image-per-page HTML, and the no-trailing-blank-page pagination rule.
// ---------------------------------------------------------------------------

const A5_LANDSCAPE = { widthMm: 210, heightMm: 148 };

describe('resolvePrintPaper', () => {
  it('asks for A5 landscape for the challan booklet', () => {
    expect(resolvePrintPaper(210, 148)).toEqual({ pageSize: 'A5', landscape: true });
  });

  it('asks for A4 portrait for an invoice', () => {
    expect(resolvePrintPaper(210, 297)).toEqual({ pageSize: 'A4', landscape: false });
  });

  it('detects A4 landscape from the long side', () => {
    expect(resolvePrintPaper(297, 210)).toEqual({ pageSize: 'A4', landscape: true });
  });

  it('tolerates the PDF point -> mm rounding (210 x 148.001 mm)', () => {
    expect(resolvePrintPaper(210.004, 148.001).pageSize).toBe('A5');
  });

  it('falls back to a custom micron size for non-standard paper', () => {
    expect(resolvePrintPaper(200, 140)).toEqual({
      pageSize: { width: 200000, height: 140000 },
      landscape: false,
    });
  });
});

describe('buildPrintSheets', () => {
  const page = (index: number) => ({
    src: `page-${index}.png`,
    widthMm: A5_LANDSCAPE.widthMm,
    heightMm: A5_LANDSCAPE.heightMm,
  });

  it('builds an A5 landscape page box with zero margins', () => {
    const layout = buildPrintSheets([page(1)]);
    expect(layout.sheetWidthMm).toBe(210);
    expect(layout.sheetHeightMm).toBe(148);
    expect(layout.pageWidthMicrons).toBe(210000);
    expect(layout.pageHeightMicrons).toBe(148000);
    expect(layout.html).toContain('@page { size: 210mm 148mm; margin: 0; }');
  });

  it('puts exactly one full-bleed image on each sheet, in order', () => {
    const layout = buildPrintSheets([page(1), page(2), page(3)]);
    const images = layout.html.match(/<img src="([^"]+)"/g) ?? [];
    expect(images).toEqual([
      '<img src="page-1.png"',
      '<img src="page-2.png"',
      '<img src="page-3.png"',
    ]);
    expect(layout.html.match(/class="sheet"/g)).toHaveLength(3);
    expect(layout.html).toContain('.sheet img { display: block; width: 100%; height: 100%; }');
  });

  it('breaks pages before each sheet and never after the last one', () => {
    const layout = buildPrintSheets([page(1), page(2)]);
    // `break-before` on siblings cannot emit a trailing blank page; a
    // `break-after` on the last sheet can.
    expect(layout.html).toContain('.sheet + .sheet { break-before: page; page-break-before: always; }');
    expect(layout.html).not.toContain('break-after');
  });

  it('clips each sheet so a stray pixel row cannot spill onto a new page', () => {
    const layout = buildPrintSheets([page(1)]);
    expect(layout.html).toContain('overflow: hidden');
    expect(layout.html).toContain('height: 148mm');
  });

  it('escapes the image source', () => {
    const layout = buildPrintSheets([{ ...page(1), src: 'a"b.png' }]);
    expect(layout.html).toContain('src="a&quot;b.png"');
    expect(layout.html).not.toContain('src="a"b.png"');
  });

  it('refuses an empty page list', () => {
    expect(() => buildPrintSheets([])).toThrow('PRINT_NO_PAGES');
  });

  it('writes millimetres without trailing zeros', () => {
    const layout = buildPrintSheets([{ src: 'p.png', widthMm: 105, heightMm: 148 }]);
    expect(layout.html).toContain('@page { size: 105mm 148mm; margin: 0; }');
    expect(layout.html).not.toContain('105.00mm');
  });
});

describe('challan portrait printing', () => {
  const page = { src: 'page-1.png', widthMm: 210, heightMm: 148 };

  it('turns the A5 landscape booklet into one A5 portrait sheet with both copies stacked', () => {
    const layout = buildPrintSheets([page], { rotate: true });

    expect(layout.sheetWidthMm).toBe(148);
    expect(layout.sheetHeightMm).toBe(210);
    expect(resolvePrintPaper(layout.sheetWidthMm, layout.sheetHeightMm)).toEqual({
      pageSize: 'A5',
      landscape: false,
    });
    expect(layout.html).toContain('@page { size: 148mm 210mm; margin: 0; }');
    expect(layout.html).toContain('rotate(90deg)');
    // The original landscape image keeps its own size; only the sheet turns.
    expect(layout.html).toContain('width: 210mm; height: 148mm');
  });

  it('keeps the natural landscape sheet by default for other documents', () => {
    const layout = buildPrintSheets([page]);
    expect(layout.sheetWidthMm).toBe(210);
    expect(layout.sheetHeightMm).toBe(148);
    expect(layout.html).not.toContain('rotate(90deg)');
  });
});

describe('mmToMicrons', () => {
  it('converts millimetres to the microns webContents.print takes', () => {
    expect(mmToMicrons(210)).toBe(210000);
    expect(mmToMicrons(148.5)).toBe(148500);
  });
});
