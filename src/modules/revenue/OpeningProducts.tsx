import { useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, type LinkProps } from 'react-router';
import type { OpeningPages } from './useOpeningPages';
import { ArrowLeft, CheckCircle2, Circle, ChevronRight, ChevronDown, ExternalLink, MessageCircle, ListOrdered, Minus, Plus } from 'lucide-react';
import { command } from '../../platform/backend';
import { useSession } from '../../platform/session';
import { useLocale } from '../../platform/locale';
import { ActionError, Button, Card, PageHeader, Checkbox, ConfirmDialog, DataState, Field, Input, Select, Textarea } from '../../ui';
import type { Launch } from './LaunchChecklist';
import { openingKey, type Opening } from './openings';
import { openingQuantity, positiveInteger, type Unit } from './openingQuantity';
import { CatalogOrder, groupProducts, catalogKey as key, type Catalog, type Category } from './OpeningCategories';
import { FilmOrderGuide } from './FilmOrderGuide';
import './opening-products.css';

export type Product = {
  id: string; revision: number; name: string; description: string; quantity: string; unit: Unit | null; fixed: boolean; links: string[]; archived: boolean;
  category_id: string | null; sort_order:number;
  supply_mode: 'purchase' | 'contractor' | 'network'; contractor_contacts: string;
  state: 'needed' | 'ordered' | 'ready'; state_revision: number;
};
type Draft = Omit<Product,'state' | 'state_revision' | 'sort_order'>;
function hostname(url: string) {
  try { return new URL(url).hostname; } catch { return ''; }
}
const whatsappLink = /^https:\/\/wa\.me\/[1-9]\d{6,14}$/i;

export function openingContact(value:string) {
  const clean = value.trim();
  const number = clean.replace(/[\s()-]/g,'');
  return /^\+[1-9]\d{6,14}$/.test(number) ? 'https://wa.me/'+number.slice(1) : clean;
}

function useProducts(partner: string | null, request: string | null, cycle: number | null, enabled=true) {
  return useQuery({
    enabled,
    queryKey: [...key,partner,request,cycle], staleTime: 0, refetchInterval: 60_000, refetchOnWindowFocus: true,
    queryFn: () => command<Catalog<Product> & {contractors:Product[]}>('opening_catalog', {partner,request,cycle}),
  });
}

export function productChecked(item:Product) {
  return item.state==='ready' || (item.supply_mode!=='contractor' && item.state==='ordered');
}

function progressOf(items:Product[]) {
  return {ready:items.filter(productChecked).length, total:items.length};
}

export function useCatalogProgress(partner:string, project?:Launch | Opening | null) {
  const request = project && 'id' in project ? project.id : null;
  const catalog = useProducts(partner,request,project?.cycle ?? 0,!!project);
  const data = project && catalog.isSuccess ? catalog.data : null;
  return {purchase:progressOf(data?.items ?? []), contractors:progressOf(data?.contractors ?? []), loaded:!!data,data,error:catalog.error,retry:catalog.refetch};
}

function ManagerQuestion() {
  const { can } = useSession();
  const { t } = useLocale();
  return can('kb.read') ? <Link className="link-btn" to="/kb/questions"><MessageCircle size={16} aria-hidden />{t('Написать менеджеру','Yöneticiye yaz')}</Link> : null;
}

function ProductAmount({item,size}:{item:Product;size?:string}) {
  const { t,language } = useLocale();
  if (item.supply_mode==='contractor') return t('Изготовление на заказ','Özel üretim');
  if (item.supply_mode==='network') return t('Склад сети','Ağ deposu');
  const amount=openingQuantity(item,size ?? '1',language);
  if (!amount) return t('Уточнить количество','Miktarı netleştirin');
  if (size || !item.unit) return amount;
  return amount + (item.fixed ? t(' на точку',' / şube') : t(' на сотрудника',' / çalışan'));
}

