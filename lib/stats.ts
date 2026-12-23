import type { Category, Period, Settings, Tx } from './types';
import { daysBetween } from './dates';

export type EnvelopeState = 'ok' | 'reduced' | 'frozen';

export interface EnvelopeStat {
  cat: Category;
  spent: number;
  budget: number | null; // montant du mois, après ajustements éventuels
  planned: number | null; // montant « théorique » du mois (part × restant)
  share: number; // part normalisée (0..1)
  state: EnvelopeState; // frozen = dépassée (figée à ce qui est dépensé), reduced = réduite à cause d'un dépassement ailleurs
}

export type Status = 'ok' | 'fast' | 'over';

export interface MonthStats {
  envelopes: EnvelopeStat[];
  unclassifiedSpent: number;
  unclassifiedCount: number;
  incomeReceived: number;
  incomeBase: number;
  fixedTotal: number;
  fixedDone: number;
  savedTotal: number; // épargne déjà mise de côté ce mois-ci (négatif = retrait d'épargne)
  savingsPlanned: number; // objectif d'épargne mensuel
  savingsReserve: number; // retiré du disponible : le plus grand de « prévu » et « déjà fait »
  projectReserve: number; // versements du mois dans les cagnottes de projets (retirés du disponible)
  variableSpent: number;
  pool: number; // restant à répartir entre les enveloppes
  totalBudgets: number;
  sumPct: number;
  available: number; // revenus - charges fixes - épargne
  reste: number; // reste à vivre
  daysLeft: number;
  perDay: number;
  status: Status;
  budgetOver: number; // dépassement global (>0 si on dépense plus que le restant)
}

/** Arrondit des pourcentages à 0,1 près en gardant un total de 100. */
export function toPercents(values: number[]): number[] {
  const total = values.reduce((s, v) => s + v, 0);
  if (total <= 0) return values.map(() => 0);
  const raw = values.map((v) => (v / total) * 100);
  const out = raw.map((v) => Math.round(v * 10) / 10);
  const diff = Math.round((100 - out.reduce((s, v) => s + v, 0)) * 10) / 10;
  if (diff !== 0) {
    let big = 0;
    out.forEach((v, i) => {
      if (v > out[big]) big = i;
    });
    out[big] = Math.round((out[big] + diff) * 10) / 10;
  }
  return out;
}

/**
 * Répartit le « restant » entre les enveloppes selon leurs pourcentages.
 * - Une enveloppe dépassée est figée à ce qui est dépensé.
 * - Les autres se partagent le reste, proportionnellement à leurs pourcentages (le total ne dépasse jamais le restant).
 * - Une enveloppe protégée (locked) garde son montant théorique tant qu'elle ne dépasse pas elle-même.
 */
export function allocateEnvelopes(
  shared: { cat: Category; spent: number; pct: number }[],
  pool: number,
): { budget: number; planned: number; state: EnvelopeState; share: number }[] {
  const sumPct = shared.reduce((s, e) => s + e.pct, 0);
  const planned = shared.map((e) => (sumPct > 0 ? (e.pct / sumPct) * pool : 0));
  const frozen = new Set<number>();
  let budgets = planned.slice();

  for (let iter = 0; iter <= shared.length; iter++) {
    const frozenSum = [...frozen].reduce((s, i) => s + shared[i].spent, 0);
    const lockedSum = shared.reduce((s, e, i) => s + (!frozen.has(i) && e.cat.locked ? planned[i] : 0), 0);
    const R = Math.max(0, pool - frozenSum - lockedSum);
    const free = shared.map((e, i) => i).filter((i) => !frozen.has(i) && !shared[i].cat.locked);
    const sumFree = free.reduce((s, i) => s + shared[i].pct, 0);

    budgets = shared.map((e, i) => {
      if (frozen.has(i)) return e.spent;
      if (e.cat.locked) return planned[i];
      return sumFree > 0 ? (e.pct / sumFree) * R : 0;
    });

    let changed = false;
    shared.forEach((e, i) => {
      if (!frozen.has(i) && e.spent > budgets[i] + 0.005) {
        frozen.add(i);
        changed = true;
      }
    });
    if (!changed) break;
  }

  return shared.map((e, i) => ({
    budget: budgets[i],
    planned: planned[i],
    share: sumPct > 0 ? e.pct / sumPct : 0,
    state: frozen.has(i) ? 'frozen' : budgets[i] < planned[i] - 0.5 ? 'reduced' : 'ok',
  }));
}

