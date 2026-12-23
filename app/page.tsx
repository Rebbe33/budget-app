'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { useBudget } from '@/lib/data';
import { addDays, getPeriod, parseISO, todayISO } from '@/lib/dates';
import { fetchBookedSince, fetchTxBetween, proposeShares } from '@/lib/actions';
import { computeMonth, envelopeTone } from '@/lib/stats';
import { eur, eurSigned } from '@/lib/format';
import { parseNum } from '@/lib/parse';
import { estimateSavings, fetchMoves, fetchProjectTxs, previousLeftover, savedInPeriod, savingsView, summarizeProjects } from '@/lib/projects';
import type { SavingsState } from '@/lib/projects';
import type { Leftover } from '@/lib/projects';
import type { PotMove, Tx } from '@/lib/types';
import QuickAdd from '@/components/QuickAdd';
import { MonthNav, Sheet } from '@/components/ui';

interface Balance {
  available: number; // solde disponible estimé = enregistré + mes saisies pas encore enregistrées
  booked: number; // solde enregistré par la banque (dernier bilan + opérations pointées depuis)
  pendingCount: number;
  pendingSum: number;
  since: string;
  unpaidFixed: number; // charges fixes prévues pas encore vues dans un PDF importé
  carry: number; // report : ce qu'il y avait sur le compte au début de la période
}

