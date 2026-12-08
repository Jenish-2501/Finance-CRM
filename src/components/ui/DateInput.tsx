import React, { useEffect, useState } from 'react';
import { formatDateDMY, parseDateDMY } from '../../utils/calculations';
import { Input } from './Input';

/**
 * Strict dd-mm-yyyy date field. The app still stores ISO `yyyy-mm-dd` days;
 * this is presentation only. Typing 8 digits (ddmmyyyy) auto-formats them.
 */
export interface DateInputProps {
  value: string;
  onChange: (isoDay: string) => void;
  min?: string;
  max?: string;
  disabled?: boolean;
  className?: string;
  ariaLabel?: string;
}

export const DateInput: React.FC<DateInputProps> = ({
  value,
  onChange,
  min,
  max,
  disabled,
  className,
  ariaLabel
}) => {
  const [text, setText] = useState(() => formatDateDMY(value));

  // External changes (reset, navigation, another editor) must be reflected.
  useEffect(() => setText(formatDateDMY(value)), [value]);

  const inBounds = (iso: string) =>
    (!min || iso >= min.slice(0, 10)) && (!max || iso <= max.slice(0, 10));

  const handleChange = (raw: string) => {
    const digits = raw.replace(/\D/g, '');
    const normalized = digits.length === 8
      ? `${digits.slice(0, 2)}-${digits.slice(2, 4)}-${digits.slice(4)}`
      : raw;
    setText(normalized);
    const iso = parseDateDMY(normalized);
    if (iso && inBounds(iso)) onChange(iso);
  };

  const handleBlur = () => {
    const iso = parseDateDMY(text);
    if (!iso || !inBounds(iso)) setText(formatDateDMY(value));
  };

  return (
    <Input
      type="text"
      inputMode="numeric"
      placeholder="dd-mm-yyyy"
      value={text}
      disabled={disabled}
      className={className}
      aria-label={ariaLabel}
      onChange={(e) => handleChange(e.target.value)}
      onBlur={handleBlur}
    />
  );
};
