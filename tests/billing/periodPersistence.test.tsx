// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/react';
import { BillingView } from '../../src/views/BillingView';
import { LanguageProvider } from '../../src/i18n';

(globalThis as unknown as { window: unknown }).window ??= {};

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

const mount = () =>
  render(
    <LanguageProvider>
      <BillingView onInvoiceCreated={() => {}} />
    </LanguageProvider>
  );

describe('billing period persistence', () => {
  it('keeps the chosen from/to range when leaving and returning to the wizard', () => {
    const { container, unmount } = mount();
    const dates = container.querySelectorAll<HTMLInputElement>('input[type="date"]');
    expect(dates.length).toBeGreaterThanOrEqual(2);
    fireEvent.change(dates[0], { target: { value: '2026-02-01' } });
    fireEvent.change(dates[1], { target: { value: '2026-02-28' } });
    unmount();

    const { container: reopened } = mount();
    const restored = reopened.querySelectorAll<HTMLInputElement>('input[type="date"]');
    expect(restored[0].value).toBe('2026-02-01');
    expect(restored[1].value).toBe('2026-02-28');
  });
});
