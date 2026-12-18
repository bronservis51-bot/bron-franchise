import { useId, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { useLocale } from '../../platform/locale';
import { Button, Field, Input } from '../../ui';
import { ShiftReturnAmount, validShiftReturn } from './ShiftReturnField';

export function ShiftOptionalFields({ returned, comment, returnValid, onReturnChange, onReturnValidityChange, onCommentChange, currency, disabled }: {
  returned: string | null; comment: string; returnValid: boolean; currency: string; disabled: boolean;
  onReturnChange: (value: string) => void; onReturnValidityChange: (valid: boolean) => void; onCommentChange: (value: string) => void;
}) {
  const { t } = useLocale();
  const id = useId();
  const [returnOpen, setReturnOpen] = useState(Boolean(returned));
  const [commentOpen, setCommentOpen] = useState(Boolean(comment.trim()));
  const invalidReturn = !validShiftReturn(returned, returnValid);
  return <div className="staff-shift-extras">
    <div className="staff-shift-extra-buttons">
      <Button aria-expanded={returnOpen} aria-controls={`${id}-return`} onClick={() => setReturnOpen(open => !open)}>
        <span>{t('Возврат', 'İade')}</span>
        {returned && !invalidReturn && !returnOpen ? <Check size={16} aria-hidden /> : <ChevronDown size={16} aria-hidden />}
      </Button>
      <Button aria-expanded={commentOpen} aria-controls={`${id}-comment`} onClick={() => setCommentOpen(open => !open)}>
        <span>{t('Комментарий', 'Not')}</span>
        {comment.trim() && !commentOpen ? <Check size={16} aria-hidden /> : <ChevronDown size={16} aria-hidden />}
      </Button>
    </div>
    {!returnOpen && invalidReturn && <p className="danger-text" role="status">{t('Проверьте сумму возврата.', 'İade tutarını kontrol edin.')}</p>}
    <div id={`${id}-return`} hidden={!returnOpen}>
      <ShiftReturnAmount currency={currency} value={returned ?? ''} valid={returnValid} onChange={onReturnChange}
        onValidityChange={onReturnValidityChange} busy={disabled} />
    </div>
    <div id={`${id}-comment`} hidden={!commentOpen}>
      <Field label={t('Комментарий', 'Not')}>{input => (
        <Input id={input} value={comment} disabled={disabled} onChange={event => onCommentChange(event.target.value)} />
      )}</Field>
    </div>
  </div>;
}