function ProductInfo({item, size, checked, onCheck, busy, link}: {
  link?: LinkProps;
  item: Product; size?: string; checked?: boolean; onCheck?: (value:boolean)=>void; busy?:boolean;
}) {
  const { t } = useLocale();
  const [expanded,setExpanded] = useState(false);
  const panel = useId();
  const contractor = item.supply_mode === 'contractor';
  const network = item.supply_mode === 'network';
  const label = contractor ? t('Готово','Tamamlandı') : t('Заказано / в наличии','Sipariş verildi / hazır');
  const title = <span className="kit-title">
    <strong>{item.name}</strong>
    {(!link || !contractor) && <span><ProductAmount item={item} size={size}/></span>}
  </span>;
  const contacts = contractor ? item.contractor_contacts.split(/\r?\n/)
    .filter(line=>/^WhatsApp\s+\+/i.test(line.trim()))
    .map(line=>openingContact(line.trim().replace(/^WhatsApp\s+/i,''))) : [];
  const chats = [...new Set([...item.links,...contacts].filter(url=>whatsappLink.test(url)))];
  const stores = item.links.filter(url=>!whatsappLink.test(url));
  const hosts = stores.map(link => hostname(link).replace(/^www\./,''));
  return <div className="kit-info">
    <div className="kit-heading">
      {onCheck && <label className="check">
        <input type="checkbox" checked={checked} disabled={busy} onChange={event => onCheck(event.target.checked)}
          aria-label={label + ' · ' + item.name} />
        {!link && <strong>{label}</strong>}
      </label>}
      {link ? <Link className="kit-toggle" {...link}>
        {!contractor && <span className="kit-status" data-checked={checked}>
          {checked ? <CheckCircle2 size={21} aria-hidden /> : <Circle size={21} aria-hidden />}
          <span className="sr-only">{checked ? label : t('Не отмечено','İşaretlenmedi')}</span>
        </span>}
        {title}<ChevronRight size={18} aria-hidden /></Link> :
        onCheck ? null :
        <button type="button" className="kit-toggle" aria-expanded={expanded} aria-controls={panel}
        onClick={() => setExpanded(open => !open)}>
          {title}<ChevronDown size={18} aria-hidden />
        </button>}
    </div>
    {!link && <div className="kit-details" id={panel} hidden={!onCheck && !expanded}>
      {chats.map((url,index) =>
        <a key={url} className={`btn btn-block kit-whatsapp${index===0 ? ' btn-primary' : ''}`} href={url} target="_blank" rel="noopener noreferrer">
          <MessageCircle size={18} aria-hidden />
          <span>{t('Написать в WhatsApp','WhatsApp’tan yaz')}{chats.length>1 && ' · '+(index+1)}</span>
        </a>)}
      {contractor && !!stores.length && <strong>{t('Материалы для подрядчика','Yüklenici için dosyalar')}</strong>}
      {!contractor && !network && !item.links.length && <p>{t('Ссылок на магазины пока нет.', 'Henüz mağaza bağlantısı yok.')}</p>}
      {!!stores.length && <div className="kit-links">{stores.map((link,index) =>
        <a key={index} href={link} target="_blank" rel="noopener noreferrer"
          className={onCheck ? `btn btn-block${!chats.length && !contractor && !network && index===0 ? ' btn-primary' : ''}` : undefined}>
          <span>{onCheck && !contractor && t('Открыть товар · ','Ürünü aç · ')}
            {hosts[index]}{hosts.filter(h => h === hosts[index]).length > 1 && ' · ' + (index + 1)}</span>
          <ExternalLink size={16} aria-hidden />
          <span className="sr-only">{contractor ? t('Открыть материал в новой вкладке','Dosyayı yeni sekmede aç') : t('Открыть товар в новой вкладке', 'Ürünü yeni sekmede aç')}</span>
        </a>)}</div>}
      {contractor && item.description && <strong>{t('Как заказать','Nasıl sipariş verilir')}</strong>}
      {network && onCheck ? <FilmOrderGuide description={item.description} /> : item.description && <p>{item.description}</p>}
      {contractor && item.contractor_contacts && <details className="kit-help" open={!chats.length}>
        <summary>{t('Контакты подрядчика','Yüklenici iletişim bilgileri')}<ChevronDown size={18} aria-hidden /></summary>
        <p>{item.contractor_contacts}</p>
      </details>}
      {contractor && onCheck && !item.contractor_contacts && !chats.length &&
        <p>{t('Контакты можно запросить у менеджера.', 'İletişim bilgilerini yöneticinizden isteyebilirsiniz.')}</p>}
    </div>}
  </div>;
}

type Scope = { partner:string; request:string | null; cycle:number };

