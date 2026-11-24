// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { QuantityCell } from '../../src/components/common/QuantityCell';

// The Billing wizard's net table must show a mixed 50 BOX + 3 PCS period as
// "50 BOX" and "3 PCS" on separate lines — never the fractional "50.15 BOX".
afterEach(() => cleanup());

const box = { pcsPerBox: 20, boxUnitCode: 'BOX', pcsUnitCode: 'PCS' };

describe('QuantityCell — Billing wizard net table display', () => {
  it('stacks whole boxes and loose pieces inside the same cell', () => {
    const { container } = render(<QuantityCell qty={50.15} unit="BOX" box={box} />);
    const lines = [...container.querySelectorAll('span.block')];
    expect(lines).toHaveLength(2);
    expect(lines[0].textContent).toBe('50 BOX');
    expect(lines[1].textContent).toBe('3 PCS');
    expect(container.textContent).not.toContain('50.15 BOX');
  });

  it('keeps the normal single-line form for whole boxes', () => {
    const { container } = render(<QuantityCell qty={50} unit="BOX" box={box} />);
    expect(container.textContent).toBe('50 BOX');
    expect(container.querySelectorAll('span.block')).toHaveLength(0);
  });

  it('keeps the single-line form when the product has no box mapping', () => {
    const { container } = render(<QuantityCell qty={1003} unit="PCS" box={null} />);
    expect(container.textContent).toBe('1003 PCS');
  });

  it('carries a return / brought-forward prefix on every line', () => {
    const { container } = render(<QuantityCell qty={2.5} unit="BOX" box={box} prefix="− " />);
    expect([...container.querySelectorAll('span.block')].map((n) => n.textContent)).toEqual([
      '− 2 BOX',
      '− 10 PCS'
    ]);
  });
});
