'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { useBudget } from '@/lib/data';
import { getPeriod, todayISO } from '@/lib/dates';
import { eur, eurSigned } from '@/lib/format';
import { parseNum } from '@/lib/parse';
import { ensureContributions, fetchMoves, fetchProjectTxs, reachLabel, summarizeProjects } from '@/lib/projects';
import type { Category, PotMove, Tx } from '@/lib/types';
import { Sheet } from '@/components/ui';
import SavingsPanel from '@/components/SavingsPanel';

const fmtDate = (s: string) => s.split('-').reverse().join('/');

function ProjectForm({
  cat,
  onClose,
  onSaved,
}: {
  cat: Category | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { userId, categories, settings } = useBudget();
  const [emoji, setEmoji] = useState(cat?.emoji ?? '🎯');
  const [name, setName] = useState(cat?.name ?? '');
  const [monthly, setMonthly] = useState(cat?.monthly_budget ? String(cat.monthly_budget).replace('.', ',') : '');
  const [goal, setGoal] = useState(cat?.goal ? String(cat.goal).replace('.', ',') : '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    const n = name.trim();
    if (!n) return setError('Donne un nom au projet.');
    const m = monthly.trim() === '' ? 0 : parseNum(monthly);
    const g = goal.trim() === '' ? null : parseNum(goal);
    if (m === null || m < 0) return setError('Montant mensuel invalide.');
    if (goal.trim() !== '' && (g === null || g <= 0)) return setError('Objectif invalide (laisse vide s’il n’y en a pas).');
    setBusy(true);
    setError(null);
    const p = getPeriod(0, settings.month_start_day);
    if (cat) {
      const { error: err } = await supabase
        .from('budget_categories')
        .update({ emoji: emoji || '🎯', name: n, monthly_budget: m > 0 ? m : null, goal: g })
        .eq('id', cat.id);
      if (err) {
        setBusy(false);
        return setError(err.message.includes('duplicate') ? 'Ce nom existe déjà.' : err.message);
      }
      // le versement du mois en cours suit le nouveau montant (sauf si tu l'as passé)
      const { data: row } = await supabase
        .from('budget_pot_moves')
        .select('id,amount')
        .eq('category_id', cat.id)
        .eq('kind', 'contribution')
        .eq('period_start', p.start)
        .maybeSingle();
      if (row && Number(row.amount) > 0) await supabase.from('budget_pot_moves').update({ amount: m }).eq('id', row.id);
    } else {
      const { error: err } = await supabase.from('budget_categories').insert({
        user_id: userId,
        name: n,
        emoji: emoji || '🎯',
        kind: 'projet',
        monthly_budget: m > 0 ? m : null,
        goal: g,
        start_date: p.start,
        sort: categories.length,
      });
      if (err) {
        setBusy(false);
        const msg = err.message.includes('duplicate')
          ? 'Ce nom existe déjà.'
          : err.message.includes('kind_check') || err.message.includes('start_date') || err.message.includes('goal')
            ? 'Il faut d’abord relancer supabase/schema.sql en entier dans le SQL Editor de Supabase.'
            : err.message;
        return setError(msg);
      }
    }
    setBusy(false);
    onSaved();
    onClose();
  }

  return (
    <Sheet title={cat ? 'Modifier le projet' : 'Nouveau projet'} onClose={onClose}>
      <div className="row">
        <input value={emoji} onChange={(e) => setEmoji(e.target.value)} maxLength={4} style={{ width: 64, textAlign: 'center' }} />
        <input placeholder="Nom (ex : Déco salon)" value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <label className="field">Je mets de côté chaque mois (€)
        <input inputMode="decimal" placeholder="ex : 50 (vide = pas de versement automatique)" value={monthly} onChange={(e) => setMonthly(e.target.value)} />
      </label>
      <label className="field">Objectif (€, facultatif)
        <input inputMode="decimal" placeholder="ex : 300 pour un meuble" value={goal} onChange={(e) => setGoal(e.target.value)} />
      </label>
      {!cat && (
        <p className="small muted" style={{ marginTop: -4 }}>
          Le premier versement compte dès ce mois-ci. Pour un achat, range-le ensuite dans ce projet comme catégorie : il sortira de la cagnotte.
        </p>
      )}
      {error && <p className="error-text">{error}</p>}
      <button className="btn block" onClick={save} disabled={busy}>Enregistrer</button>
    </Sheet>
  );
}

function TopupForm({ cat, onClose, onSaved }: { cat: Category; onClose: () => void; onSaved: () => void }) {
  const { userId } = useBudget();
  const [amount, setAmount] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function go(sign: 1 | -1, fromSavings = false) {
    const n = parseNum(amount);
    if (n === null || n <= 0) return setError('Entre un montant.');
    setBusy(true);
    const { error: err } = await supabase.from('budget_pot_moves').insert({
      user_id: userId,
      category_id: cat.id,
      kind: fromSavings ? 'fromsavings' : 'topup',
      date: todayISO(),
      amount: sign * n,
      label: fromSavings ? "Pris sur l'épargne libre" : sign > 0 ? 'Ajout' : 'Retrait',
    });
    setBusy(false);
    if (err) return setError(err.message);
    onSaved();
    onClose();
  }

  return (
    <Sheet title={`${cat.emoji} ${cat.name}`} onClose={onClose}>
      <label className="field">Montant (€)
        <input inputMode="decimal" autoFocus placeholder="ex : 30" value={amount} onChange={(e) => setAmount(e.target.value)} />
      </label>
      <p className="small muted" style={{ marginTop: -4 }}>
        « Mettre de côté » retire cet argent de ton reste à vivre pour le réserver au projet. « Reprendre » le rend disponible.
      </p>
      {error && <p className="error-text">{error}</p>}
      <div className="row">
        <button className="btn block" onClick={() => go(1)} disabled={busy}>＋ Mettre de côté</button>
        <button className="btn ghost block" onClick={() => go(-1)} disabled={busy}>− Reprendre</button>
      </div>
      <div className="spacer" />
      <button className="btn ghost block" onClick={() => go(1, true)} disabled={busy}>🐷 Prendre sur mon épargne libre</button>
      <p className="small muted">
        Pour l&apos;argent qui est déjà sur ton livret : la cagnotte augmente, mais ton reste à vivre ne bouge pas et rien n&apos;est à virer.
      </p>
    </Sheet>
  );
}

export default function ProjetsPage() {
  const { userId, categories, settings, reload } = useBudget();
  const [moves, setMoves] = useState<PotMove[]>([]);
  const [ptxs, setPtxs] = useState<Tx[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [edit, setEdit] = useState<Category | 'new' | null>(null);
  const [topup, setTopup] = useState<Category | null>(null);
  const [detail, setDetail] = useState<Category | null>(null);
  const [showDone, setShowDone] = useState(false);
  const [view, setView] = useState<'cagnottes' | 'epargne'>('cagnottes');

  const period = useMemo(() => getPeriod(0, settings.month_start_day), [settings.month_start_day]);
  const all = useMemo(() => categories.filter((c) => c.kind === 'projet'), [categories]);
  const ids = useMemo(() => all.map((c) => c.id).join(','), [all]);

  const load = useCallback(async () => {
    try {
      setMoves(await fetchMoves());
      setPtxs(await fetchProjectTxs(ids ? ids.split(',') : []));
      setProblem(null);
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      setProblem(m.includes('budget_pot_moves') ? 'Il faut d’abord relancer supabase/schema.sql en entier dans le SQL Editor de Supabase (une table a été ajoutée).' : m);
    }
    setLoaded(true);
  }, [ids]);

  useEffect(() => {
    load();
  }, [load]);

  const sum = useMemo(() => summarizeProjects(categories, moves, ptxs, period, todayISO()), [categories, moves, ptxs, period]);
  const done = all.filter((c) => c.archived);

  async function changed() {
    await reload();
    await load();
  }

  async function toggleSkip(cat: Category, skipped: boolean) {
    const m = cat.monthly_budget ?? 0;
    const { data: row } = await supabase
      .from('budget_pot_moves')
      .select('id')
      .eq('category_id', cat.id)
      .eq('kind', 'contribution')
      .eq('period_start', period.start)
      .maybeSingle();
    if (row) await supabase.from('budget_pot_moves').update({ amount: skipped ? m : 0 }).eq('id', row.id);
    else if (!skipped) {
      await supabase.from('budget_pot_moves').insert({
        user_id: userId,
        category_id: cat.id,
        kind: 'contribution',
        date: period.start,
        period_start: period.start,
        amount: 0,
      });
    }
    await load();
  }

  async function archive(cat: Category, value: boolean) {
    const patch: Record<string, unknown> = { archived: value };
    if (!value) patch.start_date = period.start; // on rouvre : les versements reprennent ce mois-ci, sans rattraper le passé
    await supabase.from('budget_categories').update(patch).eq('id', cat.id);
    setDetail(null);
    if (!value) {
      await ensureContributions(userId, categories.map((c) => (c.id === cat.id ? { ...c, archived: false, start_date: period.start } : c)), settings);
    }
    await changed();
  }

  async function remove(cat: Category) {
    if (!confirm(`Supprimer le projet « ${cat.name} » ? Ses achats resteront dans tes opérations, sans catégorie.`)) return;
    await supabase.from('budget_categories').delete().eq('id', cat.id);
    setDetail(null);
    await changed();
  }

  const history = (cat: Category) => {
    const rows: { key: string; date: string; label: string; amount: number }[] = [];
    for (const m of moves.filter((x) => x.category_id === cat.id && x.kind !== 'dismissed')) {
      if (m.kind === 'contribution' && m.amount === 0) continue;
      rows.push({
        key: `m${m.id}`,
        date: m.date,
        amount: m.amount,
        label: m.kind === 'contribution' ? 'Versement du mois' : m.kind === 'leftover' ? 'Reste du mois mis de côté' : m.label ?? 'Ajout',
      });
    }
    for (const t of ptxs.filter((x) => x.category_id === cat.id)) rows.push({ key: `t${t.id}`, date: t.date, amount: t.amount, label: t.label });
    return rows.sort((a, b) => b.date.localeCompare(a.date)).slice(0, 15);
  };

  return (
    <>
      <div className="row between">
        <h1>Projets</h1>
        {view === 'cagnottes' && <button className="btn small" onClick={() => setEdit('new')}>＋ Nouveau</button>}
      </div>
      <div className="seg">
        <button className={view === 'cagnottes' ? 'on' : ''} onClick={() => setView('cagnottes')}>Cagnottes</button>
        <button className={view === 'epargne' ? 'on' : ''} onClick={() => setView('epargne')}>Compte épargne</button>
      </div>

      {view === 'epargne' && loaded && <SavingsPanel sum={sum} />}

      {view === 'cagnottes' && problem && <div className="alert bad">{problem}</div>}
      {!loaded && <div className="center">Chargement…</div>}

      {view === 'cagnottes' && loaded && !problem && sum.list.length === 0 && (
        <div className="card">
          <b>Pas encore de projet</b>
          <p className="small muted">
            Un projet, c&apos;est une cagnotte : tu y mets un peu chaque mois (ex. 50 € pour la déco), elle grossit d&apos;un mois sur l&apos;autre,
            et quand tu achètes quelque chose pour ce projet, l&apos;achat sort de la cagnotte. Tu peux aussi créer une « Réserve » sans objectif pour les coups durs.
          </p>
          <button className="btn" onClick={() => setEdit('new')}>Créer mon premier projet</button>
        </div>
      )}

      {view === 'cagnottes' && sum.list.length > 0 && (
        <p className="small muted">
          Mis de côté ce mois-ci : <b>{eur(sum.contribTotal, 0)}</b> · Total dans les cagnottes : <b>{eur(sum.heldTotal, 0)}</b>. Cet argent est retiré de ton reste à vivre.
        </p>
      )}

      {view === 'cagnottes' && sum.list.map((p) => {
        const c = p.cat;
        const goal = c.goal ?? 0;
        const pct = goal > 0 ? Math.min(100, Math.max(0, (p.balance / goal) * 100)) : 0;
        return (
          <div key={c.id} className="card">
            <button className="tx" style={{ padding: 0, border: 0 }} onClick={() => setDetail(c)}>
              <span className="em">{c.emoji}</span>
              <span className="grow">
                <div className="lb">{c.name}</div>
                <div className="ct">
                  {(c.monthly_budget ?? 0) > 0 ? `+${eur(c.monthly_budget ?? 0, 0)} / mois` : 'Pas de versement automatique'}
                  {p.skipped ? ' · ce mois-ci passé' : ''}
                </div>
              </span>
              <span className="am"><b>{eur(p.balance)}</b>{goal > 0 ? <span className="muted"> / {eur(goal, 0)}</span> : null}</span>
            </button>
            {goal > 0 && <div className={`bar ${p.balance >= goal ? 'ok' : 'warn'}`} style={{ marginTop: 10 }}><i style={{ width: `${pct}%` }} /></div>}
            <p className="small muted" style={{ margin: '8px 0' }}>
              {p.balance < 0
                ? `Tu as dépensé ${eur(-p.balance)} de plus que la cagnotte : ça se retire de ton reste à vivre.`
                : goal > 0 && p.monthsLeft === 0
                  ? '🎉 Objectif atteint : tu peux acheter !'
                  : goal > 0 && p.monthsLeft !== null
                    ? `Objectif atteint dans ${p.monthsLeft} mois (vers ${reachLabel(p.monthsLeft, period)}).`
                    : goal > 0
                      ? 'Fixe un versement mensuel pour voir quand tu atteindras ton objectif.'
                      : p.spentPeriod > 0
                        ? `Dépensé ce mois-ci : ${eur(p.spentPeriod)}.`
                        : 'Pas d’objectif : la cagnotte grossit à ton rythme.'}
            </p>
            <div className="row">
              {(c.monthly_budget ?? 0) > 0 && (
                <button className="btn ghost small" onClick={() => toggleSkip(c, p.skipped)}>
                  {p.skipped ? 'Reprendre ce mois-ci' : 'Passer ce mois-ci'}
                </button>
              )}
              <button className="btn ghost small" onClick={() => setTopup(c)}>＋ / − Argent</button>
              <button className="btn ghost small" onClick={() => setEdit(c)}>Modifier</button>
            </div>
          </div>
        );
      })}

      {view === 'cagnottes' && done.length > 0 && (
        <>
          <button className="btn ghost small" onClick={() => setShowDone(!showDone)}>{showDone ? 'Masquer' : 'Voir'} les projets terminés ({done.length})</button>
          {showDone && (
            <div className="card tight">
              {done.map((c) => (
                <div key={c.id} className="tx" style={{ cursor: 'default' }}>
                  <span className="em">{c.emoji}</span>
                  <span className="grow"><div className="lb">{c.name}</div></span>
                  <button className="btn ghost small" onClick={() => archive(c, false)}>Rouvrir</button>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {edit && <ProjectForm cat={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onSaved={changed} />}
      {topup && <TopupForm cat={topup} onClose={() => setTopup(null)} onSaved={load} />}
      {detail && (
        <Sheet title={`${detail.emoji} ${detail.name}`} onClose={() => setDetail(null)}>
          <b className="small">Historique</b>
          {history(detail).length === 0 ? (
            <p className="small muted">Rien pour l&apos;instant.</p>
          ) : (
            <div className="card tight">
              {history(detail).map((h) => (
                <div key={h.key} className="tx" style={{ cursor: 'default' }}>
                  <span className="grow">
                    <div className="lb">{h.label}</div>
                    <div className="ct">{fmtDate(h.date)}</div>
                  </span>
                  <span className={`am ${h.amount > 0 ? 'pos' : ''}`}>{eurSigned(h.amount)}</span>
                </div>
              ))}
            </div>
          )}
          <p className="small muted">Les achats du projet : dans Opérations, mets la catégorie « {detail.name} » (ou choisis-la en saisissant la dépense).</p>
          <div className="row">
            <button className="btn ghost small" onClick={() => archive(detail, true)}>Marquer comme terminé</button>
            <button className="btn danger small" onClick={() => remove(detail)}>Supprimer</button>
          </div>
        </Sheet>
      )}
    </>
  );
}
