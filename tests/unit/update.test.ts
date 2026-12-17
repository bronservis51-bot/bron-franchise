import { expect, it, vi } from 'vitest';
vi.mock('../../src/platform/backend',()=>({commandsInFlight:()=>0}));
vi.mock('../../src/platform/offline',()=>({hasPendingLocalWork:vi.fn(async()=>false)}));
import { mayReload } from '../../src/platform/update';
it('only refreshes an idle visible screen without commands, dialogs, editing or local work',()=>{
 const idle={visible:true,commands:0,dialog:false,editing:false,pending:false};
 expect(mayReload(idle)).toBe(true);
 for(const change of [{visible:false},{commands:1},{dialog:true},{editing:true},{pending:true}])expect(mayReload({...idle,...change})).toBe(false);
});

it('shares one upgrade attempt and reports newly pending work before reloading', async () => {
 vi.useFakeTimers();
 let pending = true;
 const pendingUpdates: (() => void)[] = [];
 const update = vi.fn(() => new Promise<void>(resolve => { pendingUpdates.push(resolve); }));
 const finishUpdates = () => { pendingUpdates.splice(0).forEach(resolve => resolve()); };
 const reload = vi.fn();
 const document = {
   activeElement: null,
   visibilityState: 'visible',
   querySelector: () => null,
   querySelectorAll: () => [],
   addEventListener: vi.fn(),
 };
 vi.stubGlobal('document', document);
 vi.stubGlobal('window', { addEventListener: vi.fn() });
 vi.stubGlobal('navigator', { onLine: true, serviceWorker: { register: async () => ({ update }) } });
 vi.stubGlobal('location', { reload });
 vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: vi.fn() });
 vi.stubGlobal('fetch', async () => Response.json({ build: 'test-new-release' }));
 const { hasPendingLocalWork } = await import('../../src/platform/offline');
 const checkPending = vi.mocked(hasPendingLocalWork);
 checkPending.mockImplementation(async () => pending);
 const { onAvailableUpdate, startAppUpdates } = await import('../../src/platform/update');
 let apply: (() => Promise<void>) | null = null;
 const stop = onAvailableUpdate(value => { apply = value; });
 try {
   startAppUpdates();
   await vi.advanceTimersByTimeAsync(0);
   expect(apply).toBeTypeOf('function');
   expect(update).not.toHaveBeenCalled();

   pending = false;
   const first = apply!();
   const repeat = apply!();
   await vi.advanceTimersByTimeAsync(0);
   pending = true;
   finishUpdates();

   const result = await Promise.allSettled([first, repeat]);
   expect(update).toHaveBeenCalledOnce();
   expect(result).toEqual([
     { status: 'rejected', reason: expect.objectContaining({ message: 'Завершите ввод и отправку записей перед обновлением.' }) },
     { status: 'rejected', reason: expect.objectContaining({ message: 'Завершите ввод и отправку записей перед обновлением.' }) },
   ]);
   expect(reload).not.toHaveBeenCalled();

   pending = false;
   const retry = apply!();
   await vi.advanceTimersByTimeAsync(0);
   finishUpdates();
   await retry;
   expect(update).toHaveBeenCalledTimes(2);
   expect(reload).toHaveBeenCalledOnce();
 } finally {
   stop();
   checkPending.mockReset();
   vi.unstubAllGlobals();
   vi.useRealTimers();
 }
});

