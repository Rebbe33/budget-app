'use client';

import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { useBudget } from '@/lib/data';
import { getPeriod, todayISO } from '@/lib/dates';
import { eur, round2 } from '@/lib/format';
import { parseNum } from '@/lib/parse';
import { kindAllowed } from '@/lib/categorize';
import { fetchPlans } from '@/lib/plans';
import { findCandidates } from '@/lib/recurring-check';
import type { Candidate } from '@/lib/recurring-check';
import { Sheet } from './ui';

interface Draft {
  label: string;
  amount: string;
  day: string;
  cat: string;
}

/** « Check » des charges qui reviennent chaque mois : tu valides à la main celles à ajouter à tes charges récurrentes. */
export default function RecurringCheck({ onClose, onChanged }: { onClose: () => void; onChanged: () => void }) {
  const { userId, categories, recurrings, settings } = useBudget();
  const [cands, setCands] = useState<Candidate[] | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [done, setDone] = useState<Record<string, 'added' | 'ignored'>>({});
  const [error, setError] = useState<string | null>(null);

  const ck = (c: Candidate) => `${c.key}|${Math.round(c.amount * 100)}`;

  useEffect(() => {
    (async () => {
      try {
        let plans: Awaited<ReturnType<typeof fetchPlans>> = [];
        try {
          plans = await fetchPlans();
        } catch {
          /* pas encore de table des plans */
        }
        const list = await findCandidates(categories, recurrings, plans, settings, todayISO());
        const d: Record<string, Draft> = {};
        for (const c of list) {
          const income = c.amount > 0;
          const cat = categories.find((x) => x.id === c.categoryId);
          const fixe = categories.find((x) => x.kind === 'fixe');
          d[ck(c)] = {
            label: c.label,
            amount: String(Math.abs(c.amount)).replace('.', ','),
            day: String(c.day),
            cat: cat && kindAllowed(cat.kind, income) ? cat.id : income ? '' : fixe?.id ?? '',
          };
        }
        setDrafts(d);
        setCands(list);
      } catch (e) {
        const m = e instanceof Error ? e.message : String(e);
        setError(m.includes('budget_recurring_ignores') ? 'Il faut d’abord relancer supabase/schema.sql en entier dans le SQL Editor de Supabase.' : m);
        setCands([]);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const set = (c: Candidate, patch: Partial<Draft>) => setDrafts((d) => ({ ...d, [ck(c)]: { ...d[ck(c)], ...patch } }));

  async function add(c: Candidate) {
    const d = drafts[ck(c)];
    const n = parseNum(d.amount);
    const day = Number(d.day);
    if (!d.label.trim() || n === null || n <= 0 || !(day >= 1 && day <= 31)) return setError('Libellé, montant et jour du mois sont nécessaires.');
    setError(null);
    const p = getPeriod(0, settings.month_start_day);
    const { error: err } = await supabase.from('budget_recurrings').insert({
      user_id: userId,
      label: d.label.trim(),
      amount: round2(c.amount > 0 ? n : -n),
      day_of_month: day,
      category_id: d.cat || null,
      active: true,
      // déjà passée ce mois-ci : on ne la recrée pas une deuxième fois pour la période en cours
      generated_for: c.doneThisPeriod ? p.start : null,
    });
    if (err) return setError(err.message);
    setDone((x) => ({ ...x, [ck(c)]: 'added' }));
    onChanged();
  }

  async function ignore(c: Candidate) {
    const { error: err } = await supabase.from('budget_recurring_ignores').upsert({ user_id: userId, key: c.key }, { onConflict: 'user_id,key', ignoreDuplicates: true });
    if (err) return setError(err.message);
    setDone((x) => ({ ...x, [ck(c)]: 'ignored' }));
  }

  const pending = (cands ?? []).filter((c) => !done[ck(c)]);
  const added = Object.values(done).filter((v) => v === 'added').length;

  return (
    <Sheet title="Check des charges récurrentes" onClose={onClose}>
      {cands === null ? (
        <p className="muted">Analyse de ton historique…</p>
      ) : (
        <>
          <p className="small muted" style={{ marginTop: 0 }}>
            J&apos;ai cherché dans tes 8 derniers mois ce qui revient <b>chaque mois</b>, une fois par mois, à peu près le même jour, et qui n&apos;est pas encore
            dans tes charges récurrentes. Les paiements en plusieurs fois sont écartés (ils se saisissent dans « Dépenses à venir »). À toi de valider.
          </p>
          {error && <p className="error-text">{error}</p>}

          {pending.length === 0 && (
            <div className="alert good">
              {cands.length === 0
                ? 'Rien de nouveau à te proposer pour l’instant. Il faut au moins 2 mois d’historique (3 pour un montant qui varie). Reviens après quelques mois d’import.'
                : `✅ C'est tout vu${added > 0 ? ` : ${added} charge${added > 1 ? 's' : ''} ajoutée${added > 1 ? 's' : ''}` : ''}.`}
            </div>
          )}

          {pending.map((c) => {
            const d = drafts[ck(c)];
            const income = c.amount > 0;
            const choices = categories.filter((x) => kindAllowed(x.kind, income) && !x.archived);
            return (
              <div key={ck(c)} className="card">
                <div className="small muted">
                  {income ? 'Revenu' : 'Dépense'} vu sur {c.months} mois · dernière fois le {c.lastDate.split('-').reverse().join('/')}
                  {c.variable ? ' · montant variable (moyenne proposée)' : ''}
                </div>
                <label className="field">Libellé
                  <input value={d.label} onChange={(e) => set(c, { label: e.target.value })} />
                </label>
                <div className="row">
                  <label className="field grow">{c.variable ? 'Montant moyen (€)' : 'Montant (€)'}
                    <input inputMode="decimal" value={d.amount} onChange={(e) => set(c, { amount: e.target.value })} />
                  </label>
                  <label className="field" style={{ width: 90 }}>Jour
                    <input type="number" min={1} max={31} value={d.day} onChange={(e) => set(c, { day: e.target.value })} />
                  </label>
                </div>
                <label className="field">Catégorie
                  <select value={d.cat} onChange={(e) => set(c, { cat: e.target.value })}>
                    <option value="">— aucune —</option>
                    {choices.map((x) => (
                      <option key={x.id} value={x.id}>{x.emoji} {x.name}</option>
                    ))}
                  </select>
                </label>
                <div className="row">
                  <button className="btn small" onClick={() => add(c)}>✓ Ajouter à mes charges récurrentes ({eur(c.amount, 0)}/mois)</button>
                  <button className="btn ghost small" onClick={() => ignore(c)}>✗ Pas une charge fixe</button>
                </div>
              </div>
            );
          })}
        </>
      )}
    </Sheet>
  );
}