export function computeMonth(
  txs: Tx[],
  cats: Category[],
  settings: Settings,
  period: Period,
  today: string,
  projectReserve = 0,
  potTransferCap = 0,
  extraAvailable = 0,
): MonthStats {
  const byId = new Map(cats.map((c) => [c.id, c]));
  const spentBy = new Map<string, number>();
  let unclassifiedSpent = 0;
  let unclassifiedCount = 0;
  let incomeReceived = 0;
  let fixedTotal = 0;
  let fixedDone = 0;
  let savedTotal = 0;

  for (const tx of txs) {
    const past = tx.date <= today;
    const cat = tx.category_id ? byId.get(tx.category_id) : undefined;
    if (!cat) {
      unclassifiedCount++;
      if (past) {
        if (tx.amount > 0) incomeReceived += tx.amount;
        else unclassifiedSpent += -tx.amount;
      }
      continue;
    }
    if (cat.kind === 'revenu') {
      if (past) incomeReceived += tx.amount;
    } else if (cat.kind === 'epargne') {
      if (past) savedTotal += -tx.amount;
    } else if (cat.kind === 'projet') {
      // les achats d'un projet sortent de sa cagnotte : hors enveloppes
    } else if (cat.kind === 'fixe') {
      fixedTotal += -tx.amount;
      if (past) fixedDone += -tx.amount;
    } else if (past) {
      spentBy.set(cat.id, (spentBy.get(cat.id) ?? 0) - tx.amount);
    }
  }

  const variableCats = cats.filter((c) => c.kind === 'variable');
  const sharedCats = variableCats.filter((c) => (c.share_pct ?? 0) > 0);
  const spentOf = (c: Category) => spentBy.get(c.id) ?? 0;

  const variableSpent = variableCats.reduce((s, c) => s + spentOf(c), 0) + unclassifiedSpent;
  const savingsPlanned = cats.filter((c) => c.kind === 'epargne').reduce((s, c) => s + (c.monthly_budget ?? 0), 0);
  // les virements vers le compte épargne servent d'abord à financer les cagnottes de projets (potTransferCap) ;
  // seul le reste compte comme épargne libre
  // si tu as plus retiré de ton épargne que virée ce mois-ci (savedTotal < 0), cet argent s'ajoute à ce que tu peux dépenser (réserve négative)
  const savingsReserve = savedTotal < 0 ? savedTotal : Math.max(savingsPlanned, Math.max(0, savedTotal - potTransferCap));
  const incomeBase = Math.max(settings.expected_income, incomeReceived);
  // extraAvailable = argent déjà sur le compte au début du mois (hors épargne et cagnottes) : il alimente aussi les enveloppes
  const available = incomeBase - fixedTotal - savingsReserve - projectReserve + extraAvailable;
  const reste = available - variableSpent;

  // Argent déjà dépensé hors enveloppes (à classer, catégories sans %) : retiré du restant à répartir
  const spentShared = sharedCats.reduce((s, c) => s + spentOf(c), 0);
  const pool = Math.max(0, available - (variableSpent - spentShared));
  const alloc = allocateEnvelopes(
    sharedCats.map((c) => ({ cat: c, spent: spentOf(c), pct: c.share_pct ?? 0 })),
    pool,
  );
  const allocById = new Map(sharedCats.map((c, i) => [c.id, alloc[i]]));

  const envelopes: EnvelopeStat[] = variableCats.map((cat) => {
    const a = allocById.get(cat.id);
    return a
      ? { cat, spent: spentOf(cat), budget: a.budget, planned: a.planned, share: a.share, state: a.state }
      : { cat, spent: spentOf(cat), budget: null, planned: null, share: 0, state: 'ok' as const };
  });

  const totalBudgets = envelopes.reduce((s, e) => s + (e.budget ?? 0), 0);
  const sumPct = sharedCats.reduce((s, c) => s + (c.share_pct ?? 0), 0);

  const inPeriod = today >= period.start && today <= period.end;
  const daysLeft = today > period.end ? 0 : inPeriod ? daysBetween(today, period.end) + 1 : period.days;
  const perDay = daysLeft > 0 && reste > 0 ? reste / daysLeft : 0;

  const elapsed = today > period.end ? period.days : inPeriod ? daysBetween(period.start, today) + 1 : 0;
  const expectedNow = pool * (elapsed / period.days);
  const budgetOver = Math.max(0, -reste);

  let status: Status = 'ok';
  if (reste < 0) status = 'over';
  else if (pool > 0 && inPeriod && spentShared > expectedNow * 1.15 + 5) status = 'fast';

  return {
    envelopes,
    unclassifiedSpent,
    unclassifiedCount,
    incomeReceived,
    incomeBase,
    fixedTotal,
    fixedDone,
    savedTotal,
    savingsPlanned,
    savingsReserve,
    projectReserve,
    variableSpent,
    pool,
    totalBudgets,
    sumPct,
    available,
    reste,
    daysLeft,
    perDay,
    status,
    budgetOver,
  };
}

/** Couleur de la jauge d'une enveloppe. */
export function envelopeTone(e: Pick<EnvelopeStat, 'spent' | 'budget' | 'state'>): 'ok' | 'warn' | 'over' | 'none' {
  if (e.state === 'frozen') return 'over';
  if (!e.budget || e.budget <= 0) return e.spent > 0 ? 'over' : 'none';
  const r = e.spent / e.budget;
  if (r > 1) return 'over';
  if (r >= 0.8) return 'warn';
  return 'ok';
}
