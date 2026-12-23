export type Kind = 'variable' | 'fixe' | 'revenu' | 'epargne' | 'projet';

export interface Category {
  id: string;
  name: string;
  emoji: string;
  kind: Kind;
  monthly_budget: number | null; // objectif mensuel en € (épargne)
  share_pct: number | null; // part du restant, en % (enveloppes variables)
  locked: boolean; // enveloppe protégée : jamais réduite quand une autre dépasse
  goal: number | null; // projet : objectif en €
  start_date: string | null; // projet : début de la première période de versement
  archived: boolean; // projet terminé
  sort: number;
}

export interface Tx {
  id: string;
  date: string; // YYYY-MM-DD
  label: string;
  amount: number; // négatif = dépense, positif = revenu
  category_id: string | null;
  recurring_id: string | null;
  import_hash: string | null;
  imported_at?: string | null; // moment où la ligne a été vue dans un PDF importé
  checked: boolean;
  source: string;
  plan_id?: string | null;
}

export interface Rule {
  id: string;
  keyword: string;
  category_id: string;
}

export interface Recurring {
  id: string;
  label: string;
  amount: number; // signé
  category_id: string | null;
  day_of_month: number;
  active: boolean;
  generated_for: string | null;
}

export interface Settings {
  month_start_day: number;
  expected_income: number;
}

export interface Checkup {
  id: string;
  date: string;
  bank_balance: number;
  computed_balance: number | null;
  gap: number | null;
  note: string | null;
  created_at: string;
}

export interface Period {
  start: string;
  end: string;
  label: string;
  days: number;
  startDate: Date;
  endDate: Date;
}

/** Mouvement d'une cagnotte de projet. */
export interface PotMove {
  id: string;
  category_id: string | null;
  kind: 'contribution' | 'leftover' | 'topup' | 'dismissed' | 'fromsavings';
  date: string;
  amount: number;
  period_start: string | null;
  label: string | null;
}

export interface SavingsCheck {
  id: string;
  date: string;
  balance: number;
}

/** Dépense à venir : plusieurs fois (installments) ou mois choisis (months). */
export interface Plan {
  id: string;
  label: string;
  amount: number;
  category_id: string | null;
  kind: 'installments' | 'months' | 'once';
  months: number[] | null;
  day_of_month: number;
  start_date: string;
  end_date: string | null;
  count: number | null;
  generated_until: string | null;
}
