import { describe, it, expect } from 'vitest';
import { pageSizeMm, ptToMm, roundMm, PRINT_RASTER_DPI } from '../../src/utils/pdfRaster';

// ---------------------------------------------------------------------------
// Raster print geometry.
//
// The print path renders the challan PDF to PNGs at 300 DPI and prints them at
// the PDF page's own size. If the point -> millimetre conversion drifts, the
// sheet no longer matches A5 and the design is scaled on paper. These tests pin
// the conversion against the real jsPDF page boxes.
// ---------------------------------------------------------------------------

describe('ptToMm', () => {
  it('converts PDF points to millimetres', () => {
    expect(ptToMm(72)).toBeCloseTo(25.4, 6);
    expect(ptToMm(595.28)).toBeCloseTo(210, 2);
  });
});

describe('roundMm', () => {
  it('trims float noise to 0.01 mm', () => {
    expect(roundMm(210.003999)).toBe(210);
    expect(roundMm(148.0014)).toBe(148);
    expect(roundMm(148.4567)).toBe(148.46);
  });
});

describe('pageSizeMm', () => {
  it('reports the A5 landscape challan sheet as exactly 210 x 148 mm', () => {
    expect(pageSizeMm(595.28, 419.53)).toEqual({ widthMm: 210, heightMm: 148 });
  });

  it('reports an A4 invoice page as exactly 210 x 297 mm', () => {
    expect(pageSizeMm(595.28, 841.89)).toEqual({ widthMm: 210, heightMm: 297 });
  });

  it('keeps a half-width challan copy at 105 mm', () => {
    expect(pageSizeMm(297.64, 419.53).widthMm).toBe(105);
  });
});

describe('PRINT_RASTER_DPI', () => {
  it('rasterises at office-laser resolution', () => {
    expect(PRINT_RASTER_DPI).toBe(300);
  });
});
