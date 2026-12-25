import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { command } from '../../platform/backend';
import { ActionError, Button, Card, DataState, Field, Select } from '../../ui';
import { PARTNER_PREPARATION } from '../../ui/status';
import { ManagerPlan, openingActionKey } from '../revenue/OpeningPlan';
import { OpeningProgress } from '../revenue/LaunchChecklist';
import { openingKey, useOpenings, type Opening } from '../revenue/openings';
import { LocationDialog } from './PartnerDialog';

type Props = { partner: string; onSaved: (id: string) => void };

function OpeningCard({ partner, request, onSaved, focused }: Props & { request: Opening; focused: boolean }) {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focused) panel.current?.scrollIntoView({ block: 'center' });
  }, [focused]);
  const client = useQueryClient();
  const [stage, setStage] = useState(request.stage ?? '');
  const [register, setRegister] = useState(false);
  const update = useMutation({
    mutationFn: () => command('opening_stage', { partner, request: request.id, revision: request.revision, stage }),
    onSettled: () => Promise.all([
      client.invalidateQueries({ queryKey: openingKey(partner) }),
      client.invalidateQueries({ queryKey: ['notifications'] }),
      client.invalidateQueries({ queryKey: openingActionKey }),
    ]),
  });
  return <div ref={panel}><Card className="opening-details" title={['Открытие', request.city, request.place].filter(Boolean).join(' · ')}>
    <div className="stack">
      {request.note && <p>{request.note}</p>}
      <Field label="Этап открытия">{id => <Select id={id} value={stage} onChange={event => setStage(event.target.value)}>
        <option value="" disabled>Новая заявка</option>
        {Object.entries(PARTNER_PREPARATION).map(([key, [title]]) => <option key={key} value={key}>{title}</option>)}
      </Select>}</Field>
      {stage && stage !== request.stage && <Button variant="primary" loading={update.isPending}
        onClick={() => update.mutate()}>Сохранить этап</Button>}
      <ActionError error={update.error} />
      <ManagerPlan partner={partner} project={request} />
      <details><summary>План франчайзи</summary><OpeningProgress project={request} /></details>
      <div><Button disabled={update.isPending || stage !== (request.stage ?? '')} onClick={() => setRegister(true)}>
        Подтвердить открытие
      </Button></div>
    </div>
    {register && <LocationDialog partnerId={partner} opening={request} onClose={() => setRegister(false)} onSaved={onSaved} />}
  </Card></div>;
}

export function OpeningRequests({ partner, selected, onSaved }: Props & { selected: string | null }) {
  const query = useOpenings(partner);
  if (query.isLoading) return null;
  return <DataState query={query}>{({ requests }) => [...requests]
    .sort((a,b) => Number(b.id === selected) - Number(a.id === selected))
    .map(request => <OpeningCard key={request.id + request.stage} partner={partner} request={request} focused={selected === request.id} onSaved={onSaved} />)}
  </DataState>;
}
