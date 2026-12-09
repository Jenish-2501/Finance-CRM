// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { CustomersView } from '../../src/views/CustomersView';
import { LanguageProvider } from '../../src/i18n';

(globalThis as unknown as { window: unknown }).window ??= {};

describe('customer table layout', () => {
  it('fits the panel without a horizontal scrollbar', () => {
    const { container } = render(
      <LanguageProvider>
        <CustomersView />
      </LanguageProvider>
    );
    const table = container.querySelector('table')!;
    expect(table.classList.contains('table-fixed')).toBe(true);
    expect(container.querySelector('.overflow-x-auto')).toBeNull();
    // Status badge column was redundant in the active/disabled views.
    expect(table.querySelectorAll('thead th')).toHaveLength(7);
  });
});
