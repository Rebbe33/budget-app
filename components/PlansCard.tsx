'use client';

import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { useBudget } from '@/lib/data';
import { addMonthsClamped, getPeriod, parseISO, todayISO } from '@/lib/dates';
import { eur } from '@/lib/format';
import { parseNum } from '@/lib/parse';
import { describePlan, ensurePlans, fetchPlanTxs, fetchPlans, MONTH_NAMES } from '@/lib/plans';
import type { Category, Plan, Tx } from '@/lib/types';
import { Sheet } from './ui';

function PlanForm({ plan, onClose, onSaved, onDelete }: { plan: Plan | null; onClose: () => void; onSaved: () => void; onDelete?: () => void }) {
  const { userId, categories, settings } = useBudget();
  const choices: Category[] = [
    ...categories.filter((c) => c.kind === 'fixe'),
    ...categories.filter((c) => c.kind === 'projet' && !c.archived),
    ...categories.filter((c) => c.kind === 'variable'),
  ];
  const [label, setLabel] = useState(plan?.label ?? '');
  const [amount, setAmount] = useState(plan ? String(plan.amount).replace('.', ',') : '');
  const [cat, setCat] = useState<string>(plan?.category_id ?? categories.find((c) => c.kind === 'fixe')?.id ?? '');
  const [kind, setKind] = useState<'installments' | 'months' | 'once'>(plan?.kind ?? 'installments');
  const [onceDate, setOnceDate] = useState(plan?.kind === 'once' ? plan.start_date : addMonthsClamped(todayISO(), 1));
  const [smooth, setSmooth] = useState(false);
  const [count, setCount] = useState('3');
  const [firstDate, setFirstDate] = useState(addMonthsClamped(todayISO(), 1));
  const [months, setMonths] = useState<number[]>([]);
  const [day, setDay] = useState('5');
  const [startDate, setStartDate] = useState(todayISO());
  const [endDate, setEndDate] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const n = parseNum(amount);
  const nCount = Number(count);

  // dépense ponctuelle : mois à couvrir (du mois en cours jusqu'au mois prévu) si on la met de côté petit à petit
  const now = new Date();
  const target = onceDate ? parseISO(onceDate) : now;
  const monthsToTarget = Math.max(1, (target.getFullYear() - now.getFullYear()) * 12 + target.getMonth() - now.getMonth() + 1);
  const monthlyAside = n && n > 0 ? Math.ceil(n / monthsToTarget) : 0;
  const canSmooth = kind === 'once' && monthsToTarget >= 2 && !(categories.find((c) => c.id === cat)?.kind === 'projet');

  // aperçu : combien de prélèvements, pour quel total
  let preview = '';
  if (n && n > 0) {
    if (kind === 'installments' && nCount >= 1) preview = `${nCount} prélèvement${nCount > 1 ? 's' : ''} de ${eur(n)} = ${eur(n * nCount)} au total`;
    if (kind === 'once' && onceDate) preview = smooth && canSmooth ? `${eur(n)} le ${onceDate.split('-').reverse().join('/')} · je mets de côté ≈ ${eur(monthlyAside, 0)} par mois pendant ${monthsToTarget} mois` : `${eur(n)} prévus le ${onceDate.split('-').reverse().join('/')}`;
    if (kind === 'months' && months.length > 0) preview = `${months.length} prélèvement${months.length > 1 ? 's' : ''} par an = ${eur(n * months.length)} sur l'année`;
  }

  async function save() {
    if (!label.trim()) return setError('Donne un nom (ex : Impôts, Achat en 4 fois).');
    if (n === null || n <= 0) return setError('Montant invalide.');
    setBusy(true);
    setError(null);

    if (plan) {
      const { error: err } = await supabase
        .from('budget_plans')
        .update({ label: label.trim(), amount: n, category_id: cat || null, ...(plan.kind === 'once' && onceDate ? { start_date: onceDate, day_of_month: parseISO(onceDate).getDate(), generated_until: onceDate } : {}) })
        .eq('id', plan.id);
      if (err) {
        setBusy(false);
        return setError(err.message);
      }
      // les prélèvements à venir, pas encore vus sur le relevé, suivent
      await supabase
        .from('budget_transactions')
        .update({ label: label.trim(), amount: -n, category_id: cat || null, ...(plan.kind === 'once' && onceDate ? { date: onceDate } : {}) })
        .eq('plan_id', plan.id)
        .is('import_hash', null);
      setBusy(false);
      onSaved();
      return onClose();
    }

    let row: Record<string, unknown>;
    let planCat: string | null = cat || null;
    if (kind === 'once') {
      if (!onceDate) {
        setBusy(false);
        return setError('Choisis la date prévue.');
      }
      if (smooth && canSmooth) {
        // le projet sert de cagnotte : versement mensuel automatique jusqu'à la date, et l'achat sort de la cagnotte
        const { data: proj, error: perr } = await supabase
          .from('budget_categories')
          .insert({
            user_id: userId,
            name: label.trim(),
            emoji: '🎯',
            kind: 'projet',
            monthly_budget: monthlyAside,
            goal: n,
            start_date: getPeriod(0, settings.month_start_day).start,
            sort: categories.length,
          })
          .select('id')
          .single();
        if (perr || !proj) {
          setBusy(false);
          return setError(perr?.message.includes('duplicate') ? 'Un projet porte déjà ce nom : change le nom de la dépense.' : perr?.message ?? 'Erreur');
        }
        planCat = proj.id as string;
      }
      row = { kind, count: 1, start_date: onceDate, day_of_month: parseISO(onceDate).getDate() };
    } else if (kind === 'installments') {
      if (!Number.isInteger(nCount) || nCount < 1 || nCount > 60) {
        setBusy(false);
        return setError('Nombre de prélèvements invalide.');
      }
      if (!firstDate) {
        setBusy(false);
        return setError('Indique la date du prochain prélèvement.');
      }
      row = { kind, count: nCount, start_date: firstDate, day_of_month: parseISO(firstDate).getDate() };
    } else {
      const d = Number(day);
      if (months.length === 0) {
        setBusy(false);
        return setError('Choisis au moins un mois.');
      }
      if (!Number.isInteger(d) || d < 1 || d > 31) {
        setBusy(false);
        return setError('Jour du mois invalide (1 à 31).');
      }
      row = { kind, months: [...months].sort((a, b) => a - b), day_of_month: d, start_date: startDate || todayISO(), end_date: endDate || null };
    }
    const { data, error: err } = await supabase
      .from('budget_plans')
      .insert({ user_id: userId, label: label.trim(), amount: n, category_id: planCat, ...row })
      .select('*')
      .single();
    if (err || !data) {
      setBusy(false);
      return setError(
        err?.message.includes('budget_plans') || err?.message.includes('schema cache')
          ? 'Il faut d’abord relancer supabase/schema.sql en entier dans le SQL Editor de Supabase.'
          : err?.message ?? 'Erreur',
      );
    }
    await ensurePlans(userId, [{ ...(data as Plan), amount: Number((data as Plan).amount) }]);
    setBusy(false);
    onSaved();
    onClose();
  }

  const toggleMonth = (m: number) => setMonths((cur) => (cur.includes(m) ? cur.filter((x) => x !== m) : [...cur, m]));

  return (
    <Sheet title={plan ? 'Modifier la dépense à venir' : 'Nouvelle dépense à venir'} onClose={onClose}>
      <input placeholder="Nom (ex : Impôts, Canapé en 4 fois)" value={label} onChange={(e) => setLabel(e.target.value)} />
      <label className="field">Montant d&apos;un prélèvement (€)
        <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
      </label>
      <label className="field">Catégorie
        <select value={cat} onChange={(e) => setCat(e.target.value)}>
          {choices.map((c) => (
            <option key={c.id} value={c.id}>{c.emoji} {c.name}{c.kind === 'fixe' ? ' (charge fixe)' : c.kind === 'projet' ? ' (projet : sort de la cagnotte)' : ' (enveloppe)'}</option>
          ))}
        </select>
      </label>
      <p className="small muted" style={{ marginTop: -4 }}>
        Une charge fixe est retirée de ton mois avant tes enveloppes. Avec un projet, chaque prélèvement sort de sa cagnotte.
      </p>

      {plan?.kind === 'once' && (
        <label className="field">Date prévue
          <input type="date" value={onceDate} onChange={(e) => setOnceDate(e.target.value)} />
        </label>
      )}

      {!plan && (
        <>
          <div className="seg">
            <button className={kind === 'installments' ? 'on' : ''} onClick={() => setKind('installments')}>En plusieurs fois</button>
            <button className={kind === 'months' ? 'on' : ''} onClick={() => setKind('months')}>Mois choisis</button>
            <button className={kind === 'once' ? 'on' : ''} onClick={() => setKind('once')}>Ponctuelle</button>
          </div>

          {kind === 'once' ? (
            <>
              <label className="field">Date prévue
                <input type="date" value={onceDate} onChange={(e) => setOnceDate(e.target.value)} />
              </label>
              {canSmooth && (
                <label className="row small" style={{ margin: '4px 0 10px' }}>
                  <input type="checkbox" checked={smooth} onChange={(e) => setSmooth(e.target.checked)} />
                  Le mettre de côté petit à petit d&apos;ici là (crée un projet « {label.trim() || 'cette dépense'} »)
                </label>
              )}
              {smooth && canSmooth && (
                <p className="small muted" style={{ marginTop: -4 }}>
                  Le versement mensuel part dès ce mois-ci, et l&apos;achat sortira de la cagnotte à la date prévue. Après l&apos;achat, marque le projet comme terminé (Projets).
                </p>
              )}
            </>
          ) : kind === 'installments' ? (
            <>
              <label className="field">Prélèvements encore à venir
                <input inputMode="numeric" value={count} onChange={(e) => setCount(e.target.value)} />
              </label>
              <label className="field">Date du prochain prélèvement
                <input type="date" value={firstDate} onChange={(e) => setFirstDate(e.target.value)} />
              </label>
              <p className="small muted" style={{ marginTop: -4 }}>Les suivants tombent le même jour, chaque mois.</p>
            </>
          ) : (
            <>
              <div className="chips">
                {MONTH_NAMES.map((name, i) => (
                  <button type="button" key={name} className={`chip ${months.includes(i + 1) ? 'on' : ''}`} onClick={() => toggleMonth(i + 1)}>{name}</button>
                ))}
              </div>
              <div className="row">
                <button type="button" className="btn ghost small" onClick={() => setMonths(Array.from({ length: 10 }, (_, i) => i + 1))}>Janv. → oct.</button>
                <button type="button" className="btn ghost small" onClick={() => setMonths([1, 4, 7, 10])}>Chaque trimestre</button>
                <button type="button" className="btn ghost small" onClick={() => setMonths(Array.from({ length: 12 }, (_, i) => i + 1))}>Tous</button>
              </div>
              <label className="field">Jour du mois
                <input inputMode="numeric" value={day} onChange={(e) => setDay(e.target.value)} />
              </label>
              <label className="field">À partir du
                <input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
              </label>
              <label className="field">Jusqu&apos;au (facultatif)
                <input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
              </label>
              <p className="small muted" style={{ marginTop: -4 }}>Ça se répète chaque année : les prélèvements sont créés 12 mois à l&apos;avance.</p>
            </>
          )}
        </>
      )}

      {preview && <div className="alert good">{preview}</div>}
      {error && <p className="error-text">{error}</p>}
      <button className="btn block" onClick={save} disabled={busy}>Enregistrer</button>
      {onDelete && (
        <>
          <div className="spacer" />
          <button className="btn danger small" onClick={onDelete}>Supprimer ce plan et ses prélèvements à venir</button>
        </>
      )}
    </Sheet>
  );
}

