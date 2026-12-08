'use client';

import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { useBudget } from '@/lib/data';
import { todayISO } from '@/lib/dates';
import { eur, eurSigned } from '@/lib/format';
import { parseNum } from '@/lib/parse';
import { estimateSavings, savingsView } from '@/lib/projects';
import type { ProjectsSummary, SavingsState } from '@/lib/projects';

const fmtDate = (s: string) => s.split('-').reverse().join('/');

/** Vue « Compte épargne » : solde réel, ce qui appartient à chaque cagnotte, et ce qu'il reste à virer. */
export default function SavingsPanel({ sum }: { sum: ProjectsSummary }) {
  const { userId, categories } = useBudget();
  const [state, setState] = useState<SavingsState | null | undefined>(undefined);
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [missing, setMissing] = useState(false);

  const load = useCallback(async () => {
    try {
      setState(await estimateSavings(categories, todayISO()));
      setMissing(false);
    } catch {
      setMissing(true);
      setState(null);
    }
  }, [categories]);

  useEffect(() => {
    load();
  }, [load]);

  async function save() {
    const n = parseNum(value);
    if (n === null) return setError('Entre le solde de ton compte épargne.');
    setBusy(true);
    setError(null);
    const { error: err } = await supabase.from('budget_savings_checks').insert({ user_id: userId, date: todayISO(), balance: n });
    setBusy(false);
    if (err) {
      setError(err.message.includes('budget_savings_checks') ? 'Il faut d’abord relancer supabase/schema.sql en entier dans le SQL Editor de Supabase.' : err.message);
      return;
    }
    setValue('');
    await load();
  }

  if (state === undefined) return <div className="center">Chargement…</div>;
  const view = savingsView(sum, state, 0);

  return (
    <>
      {missing && <div className="alert bad">Il faut d’abord relancer supabase/schema.sql en entier dans le SQL Editor de Supabase.</div>}

      <div className="card">
        {state ? (
          <>
            <div className="small muted">Solde estimé du compte épargne</div>
            <div style={{ fontSize: '1.6rem', fontWeight: 800 }}>{eur(state.balance)}</div>
            <div className="small muted">
              Saisi le {fmtDate(state.checkDate)} : {eur(state.checkBalance)}
              {Math.abs(state.transfersSince) >= 0.01 ? ` · ${eurSigned(state.transfersSince)} de virements notés depuis` : ''}
            </div>
          </>
        ) : (
          <>
            <b>Indique le solde de ton compte épargne</b>
            <p className="small muted">
              Une seule fois pour commencer. Ensuite, les virements que tu notes en « Épargne / transfert » s&apos;ajoutent tout seuls : tu n&apos;as
              qu&apos;à remettre le solde à jour de temps en temps.
            </p>
          </>
        )}
        <div className="spacer" />
        <div className="row">
          <input inputMode="decimal" placeholder={state ? 'Mettre à jour le solde (€)' : 'Solde du compte épargne (€)'} value={value} onChange={(e) => setValue(e.target.value)} />
          <button className="btn small" onClick={save} disabled={busy}>Enregistrer</button>
        </div>
        {error && <p className="error-text">{error}</p>}
        {state && <p className="small muted" style={{ marginBottom: 0 }}>Saisis le solde <b>après</b> avoir fait un virement, pour qu&apos;il ne soit pas compté deux fois.</p>}
      </div>

      {state && view.toTransfer > 0.004 && (
        <div className="alert bad">
          💸 Il te reste <b>{eur(view.toTransfer)}</b> à virer vers ton compte épargne pour couvrir toutes tes cagnottes.
          Quand tu le fais, note le virement avec la catégorie « Épargne » (par exemple : <i>{Math.ceil(view.toTransfer)} épargne</i>).
        </div>
      )}
      {state && view.toTransfer <= 0.004 && sum.list.length > 0 && (
        <div className="alert good">✅ Tes cagnottes sont toutes couvertes par ton compte épargne.</div>
      )}

      {state && (
        <>
          <h2>Répartition de ton compte épargne</h2>
          <div className="card tight">
            {sum.list.map((p) => (
              <div key={p.cat.id} className="tx" style={{ cursor: 'default' }}>
                <span className="em">{p.cat.emoji}</span>
                <span className="grow"><div className="lb">{p.cat.name}</div><div className="ct">cagnotte</div></span>
                <span className="am">{eur(p.held)}</span>
              </div>
            ))}
            <div className="tx" style={{ cursor: 'default' }}>
              <span className="em">🐷</span>
              <span className="grow"><div className="lb">Épargne libre (non affectée)</div><div className="ct">dans aucun projet</div></span>
              <span className="am">{eur(view.unallocated)}</span>
            </div>
            {view.toTransfer > 0.004 && (
              <div className="tx" style={{ cursor: 'default' }}>
                <span className="em">⏳</span>
                <span className="grow"><div className="lb">Pas encore viré</div><div className="ct">promis aux cagnottes</div></span>
                <span className="am" style={{ color: 'var(--over)' }}>{eur(view.toTransfer)}</span>
              </div>
            )}
          </div>
          <p className="small muted">
            Total des cagnottes : {eur(sum.heldTotal)} · Sur le compte épargne : {eur(state.balance)}.
            L&apos;argent des cagnottes déjà viré n&apos;est plus retiré de ton solde disponible : seul ce qu&apos;il reste à virer l&apos;est.
          </p>
        </>
      )}
    </>
  );
}
