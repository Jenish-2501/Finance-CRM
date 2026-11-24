import React from 'react';
import { BoxPcsDisplay, boxPcsQuantityLines } from '../../utils/calculations';

/**
 * Quantity cell for the Billing wizard's net table. Box-packed products show
 * the whole boxes and the loose pieces on separate lines ("50 BOX" / "3 PCS")
 * instead of the fractional "50.15 BOX" the arithmetic works in. Display only —
 * the billed quantity and every rupee figure stay in the box unit.
 */
export const QuantityCell: React.FC<{
  qty: number;
  unit: string;
  box: BoxPcsDisplay | null;
  prefix?: string;
}> = ({ qty, unit, box, prefix = '' }) => {
  const lines = boxPcsQuantityLines(qty, box);
  if (!lines) {
    return <>{prefix}{qty} {unit}</>;
  }
  return (
    <>
      {lines.map((line, idx) => (
        <span key={`${line.unit}-${idx}`} className="block">
          {prefix}{Math.abs(line.qty)} {line.unit}
        </span>
      ))}
    </>
  );
};
