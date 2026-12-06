// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { InvoicesView } from '../../src/views/InvoicesView';

(globalThis as unknown as { window: unknown }).window ??= {};

afterEach(() => cleanup());

describe('invoice row action menu', () => {
  it('is portalled out of the scrollable table instead of being clipped under it', () => {
    render(<InvoicesView />);

    const buttons = screen.getAllByRole('button', { name: 'Invoice documents & actions' });
    expect(buttons.length).toBeGreaterThan(0);
    fireEvent.click(buttons[0]);

    const menu = screen.getByRole('menu');
    // The table's overflow-x-auto container used to clip this menu.
    expect(menu.closest('.overflow-x-auto')).toBeNull();
    expect(menu.parentElement).toBe(document.body);
    expect(menu.className).toContain('fixed');
  });
});
