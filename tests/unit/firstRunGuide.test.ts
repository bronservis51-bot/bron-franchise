import { afterEach, expect, it, vi } from 'vitest';
import { guideSteps, hasSeenFirstRunGuide, markFirstRunGuideSeen } from '../../src/app/FirstRunGuide';

afterEach(() => vi.unstubAllGlobals());

it('remembers dismissal only for the same user and role', () => {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });

  expect(hasSeenFirstRunGuide('first', 'staff')).toBe(false);
  markFirstRunGuideSeen('first', 'staff');
  expect(hasSeenFirstRunGuide('first', 'staff')).toBe(true);
  expect(hasSeenFirstRunGuide('first', 'team')).toBe(false);
  expect(hasSeenFirstRunGuide('second', 'staff')).toBe(false);
});

it('keeps the guide usable if local storage is disabled', () => {
  const unavailable = () => { throw new Error('Storage disabled'); };
  vi.stubGlobal('localStorage', { getItem: unavailable, setItem: unavailable });
  expect(hasSeenFirstRunGuide('user', 'staff')).toBe(false);
  expect(() => markFirstRunGuideSeen('user', 'staff')).not.toThrow();
});

it('2.4 — describes the team and future reports before opening without asking for revenue', () => {
  const can = (permission: string) => ['revenue.read','revenue.enter','staff.manage','team.manage','kb.read'].includes(permission);
  const steps = guideSteps('franchisee', can, false, true);
  expect(steps.map(step => step.target)).toEqual(['nav-home','nav-staff','nav-finance','nav-kb']);
  expect(steps[0].text[0]).toContain('«+»');
  expect(steps[1].title[0]).toBe('Сотрудники');
  expect(steps[2].text[0]).toContain('После открытия');
  expect(guideSteps('franchisee', can, false)[0].id).toBe('revenue');
  expect(guideSteps('franchisee', permission => permission === 'kb.read', false, true).map(step => step.id))
    .toEqual(['opening','knowledge']);
  expect(guideSteps('staff', () => true, false)[0].text[0]).toContain('коллега');
});