async function rollbackDevice(loginFilled = false) {
 vi.useFakeTimers();
 vi.resetModules();
 const current = 'test-current-release';
 vi.stubEnv('VITE_BUILD_TIME', current);
 let release = 'test-new-release';
 let pending = !loginFilled;
 let signingIn = false;
 let workingInput = false;
 const loginField = {value: 'test-login', matches: () => true};
 const dataField = {value: 'test-record', matches: () => false};
 const browser = new EventTarget();
 const reload = vi.fn();
 const update = vi.fn(async () => undefined);
 const attempt = vi.fn();
 vi.stubGlobal('document', Object.assign(new EventTarget(), {
   activeElement: loginFilled ? loginField : null,
   visibilityState: 'visible',
   querySelector: (selector: string) => signingIn && selector.includes('form[data-login-form][aria-busy="true"]') ? {} : null,
   querySelectorAll: () => [...(loginFilled ? [loginField] : []), ...(workingInput ? [dataField] : [])],
 }));
 vi.stubGlobal('window', browser);
 vi.stubGlobal('navigator', { onLine: true, serviceWorker: { register: async () => ({ update }) } });
 vi.stubGlobal('location', { reload });
 vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: attempt });
 vi.stubGlobal('fetch', async () => Response.json({ build: release }));
 const { hasPendingLocalWork } = await import('../../src/platform/offline');
 const checkPending = vi.mocked(hasPendingLocalWork);
 checkPending.mockImplementation(async () => pending);
 const { onAvailableUpdate, startAppUpdates } = await import('../../src/platform/update');
 let apply: (() => Promise<void>) | null = null;
 const stop = onAvailableUpdate(value => { apply = value; });
 startAppUpdates();
 await vi.advanceTimersByTimeAsync(0);
 return {
   get apply() { return apply; }, browser, reload, update, attempt,
   rollback() { release = current; }, unblock() { pending = false; }, block() { pending = true; },
   setSigningIn(value: boolean) { signingIn = value; }, setWorkingInput(value: boolean) { workingInput = value; },
   stop() { stop(); checkPending.mockReset(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers(); },
 };
}

it('allows a user to update with filled login fields after checking for work and active sign-in', async () => {
 const device = await rollbackDevice(true);
 try {
   const apply = device.apply!;
   expect(apply).toBeTypeOf('function');
   expect(device.update).not.toHaveBeenCalled();
   expect(device.reload).not.toHaveBeenCalled();

   device.setSigningIn(true);
   await expect(apply()).rejects.toThrow('Завершите ввод');
   device.setSigningIn(false);
   device.setWorkingInput(true);
   await expect(apply()).rejects.toThrow('Завершите ввод');
   device.setWorkingInput(false);
   device.block();
   await expect(apply()).rejects.toThrow('Завершите ввод');
   expect(device.update).not.toHaveBeenCalled();

   device.unblock();
   await apply();
   expect(device.update).toHaveBeenCalledOnce();
   expect(device.reload).toHaveBeenCalledOnce();
 } finally { device.stop(); }
});

it('clears a pending update when a foreground check finds the open build again', async () => {
 const device = await rollbackDevice();
 try {
   expect(device.apply).toBeTypeOf('function');
   device.rollback();
   await vi.advanceTimersByTimeAsync(30_000);
   device.browser.dispatchEvent(new Event('focus'));
   await vi.advanceTimersByTimeAsync(0);
   expect(device.apply).toBeNull();
   expect(device.reload).not.toHaveBeenCalled();
 } finally { device.stop(); }
});

it('does not update a worker or reload when the advertised build was rolled back before clicking', async () => {
 const device = await rollbackDevice();
 try {
   const apply = device.apply!;
   expect(apply).toBeTypeOf('function');
   device.rollback();
   device.unblock();
   await apply();
   expect(device.apply).toBeNull();
   expect(device.update).not.toHaveBeenCalled();
   expect(device.attempt).not.toHaveBeenCalled();
   expect(device.reload).not.toHaveBeenCalled();
 } finally { device.stop(); }
});

it('restores the worker when the applied update is rolled back during installation', async () => {
 const device = await rollbackDevice();
 try {
   let activeWorker = 'current';
   device.update.mockImplementationOnce(async () => {
     activeWorker = 'new';
     device.rollback();
     device.block();
   }).mockImplementationOnce(async () => { activeWorker = 'current'; });
   device.unblock();
   await device.apply!();
   expect(device.update).toHaveBeenCalledTimes(2);
   expect(activeWorker).toBe('current');
   expect(device.apply).toBeNull();
   expect(device.attempt).not.toHaveBeenCalled();
   expect(device.reload).not.toHaveBeenCalled();
 } finally { device.stop(); }
});

it('retries failed worker reconciliation on the next online check without reloading', async () => {
 const device = await rollbackDevice();
 try {
   device.update.mockImplementationOnce(async () => { device.rollback(); })
     .mockRejectedValueOnce(new Error('network disconnected'));
   device.unblock();
   await device.apply!();
   expect(device.update).toHaveBeenCalledTimes(2);
   device.block();
   await vi.advanceTimersByTimeAsync(30_000);
   device.browser.dispatchEvent(new Event('online'));
   await vi.advanceTimersByTimeAsync(0);
   expect(device.update).toHaveBeenCalledTimes(3);
   expect(device.attempt).not.toHaveBeenCalled();
   expect(device.reload).not.toHaveBeenCalled();
 } finally { device.stop(); }
});
