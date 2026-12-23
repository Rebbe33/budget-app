-- ============================================================
-- Budget app — schéma Supabase (toutes les tables préfixées budget_)
-- À coller dans Supabase > SQL Editor > Run (projet : celui de Vanya / bullet / sport)
-- Peut être relancé sans risque (idempotent).
-- ============================================================

-- Catégories (variable = enveloppe avec budget, fixe = charges fixes, revenu = entrées d'argent)
create table if not exists budget_categories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null,
  emoji text not null default '📦',
  kind text not null default 'variable',
  monthly_budget numeric(10,2),
  sort int not null default 0,
  created_at timestamptz not null default now(),
  unique (user_id, name)
);

-- Types de catégories : variable (enveloppe), fixe, revenu, epargne (épargne / transferts entre comptes), projet (cagnotte)
alter table budget_categories drop constraint if exists budget_categories_kind_check;
alter table budget_categories add constraint budget_categories_kind_check
  check (kind in ('variable','fixe','revenu','epargne','projet'));

-- Enveloppes en pourcentage : part du « restant » (revenus - charges fixes - épargne) + protection
alter table budget_categories add column if not exists share_pct numeric(5,2);
alter table budget_categories add column if not exists locked boolean not null default false;

-- Projets (cagnottes) : versement mensuel (monthly_budget), objectif, première période concernée, projet terminé
alter table budget_categories add column if not exists goal numeric(10,2);
alter table budget_categories add column if not exists start_date date;
alter table budget_categories add column if not exists archived boolean not null default false;

-- Règles apprises : un mot-clé du libellé -> une catégorie
create table if not exists budget_rules (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  keyword text not null,
  category_id uuid not null references budget_categories(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (user_id, keyword)
);

-- Charges / revenus récurrents (ajoutés automatiquement chaque mois)
create table if not exists budget_recurrings (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  label text not null,
  amount numeric(10,2) not null,            -- négatif = dépense, positif = revenu
  category_id uuid references budget_categories(id) on delete set null,
  day_of_month int not null default 1 check (day_of_month between 1 and 31),
  active boolean not null default true,
  generated_for date,                        -- début de la période déjà générée
  created_at timestamptz not null default now()
);

-- Opérations
create table if not exists budget_transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  date date not null,
  label text not null,
  amount numeric(10,2) not null,            -- négatif = dépense, positif = revenu
  category_id uuid references budget_categories(id) on delete set null,
  recurring_id uuid references budget_recurrings(id) on delete set null,
  import_hash text,                          -- empreinte pour ne jamais importer deux fois la même ligne
  checked boolean not null default false,    -- « pointée » = vue sur le relevé bancaire
  source text not null default 'manual',     -- manual | import | recurring
  created_at timestamptz not null default now(),
  unique (user_id, import_hash),
  unique (recurring_id, date)
);
create index if not exists budget_transactions_user_date_idx on budget_transactions (user_id, date);
-- moment où une opération a été vue dans un PDF importé (sert au calcul du solde après un bilan)
alter table budget_transactions add column if not exists imported_at timestamptz;

-- Mouvements des cagnottes : versement mensuel (contribution), reste du mois mis de côté (leftover),
-- ajout / retrait à la main (topup), « reste du mois : je n'en fais rien » (dismissed)
create table if not exists budget_pot_moves (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  category_id uuid references budget_categories(id) on delete cascade,
  kind text not null check (kind in ('contribution','leftover','topup','dismissed')),
  date date not null,
  amount numeric(10,2) not null default 0,
  period_start date,
  label text,
  created_at timestamptz not null default now(),
  unique (category_id, kind, period_start)
);

-- 'fromsavings' = argent mis dans une cagnotte en le prenant sur l'épargne libre déjà sur le livret (ne touche pas au reste à vivre)
alter table budget_pot_moves drop constraint if exists budget_pot_moves_kind_check;
alter table budget_pot_moves add constraint budget_pot_moves_kind_check check (kind in ('contribution','leftover','topup','dismissed','fromsavings'));

-- Compte épargne : solde saisi de temps en temps (entre deux saisies, les virements « Épargne » s'ajoutent tout seuls)
create table if not exists budget_savings_checks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  date date not null,
  balance numeric(12,2) not null,
  created_at timestamptz not null default now()
);

-- Dépenses à venir : paiement en plusieurs fois (installments), mois choisis (months, ex. impôts de janvier à octobre) ou ponctuelle (once, ex. pneus)
create table if not exists budget_plans (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  label text not null,
  amount numeric(10,2) not null check (amount > 0),   -- montant d'un prélèvement
  category_id uuid references budget_categories(id) on delete set null,
  kind text not null,
  months int[],                                        -- mois concernés (1 à 12), pour 'months'
  day_of_month int not null default 1,
  start_date date not null,
  end_date date,
  count int,                                           -- nombre de prélèvements, pour 'installments'
  generated_until date,                                -- les opérations sont créées jusqu'à cette date (une suppression n'est jamais recréée)
  created_at timestamptz not null default now()
);
alter table budget_plans drop constraint if exists budget_plans_kind_check;
alter table budget_plans add constraint budget_plans_kind_check check (kind in ('installments','months','once'));
alter table budget_transactions add column if not exists plan_id uuid references budget_plans(id) on delete set null;
create unique index if not exists budget_transactions_plan_date_uq on budget_transactions (plan_id, date);

-- Check des charges récurrentes : libellés que tu as écartés (ils ne sont plus proposés)
create table if not exists budget_recurring_ignores (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  key text not null,
  created_at timestamptz not null default now(),
  unique (user_id, key)
);

-- Réglages (une ligne par utilisateur)
create table if not exists budget_settings (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  month_start_day int not null default 1 check (month_start_day between 1 and 28),
  expected_income numeric(10,2) not null default 0
);

-- Bilans (comparaison avec le solde réel du compte)
create table if not exists budget_checkups (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  date date not null,
  bank_balance numeric(12,2) not null,
  computed_balance numeric(12,2),
  gap numeric(12,2),
  note text,
  created_at timestamptz not null default now()
);

-- Sécurité : chaque utilisateur ne voit que ses propres lignes
do $$
declare t text;
begin
  foreach t in array array['budget_categories','budget_rules','budget_recurrings','budget_transactions','budget_settings','budget_checkups','budget_pot_moves','budget_savings_checks','budget_plans','budget_recurring_ignores']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists "own rows" on %I', t);
    execute format('create policy "own rows" on %I for all using (user_id = auth.uid()) with check (user_id = auth.uid())', t);
  end loop;
end $$;