function ProductRow({item, size, scope, preview, link}: { link?:LinkProps; item:Product; size?:string; scope:Scope; preview:boolean}) {
  const { t } = useLocale();
  const client = useQueryClient();
  const {partner,request,cycle} = scope;
  const [optimistic,setOptimistic] = useState<boolean | null>(null);
  const mark = useMutation({
    networkMode: 'always',
    mutationFn: (checked:boolean) => command('opening_product_mark',{
      partner,request,cycle,product:item.id,revision:item.state_revision,state:checked ? 'ready' : 'needed',
    }),
    onSettled: async () => {
      await client.invalidateQueries({queryKey: [...key,partner,request,cycle]});
      setOptimistic(null);
    },
  });
  const checked = optimistic ?? productChecked(item);
  const readOnly = preview || (link && item.supply_mode!=='contractor');
  return <div className="kit-row">
    <ProductInfo item={item} link={link} size={size} checked={checked} busy={optimistic !== null}
      onCheck={readOnly ? undefined : value => { setOptimistic(value); mark.mutate(value); }} />
    {preview && <strong>{checked ? (item.supply_mode==='contractor' ? t('Готово','Hazır') :
      t('Заказано / в наличии','Sipariş verildi / hazır')) :
      item.supply_mode === 'purchase' ? t('Нужно купить','Alınacak') : t('Не готово','Hazır değil')}</strong>}
    <ActionError error={mark.error} />
  </div>;
}

type ProductsProps = {partner: string; project: Launch | Opening} &
  ({preview:true; pages?:never} | {pages:OpeningPages; preview?:false});

export function ProjectContractors({partner,project,preview=false,pages,stageTitle}: ProductsProps & {stageTitle?:string}) {
  const { t } = useLocale();
  const request = 'id' in project ? project.id : null;
  const cycle = project.cycle ?? 0;
  const query = useProducts(partner,request,cycle);
  const scope = {partner,request,cycle};
  if (pages?.product) return <div className="kit kit-page">
    <button type="button" className="link-btn" id="opening-back" onClick={pages.back}>
      <ArrowLeft size={18} aria-hidden />{!stageTitle || stageTitle==='Проект и монтаж' ? t('К проекту и монтажу','Proje ve montaja dön') : t('К этапу','Aşamaya dön')}
    </button>
    <DataState query={query}>{({contractors}) => {
      const item = contractors.find(row => row.id === pages.product);
      if (!item) return <p role="status">{t('Карточка недоступна.', 'Kart kullanılamıyor.')}</p>;
      const point = 'id' in project ? [project.city,project.place].filter(Boolean).join(' · ') : '';
      return <>
        <PageHeader title={item.name} sub={point || undefined} />
        <Card className="kit-item"><ProductRow key={item.id} item={item} scope={scope} preview={false} /></Card>
        <ManagerQuestion />
      </>;
    }}</DataState>
  </div>;
  return <DataState query={query}>{({contractors}) => contractors.length ? (
    <section className="kit kit-group kit-contractors">
      <h4>{t('Подрядчики','Yükleniciler')}
        {pages && <span>{progressOf(contractors).ready}{t(' из ','/')}{contractors.length}</span>}
      </h4>
      {contractors.map(item => <ProductRow key={item.id} item={item} scope={scope} preview={preview} link={pages?.link(item.id,'island')} />)}
    </section>
  ) : null}</DataState>;
}

