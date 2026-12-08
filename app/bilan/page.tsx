'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { useBudget } from '@/lib/data';
import { fetchAll, fetchBookedSince, normTx } from '@/lib/actions';
import { parseNum } from '@/lib/parse';
import { todayISO } from '@/lib/dates';
import { eur, eurSigned, round2 } from '@/lib/format';
import type { Checkup, Tx } from '@/lib/types';

const fmtDate = (s: string) => s.split('-').reverse().join('/');

export default function BilanPage() {
  const { userId, categories, catById } = useBudget();
  const [checkups, setCheckups] = useState<Checkup[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [date, setDate] = useState(todayISO());
  const [balance, setBalance] = useState('');
  const [win, setWin] = useState<Tx[]>([]);
  const [booked, setBooked] = useState<Tx[]>([]);
  const [addGap, setAddGap] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const last = checkups[0];

  // solde et date préremplis depuis l'import PDF (?balance=462.68&date=2026-11-29)
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const b = p.get('balance');
    const d = p.get('date');
    if (b) setBalance(b.replace('.', ','));
    if (d && /^\d{4}-\d{2}-\d{2}$/.test(d)) setDate(d);
  }, []);

  const loadCheckups = useCallback(async () => {
    const { data } = await supabase
      .from('budget_checkups')
      .select('*')
      .order('date', { ascending: false })
      .order('created_at', { ascending: false });
    setCheckups(
      ((data ?? []) as Checkup[]).map((c) => ({
        ...c,
        bank_balance: Number(c.bank_balance),
        computed_balance: c.computed_balance === null ? null : Number(c.computed_balance),
        gap: c.gap === null ? null : Number(c.gap),
      })),
    );
    setLoaded(true);
  }, []);

  useEffect(() => {
    loadCheckups();
  }, [loadCheckups]);

  // opérations entre le dernier bilan (exclu) et la date choisie (incluse)
  const loadWindow = useCallback(async () => {
    if (!last) {
      setWin([]);
      setBooked([]);
      return;
    }
    // enregistrées par la banque = importées (PDF) après le dernier bilan, même avec une date plus ancienne
    setBooked(await fetchBookedSince(last, date));
    const rows = await fetchAll<Tx>((from, to) =>
      supabase
        .from('budget_transactions')
        .select('*')
        .gt('date', last.date)
        .lte('date', date)
        .order('date', { ascending: false })
        .range(from, to),
    );
    setWin(rows.map(normTx));
  }, [last, date]);

  useEffect(() => {
    loadWindow();
  }, [loadWindow]);

  const bank = parseNum(balance);
  const calc = useMemo(() => {
    if (!last) return null;
    // Seules les opérations déjà ENREGISTRÉES par la banque (présentes dans un PDF importé APRÈS le dernier bilan) comptent :
    // le solde « enregistré » de la banque ne contient pas les opérations en cours.
    const counted = [...booked].sort((a, b) => b.date.localeCompare(a.date));
    const notYet = win.filter((t) => t.import_hash === null && t.source !== 'adjustment');
    const movement = counted.reduce((s, t) => s + t.amount, 0);
    const notYetSum = notYet.reduce((s, t) => s + t.amount, 0);
    const computed = last.bank_balance + movement;
    const gap = bank === null ? null : round2(bank - computed);
    return { counted, notYet, movement, notYetSum, computed, gap };
  }, [last, win, booked, bank]);

  async function validate() {
    if (bank === null) {
      setMsg('Entre le solde enregistré par ta banque.');
      return;
    }
    setBusy(true);
    setMsg(null);
    const { error } = await supabase.from('budget_checkups').insert({
      user_id: userId,
      date,
      bank_balance: bank,
      computed_balance: calc ? round2(calc.computed) : null,
      gap: calc?.gap ?? null,
    });
    if (error) {
      setBusy(false);
      setMsg(error.message);
      return;
    }
    if (addGap && calc?.gap && Math.abs(calc.gap) >= 0.01) {
      const divers = categories.find((c) => c.name === 'Divers') ?? categories.find((c) => c.kind === 'variable');
      await supabase.from('budget_transactions').insert({
        user_id: userId,
        date,
        label: 'Écart du bilan (non saisi)',
        amount: calc.gap,
        category_id: calc.gap < 0 ? divers?.id ?? null : null,
        source: 'adjustment',
        checked: true,
      });
    }
    setBalance('');
    setAddGap(false);
    setBusy(false);
    await loadCheckups();
  }

  async function removeLast() {
    if (!last || !confirm('Supprimer le dernier bilan ?')) return;
    await supabase.from('budget_checkups').delete().eq('id', last.id);
    await loadCheckups();
  }

  async function resetAll() {
    if (!confirm('Supprimer tous les bilans et repartir d’un nouveau point de départ ? (tes opérations ne sont pas touchées)')) return;
    await supabase.from('budget_checkups').delete().in('id', checkups.map((c) => c.id));
    await loadCheckups();
  }

  const BalanceHelp = () => (
    <p className="small muted" style={{ marginTop: -4 }}>
      Sur le PDF du CIC, prends le montant à droite de <b>« Opérations enregistrées »</b> (pas le « Solde disponible », qui
      retire aussi les opérations en cours). Pense à <b>importer le PDF avant</b> de faire le bilan.
    </p>
  );

  if (!loaded) return <div className="center">Chargement…</div>;

  const row = (t: Tx) => {
    const c = catById(t.category_id);
    return (
      <div key={t.id} className="tx" style={{ cursor: 'default' }}>
        <span className="grow">
          <div className="lb">{c?.emoji ?? '🏷️'} {t.label}</div>
          <div className="ct">{fmtDate(t.date)}</div>
        </span>
        <span className={`am ${t.amount > 0 ? 'pos' : ''}`}>{eurSigned(t.amount)}</span>
      </div>
    );
  };

  return (
    <>
      <h1>Bilan</h1>

      {!last ? (
        <div className="card">
          <b>Premier bilan : on fixe le point de départ</b>
          <p className="small muted">
            Importe d&apos;abord ton PDF, puis note ici le solde <b>enregistré</b> de ton compte. À partir de là, à chaque bilan je compare
            ce que mon calcul prévoit avec ce que la banque affiche vraiment.
          </p>
          <label className="field">Date du solde
            <input type="date" value={date} max={todayISO()} onChange={(e) => setDate(e.target.value)} />
          </label>
          <label className="field">Solde enregistré par la banque (€)
            <input inputMode="decimal" placeholder="ex : 462,68" value={balance} onChange={(e) => setBalance(e.target.value)} />
          </label>
          <BalanceHelp />
          {msg && <p className="error-text">{msg}</p>}
          <button className="btn block" onClick={validate} disabled={busy}>Enregistrer le point de départ</button>
        </div>
      ) : (
        <>
          <div className="card">
            <div className="small muted">Dernier bilan : {fmtDate(last.date)}</div>
            <div style={{ fontSize: '1.4rem', fontWeight: 700 }}>{eur(last.bank_balance)}</div>
            {last.gap !== null && Math.abs(last.gap) >= 1 && (
              <div className="small muted">Écart constaté à l&apos;époque : {eurSigned(last.gap)}</div>
            )}
          </div>

          <div className="card">
            <b>Nouveau bilan</b>
            <div className="spacer" />
            <label className="field">Date du solde
              <input type="date" value={date} min={last.date} max={todayISO()} onChange={(e) => setDate(e.target.value)} />
            </label>
            <label className="field">Solde enregistré par la banque (€)
              <input inputMode="decimal" placeholder="ex : 462,68" value={balance} onChange={(e) => setBalance(e.target.value)} />
            </label>
            <BalanceHelp />

            {calc && (
              <div className="small" style={{ marginBottom: 10 }}>
                <div className="row between"><span className="muted">Solde du dernier bilan</span><span>{eur(last.bank_balance)}</span></div>
                <div className="row between"><span className="muted">Opérations enregistrées depuis ({calc.counted.length})</span><span>{eurSigned(calc.movement)}</span></div>
                <div className="row between"><b>Solde calculé</b><b>{eur(calc.computed)}</b></div>
              </div>
            )}

            {calc && calc.gap !== null && (
              <>
                {Math.abs(calc.gap) < 1 ? (
                  <div className="alert good">✅ Tout colle avec ta banque (écart {eurSigned(calc.gap)}).</div>
                ) : (
                  <div className="alert bad">
                    ⚠️ Écart de <b>{eurSigned(calc.gap)}</b>.{' '}
                    {calc.gap < 0
                      ? "Ta banque affiche moins que mon calcul : il manque sûrement une dépense."
                      : "Ta banque affiche plus que mon calcul : un revenu non saisi, ou une dépense comptée en double ?"}{' '}
                    Vérifie que tu as bien importé le dernier PDF et regarde les listes ci-dessous.
                  </div>
                )}
                {Math.abs(calc.gap) >= 1 && (
                  <label className="row small" style={{ margin: '4px 0 12px' }}>
                    <input type="checkbox" checked={addGap} onChange={(e) => setAddGap(e.target.checked)} />
                    Ajouter cet écart ({eurSigned(calc.gap)}) dans mes opérations (à n&apos;utiliser que si tu es sûre que c&apos;est une vraie opération oubliée)
                  </label>
                )}
              </>
            )}

            {msg && <p className="error-text">{msg}</p>}
            <button className="btn block" onClick={validate} disabled={busy || bank === null}>Valider ce bilan</button>
          </div>

          {calc && calc.counted.length > 0 && (
            <>
              <h2>Comptées dans le calcul</h2>
              <p className="small muted" style={{ marginTop: -4 }}>
                Opérations enregistrées par la banque, c&apos;est-à-dire importées depuis un PDF après ton dernier bilan (même si leur date est plus ancienne).
              </p>
              <div className="card tight">{calc.counted.map(row)}</div>
            </>
          )}
          {calc && calc.notYet.length > 0 && (
            <>
              <h2>Pas encore enregistrées par la banque</h2>
              <p className="small muted" style={{ marginTop: -4 }}>
                Saisies par toi ({eurSigned(calc.notYetSum)} au total) mais pas encore dans un PDF importé : elles ne comptent pas ici et seront rapprochées automatiquement à l&apos;import suivant.
              </p>
              <div className="card tight">{calc.notYet.map(row)}</div>
            </>
          )}

          {checkups.length > 0 && (
            <>
              <h2>Historique des bilans</h2>
              <div className="card tight">
                {checkups.map((c) => (
                  <div key={c.id} className="tx" style={{ cursor: 'default' }}>
                    <span className="grow">
                      <div className="lb">{fmtDate(c.date)}</div>
                      <div className="ct">
                        {c.gap === null ? 'Point de départ' : Math.abs(c.gap) < 1 ? '✅ Tout collait' : `Écart ${eurSigned(c.gap)}`}
                      </div>
                    </span>
                    <span className="am">{eur(c.bank_balance)}</span>
                  </div>
                ))}
              </div>
              <div className="row">
                <button className="btn danger small" onClick={removeLast}>Supprimer le dernier bilan</button>
                <button className="btn danger small" onClick={resetAll}>Repartir de zéro</button>
              </div>
            </>
          )}
        </>
      )}
    </>
  );
}
