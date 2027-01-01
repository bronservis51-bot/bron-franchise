import type { Colleague, TeamDay } from './ShiftTeam';
import type { PayPolicy, ShiftPolicy } from './Motivation';
import { captureSession, command } from '../../platform/backend';
import { operationKey } from '../../platform/operation';
import { sendOrQueue } from '../../platform/outbox';

type PointShiftPolicy = (ShiftPolicy & {
  point_pay?: { location_id: string; effective_from: string; scheme_id: string | null; scheme_version: number | null };
  point_pay_error?: 'automatic_fallback_mismatch';
}) | { point_pay_error: 'missing_scheme'; additional_point?: boolean };

export interface Shift { shared_till?: boolean; counts_as_exit?: boolean; revision: number; id: string; location_id: string; location_name?: string; day: string; status: 'open' | 'closed'; opened_at: string; closed_at: string | null;
  pay_policy?: PointShiftPolicy | null; cash_minor: number; card_minor: number; total_minor: number; return_minor?: number; comment: string | null; rate_bp: number | null; shift_fee_minor: number | null; earned_minor: number | null }
export interface StaffHomeData {
  month: string; partner_name: string; currency: string;
  today?: string;
  open_shift: (Shift & { location_name: string; currency: string }) | null;
  locations: { location_id: string; location_name: string; currency: string; today: string;
    colleagues?: Colleague[]; team_days?: TeamDay[];
    till_reported?: boolean; till_estimate_minor?: number | null;
    missing_count?: number; missing_periods?: { from: string; until: string }[]; recent_corrections?: Shift[];
    opened_on?: string | null; awaiting_opening_date?: boolean; days_off?: string[];
    my_today: Shift | null; my_yesterday?: Shift | null; pay_today?: PointShiftPolicy; pay_yesterday?: PointShiftPolicy }[];
  month_earned_minor: number; month_revenue_minor: number; month_shifts: number;
  shifts: Shift[];
}
export type StaffPosition = 'trainee' | 'sales_manager' | 'manager';
export interface StaffAccess { view_staff: boolean; create_staff: boolean; procurement: boolean; manage_pay?: boolean }
export type CustomShiftPay = PayPolicy & { name: string };
export type LocationPayTerms = ShiftPolicy & { name: string };

interface LocationPayAssignment {
  policy: LocationPayTerms | null;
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
  terms_since?: string | null;
  scheduled: (LocationPayAssignment & { effective_from: string })[];
}

export interface PayCorrection {
  at: string; author: string; reason: string; before_minor: number | null; after_minor: number; prior_payment: boolean;
}

export interface PayStatement {
  currency: string; mode: 'fixed' | 'tiers' | 'automatic' | null; effective_from: string | null;
  basis_minor: number | null; rate_bp: number | null; base_pay_minor: number | null; bonus_minor: number | null;
  pending_review?: boolean;
  confirmation?: { at: string; automatic: boolean } | null;
  corrections: PayCorrection[];
}

export interface PayrollShift {
  shared_till?: boolean;
  counts_as_exit?: boolean;
  id: string; day: string; location_name: string; timezone?: string; total_minor: number; earned_minor: number | null;
  pay_pending_reason?: 'missing_scheme' | null;
  pay_statement?: PayStatement;
  opened_at: string; closed_at: string; submitted_without_open?: boolean;
  cash_minor: number; card_minor: number; return_minor?: number; revision: number; can_correct?: boolean;
}

export interface StaffRow {
  can_manage?: boolean; is_manager?: boolean;
  position?: StaffPosition;
  access?: StaffAccess & { legacy_staff_management?: boolean };
  employee_kind?: 'employee'|'trainee'; internship_from?:string|null; internship_until?:string|null; learning_enabled?:boolean;
  internship_completed?: boolean | null;
  user_id: string; full_name: string; phone: string; active: boolean; location_ids: string[]; location_names: string[];
  open_shift: { id: string; location_name: string; opened_at: string } | null;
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

export const staffList = (partner: string, month: string) => command<StaffRow[]>('staff_list', { partner, month });
export const locationPayPolicies = (partner: string) => command<LocationPayPolicy[]>('location_pay_policy_list', { partner });
export const locationPayUpdate = (args: { location: string; policy: LocationPayTerms;
  effective_from: string | null; expected_revision: number }) => command('location_pay_policy_update', args);
export const locationPayMoveStart = (args: { location: string; from: string;
  effective_from: string; expected_revision: number }) => command('location_pay_policy_move_start', args);
export interface PayrollRecalculationRow {
  shift_id: string; day: string; employee: string; before_minor: number | null; after_minor: number | null;
  basis_minor: number | null; staff_count: number | null; blocked: 'automatic_basis' | null;
}

export interface PayrollRecalculationPlan {
  from: string; through: string; currency: string; version: string; rows: PayrollRecalculationRow[];
}

interface PayrollRange { location: string; from: string; through: string | null }
export const payrollRecalculationPreview = (args: PayrollRange & {
  policy?: LocationPayTerms; move_from?: string; expected_revision?: number;
}) => command<PayrollRecalculationPlan>('staff_payroll_recalculation_preview', { ...args });
export async function payrollRecalculationApply(userId: string, args: PayrollRange & {
  expected_version: string; paid: string[]; reason: string;
}) {
  const actor = await captureSession(userId);
  const receipt = await operationKey(userId, 'staff_payroll_recalculation_apply', args);
  const result = await command<{ updated: number }>('staff_payroll_recalculation_apply', { ...args, operation: receipt.id },
    { accessToken: actor.access_token });
  receipt.complete();
  return result;
}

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

export async function submitTeamShift(userId: string, location: string, day: string, colleagues: string[],
  cash: string, card: string, returned: string, comment: string | null) {
  const args = {location,day,colleagues:[...colleagues].sort(),cash,card,return:returned,comment};
  const receipt = await operationKey(userId, 'shift_team_submit', args);
  const result = await sendOrQueue<CloseResult>(userId,'shift_team_submit',{...args,operation:receipt.id});
  receipt.complete();
  return result;
}
