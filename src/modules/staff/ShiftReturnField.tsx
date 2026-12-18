import { useEffect, useId, useRef } from 'react';
import { Button, Field, MoneyInput } from '../../ui';
import { useLocale } from '../../platform/locale';

export function validShiftReturn(value: string | null, inputValid: boolean) {
  return inputValid && (!value || (/^\d{1,12}$/.test(value) && Number(value) > 0 && Number(value) <= 100_000_000_000));
}

type ReturnAmountProps = {
  value: string; onChange: (value: string) => void; valid: boolean;
  onValidityChange: (valid: boolean) => void; currency: string; busy: boolean;
};

export function ShiftReturnAmount({ value, onChange, valid, onValidityChange, currency, busy, inputRef }: ReturnAmountProps & {
  inputRef?: (input: HTMLInputElement | null) => void;
}) {
  const { t } = useLocale();
  const invalid = !validShiftReturn(value, valid);
  return <Field label={t('Сумма возврата', 'İade tutarı')}
    error={invalid ? t('Укажите допустимую сумму возврата больше нуля.', 'Sıfırdan büyük, geçerli bir iade tutarı girin.') : undefined}>
    {(id, describedBy) => (
      <MoneyInput id={id} describedBy={describedBy} value={value} onChange={onChange} onValidityChange={onValidityChange}
        inputRef={inputRef} invalid={invalid} preserveBlank currency={currency} disabled={busy} />
    )}
  </Field>;
}

export function ShiftReturnField({ value, onChange, valid, onValidityChange, currency, busy }: Omit<ReturnAmountProps, 'value' | 'onChange'> & {
  value: string | null; onChange: (value: string | null) => void;
}) {
  const { t } = useLocale();
  const id = useId();
  const focusAfterToggle = useRef(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const amount = useRef<HTMLInputElement | null>(null);
  const shown = value !== null;
  useEffect(() => {
    if (!focusAfterToggle.current) return;
    focusAfterToggle.current = false;
    (shown ? amount.current : toggle.current)?.focus();
  }, [shown]);
  return <div className="shift-return">
    <Button ref={toggle} size="sm" variant="ghost" aria-expanded={shown} aria-controls={id} disabled={busy}
      onClick={() => {
        focusAfterToggle.current = true;
        onValidityChange(true);
        onChange(shown ? null : '');
      }}>{shown ? t('Убрать возврат', 'İadeyi kaldır') : t('Был возврат', 'İade var')}</Button>
    <div id={id} hidden={!shown}>
      {value !== null && <ShiftReturnAmount value={value} onChange={onChange} valid={valid} onValidityChange={onValidityChange}
        currency={currency} busy={busy} inputRef={input => { amount.current = input; }} />}
    </div>
  </div>;
}