export function OpeningProducts({partner,project,preview=false,pages}: ProductsProps) {
  const { t } = useLocale();
  const client = useQueryClient();
  const request = 'id' in project ? project.id : null;
  const cycle = project.cycle ?? 0;
  const query = useProducts(partner,request,cycle);
  const saved = project.plan?.shift_size ?? '1';
  const revision = project.plan?.shift_revision ?? 0;
  const [draft,setDraft] = useState<{value:string; revision:number} | null>(null);
  const shift = useMutation({
    networkMode:'always',
    mutationFn: ({size,revision}:{size:string;revision:number}) =>
      command('opening_shift_set',{partner,request,cycle,revision,size}),
    onSettled: async () => {
      await client.invalidateQueries({queryKey:request ? openingKey(partner) : ['partner-launch',partner]});
      setDraft(null);
    },
  });
  const input = draft?.value ?? saved;
  const valid = positiveInteger(input);
  const size = valid ? input : saved;
  const commit = (value:string) => {
    if (shift.isPending || !positiveInteger(value)) return;
    if (value === saved) { setDraft(null); return; }
    const original = draft?.revision ?? revision;
    setDraft({value,revision:original});
    shift.mutate({size:value,revision:original});
  };
  const label = t('Сотрудников в смене','Vardiyadaki çalışan sayısı');
  const staff = <>
    <div className="kit-staff">
      <strong>{label}</strong>
      {preview ? <strong>{size}</strong> :
        <div className="kit-counter">
          <button type="button" aria-label={t('На одного меньше','Bir azalt')} disabled={shift.isPending || size === '1'}
            onMouseDown={e=>e.preventDefault()} onClick={()=>commit(String(BigInt(size)-1n))}><Minus size={18} /></button>
          <Input aria-label={label} inputMode="numeric" enterKeyHint="done" value={input} aria-invalid={!valid}
            readOnly={shift.isPending} onFocus={e=>e.currentTarget.select()}
            onChange={e=>setDraft({value:e.target.value,revision:draft?.revision ?? revision})}
            onBlur={()=>{ if (draft) commit(input); }}
            onKeyDown={e=>{ if (e.key==='Enter') { e.preventDefault(); e.currentTarget.blur(); }
              if (e.key==='Escape') setDraft(null); }} />
          <button type="button" aria-label={t('На одного больше','Bir artır')} disabled={shift.isPending}
            onMouseDown={e=>e.preventDefault()} onClick={()=>commit(String(BigInt(size)+1n))}><Plus size={18} /></button>
        </div>}
    </div>
    {!valid && <p role="alert">{t('Введите целое число от 1.', '1 veya daha büyük bir tam sayı girin.')}</p>}
    <ActionError error={shift.error} />
  </>;
  const other = t('Без категории','Kategorisiz');
  const scope = {partner,request,cycle};
  const progress = (rows:Product[]) => {
    const {ready} = progressOf(rows);
    return <div className="kit-progress" role="status">{t(`Заказано / в наличии · ${ready} из ${rows.length}`,`Sipariş verildi / hazır · ${ready}/${rows.length}`)}</div>;
  };

  if (pages?.product) return <div className="kit kit-page">
    <button type="button" className="link-btn" id="opening-back" onClick={pages.back}>
      <ArrowLeft size={18} aria-hidden />
      {t('К товарам','Ürünlere dön')}
    </button>
    <DataState query={query}>{catalog => {
      const item = catalog.items.find(row => row.id === pages.product);
      if (!item || (pages.category && (item.category_id ?? 'other') !== pages.category))
        return <p role="status">{t('Товара больше нет в этом списке.', 'Ürün artık bu listede değil.')}</p>;
      const point = 'id' in project ? [project.city,project.place].filter(Boolean).join(' · ') : '';
      return <>
        <PageHeader title={item.name} sub={<><ProductAmount item={item} size={size}/>{point && ' · '+point}</>} />
        <Card className="kit-item"><ProductRow key={item.id} item={item} scope={scope} size={size} preview={false} /></Card>
        {item.supply_mode==='network' && <ManagerQuestion />}
      </>;
    }}</DataState>
  </div>;

  return <div className="kit">
    {staff}
    <DataState query={query}>{catalog => {
      if (!catalog.items.length) return <p>{t('Менеджер ещё не добавил товары для закупки.', 'Yönetici henüz ürün eklemedi.')}</p>;
      return <>
        {preview && progress(catalog.items)}
        {pages ? <div className="kit-list">{progress(catalog.items)}{groupProducts(catalog).flatMap(group=>group.rows).map(item =>
          <ProductRow key={item.id} item={item} scope={scope} size={size} preview={false} link={pages.link(item.id,'purchase')} />
        )}</div> : groupProducts(catalog).map(({category,rows}) => {
          const id = category?.id ?? 'other';
          const name = category?.name ?? other;
          const {ready} = progressOf(rows);
          return <section className="kit-group" key={id}>
            <h4>{name}<span>{ready} / {rows.length}</span></h4>
            {rows.map(item => <ProductRow key={item.id} item={item} scope={scope} size={size} preview={preview} />)}
          </section>;
        })}
      </>;
    }}</DataState>
  </div>;
}

