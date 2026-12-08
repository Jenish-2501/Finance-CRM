import { describe, it, expect } from 'vitest';
import { allocateFirmQuantities, isWeightUnit } from '../../src/utils/firmSplit';

describe('firm split — whole-unit allocation', () => {
  it('splits 7 pcs at 60/40 into 4 + 3, never fractional pieces', () => {
    const result = allocateFirmQuantities(
      [{ productId: 'p', unitId: 'pcs', unitCode: 'PCS', billQty: 7 }],
      [{ firmId: 'parent', share: 60 }, { firmId: 'child', share: 40 }]
    );
    expect(result.map((r) => r.quantities[0])).toEqual([4, 3]);
    expect(result.reduce((s, r) => s + r.quantities[0], 0)).toBe(7);
    expect(result.every((r) => Number.isInteger(r.quantities[0]))).toBe(true);
  });

  it('gives the odd piece to the largest remainder, with stable ties', () => {
    const result = allocateFirmQuantities(
      [{ productId: 'p', unitId: 'pcs', unitCode: 'PCS', billQty: 10 }],
      [
        { firmId: 'a', share: 33.33 },
        { firmId: 'b', share: 33.33 },
        { firmId: 'c', share: 33.34 }
      ]
    );
    expect(result.map((r) => r.quantities[0])).toEqual([3, 3, 4]);
    expect(result.reduce((s, r) => s + r.quantities[0], 0)).toBe(10);
  });

  it('keeps fractional quantities for weight billing', () => {
    expect(isWeightUnit('KG')).toBe(true);
    expect(isWeightUnit('PCS')).toBe(false);
    const result = allocateFirmQuantities(
      [{ productId: 'p', unitId: 'kg', unitCode: 'KG', billQty: 10.5 }],
      [{ firmId: 'parent', share: 60 }, { firmId: 'child', share: 40 }]
    );
    expect(result.map((r) => r.quantities[0])).toEqual([6.3, 4.2]);
    expect(result.reduce((s, r) => s + r.quantities[0], 0)).toBeCloseTo(10.5, 2);
  });

  it('allocates each line independently and gives zero-share firms nothing', () => {
    const result = allocateFirmQuantities(
      [
        { productId: 'p1', unitId: 'pcs', unitCode: 'PCS', billQty: 5 },
        { productId: 'p2', unitId: 'box', unitCode: 'BOX', billQty: 3 }
      ],
      [
        { firmId: 'parent', share: 50 },
        { firmId: 'child', share: 50 },
        { firmId: 'idle', share: 0 }
      ]
    );
    // Odd units go to the first firm on a tie (stable order).
    expect(result.map((r) => r.quantities)).toEqual([[3, 2], [2, 1], [0, 0]]);
  });
});
