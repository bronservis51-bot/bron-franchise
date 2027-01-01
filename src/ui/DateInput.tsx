import { CalendarDays } from 'lucide-react';
import { useImperativeHandle, useLayoutEffect, useRef, useState, type ComponentProps } from 'react';
import { useLocale } from '../platform/locale';

type DateInputProps = Pick<ComponentProps<'input'>, 'id' | 'ref' | 'min' | 'max' | 'required' | 'disabled' | 'aria-describedby'> & {
  value: string;
  onChange: (value: string) => void;
  withTime?: boolean;
};

function displayDate(value: string, withTime: boolean) {
  if (!value) return '';
  return value.slice(0, 10).split('-').reverse().join('.') + (withTime && value.length > 10 ? ` ${value.slice(11, 16)}` : '');
}

function parseDate(text: string, withTime: boolean) {
  // Pasted calendar dates use ISO order. Validate them through the same date checks.
  const value = text.trim().replace(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}:\d{2}))?$/, '$3.$2.$1 $4').trim();
  if (!value) return '';
  const compact = withTime ? /^(\d{2})(\d{2})(\d{4})(\d{2})(\d{2})$/ : /^(\d{2})(\d{2})(\d{4})$/;
  const localized = withTime ? /^(\d{1,2})\.(\d{1,2})\.(\d{4})\s+(\d{1,2}):(\d{2})$/ : /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/;
  const parts = localized.exec(value) ?? compact.exec(value);
  if (!parts || parts[3] === '0000') return null;
  const [, day = '', month = '', year, hour = '00', minute = '00'] = parts;
  const date = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  const time = `${hour.padStart(2, '0')}:${minute}`;
  const expected = `${date}T${time}`;
  const parsed = new Date(`${expected}:00Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 16) !== expected) return null;
  return withTime ? expected : date;
}

export function DateInput({ id, ref, value, onChange, withTime = false, min, max, required, disabled, 'aria-describedby': describedBy }: DateInputProps) {
  const { t } = useLocale();
  const [draft, setDraft] = useState(() => ({ value, text: displayDate(value, withTime) }));
  const [showError, setShowError] = useState(false);
  const field = useRef<HTMLInputElement | null>(null);
  const text = draft.value === value ? draft.text : displayDate(value, withTime);
  if (draft.value !== value) setDraft({ value, text });
  const parsed = parseDate(text, withTime);
  const outOfRange = Boolean(parsed && ((min && parsed < min) || (max && parsed > max)));
  const error = required && parsed === '' ? t('Укажите дату.', 'Tarih girin.')
    : parsed === null ? t('Проверьте дату и формат ввода.', 'Tarihi ve giriş biçimini kontrol edin.')
    : outOfRange ? t('Выберите дату в допустимом диапазоне.', 'İzin verilen aralıktan bir tarih seçin.') : '';

  useImperativeHandle(ref, () => field.current!, []);
  useLayoutEffect(() => { field.current?.setCustomValidity(error); }, [error]);

  const openPicker = (input: HTMLInputElement) => {
    // On browsers without showPicker, a tap on the real native control opens it directly.
    if (!input.showPicker) return false;
    try { input.showPicker(); return true; }
    catch { return false; }
  };
  return <span className="date-entry">
    <input id={id} ref={field}
      className="input date-entry-text" type="text" inputMode="numeric" autoComplete="off"
      value={text} required={required} disabled={disabled} aria-describedby={describedBy}
      aria-invalid={Boolean(error && showError) || undefined}
      placeholder={withTime ? t('дд.мм.гггг чч:мм', 'gg.aa.yyyy ss:dd') : t('дд.мм.гггг', 'gg.aa.yyyy')}
      onInvalid={() => setShowError(true)}
      onBlur={() => {
        setShowError(true);
        if (parsed !== null) setDraft({ value, text: displayDate(parsed, withTime) });
      }}
      onChange={event => {
        const nextText = event.target.value;
        const next = parseDate(nextText, withTime);
        setDraft({ value: next ?? value, text: nextText });
        if (next !== null) onChange(next);
      }} />
    <span className="date-entry-picker">
      <CalendarDays size={18} aria-hidden />
      <input type={withTime ? 'datetime-local' : 'date'} lang={t('ru', 'tr')} value={value}
        min={min} max={max} disabled={disabled} aria-label={t('Открыть календарь', 'Takvimi aç')}
        onClick={event => openPicker(event.currentTarget)}
        onKeyDown={event => {
          if ((event.key === 'Enter' || event.key === ' ') && openPicker(event.currentTarget)) event.preventDefault();
        }}
        onChange={event => {
          const next = event.target.value;
          setDraft({ value: next, text: displayDate(next, withTime) });
          setShowError(false);
          onChange(next);
        }} />
    </span>
  </span>;
}
