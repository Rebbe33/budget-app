import { supabase } from './supabase';
import { fetchAll, fetchTxBetween, normTx } from './actions';
import { getPeriod } from './dates';
import { round2 } from './format';
import { computeMonth } from './stats';
import type { Category, Period, PotMove, Settings, Tx } from './types';

const sum = (xs: number[]) => xs.reduce((s, v) => s + v, 0);

/** Tous les mouvements des cagnottes. */
export async function fetchMoves(): Promise<PotMove[]> {
  const rows = await fetchAll<PotMove>((from, to) =>
    supabase.from('budget_pot_moves').select('*').order('date', { ascending: false }).range(from, to),
  );
  return rows.map((m) => ({ ...m, amount: Number(m.amount) }));
}

/** Toutes les opérations rangées dans un projet (les achats qui sortent des cagnottes). */
export async function fetchProjectTxs(ids: string[]): Promise<Tx[]> {
  if (ids.length === 0) return [];
  const rows = await fetchAll<Tx>((from, to) =>
    supabase.from('budget_transactions').select('*').in('category_id', ids).order('date', { ascending: false }).range(from, to),
  );
  return rows.map(normTx);
}

/**
 * Crée les versements mensuels manquants : un par projet et par période, depuis la période de départ du projet.
 * (Un versement déjà créé n'est jamais modifié : changer le montant mensuel ne réécrit pas le passé.)
 * Retourne le nombre de versements créés.
 */
export async function ensureContributions(userId: string, cats: Category[], settings: Settings): Promise<number> {
  const active = cats.filter((c) => c.kind === 'projet' && !c.archived && (c.monthly_budget ?? 0) > 0 && c.start_date);
  if (active.length === 0) return 0;
  const { data, error } = await supabase.from('budget_pot_moves').select('category_id,period_start').eq('kind', 'contribution');
  if (error) return 0; // table pas encore créée : on ignore
  const have = new Set((data ?? []).map((m) => `${m.category_id}|${m.period_start}`));
  const rows: Record<string, unknown>[] = [];
  for (const c of active) {
    for (let off = 0; off > -120; off--) {
      const p = getPeriod(off, settings.month_start_day);
      if (p.end < (c.start_date as string)) break;
      if (!have.has(`${c.id}|${p.start}`)) {
        rows.push({ user_id: userId, category_id: c.id, kind: 'contribution', date: p.start, period_start: p.start, amount: c.monthly_budget });
      }
    }
  }
  if (rows.length === 0) return 0;
  await supabase.from('budget_pot_moves').upsert(rows, { onConflict: 'category_id,kind,period_start', ignoreDuplicates: true });
  return rows.length;
}

export interface ProjectStat {
  cat: Category;
  balance: number; // dans la cagnotte aujourd'hui : versements + ajouts − achats
  held: number; // mis de côté pour de bon (jamais négatif)
  contrib: number; // versement de la période
  skipped: boolean; // versement de la période passé à 0
  spentPeriod: number; // achats du projet sur la période
  monthsLeft: number | null; // mois de versement restants pour atteindre l'objectif
  start: number; // solde de la cagnotte au début de la période
  added: number; // argent ajouté / retiré / reste du mois mis de côté pendant la période
  fromSavings: number; // argent mis dans la cagnotte depuis l'épargne libre pendant la période
}

export interface ProjectsSummary {
  list: ProjectStat[];
  contribTotal: number; // versements de la période (retirés du reste à vivre)
  spentTotal: number; // achats de projets sur la période
  heldTotal: number; // total mis de côté dans les cagnottes
  startPosTotal: number; // total des cagnottes au début de la période (positives seulement)
  fromSavingsTotal: number; // pris sur l'épargne libre pendant la période (ne réduit pas le reste à vivre)
  addedTotal: number; // ajouts / reste du mois mis de côté pendant la période
  /** Correction du reste à vivre quand on y ajoute le report du compte : versements − achats − argent déjà mis de côté. */
  adjust: number;
}

export function summarizeProjects(cats: Category[], moves: PotMove[], ptxsAll: Tx[], period: Period, today?: string): ProjectsSummary {
  // seuls les achats déjà datés comptent (un prélèvement futur ne vide pas la cagnotte avant sa date)
  const upto = today ?? period.end;
  const ptxs = ptxsAll.filter((t) => t.date <= upto);
  const list: ProjectStat[] = cats
    .filter((c) => c.kind === 'projet' && !c.archived)
    .map((cat) => {
      const mv = moves.filter((m) => m.category_id === cat.id && m.kind !== 'dismissed');
      const tx = ptxs.filter((t) => t.category_id === cat.id);
      const contribRows = mv.filter((m) => m.kind === 'contribution' && m.period_start === period.start);
      const contrib = sum(contribRows.map((m) => m.amount));
      const skipped = contribRows.length > 0 && contrib === 0;
      const spentPeriod = sum(tx.filter((t) => t.date >= period.start && t.date <= period.end).map((t) => -t.amount));
      const balance = round2(sum(mv.map((m) => m.amount)) - sum(tx.map((t) => -t.amount)));
      const monthly = cat.monthly_budget ?? 0;
      let monthsLeft: number | null = null;
      if ((cat.goal ?? 0) > 0 && monthly > 0) {
        const need = (cat.goal as number) - balance;
        monthsLeft = need <= 0 ? 0 : Math.ceil(need / monthly);
      }
      const start = round2(
        sum(mv.filter((m) => (m.kind === 'contribution' ? (m.period_start ?? m.date) < period.start : m.date < period.start)).map((m) => m.amount)) -
          sum(tx.filter((t) => t.date < period.start).map((t) => -t.amount)),
      );
      const added = sum(mv.filter((m) => m.kind !== 'contribution' && m.kind !== 'fromsavings' && m.date >= period.start && m.date <= period.end).map((m) => m.amount));
      // argent pris sur l'épargne libre pendant la période : il est dans la cagnotte mais n'a pas quitté le compte courant
      const fromSavings = sum(mv.filter((m) => m.kind === 'fromsavings' && m.date >= period.start && m.date <= period.end).map((m) => m.amount));
      return { cat, balance, held: Math.max(0, balance), contrib, skipped, spentPeriod, monthsLeft, start, added, fromSavings };
    });
  const contribTotal = sum(list.map((p) => p.contrib));
  const spentTotal = sum(list.map((p) => p.spentPeriod));
  const heldTotal = sum(list.map((p) => p.held));
  const startPosTotal = sum(list.map((p) => Math.max(0, p.start)));
  const addedTotal = sum(list.map((p) => p.added));
  const fromSavingsTotal = sum(list.map((p) => p.fromSavings));
  return { list, contribTotal, spentTotal, heldTotal, startPosTotal, addedTotal, fromSavingsTotal, adjust: contribTotal - spentTotal - heldTotal + fromSavingsTotal };
}

