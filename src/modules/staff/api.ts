import type { NamedPay } from './PaySchemes';
import type { PayPolicy, ShiftPolicy } from './Motivation';
import { captureSession, command } from '../../platform/backend';
import { operationKey } from '../../platform/operation';
import { sendOrQueue } from '../../platform/outbox';

type PointShiftPolicy = ShiftPolicy & {
  point_pay?: { location_id: string; effective_from: string; scheme_id: string; scheme_version: number };
  point_pay_error?: 'automatic_fallback_mismatch';
};

export interface Shift { counts_as_exit?: boolean; revision: number; id: string; location_id: string; location_name?: string; day: string; status: 'open' | 'closed'; opened_at: string; closed_at: string | null;
  pay_policy?: PointShiftPolicy | null; cash_minor: number; card_minor: number; total_minor: number; return_minor?: number; comment: string | null; rate_bp: number | null; shift_fee_minor: number | null; earned_minor: number | null }
export interface StaffHomeData {
  pay_policy?: ShiftPolicy | null; use_partner_motivation?: boolean; month: string; rate_bp: number; shift_fee_minor: number; partner_name: string; currency: string;
  today?: string;
  open_shift: (Shift & { location_name: string; currency: string }) | null;
  locations: { location_id: string; location_name: string; currency: string; today: string;
    missing_count?: number; missing_periods?: { from: string; until: string }[]; recent_corrections?: Shift[];
    opened_on?: string | null; awaiting_opening_date?: boolean; days_off?: string[];
    my_today: Shift | null; my_yesterday?: Shift | null; pay_today?: PointShiftPolicy; pay_yesterday?: PointShiftPolicy }[];
  month_earned_minor: number; month_revenue_minor: number; month_shifts: number;
  shifts: Shift[];
}
export type StaffPosition = 'trainee' | 'sales_manager' | 'manager';
export interface StaffAccess { view_staff: boolean; create_staff: boolean; procurement: boolean; manage_pay?: boolean }
export type CustomShiftPay = PayPolicy & { name: string };

export interface StaffLocationPay {
  enabled: boolean;
  revision: number;
  today: string;
  effective_from: string | null;
  scheduled: { effective_from: string; enabled: boolean }[];
}

interface LocationPayAssignment {
  policy: NamedPay | null;
  scheme_id: string | null;
  scheme_version: number | null;
}

export interface LocationPayPolicy extends LocationPayAssignment {
  location_id: string;
  location_name: string;
  currency: string;
  today: string;
  revision: number;
  effective_from: string | null;
  scheduled: (LocationPayAssignment & { effective_from: string })[];
}

export interface PayrollShift {
  counts_as_exit?: boolean;
  id: string; day: string; location_name: string; timezone?: string; total_minor: number; earned_minor: number | null;
  opened_at: string; closed_at: string; submitted_without_open?: boolean;
  cash_minor: number; card_minor: number; return_minor?: number; revision: number; can_correct?: boolean;
}

export interface StaffRow {
  pay_revision?: number; pay_effective_from?: string | null;
  location_pay?: StaffLocationPay;
  pay_current_common?: boolean; pay_current_trainee_floor?: number | null;
  pay_scheduled?: { effective_from: string; label: string; name?:string|null; common?:boolean }[]; pay_policy?: ShiftPolicy | null;
  can_manage?: boolean; can_edit_pay?: boolean; is_manager?: boolean;
  position?: StaffPosition;
  access?: StaffAccess & { legacy_staff_management?: boolean };
  custom_pay?: NamedPay | null;
  employee_kind?: 'employee'|'trainee'; internship_from?:string|null; internship_until?:string|null; internship_floor_minor?:number; learning_enabled?:boolean;
  internship_completed?: boolean | null;
  user_id: string; full_name: string; phone: string; active: boolean; use_partner_motivation?: boolean; location_ids: string[]; location_names: string[];
  rate_bp: number; shift_fee_minor: number; open_shift: { id: string; location_name: string; opened_at: string } | null;
  month_shifts: number; month_revenue_minor: number; month_earned_minor: number;
  shifts: PayrollShift[];
}
export interface CloseResult { shift: Shift; month_earned_minor: number; month_shifts: number; currency: string }

