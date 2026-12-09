import React, { useEffect, useRef, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { formatDateDMY, kolkataCalendarDay, parseDateDMY } from '../../utils/calculations';
import { Input } from './Input';

/**
 * Strict dd-mm-yyyy date field with a click-to-open calendar. Typing is still
 * supported (8 digits auto-format); the app stores ISO `yyyy-mm-dd` days.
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

const pad = (n: number) => String(n).padStart(2, '0');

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
  const [open, setOpen] = useState(false);
  const [view, setView] = useState(() => {
    const iso = parseDateDMY(formatDateDMY(value)) || kolkataCalendarDay(new Date());
    return { year: Number(iso.slice(0, 4)), month: Number(iso.slice(5, 7)) };
  });
  const wrapper = useRef<HTMLDivElement>(null);

  useEffect(() => setText(formatDateDMY(value)), [value]);

  useEffect(() => {
    if (!open) return;
    const closeOnOutside = (event: MouseEvent) => {
      if (wrapper.current && !wrapper.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', closeOnOutside);
    return () => document.removeEventListener('mousedown', closeOnOutside);
  }, [open]);

  const inBounds = (iso: string) =>
    (!min || iso >= min.slice(0, 10)) && (!max || iso <= max.slice(0, 10));

  const handleChange = (raw: string) => {
    const digits = raw.replace(/\D/g, '');
    const normalized = digits.length === 8
      ? `${digits.slice(0, 2)}-${digits.slice(2, 4)}-${digits.slice(4)}`
      : raw;
    setText(normalized);
    const iso = parseDateDMY(normalized);
    if (iso && inBounds(iso)) {
      onChange(iso);
      setOpen(false);
    }
  };

  const openCalendar = () => {
    if (disabled || open) return;
    const iso = parseDateDMY(text) || kolkataCalendarDay(new Date());
    setView({ year: Number(iso.slice(0, 4)), month: Number(iso.slice(5, 7)) });
    setOpen(true);
  };

  const handleBlur = () => {
    const iso = parseDateDMY(text);
    if (!iso || !inBounds(iso)) setText(formatDateDMY(value));
  };

  const togglePicker = () => {
    if (open) setOpen(false);
    else openCalendar();
  };

  const shiftMonth = (delta: number) => {
    setView((prev) => {
      const d = new Date(Date.UTC(prev.year, prev.month - 2 + delta, 1));
      return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 };
    });
  };

  const selectDay = (day: number) => {
    const iso = `${view.year}-${pad(view.month)}-${pad(day)}`;
    if (!inBounds(iso)) return;
    setText(formatDateDMY(iso));
    onChange(iso);
    setOpen(false);
  };

  const firstWeekday = new Date(Date.UTC(view.year, view.month - 1, 1)).getUTCDay();
  const daysInMonth = new Date(Date.UTC(view.year, view.month, 0)).getUTCDate();
  const cells: Array<number | null> = [
    ...new Array<null>(firstWeekday).fill(null),
    ...Array.from({ length: daysInMonth }, (_, i) => i + 1)
  ];
  const selectedIso = parseDateDMY(text);

  return (
    <div ref={wrapper} className="relative inline-flex items-center gap-1">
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
        onFocus={openCalendar}
        onClick={openCalendar}
      />
      <button
        type="button"
        disabled={disabled}
        onClick={togglePicker}
        aria-label={ariaLabel ? `Choose ${ariaLabel}` : 'Choose date'}
        className="p-1.5 rounded-md border border-input text-muted-foreground hover:text-foreground hover:bg-muted disabled:opacity-50"
      >
        <CalendarDays className="w-3.5 h-3.5" />
      </button>
      {open && (
        <div className="absolute left-0 top-full z-50 mt-1 w-64 rounded-md border border-input bg-card p-2 shadow-lg">
          <div className="mb-2 flex items-center justify-between">
            <button type="button" onClick={() => shiftMonth(-1)} aria-label="Previous month" className="p-1 rounded hover:bg-muted">
              <ChevronLeft className="w-4 h-4" />
            </button>
            <span className="text-xs font-semibold">{pad(view.month)}/{view.year}</span>
            <button type="button" onClick={() => shiftMonth(1)} aria-label="Next month" className="p-1 rounded hover:bg-muted">
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
          <div className="grid grid-cols-7 gap-0.5 text-center text-[10px] text-muted-foreground">
            {['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map((d) => <span key={d}>{d}</span>)}
          </div>
          <div className="mt-1 grid grid-cols-7 gap-0.5">
            {cells.map((day, index) => {
              if (day === null) return <span key={`empty-${index}`} />;
              const iso = `${view.year}-${pad(view.month)}-${pad(day)}`;
              const isSelected = iso === selectedIso;
              const allowed = inBounds(iso);
              return (
                <button
                  key={iso}
                  type="button"
                  disabled={!allowed}
                  onClick={() => selectDay(day)}
                  aria-label={formatDateDMY(iso)}
                  className={`h-7 rounded text-xs font-mono ${
                    isSelected ? 'bg-primary text-primary-foreground' : 'hover:bg-muted disabled:opacity-30'
                  }`}
                >
                  {day}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
