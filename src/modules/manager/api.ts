import { captureSession, command, from, rows } from '../../platform/backend';
import { loginEmail } from '../../platform/login';
import { operationKey } from '../../platform/operation';
import type { RoyaltyHolidayPeriod } from '../finance/financeReport';

export interface Partner { id: string; code: string; name: string; country: string; currency: string; status: string; updated_at?: string;
  preparation_stage?: string | null;
  contact_name: string | null; contact_phone: string | null; contact_email: string | null;
  contact_city?: string | null; contact_instagram?: string | null;
  /** Ссылка контрагента в МойСклад для заказа материалов. */
  order_url: string | null }
export interface Location { id: string; code: string; name: string; partner_id: string; city: string; address: string | null; updated_at?: string;
  timezone: string; currency: string; status: string; opened_on: string | null }
export interface Country { code: string; name: string; default_currency: string }

export const partners = () => rows<Partner>(from('partner').select('*').order('name'));
export const locationsOf = (partner: string) => rows<Location>(from('location').select('*').eq('partner_id', partner).order('name'));
export const countries = () => rows<Country>(from('country').select('code, name, default_currency').order('name'));

export interface ManagerPartnerStatus {
  partner_id: string;
  working: boolean;
  owner_access: 'granted' | 'pending' | 'none';
}
export const managerPartnerStatusKey = ['manager-partner-status'] as const;
export const managerPartnerStatus = () => command<ManagerPartnerStatus[]>('manager_partner_status');

type PartnerForm = { name: string; country: string; contact_name: string; contact_phone: string; contact_email: string; status: string; preparation_stage: string | null };
export type PartnerFromLead = Omit<PartnerForm, 'status'> & { contact_city: string; contact_instagram: string };
export const partnerCreate = (p: PartnerForm & { operation: string }) => command<string>('partner_create_checked', p);
export const partnerSave = (p: PartnerForm & { id: string; expected_updated_at: string | null }) =>
  command<string>('partner_save_preparation_checked', p);
export const locationSave = (l: { id: string | null; partner: string; name: string; city: string; address: string; status: string; opened_on: string | null; expected_updated_at: string | null }) =>
  command<string>('location_save_checked', l);

export interface Access { users: { assignment_id: string; user_id: string; full_name: string; email: string; phone?: string | null; can_manage?: boolean; since: string }[]; invites: { id: number; email: string; created_at: string }[] }
export const partnerAccess = (partner: string) => command<Access>('partner_access', { partner });
export const accessGrant = (partner: string, login: string) => command<{ status: 'pending' | 'granted' | 'exists' }>('access_grant', { partner, email: loginEmail(login) });
export const accountCreate = (partner: string, full_name: string, email: string, password: string) => command<string>('account_create', { partner, full_name, email, password });
export const accountCreatePhone = (partner: string, full_name: string, phone: string, password: string) => command<string>('account_create_phone', { partner, full_name, phone, password });
export const accessRevoke = (assignment: string) => command('access_revoke', { assignment });
export const inviteCancel = (invite: number) => command('access_cancel_invite', { invite });

export interface RoyaltyRow {
  partner_id: string; partner_name: string; status: string; country: string; currency: string; rate_bp: number;
  revenue_minor: number; accrued_minor: number; manual_minor: number; paid_minor: number; debt_minor: number; is_open: boolean;
  correction_minor?: number; past_debt_minor?: number;
  undated_debt_minor?: number;
  current_revenue_minor: number; current_accrual_minor: number; debt_months: { month: string; debt_minor: number }[];
  last_payment_on: string | null; fx_rub: number | null;
}
export interface RoyaltySummary { month: string | null; current_month: string; rows: RoyaltyRow[];
  totals: { currency: string; accrued_minor: number; paid_minor: number; debt_minor: number }[]; debt_rub_minor: number | null }
export interface LedgerMonth { month: string; revenue_minor: number; rate_bp: number; accrued_minor: number; manual_minor: number;
  correction_minor?: number; past_debt_minor?: number; waived_royalty_minor?: number; paid_minor: number; debt_minor: number; is_open: boolean;
  royalty_holiday_periods?: RoyaltyHolidayPeriod[] }
export type UndatedRoyalty = Pick<LedgerMonth, 'manual_minor' | 'paid_minor' | 'debt_minor'>;
export type RoyaltyPayment = { month: string | null; amount_minor: number; paid_on: string | null; note: string | null };
export interface RoyaltyPartner { partner_id: string; partner_name: string; currency: string; rate_bp: number; months: LedgerMonth[];
  undated?: UndatedRoyalty | null;
  royalty_holiday_from?: string | null; royalty_holiday_until?: string | null; royalty_accrual_from?: string | null;
  extra_holidays?: RoyaltyHolidayPeriod[];
  extra_holidays_revision?: number;
  payments: (RoyaltyPayment & { id: string })[];
  manual: { id: string; month: string; amount_minor: number; note: string | null }[];
  rates: { effective_from: string; rate_bp: number }[] }

export const royaltySummary = (month: string | null) => command<RoyaltySummary>('royalty_summary', { month });
export const royaltyPartner = (partner: string) => command<RoyaltyPartner>('royalty_partner', { partner });
export const paymentDelete = (id: string) => command('royalty_payment_delete', { id });
export const manualAdd = (partner: string, month: string | null, amount: string, note: string | null) => command('royalty_manual_add', { partner, month, amount, note });
export const manualDelete = (id: string) => command('royalty_manual_delete', { id });
export const royaltyHolidayStartSet = (partner: string, startedOn: string | null, previous: string | null) =>
  command('royalty_holiday_start_set', { partner, started_on: startedOn, expected_start: previous });
export async function royaltyExtraHolidaySet(partner: string, period: RoyaltyHolidayPeriod | null,
  previous: RoyaltyHolidayPeriod | null, revision: number) {
  const session = await captureSession();
  const args = { partner, starts_on: period?.starts_on ?? null, ends_on: period?.ends_on ?? null,
    expected_start: previous?.starts_on ?? null, expected_end: previous?.ends_on ?? null, expected_revision: revision };
  const receipt = await operationKey(session.user.id, 'royalty_extra_holiday_set', args);
  await command('royalty_extra_holiday_set', { ...args, operation: receipt.id }, { accessToken: session.access_token });
  receipt.complete();
}
export const rateSet = (partner: string, rate_bp: number, from: string) => command('royalty_rate_set', { partner, rate_bp, from });

export const pct = (bp: number) => `${(bp / 100).toLocaleString('ru-RU')} %`;