export const staffHome = (month: string | null) => command<StaffHomeData>('staff_home', { month });
export const shiftSubmit = async (userId: string, location: string, day: string, cash: string, card: string, comment: string | null) => {
  const args = { location, day, cash, card, comment };
  const receipt = await operationKey(userId, 'shift_submit', args);
  const result = await sendOrQueue<CloseResult>(userId, 'shift_submit', { ...args, operation: receipt.id });
  receipt.complete();
  return result;
};
export const shiftClose = async (userId: string, shift: string, cash: string, card: string, comment: string | null, expected_revision: number) => {
  const args = { shift, cash, card, comment, expected_revision };
  const receipt = await operationKey(userId, 'shift_close_versioned', args);
  const result = await sendOrQueue<CloseResult>(userId, 'shift_close_versioned', { ...args, operation: receipt.id });
  receipt.complete();
  return result;
};
export async function staffShiftCorrect(userId: string, shift: PayrollShift, cash: string, card: string, reason: string) {
  const args = { shift: shift.id, cash, card, expected_revision: shift.revision, reason: reason.trim() };
  const actor = await captureSession(userId);
  const receipt = await operationKey(userId, 'staff_shift_correct', args);
  await command('staff_shift_correct', { ...args, operation: receipt.id }, { accessToken: actor.access_token });
  receipt.complete();
}

export const shiftCancel = (shift: string) => command('shift_cancel', { shift });

export const staffList = (partner: string, month: string) => command<StaffRow[]>('staff_list', { partner, month });
export const locationPayPolicies = (partner: string) => command<LocationPayPolicy[]>('location_pay_policy_list', { partner });
export const locationPaySet = (args: { location: string; scheme: string | null; scheme_version: number | null;
  effective_from: string | null; expected_revision: number }) => command('location_pay_policy_set', args);
export const staffLocationPaySet = (args: { partner: string; user: string; enabled: boolean;
  effective_from: string | null; expected_revision: number }) => command('staff_location_pay_set', args);
export const staffPaySave = (a: { partner: string; user: string; rate_bp: number; shift_fee: number | string;
  use_partner: boolean; custom_pay: NamedPay | null; pay_effective_from: string | null;
  expected_pay_revision: number; internship_floor_minor: number | string | null }) =>
  command('staff_pay_save', a);
export const staffCreate = (a: { partner: string; full_name: string; phone: string; password: string; locations: string[]; rate_bp: number; shift_fee: string }) =>
  command<string>('staff_create', a);
export const staffUpdate = (a: { user: string; full_name: string; locations: string[]; rate_bp: number; shift_fee: string }) => command('staff_update', a);
export const staffSetActive = (user: string, active: boolean) => command('staff_set_active', { user, active });
export const userSetPassword = (user: string, password: string) => command('user_set_password', { user, password });

/** Телефон «+7 900 000-00-11» → цифры логина (так же, как app_private.phone_digits в базе). */
export function phoneDigits(phone: string): string {
  const d = phone.replace(/\D/g, '');
  if (/^8\d{10}$/.test(d)) return `7${d.slice(1)}`;
  if (/^9\d{9}$/.test(d)) return `7${d}`;
  return d;
}
export const staffEmail = (phone: string) => `${phoneDigits(phone)}@staff.bron.local`;
export const formatPhone = (digits: string) => (!/^\d+$/.test(digits) ? digits : /^7\d{10}$/.test(digits) ? `+7 ${digits.slice(1, 4)} ${digits.slice(4, 7)}-${digits.slice(7, 9)}-${digits.slice(9)}` : `+${digits}`);
export const pctBp = (bp: number) => `${(bp / 100).toLocaleString('ru-RU')} %`;

/** Короткое случайное имя и двузначное число. */
export function randomPassword() {
  const consonants = 'bcdfghjkmnprstvwz';
  const vowels = 'aeiou';
  const random = crypto.getRandomValues(new Uint32Array(7));
  const name = Array.from({ length: 3 }, (_, i) =>
    consonants[random[i * 2] % consonants.length] + vowels[random[i * 2 + 1] % vowels.length]).join('');
  const suffix = 10 + random[6] % 90;
  return `${name[0].toUpperCase()}${name.slice(1)}${suffix}`;
}
