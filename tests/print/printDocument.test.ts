// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../src/utils/pdfRaster', () => ({
  rasterizePdfPages: vi.fn(),
}));

import { rasterizePdfPages } from '../../src/utils/pdfRaster';
import { printPdfDocument } from '../../src/utils/printDocument';

const fakeDoc = () =>
  ({
    output: () => new Uint8Array([1, 2, 3]).buffer,
  }) as never;

const pages = [{ dataUrl: 'data:image/png;base64,AA', widthMm: 210, heightMm: 297 }];

describe('printPdfDocument — one exact-PDF print path for every document', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('prints the rasterised preview pages, not an HTML re-render', async () => {
    const printPages = vi.fn().mockResolvedValue({ ok: true });
    const printPdf = vi.fn();
    (window as unknown as { electronAPI: unknown }).electronAPI = {
      printing: { printPages, printPdf },
    };
    vi.mocked(rasterizePdfPages).mockResolvedValue(pages);

    const result = await printPdfDocument(fakeDoc(), { silent: false });

    expect(result).toEqual({ ok: true });
    expect(rasterizePdfPages).toHaveBeenCalledTimes(1);
    expect(printPages).toHaveBeenCalledWith({ pages, silent: false });
    expect(printPdf).not.toHaveBeenCalled();
  });

  it('falls back to printing the PDF bytes when rasterising is unavailable', async () => {
    const printPages = vi.fn();
    const printPdf = vi.fn().mockResolvedValue({ ok: true });
    (window as unknown as { electronAPI: unknown }).electronAPI = {
      printing: { printPages, printPdf },
    };
    vi.mocked(rasterizePdfPages).mockRejectedValue(new Error('no canvas'));

    const result = await printPdfDocument(fakeDoc(), { deviceName: 'HP' });

    expect(result).toEqual({ ok: true });
    expect(printPages).not.toHaveBeenCalled();
    expect(printPdf).toHaveBeenCalledWith({ pdfBase64: expect.any(String), deviceName: 'HP' });
  });

  it('returns null without the desktop bridge', async () => {
    (window as unknown as { electronAPI: unknown }).electronAPI = undefined;
    expect(await printPdfDocument(fakeDoc())).toBeNull();
  });
});
