import { supabase } from './supabase';
import { getPeriod, toISO } from './dates';
import type { Category, Settings, Tx } from './types';
import { toPercents } from './stats';

/** Récupère toutes les lignes d'une requête, par pages de 1000 (limite de Supabase). */
export async function fetchAll<T>(
  build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }
  return out;
}

export function normTx(t: Tx): Tx {
  return { ...t, amount: Number(t.amount) };
}

/** Opérations entre deux dates (incluses). */
export async function fetchTxBetween(start: string, end: string): Promise<Tx[]> {
  const rows = await fetchAll<Tx>((from, to) =>
    supabase
      .from('budget_transactions')
      .select('*')
      .gte('date', start)
      .lte('date', end)
      .order('date', { ascending: false })
      .order('created_at', { ascending: false })
      .range(from, to),
  );
  return rows.map(normTx);
}

/**
 * Opérations « enregistrées par la banque » depuis un bilan : celles importées (PDF) APRÈS ce bilan,
 * quelle que soit leur date (une opération en cours le jour du bilan arrive plus tard avec sa date d'origine).
 * Les anciennes lignes sans date d'import sont comptées d'après leur date, comme avant.
 */
export async function fetchBookedSince(last: { date: string; created_at: string }, until?: string): Promise<Tx[]> {
  const byImport = await fetchAll<Tx>((from, to) =>
    supabase
      .from('budget_transactions')
      .select('*')
      .not('import_hash', 'is', null)
      .gt('imported_at', last.created_at)
      .order('date', { ascending: false })
      .range(from, to),
  );
  const legacy = await fetchAll<Tx>((from, to) => {
    let q = supabase
      .from('budget_transactions')
      .select('*')
      .not('import_hash', 'is', null)
      .is('imported_at', null)
      .gt('date', last.date);
    if (until) q = q.lte('date', until);
    return q.order('date', { ascending: false }).range(from, to);
  });
  return [...byImport, ...legacy].map(normTx);
}

/**
 * Propose les pourcentages des enveloppes : part de chaque catégorie variable dans le total des dépenses variables
 * des 3 dernières périodes complètes (moyenne pondérée). Retourne le nombre d'enveloppes mises à jour (0 = pas d'historique).
 */
export async function proposeShares(cats: Category[], settings: Settings): Promise<number> {
  const p1 = getPeriod(-1, settings.month_start_day);
  const p3 = getPeriod(-3, settings.month_start_day);
  const txs = await fetchTxBetween(p3.start, p1.end);
  const variable = cats.filter((c) => c.kind === 'variable');
  const ids = new Set(variable.map((c) => c.id));
  const totals = new Map<string, number>();
  for (const t of txs) {
    if (!t.category_id || !ids.has(t.category_id)) continue;
    totals.set(t.category_id, (totals.get(t.category_id) ?? 0) - t.amount);
  }
  const values = variable.map((c) => Math.max(0, totals.get(c.id) ?? 0));
  if (values.reduce((s, v) => s + v, 0) <= 0) return 0;
  const pcts = toPercents(values);
  await Promise.all(
    variable.map((c, i) => supabase.from('budget_categories').update({ share_pct: pcts[i] > 0 ? pcts[i] : null }).eq('id', c.id)),
  );
  return pcts.filter((v) => v > 0).length;
}

export function downloadCSV(filename: string, rows: (string | number)[][]) {
  const esc = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
  const csv = '﻿' + rows.map((r) => r.map(esc).join(';')).join('\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export { toISO };
