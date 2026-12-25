import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Plus } from 'lucide-react';
import { command } from '../../platform/backend';
import { useLocale } from '../../platform/locale';
import { ActionError, Button, Checkbox, ConfirmDialog, DataState, Field, Input, Select, Textarea } from '../../ui';
import type { Launch } from './LaunchChecklist';
import type { Opening } from './openings';
import './opening-products.css';

type Product = {
  id: string; revision: number; name: string; quantity: string; links: string[]; archived: boolean;
  state: 'needed' | 'ordered' | 'ready'; state_revision: number;
};
type Draft = Omit<Product,'state' | 'state_revision'>;
function hostname(url: string) {
  try { return new URL(url).hostname; } catch { return ''; }
}
const key = ['opening-products'];
function useProducts(partner: string | null, request: string | null, cycle: number | null) {
  return useQuery({
    queryKey: [...key,partner,request,cycle], staleTime: 0, refetchInterval: 60_000, refetchOnWindowFocus: true,
    queryFn: () => command<Product[]>('opening_products', {partner,request,cycle}),
  });
}

function ProductInfo({item}: {item: Product}) {
  const { t } = useLocale();
  const hosts = item.links.map(link => hostname(link).replace(/^www\./,''));
  return <div className="kit-info">
    <strong>{item.name}</strong>
    {item.quantity && <span>{item.quantity}</span>}
    <div>{item.links.map((link,index) =>
      <a key={index} href={link} target="_blank" rel="noopener noreferrer">
        {hosts[index]}{hosts.filter(h => h === hosts[index]).length > 1 && ' · ' + (index + 1)}
        <ExternalLink size={14} aria-hidden />
        <span className="sr-only">{t('Открыть товар в новой вкладке', 'Ürünü yeni sekmede aç')}</span>
      </a>)}</div>
  </div>;
}

export function OpeningProducts({partner,project,preview=false}: {partner: string; project: Launch | Opening; preview?: boolean}) {
  const { t } = useLocale();
  const client = useQueryClient();
  const request = 'id' in project ? project.id : null;
  const cycle = project.cycle ?? 0;
  const query = useProducts(partner,request,cycle);
  const mark = useMutation({
    networkMode: 'always',
    mutationFn: ({product,revision,state}: {product:string;revision:number;state:string}) =>
      command('opening_product_mark',{partner,request,cycle,product,revision,state}),
    onSettled: () => client.invalidateQueries({queryKey: [...key,partner,request,cycle]}),
  });
  const labels = { needed:t('Нужно купить','Alınacak'), ordered:t('Заказано','Sipariş verildi'), ready:t('Есть','Hazır') };
  return <div className="kit"><DataState query={query}>{items => {
    const ready = items.filter(item => item.state === 'ready').length;
    if (!items.length) return <p>{t('Менеджер ещё не добавил товары для закупки.', 'Yönetici henüz ürün eklemedi.')}</p>;
    return <>
      <strong>{t(`В наличии · ${ready} из ${items.length}`,`Hazır · ${ready}/${items.length}`)}</strong>
      {items.map(item => <div key={item.id} className="kit-row">
        <ProductInfo item={item} />
        {preview ? <strong>{labels[item.state]}</strong> :
          <Select aria-label={t('Статус товара','Ürün durumu') + ' · ' + item.name} disabled={mark.isPending}
            value={mark.isPending && mark.variables.product === item.id ? mark.variables.state : item.state} onChange={event => mark.mutate({product:item.id,revision:item.state_revision,state:event.target.value})}>
            {Object.entries(labels).map(([id,label]) => <option key={id} value={id}>{label}</option>)}
          </Select>}
        {mark.variables?.product === item.id && <ActionError error={mark.error} />}
      </div>)}
      {mark.isError && !items.some(i=>i.id === mark.variables.product) && <ActionError error={mark.error} />}
    </>;
  }}</DataState></div>;
}

function ProductEditor({item,onClose}: {item:Draft;onClose:()=>void}) {
  const client = useQueryClient();
  const [name,setName] = useState(item.name);
  const [quantity,setQuantity] = useState(item.quantity);
  const [urls,setUrls] = useState(item.links.join('\n'));
  const [archived,setArchived] = useState(item.archived);
  const links = [...new Set(urls.split('\n').map(s=>s.trim()).filter(Boolean))];
  const dirty = name !== item.name || quantity !== item.quantity || urls !== item.links.join('\n') || archived !== item.archived;
  const invalid = links.some(url => !hostname(url) || !/^https:\/\/([a-z0-9-]+\.)+[a-z]{2,63}\/[^\s\\]+$/i.test(url)
    || /(^|\.)moysklad\.ru$/i.test(hostname(url)) || url.length > 2048);
  const save = useMutation({
    networkMode: 'always',
    mutationFn: () => command('opening_product_save',{id:item.id, revision:item.revision, name,quantity,links,archived}),
    onSuccess: onClose,
    onSettled: () => client.invalidateQueries({queryKey:key}),
  });
  return <ConfirmDialog open title={item.revision ? 'Изменить товар' : 'Добавить товар'} confirmLabel="Сохранить"
    disabled={!dirty || !name.trim() || invalid || !links.length || links.length>10}
    onConfirm={() => save.mutate()} busy={save.isPending} error={save.error} onClose={onClose} dirty={dirty}>
    <div className="stack">
      <Field label="Название товара" required>{id => <Input id={id} maxLength={150} value={name} onChange={e=>setName(e.target.value)} />}</Field>
      <Field label="Количество">{id => <Input id={id} maxLength={60} value={quantity} onChange={e=>setQuantity(e.target.value)} />}</Field>
      <Field label="Где купить" required hint="До 10 публичных ссылок на товар, каждая с новой строки. Их увидят все франчайзи, которые готовят точку."
        error={invalid ? 'Укажите полную HTTPS-ссылку на товар. Личный магазин МойСклад добавляется в карточке партнёра.' : links.length>10 ? 'Оставьте до 10 ссылок.' : null}>
        {(id,describedBy) => <Textarea id={id} aria-describedby={describedBy} rows={4} value={urls} onChange={e=>setUrls(e.target.value)} />}
      </Field>
      {!!item.revision && <Checkbox label="Убрать в архив для всех точек" checked={archived} onChange={setArchived} />}
    </div>
  </ConfirmDialog>;
}

export function ProductCatalog() {
  const query = useProducts(null,null,null);
  const [draft,setDraft] = useState<Draft | null>(null);
  const [archive,setArchive] = useState(false);
  return <>
    <h2>Список закупки</h2>
    <p className="faint">Общий для всех открытий. Если заменить ссылку, отметки франчайзи сохранятся.</p>
    <div className="inbox-tools">
      <Button variant="primary" onClick={()=>setDraft({id:crypto.randomUUID(),revision:0,name:'',quantity:'',links:[],archived:false})}>
        <Plus size={16} aria-hidden />Добавить товар
      </Button>
      <Checkbox label="Архив" checked={archive} onChange={setArchive} />
    </div>
    <DataState query={query}>{items => {
      const shown = items.filter(i => i.archived === archive);
      if (!shown.length) return <p>{archive ? 'Архив пуст.' : 'В списке пока нет товаров.'}</p>;
      return <div className="kit">{shown.map(item => <div key={item.id} className="kit-row">
        <ProductInfo item={item} />
        <Button size="sm" onClick={()=>setDraft(item)}>Изменить</Button>
      </div>)}</div>;
    }}</DataState>
    {draft && <ProductEditor item={draft} onClose={()=>setDraft(null)} />}
  </>;
}
