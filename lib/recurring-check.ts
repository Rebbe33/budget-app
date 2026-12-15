import { supabase } from './supabase';
import { fetchTxBetween } from './actions';
import { cleanWords } from './categorize';
import { getPeriod } from './dates';
import { round2 } from './format';
import type { Category, Plan, Recurring, Settings, Tx } from './types';

export interface Candidate {
  key: string; // libellé nettoyé (sert à ne plus le proposer si tu l'écartes)
  label: string;
  amount: number; // signé : négatif = dépense
  day: number; // jour du mois habituel
  months: number; // nombre de mois où on l'a vu
  variable: boolean; // le montant change d'un mois à l'autre (on propose la moyenne)
  categoryId: string | null;
  lastDate: string;
  doneThisPeriod: boolean; // déjà passée dans la période en cours
}

// paiements en plusieurs fois : ils restent des dépenses ponctuelles (à saisir dans « Dépenses à venir »)
const INSTALMENT = /(\b[2-9]\s?x\b|\b10\s?x\b|\balma\b|\boney\b|\bfloa\b|\bklarna\b|\bpayplug\b|\bfois\b|\becheance\b)/i;

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export const keyOf = (label: string) => cleanWords(label).slice(0, 2).join(' ');

/**
 * Cherche dans l'historique (8 derniers mois) les opérations qui reviennent chaque mois et qui ne sont pas encore
 * dans tes charges récurrentes. Ignore : les paiements en plusieurs fois, les virements d'épargne / projets, ce que tu as déjà écarté.
 * - même montant, vu sur au moins 2 mois ;
 * - ou montant qui varie un peu (facture), vu sur au moins 3 mois ;
 * - une seule fois par mois, à peu près le même jour.
 */
export async function findCandidates(cats: Category[], recurrings: Recurring[], plans: Plan[], settings: Settings, today: string): Promise<Candidate[]> {
  const first = getPeriod(-7, settings.month_start_day);
  const all = await fetchTxBetween(first.start, today);
  const cur = getPeriod(0, settings.month_start_day);
  const kindOf = new Map(cats.map((c) => [c.id, c.kind]));

  const ignored = new Set<string>();
  const { data: ign } = await supabase.from('budget_recurring_ignores').select('key');
  (ign ?? []).forEach((r) => ignored.add(r.key as string));

  // mots déjà couverts par une charge récurrente ou un plan existant
  const covered = new Set<string>();
  for (const r of recurrings) cleanWords(r.label).forEach((w) => covered.add(`${r.amount > 0 ? '+' : '-'}${w}`));
  for (const p of plans) cleanWords(p.label).forEach((w) => covered.add(`-${w}`));

  const txs = all.filter((t) => {
    if (t.plan_id || t.recurring_id || t.source === 'recurring' || t.source === 'planned' || t.source === 'adjustment') return false;
    const k = t.category_id ? kindOf.get(t.category_id) : undefined;
    if (k === 'epargne' || k === 'projet') return false;
    if (INSTALMENT.test(t.label)) return false;
    return Math.abs(t.amount) > 0;
  });

  const groups = new Map<string, Tx[]>();
  for (const t of txs) {
    const key = keyOf(t.label);
    if (!key) continue;
    const sign = t.amount > 0 ? '+' : '-';
    if (key.split(' ').some((w) => covered.has(`${sign}${w}`))) continue;
    const gk = `${sign}|${key}`;
    groups.set(gk, [...(groups.get(gk) ?? []), t]);
  }

  const out: Candidate[] = [];
  const monthOf = (t: Tx) => t.date.slice(0, 7);
  const oneAMonth = (list: Tx[]) => {
    const per = new Map<string, number>();
    list.forEach((t) => per.set(monthOf(t), (per.get(monthOf(t)) ?? 0) + 1));
    return [...per.values()].every((n) => n === 1) ? per.size : 0;
  };
  const mostCat = (list: Tx[]) => {
    const n = new Map<string, number>();
    list.forEach((t) => t.category_id && n.set(t.category_id, (n.get(t.category_id) ?? 0) + 1));
    return [...n.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  };
  const push = (key: string, list: Tx[], months: number, variable: boolean) => {
    const days = list.map((t) => Number(t.date.slice(8, 10)));
    if (Math.max(...days) - Math.min(...days) > 8) return; // pas un prélèvement à date fixe
    const sorted = [...list].sort((a, b) => b.date.localeCompare(a.date));
    const amount = variable ? round2(median(list.map((t) => t.amount))) : list[0].amount;
    out.push({
      key,
      label: sorted[0].label.replace(/\s+/g, ' ').trim(),
      amount,
      day: Math.round(median(days)),
      months,
      variable,
      categoryId: mostCat(list),
      lastDate: sorted[0].date,
      doneThisPeriod: sorted[0].date >= cur.start,
    });
  };

  for (const [gk, list] of groups) {
    const key = gk.split('|')[1];
    if (ignored.has(key)) continue;
    // 1) même montant, une fois par mois, au moins 2 mois
    const byAmount = new Map<string, Tx[]>();
    list.forEach((t) => byAmount.set(String(Math.round(t.amount * 100)), [...(byAmount.get(String(Math.round(t.amount * 100))) ?? []), t]));
    let hit = false;
    for (const sub of byAmount.values()) {
      const months = oneAMonth(sub);
      if (months >= 2) {
        push(key, sub, months, false);
        hit = true;
      }
    }
    if (hit) continue;
    // 2) montant qui varie un peu (factures), au moins 3 mois
    const months = oneAMonth(list);
    if (months >= 3) {
      const med = median(list.map((t) => Math.abs(t.amount)));
      if (list.every((t) => Math.abs(Math.abs(t.amount) - med) <= med * 0.4)) push(key, list, months, true);
    }
  }

  return out.sort((a, b) => b.months - a.months || Math.abs(b.amount) - Math.abs(a.amount));
}
