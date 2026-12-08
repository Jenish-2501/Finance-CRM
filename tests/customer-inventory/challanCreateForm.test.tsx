// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { CustomerInventoryView } from '../../src/views/CustomerInventoryView';
import { LanguageProvider } from '../../src/i18n';

(globalThis as unknown as { window: unknown }).window ??= {};

afterEach(() => cleanup());

function openDispatchModal(): HTMLElement {
  render(
    <LanguageProvider>
      <CustomerInventoryView />
    </LanguageProvider>
  );
  fireEvent.click(screen.getByTitle('Dispatch stock to this client with Delivery Challan'));
  return screen.getByRole('dialog');
}

describe('challan creation form', () => {
  it('offers a date and starts with no product or quantity preselected', () => {
    const dialog = openDispatchModal();

    const date = dialog.querySelector<HTMLInputElement>('input[aria-label="Challan date"]');
    expect(date).not.toBeNull();
    expect(date!.value).toMatch(/^\d{2}-\d{2}-\d{4}$/);

    const product = dialog.querySelector<HTMLSelectElement>('select');
    expect(product!.value).toBe('');
    expect(screen.getByText('-- Select a product --')).toBeTruthy();

    const quantity = dialog.querySelector<HTMLInputElement>('input[type="number"]');
    expect(quantity!.value).toBe('');

    const challanNo = dialog.querySelector<HTMLInputElement>('input[placeholder="Auto-assigned in sequence"]');
    expect(challanNo).not.toBeNull();
    expect(challanNo!.disabled).toBe(false);
    expect(challanNo!.readOnly).toBe(false);
    expect(challanNo!.value.trim().length).toBeGreaterThan(0);
  });

  it('refuses to generate a challan until product and quantity are entered', () => {
    openDispatchModal();
    fireEvent.click(screen.getByText('Confirm & Generate Challan'));
    expect(
      screen.getByText(/Select a product and enter a quantity greater than zero/)
    ).toBeTruthy();
  });

  it('puts the chosen date on the generated challan and its stock movements', async () => {
    const dialog = openDispatchModal();
    const date = dialog.querySelector<HTMLInputElement>('input[aria-label="Challan date"]')!;
    fireEvent.change(date, { target: { value: '24-11-2026' } });

    const product = dialog.querySelector<HTMLSelectElement>('select')!;
    const option = Array.from(product.options).find((o) => o.value)!;
    fireEvent.change(product, { target: { value: option.value } });
    const quantity = dialog.querySelector<HTMLInputElement>('input[type="number"]')!;
    fireEvent.change(quantity, { target: { value: '1' } });
    // Admin may override the suggested number at creation time.
    const challanNo = dialog.querySelector<HTMLInputElement>('input[placeholder="Auto-assigned in sequence"]')!;
    fireEvent.change(challanNo, { target: { value: 'CUSTOM-CH-1' } });

    window.print = vi.fn();
    fireEvent.click(screen.getByText('Confirm & Generate Challan'));

    const store = (await import('../../src/store/accountingStore')).useAccountingStore.getState();
    const created = Object.values(store.dispatchDocuments).find(
      (d) => d.document_date.slice(0, 10) === '2026-11-24'
    );
    expect(created).toBeDefined();
    expect(created!.document_number).toBe('CUSTOM-CH-1');
    const movements = Object.values(store.customerInventoryMovements).filter(
      (m) => m.document_id === created!.id
    );
    expect(movements.length).toBeGreaterThan(0);
    expect(movements.every((m) => m.movement_date.slice(0, 10) === '2026-11-24')).toBe(true);
  });
});