function ProductEditor({item,categories,onClose}: {item:Draft;categories:Category[];onClose:()=>void}) {
  const contractor = item.supply_mode === 'contractor';
  const network = item.supply_mode === 'network';
  const [contacts,setContacts] = useState(item.contractor_contacts);
  const [category,setCategory] = useState(item.category_id);
  const missing = category!==null && !categories.some(c=>c.id===category);
  const client = useQueryClient();
  const [name,setName] = useState(item.name);
  const [description,setDescription] = useState(item.description);
  const [quantity,setQuantity] = useState(item.quantity);
  const [unit,setUnit] = useState(item.unit);
  const [fixed,setFixed] = useState(item.fixed);
  const badQuantity = unit !== null && !positiveInteger(quantity);
  const [urls,setUrls] = useState(item.links.join('\n'));
  const [archived,setArchived] = useState(item.archived);
  const links = [...new Set(urls.split('\n').map(openingContact).filter(Boolean))];
  const dirty = contacts !== item.contractor_contacts || category !== item.category_id || description !== item.description || unit !== item.unit || fixed !== item.fixed || name !== item.name || quantity !== item.quantity || urls !== item.links.join('\n') || archived !== item.archived;
  const needsLink = !contractor && !network && (!item.revision || item.links.length > 0);
  const invalid = links.some(url => !hostname(url) || !/^https:\/\/([a-z0-9-]+\.)+[a-z]{2,63}\/[^\s\\]+$/i.test(url)
    || /(^|\.)moysklad\.ru$/i.test(hostname(url)) || url.length > 2048
    || (hostname(url)==='wa.me' && !whatsappLink.test(url)));
  const save = useMutation({
    networkMode: 'always',
    mutationFn: () => {
      const fields = {id:item.id,revision:item.revision,name,links,archived,description,category};
      return contractor ? command('opening_contractor_save',{...fields,contacts}) :
        command('opening_catalog_save',{...fields,quantity,unit,fixed});
    },
    onSuccess: onClose,
    onSettled: () => client.invalidateQueries({queryKey:key}),
  });
  return <ConfirmDialog open title={contractor || network ? 'Изменить карточку' : item.revision ? 'Изменить товар' : 'Добавить товар'} confirmLabel="Сохранить"
    disabled={!dirty || missing || (!archived && !description.trim()) || badQuantity || !name.trim() || invalid || (needsLink && !links.length) || links.length>10}
    onConfirm={() => save.mutate()} busy={save.isPending} error={save.error} onClose={onClose} dirty={dirty}>
    <div className="stack">
      <Field label={contractor || network ? 'Название' : 'Название товара'} required>{id => <Input id={id} maxLength={150} value={name} onChange={e=>setName(e.target.value)} />}</Field>
      {!contractor && <Field label="Категория" error={missing ? 'Категория удалена. Выберите другую.' : null}>{id =>
        <Select id={id} value={category ?? ''} onChange={e=>setCategory(e.target.value || null)}>
          {missing && <option value={category!} disabled>Категория удалена</option>}
          {categories.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}
          <option value="">Без категории</option>
        </Select>}
      </Field>}
      {!contractor && !network && <div className="kit-quantity">
        <Field label={fixed ? 'На точку' : 'На сотрудника'} required={!!unit}
          error={badQuantity && quantity ? 'Укажите целое число от 1' : null}>
          {id => <Input id={id} inputMode={unit ? 'numeric' : 'text'} maxLength={60} value={quantity} onChange={e=>setQuantity(e.target.value)} />}
        </Field>
        <Field label="Единица">{id => <Select id={id} value={unit ?? ''} onChange={e=>{
          const next = e.target.value as Unit | '';
          setUnit(next || null);
          if (!next) setFixed(true);
        }}>
          {item.unit === null && <option value="">Как в тексте</option>}
          <option value="piece">Штуки</option><option value="set">Комплекты</option><option value="pack">Упаковки</option>
        </Select>}</Field>
      </div>}
      {unit && <Checkbox label="Не зависит от количества сотрудников" checked={fixed} onChange={setFixed} />}
      {contractor && <Field label="Контакты подрядчика" hint="Контакты видны всем франчайзи в подготовке. Для кнопки чата укажите на отдельной строке WhatsApp и номер с кодом страны (+) через пробел.">
        {(id,describedBy) => <Textarea id={id} aria-describedby={describedBy} rows={2} maxLength={500}
          value={contacts} onChange={event=>setContacts(event.target.value)} />}
      </Field>}
      {!network && <Field label={contractor ? 'Ссылки на материалы' : 'Где купить'} required={needsLink}
        hint={contractor ? 'До 10 ссылок на материалы или номеров WhatsApp с кодом страны (+), по одному на строку. Их увидят франчайзи в подготовке.' :
          'До 10 ссылок на товар или рабочих номеров WhatsApp с кодом страны (+), по одному на строку. Их увидят все франчайзи в подготовке.'}
        error={invalid ? 'Укажите публичную HTTPS-ссылку или номер WhatsApp с кодом страны (+). Личный магазин МойСклад добавляется в карточке партнёра.' : links.length>10 ? 'Оставьте до 10 ссылок.' : null}>
        {(id,describedBy) => <Textarea id={id} aria-describedby={describedBy} rows={2} value={urls} onChange={e=>setUrls(e.target.value)} />}
      </Field>}
      <Field label={contractor || network ? 'Как действовать' : 'Краткое описание'} required={!archived}>
        {id => <Textarea id={id} rows={3} maxLength={500} placeholder={contractor || network ? 'Что нужно сделать франчайзи' : 'Для чего нужен товар и что проверить при покупке'}
          value={description} onChange={event=>setDescription(event.target.value)} />}
      </Field>
      {!!item.revision && <Checkbox label="Убрать в архив для всех точек" checked={archived} onChange={setArchived} />}
    </div>
  </ConfirmDialog>;
}