export interface Leftover {
  amount: number;
  periodStart: string;
  label: string;
}

/**
 * Ce qu'il restait le mois précédent (revenus reçus − charges fixes − épargne − versements projets − dépenses).
 * Null si rien ne reste, ou si tu as déjà décidé quoi en faire.
 */
export async function previousLeftover(cats: Category[], settings: Settings, moves: PotMove[]): Promise<Leftover | null> {
  const prev = getPeriod(-1, settings.month_start_day);
  if (moves.some((m) => (m.kind === 'leftover' || m.kind === 'dismissed') && m.period_start === prev.start)) return null;
  const txs = await fetchTxBetween(prev.start, prev.end);
  if (txs.length === 0) return null;
  const reserve = sum(moves.filter((m) => m.kind === 'contribution' && m.period_start === prev.start).map((m) => m.amount));
  const s = computeMonth(txs, cats, settings, prev, prev.end, reserve);
  const amount = round2(s.incomeReceived - s.fixedTotal - s.savingsReserve - reserve - s.variableSpent);
  return amount >= 1 ? { amount, periodStart: prev.start, label: prev.label } : null;
}

/** « vers mars 2027 » : date approximative d'un objectif atteint dans n mois. */
export function reachLabel(months: number, period: Period): string {
  const d = new Date(period.startDate.getFullYear(), period.startDate.getMonth() + Math.max(0, months), 1);
  return d.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
}

// ---------------------------------------------------------------- compte épargne

export interface SavingsState {
  balance: number; // solde estimé aujourd'hui
  checkDate: string; // date de la dernière saisie du solde
  checkBalance: number; // solde saisi à cette date
  transfersSince: number; // virements « Épargne » notés depuis (positif = argent entré sur le compte épargne)
}

/** Solde estimé du compte épargne : dernier solde saisi + virements « Épargne » notés depuis. Null si jamais saisi. */
export async function estimateSavings(cats: Category[], today: string): Promise<SavingsState | null> {
  const { data, error } = await supabase
    .from('budget_savings_checks')
    .select('date,balance')
    .order('date', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(1);
  if (error || !data?.[0]) return null;
  const last = data[0];
  const ids = cats.filter((c) => c.kind === 'epargne').map((c) => c.id);
  let transfersSince = 0;
  if (ids.length) {
    const rows = await fetchAll<Tx>((from, to) =>
      supabase.from('budget_transactions').select('*').in('category_id', ids).gt('date', last.date).lte('date', today).range(from, to),
    );
    transfersSince = sum(rows.map((t) => -Number(t.amount)));
  }
  return { balance: round2(Number(last.balance) + transfersSince), checkDate: last.date, checkBalance: Number(last.balance), transfersSince: round2(transfersSince) };
}

/** Argent entré sur le compte épargne pendant la période (opérations « Épargne », déjà passées). */
export function savedInPeriod(txs: Tx[], cats: Category[], today: string): number {
  const ids = new Set(cats.filter((c) => c.kind === 'epargne').map((c) => c.id));
  return sum(txs.filter((t) => t.date <= today && t.category_id && ids.has(t.category_id)).map((t) => -t.amount));
}

export interface SavingsView {
  tracked: boolean; // le solde du compte épargne est connu
  balance: number | null;
  toTransfer: number; // cagnottes pas encore couvertes par le compte épargne (reste à virer)
  unallocated: number; // sur le compte épargne mais dans aucune cagnotte
  fundedStart: number; // part des cagnottes déjà sur le compte épargne au début de la période
  transferCap: number; // virements du mois qui servent à financer les cagnottes (donc pas de l'épargne libre)
}

export function savingsView(sum_: ProjectsSummary, savings: SavingsState | null, savedPeriod: number): SavingsView {
  if (!savings) {
    return { tracked: false, balance: null, toTransfer: sum_.heldTotal, unallocated: 0, fundedStart: 0, transferCap: 0 };
  }
  const bal = Math.max(0, savings.balance);
  const savingsStart = Math.max(0, savings.balance - savedPeriod);
  const fundedStart = Math.min(sum_.startPosTotal, savingsStart);
  const unfundedStart = sum_.startPosTotal - fundedStart;
  return {
    tracked: true,
    balance: savings.balance,
    toTransfer: Math.max(0, round2(sum_.heldTotal - bal)),
    unallocated: Math.max(0, round2(bal - sum_.heldTotal)),
    fundedStart,
    transferCap: unfundedStart + sum_.contribTotal + Math.max(0, sum_.addedTotal),
  };
}
