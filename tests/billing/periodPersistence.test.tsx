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
    const start = container.querySelector<HTMLInputElement>('input[aria-label="Billing period start"]')!;
    const end = container.querySelector<HTMLInputElement>('input[aria-label="Billing period end"]')!;
    expect(start).toBeTruthy();
    expect(end).toBeTruthy();
    fireEvent.change(start, { target: { value: '01-02-2026' } });
    fireEvent.change(end, { target: { value: '28-02-2026' } });
    unmount();

    const { container: reopened } = mount();
    const restoredStart = reopened.querySelector<HTMLInputElement>('input[aria-label="Billing period start"]')!;
    const restoredEnd = reopened.querySelector<HTMLInputElement>('input[aria-label="Billing period end"]')!;
    expect(restoredStart.value).toBe('01-02-2026');
    expect(restoredEnd.value).toBe('28-02-2026');
  });
});