/** Carte « Dépenses à venir » des Réglages : paiements en plusieurs fois, impôts mensualisés, etc. */
export default function PlansCard() {
  const { categories, reload } = useBudget();
  const [plans, setPlans] = useState<Plan[]>([]);
  const [txs, setTxs] = useState<Tx[]>([]);
  const [edit, setEdit] = useState<Plan | 'new' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setPlans(await fetchPlans());
      setTxs(await fetchPlanTxs());
      setProblem(null);
    } catch {
      setProblem('Il faut d’abord relancer supabase/schema.sql en entier dans le SQL Editor de Supabase.');
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function remove(p: Plan) {
    if (!confirm(`Supprimer « ${p.label} » ? Les prélèvements à venir (pas encore vus sur ton relevé) seront supprimés.`)) return;
    await supabase.from('budget_transactions').delete().eq('plan_id', p.id).is('import_hash', null).gte('date', todayISO());
    await supabase.from('budget_plans').delete().eq('id', p.id);
    setEdit(null);
    await load();
    await reload();
  }

  const today = todayISO();
  const upcoming = (p: Plan) => txs.filter((t) => t.plan_id === p.id && t.import_hash === null && t.date >= today);
  const catName = (id: string | null) => categories.find((c) => c.id === id);

  return (
    <div className="card">
      <div className="row between">
        <b>Dépenses à venir</b>
        <button className="btn ghost small" onClick={() => setEdit('new')}>+ Ajouter</button>
      </div>
      <p className="small muted">
        Un achat en plusieurs fois, les impôts qui ne sont pas prélevés toute l&apos;année, le syndic chaque trimestre… Les prélèvements sont créés d&apos;avance
        (modifiables un par un dans Opérations) et se relient tout seuls à ton relevé à l&apos;import.
      </p>
      {problem && <div className="alert bad">{problem}</div>}
      {!problem && plans.length === 0 && <p className="muted small">Aucune pour l&apos;instant.</p>}
      {plans.map((p) => {
        const up = upcoming(p);
        const nextDate = up.length ? up[0].date : null;
        return (
          <button key={p.id} className="tx" onClick={() => setEdit(p)}>
            <span className="em">{catName(p.category_id)?.emoji ?? '📅'}</span>
            <span className="grow">
              <div className="lb">{p.label}</div>
              <div className="ct">
                {describePlan(p, up.length)}
                {nextDate ? ` · prochain le ${nextDate.split('-').reverse().join('/')}` : up.length === 0 ? ' · terminé' : ''}
              </div>
            </span>
            <span className="am">{eur(-p.amount)}</span>
          </button>
        );
      })}

      {edit && (
        <PlanForm
          plan={edit === 'new' ? null : edit}
          onClose={() => setEdit(null)}
          onSaved={async () => { await load(); await reload(); }}
          onDelete={edit === 'new' ? undefined : () => remove(edit)}
        />
      )}
    </div>
  );
}

