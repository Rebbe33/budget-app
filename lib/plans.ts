import { supabase } from './supabase';
import { fetchAll, normTx } from './actions';
import { addDays, addMonthsClamped, parseISO, toISO, todayISO } from './dates';
import type { Plan, Tx } from './types';

export const MONTH_NAMES = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];

export async function fetchPlans(): Promise<Plan[]> {
  const rows = await fetchAll<Plan>((from, to) => supabase.from('budget_plans').select('*').order('created_at').range(from, to));
  return rows.map((p) => ({ ...p, amount: Number(p.amount) }));
}

/** Opérations créées par les plans (toutes). */
export async function fetchPlanTxs(): Promise<Tx[]> {
  const rows = await fetchAll<Tx>((from, to) =>
    supabase.from('budget_transactions').select('*').not('plan_id', 'is', null).order('date').range(from, to),
  );
  return rows.map(normTx);
}

/** Dates des prélèvements d'un plan, entre `from` et `to` (incluses). */
export function planDates(p: Plan, from: string, to: string): string[] {
  const out: string[] = [];
  if (p.kind === 'once') return p.start_date >= from && p.start_date <= to ? [p.start_date] : [];
  if (p.kind === 'installments') {
    const n = p.count ?? 0;
    for (let i = 0; i < n; i++) {
      const d = addMonthsClamped(p.start_date, i, parseISO(p.start_date).getDate());
      if (d >= from && d <= to) out.push(d);
    }
    return out;
  }
  const months = new Set(p.months ?? []);
  const start = parseISO(from);
  const end = parseISO(to);
  for (let y = start.getFullYear(), m = start.getMonth(); new Date(y, m, 1) <= end; m++) {
    const first = new Date(y, m, 1);
    const fy = first.getFullYear();
    const fm = first.getMonth();
    if (!months.has(fm + 1)) continue;
    const dim = new Date(fy, fm + 1, 0).getDate();
    const d = toISO(new Date(fy, fm, Math.min(p.day_of_month, dim)));
    if (d >= from && d <= to && d >= p.start_date && (!p.end_date || d <= p.end_date)) out.push(d);
  }
  return out;
}

/**
 * Crée les prélèvements à venir : tous d'un coup pour un paiement en plusieurs fois, 12 mois à l'avance pour les mois choisis.
 * Une opération supprimée n'est jamais recréée (on avance `generated_until`).
 */
export async function ensurePlans(userId: string, plans: Plan[]): Promise<number> {
  let created = 0;
  const horizon = addMonthsClamped(todayISO(), 12);
  for (const p of plans) {
    const from = p.generated_until ? addDays(p.generated_until, 1) : p.start_date;
    const to = p.kind === 'once' ? p.start_date : p.kind === 'installments' ? addMonthsClamped(p.start_date, (p.count ?? 1) - 1) : horizon;
    if (from > to) continue;
    const rows = planDates(p, from, to).map((date) => ({
      user_id: userId,
      date,
      label: p.label,
      amount: -p.amount,
      category_id: p.category_id,
      plan_id: p.id,
      source: 'planned',
      checked: false,
    }));
    if (rows.length) {
      const { error } = await supabase.from('budget_transactions').upsert(rows, { onConflict: 'plan_id,date', ignoreDuplicates: true });
      if (error) continue;
      created += rows.length;
    }
    await supabase.from('budget_plans').update({ generated_until: to }).eq('id', p.id);
  }
  return created;
}

/** Texte court qui décrit un plan. */
export function describePlan(p: Plan, upcoming: number): string {
  if (p.kind === 'once') return `ponctuelle · le ${p.start_date.split('-').reverse().join('/')}`;
  if (p.kind === 'installments') {
    return `${upcoming} prélèvement${upcoming > 1 ? 's' : ''} à venir · le ${parseISO(p.start_date).getDate()} du mois`;
  }
  const ms = [...(p.months ?? [])].sort((a, b) => a - b);
  let range = ms.map((m) => MONTH_NAMES[m - 1]).join(', ');
  const contiguous = ms.length > 2 && ms.every((m, i) => i === 0 || m === ms[i - 1] + 1);
  if (contiguous) range = `${MONTH_NAMES[ms[0] - 1]} → ${MONTH_NAMES[ms[ms.length - 1] - 1]}`;
  return `${range} · le ${p.day_of_month}${p.end_date ? ` · jusqu'au ${p.end_date.split('-').reverse().join('/')}` : ''}`;
}
