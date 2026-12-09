// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import { ReportsView } from '../../src/views/ReportsView';
import { LanguageProvider } from '../../src/i18n';
import { kolkataCalendarDay } from '../../src/utils/calculations';

(globalThis as unknown as { window: unknown }).window ??= {};

describe('party payment report default date range', () => {
  it('starts on the first and ends on the last day of the current month', () => {
    const { container } = render(
      <LanguageProvider>
        <ReportsView />
      </LanguageProvider>
    );
    const today = kolkataCalendarDay(new Date());
    const ym = today.slice(0, 7);
    const lastDay = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).getUTCDate();
    const expectedEnd = `${ym}-${String(lastDay).padStart(2, '0')}`;

    const from = container.querySelector<HTMLInputElement>('input[aria-label="Report from date"]')!;
    const to = container.querySelector<HTMLInputElement>('input[aria-label="Report to date"]')!;
    expect(from).toBeTruthy();
    expect(to).toBeTruthy();
    const [year, month] = ym.split('-');
    expect(from.value).toBe(`01-${month}-${year}`);
    expect(to.value).toBe(expectedEnd.split('-').reverse().join('-'));
  });

  it('lets the user pick a date from the calendar instead of typing it', () => {
    const { container } = render(
      <LanguageProvider>
        <ReportsView />
      </LanguageProvider>
    );
    const from = container.querySelector<HTMLInputElement>('input[aria-label="Report from date"]')!;
    const picker = container.querySelector<HTMLButtonElement>('button[aria-label="Choose Report from date"]')!;
    fireEvent.click(picker);

    const [, month, year] = from.value.split('-');
    const day = container.querySelector<HTMLButtonElement>(`button[aria-label="15-${month}-${year}"]`)!;
    expect(day).toBeTruthy();
    fireEvent.click(day);

    const updated = container.querySelector<HTMLInputElement>('input[aria-label="Report from date"]')!;
    expect(updated.value).toBe(`15-${month}-${year}`);
  });
});