export default function HomePage() {
  const { userId, categories, settings, reload, catById } = useBudget();
  const [offset, setOffset] = useState(0);
  const [txs, setTxs] = useState<Tx[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [info, setInfo] = useState<string | null>(null);
  const [showIncome, setShowIncome] = useState(false);
  const [showCalc, setShowCalc] = useState(false);
  const [moves, setMoves] = useState<PotMove[]>([]);
  const [ptxs, setPtxs] = useState<Tx[]>([]);
  const [leftover, setLeftover] = useState<Leftover | null>(null);
  const [savings, setSavings] = useState<SavingsState | null>(null);
  const [upcoming, setUpcoming] = useState<Tx[]>([]);
  const [leftTarget, setLeftTarget] = useState('');
  const [leftAmount, setLeftAmount] = useState('');
  const [balance, setBalance] = useState<Balance | null | undefined>(undefined); // undefined = chargement, null = pas de bilan

  const period = useMemo(() => getPeriod(offset, settings.month_start_day), [offset, settings.month_start_day]);
  const today = todayISO();
  const settingsRef = useRef(settings);
  const catsRef = useRef(categories);
  settingsRef.current = settings;
  catsRef.current = categories;

  // Solde estimé = solde du dernier bilan + opérations depuis ce bilan
  const loadBalance = useCallback(async () => {
    const { data } = await supabase.from('budget_checkups').select('date,bank_balance,created_at').order('date', { ascending: false }).order('created_at', { ascending: false }).limit(1);
    const last = data?.[0];
    if (!last) {
      setBalance(null);
      return;
    }
    // opérations depuis 7 jours avant le bilan : les saisies pas encore enregistrées par la banque ont déjà quitté le solde disponible
    const list = await fetchTxBetween(addDays(last.date, -7), todayISO());
    // « enregistrée par la banque » = présente dans un PDF importé (import_hash), quelle que soit la case « pointée »
    // = importée APRÈS le bilan, même si sa date est plus ancienne (opération qui était « en cours » le jour du bilan)
    const bookedSince = await fetchBookedSince(last);
    const booked = Number(last.bank_balance) + bookedSince.reduce((s, t) => s + t.amount, 0);
    const pending = list.filter((t) => t.import_hash === null && t.source === 'manual');
    const pendingSum = pending.reduce((s, t) => s + t.amount, 0);
    // charges fixes générées automatiquement et pas encore passées sur le compte (d'après les PDF importés)
    const period0 = getPeriod(0, settingsRef.current.month_start_day);
    const periodTxs = await fetchTxBetween(period0.start, period0.end);
    const unpaidFixed = periodTxs
      .filter((t) => t.import_hash === null && (t.source === 'recurring' || t.source === 'planned') && t.amount < 0 && catsRef.current.find((c) => c.id === t.category_id)?.kind === 'fixe')
      .reduce((s, t) => s - t.amount, 0);
    // report du mois précédent = solde enregistré aujourd'hui − ce qui est passé sur le compte depuis le début de la période
    const movedThisPeriod = periodTxs.filter((t) => t.import_hash !== null && t.date <= todayISO()).reduce((s, t) => s + t.amount, 0);
    const carry = booked - movedThisPeriod;
    setBalance({ available: booked + pendingSum, booked, pendingCount: pending.length, pendingSum, since: last.date, unpaidFixed, carry });
  }, []);

  const projIds = useMemo(() => categories.filter((c) => c.kind === 'projet').map((c) => c.id).join(','), [categories]);

  // cagnottes des projets (si la table n'existe pas encore, on continue sans)
  const loadPots = useCallback(async () => {
    try {
      const mv = await fetchMoves();
      setMoves(mv);
      setPtxs(await fetchProjectTxs(projIds ? projIds.split(',') : []));
      setLeftover(offset === 0 ? await previousLeftover(categories, settings, mv) : null);
      setSavings(await estimateSavings(categories, todayISO()));
    } catch {
      setMoves([]);
      setPtxs([]);
      setLeftover(null);
      setSavings(null);
    }
    // prélèvements à venir (3 prochains mois), pas encore vus sur le relevé
    try {
      const up = await fetchTxBetween(addDays(todayISO(), 1), addDays(todayISO(), 92));
      setUpcoming(up.filter((t) => t.amount < 0 && t.import_hash === null && t.source !== 'adjustment'));
    } catch {
      setUpcoming([]);
    }
  }, [projIds, offset, categories, settings]);

  const refresh = useCallback(async () => {
    setTxs(await fetchTxBetween(period.start, period.end));
    setLoaded(true);
    loadBalance();
    loadPots();
  }, [period.start, period.end, loadBalance, loadPots]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const pots = useMemo(() => summarizeProjects(categories, moves, ptxs, period, today), [categories, moves, ptxs, period, today]);
  const sv = useMemo(
    () => savingsView(pots, offset === 0 ? savings : null, savedInPeriod(txs, categories, today)),
    [pots, savings, offset, txs, categories, today],
  );
  // report du compte au départ du mois, moins ce qui est déjà réservé aux projets (cagnottes) : il est réparti
  // entre les enveloppes avec les revenus du mois, et il fait partie du reste à vivre
  const extra = offset === 0 && balance ? balance.carry + pots.adjust + sv.fundedStart : 0;
  const s = useMemo(
    () => computeMonth(txs, categories, settings, period, today, pots.contribTotal, sv.transferCap, extra),
    [txs, categories, settings, period, today, pots.contribTotal, sv.transferCap, extra],
  );
  const incomeLines = useMemo(
    () =>
      txs
        .filter((t) => {
          if (t.date > today || t.amount <= 0) return false;
          const c = t.category_id ? categories.find((x) => x.id === t.category_id) : undefined;
          return !c || c.kind === 'revenu';
        })
        .sort((a, b) => b.date.localeCompare(a.date)),
    [txs, categories, today],
  );
  const noBudgets = s.sumPct === 0;
  const isCurrent = offset === 0;

  async function giveLeftover(l: Leftover) {
    const target = leftTarget || pots.list[0]?.cat.id;
    const amount = leftAmount === '' ? l.amount : parseNum(leftAmount);
    if (!target || amount === null || amount <= 0) {
      setInfo('Entre un montant à mettre de côté.');
      return;
    }
    const { error } = await supabase.from('budget_pot_moves').insert({
      user_id: userId,
      category_id: target,
      kind: 'leftover',
      date: todayISO(),
      amount: Math.min(amount, l.amount),
      period_start: l.periodStart,
      label: `Reste de ${l.label}`,
    });
    if (error) setInfo(error.message);
    else {
      setInfo(`${eur(Math.min(amount, l.amount), 0)} mis de côté.`);
      setLeftAmount('');
    }
    await loadPots();
  }

  async function dismissLeftover(l: Leftover) {
    await supabase.from('budget_pot_moves').insert({ user_id: userId, kind: 'dismissed', date: todayISO(), amount: 0, period_start: l.periodStart });
    await loadPots();
  }

  async function propose() {
    const n = await proposeShares(categories, settings);
    if (n === 0) setInfo("Pas encore assez d'historique : fixe tes pourcentages à la main dans Réglages, ou reviens après un mois d'utilisation.");
    else setInfo(`${n} pourcentages proposés d'après tes derniers mois. Tu peux les ajuster dans Réglages.`);
    await reload();
  }

  // report du mois précédent : seulement sur la période en cours, quand un bilan existe
  const carry = isCurrent && balance ? balance.carry : 0;
  // + report du compte, moins l'argent déjà mis de côté pour les projets (voir lib/projects.ts)
  const reste = s.reste; // inclut déjà le report (voir `extra`)
  const perDay = s.perDay;

  let message = '';
  if (!isCurrent) message = offset < 0 ? 'Bilan de la période' : '';
  else if (reste < 0) message = `Tu as dépassé de ${eur(-reste, 0)} ce que tu avais de disponible.`;
  else if (s.budgetOver > 0) message = `Budgets dépassés de ${eur(s.budgetOver, 0)} au total.`;
  else if (s.status === 'fast') message = 'Tu dépenses un peu plus vite que prévu ce mois-ci.';
  else if (s.daysLeft > 0) message = `≈ ${eur(perDay, 0)} par jour pendant ${s.daysLeft} jour${s.daysLeft > 1 ? 's' : ''}.`;

  return (
    <>
      <MonthNav
        label={period.label}
        onPrev={() => setOffset(offset - 1)}
        onNext={() => setOffset(offset + 1)}
        canNext={offset < 0}
      />

      {isCurrent && <QuickAdd onAdded={refresh} />}

      {s.unclassifiedCount > 0 && (
        <Link href="/operations?filter=unclassified" className="alert">
          🏷️ {s.unclassifiedCount} opération{s.unclassifiedCount > 1 ? 's' : ''} sans catégorie — touche pour les classer
        </Link>
      )}

      {loaded && (
        <>
          <div className={`hero ${reste < 0 ? 'over' : s.status === 'over' ? '' : s.status === 'ok' ? '' : s.status}`}>
            <div className="lbl">Reste à vivre</div>
            <div className="amt">{eur(reste, 0)}</div>
            <div className="sub">{message}</div>
            {isCurrent && balance && Math.abs(carry) >= 1 && (
              <div className="sub" style={{ marginTop: 6 }}>
                dont {eurSigned(carry)} reportés du mois précédent (ce qu&apos;il y avait sur ton compte au départ)
              </div>
            )}
            <div className="sub" style={{ marginTop: 6 }}>
              <button className="btn ghost small" onClick={() => setShowCalc(true)}>🧮 Voir le calcul</button>
            </div>
            {isCurrent && balance && (
              <div className="sub" style={{ marginTop: 6 }}>
                Sur ton compte : <b>{eur(balance.available - balance.unpaidFixed - sv.toTransfer, 0)}</b>
                {balance.unpaidFixed > 0 || sv.toTransfer > 0
                  ? ` (après ${[balance.unpaidFixed > 0 ? `${eur(balance.unpaidFixed, 0)} de charges fixes pas encore passées` : '', sv.toTransfer > 0 ? `${eur(sv.toTransfer, 0)} à virer vers ton épargne pour tes projets` : ''].filter(Boolean).join(' et ')})`
                  : ''}
              </div>
            )}
          </div>

          {isCurrent && leftover && (
            <div className="card">
              <b>🎉 Il te restait {eur(leftover.amount, 0)} en {leftover.label}</b>
              <p className="small muted">
                C&apos;est ce qui n&apos;a pas été dépensé (revenus − charges − épargne − projets − dépenses). Tu peux le mettre de côté pour un projet,
                ou le garder dans ton reste à vivre.
              </p>
              {pots.list.length > 0 ? (
                <>
                  <div className="row">
                    <select value={leftTarget || pots.list[0].cat.id} onChange={(e) => setLeftTarget(e.target.value)}>
                      {pots.list.map((p) => (
                        <option key={p.cat.id} value={p.cat.id}>{p.cat.emoji} {p.cat.name}</option>
                      ))}
                    </select>
                    <input
                      inputMode="decimal"
                      style={{ width: 110 }}
                      value={leftAmount === '' ? String(leftover.amount).replace('.', ',') : leftAmount}
                      onChange={(e) => setLeftAmount(e.target.value)}
                    />
                  </div>
                  <div className="spacer" />
                  <div className="row">
                    <button className="btn small" onClick={() => giveLeftover(leftover)}>Mettre de côté</button>
                    <button className="btn ghost small" onClick={() => dismissLeftover(leftover)}>Garder dans mon reste à vivre</button>
                  </div>
                </>
              ) : (
                <div className="row">
                  <Link href="/projets" className="btn small">Créer un projet ou une réserve</Link>
                  <button className="btn ghost small" onClick={() => dismissLeftover(leftover)}>Garder dans mon reste à vivre</button>
                </div>
              )}
            </div>
          )}

          {isCurrent && balance !== undefined && (
            <Link href="/bilan" className="card row between" style={{ color: 'inherit' }}>
              {balance === null ? (
                <span className="small">⚖️ Fais ton premier bilan pour suivre le solde de ton compte</span>
              ) : (
                <>
                  <span>
                    <span className="small muted">Solde disponible estimé</span>
                    <br />
                    <b style={{ fontSize: '1.2rem' }}>{eur(balance.available)}</b>
                  </span>
                  <span className="small muted right">
                    enregistré par la banque : {eur(balance.booked)}
                    <br />
                    {balance.pendingCount > 0 ? `${balance.pendingSum >= 0 ? '+' : '−'} ${balance.pendingCount} saisie${balance.pendingCount > 1 ? 's' : ''} en cours (${eur(Math.abs(balance.pendingSum))})` : `d'après ton bilan du ${balance.since.split('-').reverse().join('/')}`}
                  </span>
                </>
              )}
            </Link>
          )}

          {showCalc && (() => {
            const adj = extra - carry;
            const onAccount = balance ? balance.available - balance.unpaidFixed - sv.toTransfer : null;
            const gap = onAccount !== null ? onAccount - reste : 0;
            const notSaved = Math.max(0, s.savingsReserve - Math.max(0, s.savedTotal));
            const notProj = Math.max(0, s.projectReserve);
            const other = gap - notSaved - notProj;
            const L = ({ k, v, sign, bold }: { k: string; v: number; sign?: boolean; bold?: boolean }) => (
              <div className="row between" style={{ padding: '4px 0', fontWeight: bold ? 700 : 400 }}>
                <span>{k}</span>
                <span>{sign ? eurSigned(v) : eur(v, 2)}</span>
              </div>
            );
            return (
              <Sheet title="Comment est calculé ton reste à vivre" onClose={() => setShowCalc(false)}>
                <L k="Revenus du mois" v={s.incomeBase} sign />
                {isCurrent && Math.abs(carry) >= 0.005 && <L k="Report : ce qu'il y avait sur le compte au départ" v={carry} sign />}
                {isCurrent && Math.abs(adj) >= 0.005 && <L k="Ajustement projets / compte épargne" v={adj} sign />}
                <L k="Charges fixes" v={-s.fixedTotal} sign />
                <L k={s.savedTotal < 0 ? 'Argent repris sur ton épargne' : s.savedTotal > s.savingsPlanned ? 'Épargne mise de côté' : 'Épargne prévue'} v={-s.savingsReserve} sign />
                <L k="Versement du mois dans tes projets" v={-s.projectReserve} sign />
                <L k="Déjà dépensé (enveloppes + à classer)" v={-s.variableSpent} sign />
                <hr />
                <L k="= Reste à vivre" v={reste} sign bold />
                {isCurrent && onAccount !== null && (
                  <>
                    <div className="spacer" />
                    <b>Et sur ton compte, en vrai</b>
                    <L k="Solde disponible estimé" v={balance!.available} />
                    {balance!.unpaidFixed > 0 && <L k="Charges fixes pas encore passées" v={-balance!.unpaidFixed} sign />}
                    {sv.toTransfer > 0 && <L k="À virer vers ton épargne (projets)" v={-sv.toTransfer} sign />}
                    <hr />
                    <L k="= Sur ton compte" v={onAccount} bold />
                    <div className="spacer" />
                    <b>Pourquoi {Math.abs(gap) < 1 ? "il n'y a pas d'écart" : `les deux diffèrent de ${eur(Math.abs(gap), 0)}`}</b>
                    {Math.abs(gap) >= 1 && (
                      <>
                        <p className="small muted">
                          Le reste à vivre retire dès maintenant ce que tu as prévu de mettre de côté. Le compte, lui, ne baisse qu&apos;au moment du virement.
                        </p>
                        {notSaved >= 0.5 && <L k="Épargne prévue pas encore virée" v={notSaved} />}
                        {notProj >= 0.5 && <L k="Versement projets du mois" v={notProj} />}
                        {Math.abs(other) >= 0.5 && <L k="Autres (argent déjà en projet / sur le livret)" v={other} sign />}
                      </>
                    )}
                  </>
                )}
              </Sheet>
            );
          })()}

          <div className="grid2">
            <div className="stat" role="button" onClick={() => setShowIncome(true)} style={{ cursor: 'pointer' }}>
              <div className="k">Revenus {s.incomeReceived < settings.expected_income ? '(attendus)' : 'reçus'} ›</div>
              <div className="v">{eur(s.incomeBase, 0)}</div>
            </div>
            <div className="stat">
              <div className="k">Charges fixes</div>
              <div className="v">{eur(s.fixedTotal, 0)}</div>
            </div>
            <div className="stat">
              <div className="k">Épargne {s.savedTotal < 0 ? 'reprise' : s.savedTotal > s.savingsPlanned ? 'mise de côté' : 'prévue'}</div>
              <div className="v">{eur(Math.abs(s.savingsReserve), 0)}</div>
            </div>
            <div className="stat">
              <div className="k">Déjà dépensé</div>
              <div className="v">{eur(s.variableSpent, 0)}{s.pool > 0 ? <span className="small muted"> / {eur(s.variableSpent + Math.max(0, s.reste), 0)}</span> : null}</div>
            </div>
          </div>

          {isCurrent && upcoming.length > 0 && (
            <>
              <h2>📅 À venir</h2>
              <div className="card tight">
                {upcoming.slice(0, 5).map((t) => (
                  <div key={t.id} className="tx" style={{ cursor: 'default' }}>
                    <span className="em">{catById(t.category_id)?.emoji ?? '📅'}</span>
                    <span className="grow">
                      <div className="lb">{t.label}</div>
                      <div className="ct">{t.date.split('-').reverse().join('/')}</div>
                    </span>
                    <span className="am">{eur(t.amount)}</span>
                  </div>
                ))}
              </div>
              <p className="small muted">
                {upcoming.length > 5 ? `… et ${upcoming.length - 5} autre${upcoming.length - 5 > 1 ? 's' : ''}. ` : ''}
                Déjà engagé :{' '}
                {Object.entries(
                  upcoming.reduce<Record<string, number>>((acc, t) => {
                    const k = parseISO(t.date).toLocaleDateString('fr-FR', { month: 'long' });
                    acc[k] = (acc[k] ?? 0) - t.amount;
                    return acc;
                  }, {}),
                )
                  .map(([m, v]) => `${m} ${eur(v, 0)}`)
                  .join(' · ')}
                .
              </p>
            </>
          )}

          {pots.list.length > 0 && (
            <>
              <h2>Mes projets</h2>
              <div className="card tight">
                {pots.list.map((pp) => {
                  const goal = pp.cat.goal ?? 0;
                  const pct = goal > 0 ? Math.min(100, Math.max(0, (pp.balance / goal) * 100)) : 0;
                  return (
                    <Link key={pp.cat.id} href="/projets" className="env">
                      <div className="top">
                        <span>
                          {pp.cat.emoji} {pp.cat.name}
                          {(pp.cat.monthly_budget ?? 0) > 0 && <span className="small muted"> · +{eur(pp.cat.monthly_budget ?? 0, 0)}/mois{pp.skipped ? ' (passé)' : ''}</span>}
                        </span>
                        <span>
                          <b>{eur(pp.balance, 0)}</b>
                          {goal > 0 ? <span className="muted"> / {eur(goal, 0)}</span> : null}
                        </span>
                      </div>
                      {goal > 0 && <div className={`bar ${pp.balance >= goal ? 'ok' : 'warn'}`}><i style={{ width: `${pct}%` }} /></div>}
                    </Link>
                  );
                })}
              </div>
            </>
          )}

          {settings.expected_income === 0 && s.incomeReceived === 0 && (
            <Link href="/reglages" className="alert">
              💡 Indique ce que tu touches (revenu de base) dans Réglages pour que le « reste à vivre » ait du sens.
            </Link>
          )}

          {noBudgets && isCurrent && (
            <div className="card">
              <b>Pas encore de pourcentages d&apos;enveloppes</b>
              <p className="small muted">
                Je peux te proposer la répartition d&apos;après ce que tu dépenses d&apos;habitude (moyenne des 3 derniers mois), ou tu la fixes toi-même dans Réglages.
              </p>
              <button className="btn ghost small" onClick={propose}>Proposer mes pourcentages</button>
            </div>
          )}
          {info && <div className="alert good">{info}</div>}

          <h2>Mes enveloppes</h2>
          <div className="card tight">
            {s.envelopes.map((e) => {
              const { cat, spent, budget, planned, share, state } = e;
              const tone = envelopeTone(e);
              const pct = budget ? Math.min(100, Math.max(0, (spent / budget) * 100)) : spent > 0 ? 100 : 0;
              return (
                <Link key={cat.id} href={`/operations?cat=${cat.id}`} className="env">
                  <div className="top">
                    <span>
                      {cat.emoji} {cat.name}
                      {cat.locked ? ' 🔒' : ''}
                      {share > 0 && <span className="small muted"> · {Math.round(share * 100)} %</span>}
                    </span>
                    <span>
                      <b>{eur(spent, 0)}</b>
                      {budget !== null ? <span className="muted"> / {eur(budget, 0)}</span> : null}
                    </span>
                  </div>
                  <div className={`bar ${tone}`}><i style={{ width: `${pct}%` }} /></div>
                  {budget === null ? (
                    <div className="sub">Pas de pourcentage fixé</div>
                  ) : state === 'frozen' ? (
                    <div className="sub">Dépassée de {eur(Math.max(0, spent - (planned ?? 0)), 0)} par rapport au prévu ({eur(planned ?? 0, 0)}) : les autres enveloppes ont été ajustées.</div>
                  ) : state === 'reduced' ? (
                    <div className="sub">Réduite de {eur((planned ?? 0) - budget, 0)} (une autre enveloppe a dépassé) · il reste {eur(Math.max(0, budget - spent), 0)}</div>
                  ) : (
                    <div className="sub">Il reste {eur(Math.max(0, budget - spent), 0)}</div>
                  )}
                </Link>
              );
            })}
            {s.unclassifiedSpent > 0 && (
              <Link href="/operations?filter=unclassified" className="env">
                <div className="top">
                  <span>🏷️ À classer</span>
                  <b>{eur(s.unclassifiedSpent, 0)}</b>
                </div>
              </Link>
            )}
          </div>

          {s.fixedTotal > 0 && (
            <p className="small muted" style={{ textAlign: 'center' }}>
              Charges fixes : {eur(s.fixedDone, 0)} déjà passées sur {eur(s.fixedTotal, 0)} prévues.
            </p>
          )}
        </>
      )}

      {showIncome && (
        <Sheet title="Revenus comptés" onClose={() => setShowIncome(false)}>
          {incomeLines.length === 0 ? (
            <p className="small muted">Aucune entrée d&apos;argent sur la période.</p>
          ) : (
            <div className="card tight">
              {incomeLines.map((t) => (
                <div key={t.id} className="tx" style={{ cursor: 'default' }}>
                  <span className="grow">
                    <div className="lb">{catById(t.category_id)?.emoji ?? '🏷️'} {t.label}</div>
                    <div className="ct">{t.date.split('-').reverse().join('/')} · {catById(t.category_id)?.name ?? 'à classer'}{t.import_hash ? '' : ' · prévu / saisi'}</div>
                  </span>
                  <span className="am pos">{eurSigned(t.amount)}</span>
                </div>
              ))}
            </div>
          )}
          <p className="small muted">
            Total reçu : <b>{eur(s.incomeReceived)}</b>
            {settings.expected_income > s.incomeReceived ? ` · revenu de base attendu : ${eur(settings.expected_income)} (c'est lui qui sert tant qu'il est plus haut)` : ''}
          </p>
          <p className="small muted">Une ligne en trop (doublon, virement de toi à toi) ? Ouvre Opérations pour la supprimer ou la mettre en Épargne / transfert.</p>
        </Sheet>
      )}
    </>
  );
}
