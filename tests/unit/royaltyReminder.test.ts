import { expect, it, vi } from 'vitest';
// @ts-expect-error — серверный модуль на JS
import { syncReminders } from '../../scripts/royalty-reminder.mjs';

const link = { partnerId: crypto.randomUUID(), leaderId: 9002 };
const config = { login: 'test', password: 'fixture', links: [link] };
const login = { value: { result: 1, isSuccess: true, resultObject: { role: 'moderator', token: 'fixture' } } };
const leader = { id: 9002, canSetRoyaltyReminder: true, royaltyReminderEnabled: false };
const db = { query: async () => ({ rows: [{ enabled: true }] }) };

it('5.6 — пустой список, повтор и неверные ID отклоняются до входа', async () => {
  const request = vi.fn();
  for (const links of [[], [link,link], [link,{...link,partnerId:crypto.randomUUID()}],
    [link,{...link,leaderId:9004}], [{...link,leaderId:0}], [{...link,leaderId:'9002'}]]) {
    await expect(syncReminders(db,{...config,links},{apply:true,request})).rejects.toThrow();
  }
  expect(request).not.toHaveBeenCalled();
});

it('5.6 — HTTP 200 с ошибкой входа или без роли модератора не даёт доступ', async () => {
  for (const data of [{value:{result:-1,isSuccess:false}},
    {value:{...login.value,resultObject:{role:'leader',token:'fixture'}}}]) {
    const request = vi.fn(async () => Response.json(data));
    await expect(syncReminders(db,config,{apply:true,request})).rejects.toThrow('Moderator');
    expect(request).toHaveBeenCalledTimes(1);
  }
});

it('5.6 — неполный ответ, неоднозначный ID, запрет или неизвестный флаг исключают PUT', async () => {
  for (const value of [[],[leader,leader],[{...leader,canSetRoyaltyReminder:false}],
    [{...leader,royaltyReminderEnabled:null}],[{...leader,id:9003}]]) {
    const request = vi.fn().mockResolvedValueOnce(Response.json(login)).mockResolvedValueOnce(Response.json({value}));
    await expect(syncReminders(db,config,{apply:true,request})).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(2);
  }
});

it('5.6 — неопределённый долг сохраняет включённый флаг', async () => {
  const request = vi.fn().mockResolvedValueOnce(Response.json(login))
    .mockResolvedValueOnce(Response.json({value:[{...leader,royaltyReminderEnabled:true}]}));
  const unknown = { query: async () => ({ rows: [] }) };
  expect(await syncReminders(unknown,config,{apply:true,request})).toMatchObject({review:1,disable:0});
  expect(request).toHaveBeenCalledTimes(2);
});

it('5.6 — ошибка записи и несовпадение при повторном чтении не считаются успехом', async () => {
  for (const reply of [new Response(null,{status:403}), new Response(null,{status:503}),
    Response.json({enabled:false}), Response.json({enabled:true})]) {
    const request = vi.fn().mockResolvedValueOnce(Response.json(login))
      .mockResolvedValueOnce(Response.json({value:[leader]})).mockResolvedValueOnce(reply)
      .mockResolvedValueOnce(Response.json({value:[leader]}));
    await expect(syncReminders(db,config,{apply:true,request})).rejects.toThrow();
    expect(request.mock.calls.filter(([,init]) => init.method==='PUT')).toHaveLength(1);
  }
});