export function ProjectCatalog() {
  const query = useProducts(null,null,null);
  const [draft,setDraft] = useState<Draft | null>(null);
  return <>
    <p className="faint">Инструкции, контакты и материалы для всех открывающихся точек.</p>
    <DataState query={query}>{({contractors}) => <>
      <div className="kit">{contractors.map(item => <div key={item.id} className="kit-row">
        <ProductInfo item={item} />
        {item.archived && <span className="kit-progress">В архиве</span>}
        <Button size="sm" onClick={()=>setDraft(item)}>Изменить</Button>
      </div>)}</div>
      {draft && <ProductEditor item={draft} categories={[]} onClose={()=>setDraft(null)} />}
    </>}</DataState>
  </>;
}

export function ProductCatalog() {
  const query = useProducts(null,null,null);
  const [draft,setDraft] = useState<Draft | null>(null);
  const [archive,setArchive] = useState(false);
  const [ordering,setOrdering] = useState(false);
  return <>
    {ordering && <h3>Категории и порядок</h3>}
    <p className="faint">{ordering ? 'Стрелки меняют порядок сразу. Чтобы перенести товар, нажмите карандаш и выберите категорию.'
      : 'Общий для всех открытий. Если заменить ссылку, отметки франчайзи сохранятся.'}</p>
    <DataState query={query}>{catalog => {
      const shown = {...catalog,items:catalog.items.filter(i=>i.archived===archive)};
      return <>
        {ordering ? <CatalogOrder catalog={shown} onEdit={setDraft} onDone={()=>setOrdering(false)} /> : <>
          <div className="inbox-tools">
            <Button variant="primary" onClick={()=>setDraft({id:crypto.randomUUID(),revision:0,name:'',description:'',supply_mode:'purchase',contractor_contacts:'',
              category_id:catalog.categories[0]?.id ?? null,quantity:'1',unit:'piece',fixed:false,links:[],archived:false})}>
              <Plus size={16} aria-hidden />Добавить товар
            </Button>
            <Button onClick={()=>{setArchive(false); setOrdering(true);}}>
              <ListOrdered size={17} aria-hidden />Категории и порядок
            </Button>
            <Checkbox label="Архив" checked={archive} onChange={setArchive} />
          </div>
          {!shown.items.length && <p>{archive ? 'Архив пуст.' : 'В списке пока нет товаров.'}</p>}
          <div className="kit">{groupProducts(shown).map(({category,rows}) =>
            <section className="kit-group" key={category?.id ?? 'other'}>
              <h4>{category?.name ?? 'Без категории'}<span>{rows.length}</span></h4>
              {rows.map(item => <div key={item.id} className="kit-row">
                <ProductInfo item={item} />
                {item.supply_mode === 'purchase' && !item.links.length && <span className="kit-progress">Нет ссылок</span>}
                <Button size="sm" onClick={()=>setDraft(item)}>Изменить</Button>
              </div>)}
            </section>)}</div>
        </>}
        {draft && <ProductEditor item={draft} categories={catalog.categories} onClose={()=>setDraft(null)} />}
      </>;
    }}</DataState>
  </>;
}
