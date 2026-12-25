import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Pencil, Plus, Trash2 } from 'lucide-react';
import { command } from '../../platform/backend';
import { ActionError, Button, ConfirmDialog, Field, Input } from '../../ui';

export type Category = { id:string; name:string; revision:number };
type Position = { id:string; name:string; category_id:string | null; sort_order:number };
export type Catalog<T extends Position> = { categories:Category[]; items:T[] };
export const catalogKey = ['opening-products'];

export function groupProducts<T extends Position>({categories,items}:Catalog<T>, includeEmpty=false) {
  const groups = categories.map(category => ({category,rows:[] as T[]}));
  const byId = new Map(groups.map(g => [g.category.id,g.rows]));
  const other: T[] = [];
  for (const item of items) {
    const rows = item.category_id ? byId.get(item.category_id) : undefined;
    (rows ?? other).push(item);
  }
  return [...groups,{category:null,rows:other}]
    .filter(g => g.rows.length || (g.category && includeEmpty))
    .map(g => ({category:g.category,rows:g.rows.sort((a,b) => a.sort_order-b.sort_order)}));
}

function CategoryEditor({item,onClose}:{item:Category;onClose:()=>void}) {
  const [name,setName] = useState(item.name);
  const [remove,setRemove] = useState(false);
  const client = useQueryClient();
  const save = useMutation({
    networkMode:'always',
    mutationFn:()=>command('opening_category_save',{
      id:item.id,revision:item.revision,name:remove ? item.name : name.trim(),remove,
    }),
    onSuccess:onClose,
    onSettled:()=>client.invalidateQueries({queryKey:catalogKey}),
  });
  return <ConfirmDialog open title={remove ? 'Удалить категорию?' : item.revision ? 'Изменить категорию' : 'Добавить категорию'}
    confirmLabel={remove ? 'Удалить категорию' : 'Сохранить'} danger={remove} busy={save.isPending} error={save.error}
    disabled={!remove && (!name.trim() || name.trim()===item.name)} dirty={!remove && name!==item.name}
    onConfirm={()=>save.mutate()} onClose={onClose} onBack={remove ? ()=>setRemove(false) : undefined}>
    {remove ? <p className="kit-warning">Товары из «{item.name}» перейдут в «Без категории». Ссылки и отметки франчайзи сохранятся.</p> :
      <div className="stack">
        <Field label="Название категории" required>{id=><Input id={id} value={name} maxLength={80}
          onChange={event=>setName(event.target.value)} />}</Field>
        {!!item.revision && <Button variant="ghost" disabled={save.isPending} onClick={()=>{ save.reset(); setRemove(true); }}>
          <Trash2 size={16} aria-hidden />Удалить категорию</Button>}
      </div>}
  </ConfirmDialog>;
}

type Move = { kind:'category'|'product'; category:string|null; before:string[]; id:string; step:number };

export function CatalogOrder<T extends Position>({catalog,onEdit,onDone}:{
  catalog:Catalog<T>; onEdit:(item:T)=>void; onDone:()=>void;
}) {
  const [draft,setDraft] = useState<Category|null>(null);
  const client = useQueryClient();
  const move = useMutation({
    networkMode:'always',
    mutationFn:({kind,category,before,id,step}:Move)=>command('opening_catalog_move',{kind,category,before,id,step}),
    onSettled:()=>client.invalidateQueries({queryKey:catalogKey}),
  });
  function arrows(rows:{id:string;name:string}[], index:number, group?:string|null) {
    const {id,name} = rows[index];
    const change = (step:number)=>move.mutate({
      kind:group===undefined?'category':'product', category:group??null, before:rows.map(r=>r.id), id, step,
    });
    return <>
      <Button size="sm" disabled={move.isPending || !index} aria-label={'Выше · '+name}
        onClick={()=>change(-1)}><ArrowUp size={17} aria-hidden /></Button>
      <Button size="sm" disabled={move.isPending || index===rows.length-1} aria-label={'Ниже · '+name}
        onClick={()=>change(1)}><ArrowDown size={17} aria-hidden /></Button>
    </>;
  }
  return <>
    <div className="inbox-tools">
      <Button onClick={()=>setDraft({id:crypto.randomUUID(),name:'',revision:0})}>
        <Plus size={16} aria-hidden />Добавить категорию</Button>
      <Button variant="primary" onClick={onDone} disabled={move.isPending}>Готово</Button>
    </div>
    <ActionError error={move.error} />
    <div className="kit kit-order">
      {groupProducts(catalog,true).map(({category,rows},index)=>
        <section key={category?.id ?? 'other'} className="kit-group">
          <div className="kit-order-row kit-order-header">
            <strong>{category?.name ?? 'Без категории'}</strong>
            {category && <div className="kit-controls">
              <Button size="sm" aria-label={'Изменить категорию · '+category.name} onClick={()=>setDraft(category)}>
                <Pencil size={15} aria-hidden /></Button>
              {arrows(catalog.categories,index)}
            </div>}
          </div>
          {!rows.length && <p className="faint">Пока нет товаров</p>}
          {rows.map((item,i)=><div className="kit-order-row" key={item.id}>
            <span>{item.name}</span>
            <div className="kit-controls">
              <Button size="sm" aria-label={'Изменить товар · '+item.name} onClick={()=>onEdit(item)}>
                <Pencil size={15} aria-hidden /></Button>
              {arrows(rows,i,category?.id ?? null)}
            </div>
          </div>)}
        </section>)}
    </div>
    {draft && <CategoryEditor item={draft} onClose={()=>setDraft(null)} />}
  </>;
}
