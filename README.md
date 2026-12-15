# Budget app

Appli de budget ultra simple : saisie en un champ (`12,50 leclerc`), catégories devinées automatiquement,
import du relevé CIC (PDF de la page Opérations, CSV ou OFX), bilan avec le solde réel de la banque.

Stack : Next.js + Supabase + Vercel. Tables Supabase préfixées `budget_`.

## Mise en route

1. **Supabase** : ouvre le projet (celui de Vanya / bullet / sport) > SQL Editor > colle `supabase/schema.sql` > Run.
2. **GitHub** : crée le repo `budget-app`, pousse ce dossier.
3. **Vercel** : importe le repo, ajoute les variables d'environnement
   - `NEXT_PUBLIC_SUPABASE_URL`
   - `NEXT_PUBLIC_SUPABASE_ANON_KEY`
   (Supabase > Project Settings > API), puis déploie.
4. Ouvre l'appli, crée ton compte, puis (optionnel) Supabase > Authentication > Providers > Email > désactive
   « Allow new users to sign up » pour que personne d'autre ne puisse s'inscrire.
5. Sur le téléphone : « Ajouter à l'écran d'accueil » pour l'avoir comme une vraie appli.

En local : copie `.env.example` en `.env.local`, renseigne les 2 valeurs, puis `npm install && npm run dev`.

## Mise à jour (si tu avais déjà exécuté le SQL)

Relance `supabase/schema.sql` en entier dans le SQL Editor : il est sans risque (il ajoute les colonnes et tables manquantes : `imported_at` pour le solde estimé, et les projets / cagnottes).

## Utilisation

- **Accueil** : saisis une dépense (`12,50 leclerc`) ou un revenu (`+80 petit boulot`). Le « reste à vivre » et les jauges se mettent à jour.
- **Opérations** : liste du mois, touche une ligne pour la corriger. « Importer un relevé » pour déposer le CSV du CIC.
- **Bilan** : importe le PDF, puis entre le solde « Opérations enregistrées » de la banque (pas le solde disponible) ; l’appli le compare à son calcul.
- **Reste à vivre** : revenus − charges fixes − épargne − dépenses, + le **report** du mois précédent (ce qu'il y avait sur ton compte au début du mois, calculé à partir de ton dernier bilan et de tes imports). Il ne change pas les enveloppes.
- **Projets** : une cagnotte par projet (ex. Déco, 50 €/mois, objectif facultatif). Le versement du mois est retiré du reste à vivre, la cagnotte grossit d'un mois sur l'autre, et un achat rangé dans la catégorie du projet sort de la cagnotte (pas de tes enveloppes). « Passer ce mois-ci » met le versement du mois à 0. Au début du mois, l'Accueil propose de mettre de côté ce qu'il restait le mois précédent.
- **Compte épargne** (Projets > Compte épargne) : tu saisis le solde réel de ton compte épargne de temps en temps ; entre deux saisies, les virements notés en « Épargne / transfert » s'ajoutent tout seuls. L'appli montre ce qui appartient à chaque cagnotte, l'épargne libre, et ce qu'il **reste à virer** pour couvrir les cagnottes. Seule la part pas encore virée est retirée de « Sur ton compte ».
- **Dépenses à venir** (Réglages) : un achat en plusieurs fois, ou des mois choisis (impôts de janvier à octobre, syndic chaque trimestre). Les prélèvements sont créés d'avance (12 mois pour les mois choisis), modifiables un par un dans Opérations, et se relient à l'import. Ils sont comptés en charge fixe du mois où ils tombent (ou dans la cagnotte d'un projet). L'Accueil affiche « À venir ».
- **Dépense ponctuelle** (Réglages > Dépenses à venir > Ponctuelle) : un montant, un mois choisi (pneus, voyage…). Option « le mettre de côté petit à petit » : crée un projet avec le versement mensuel qui convient, et l'achat sortira de la cagnotte à la date prévue.
- **Check des charges récurrentes** (Réglages > Charges récurrentes > « Vérifier si j'en ai oublié ») : l'appli repère dans l'historique ce qui revient chaque mois (même montant 2 mois, ou facture variable 3 mois) et tu valides à la main. Les paiements en plusieurs fois, les virements d'épargne et ce que tu écartes ne sont pas proposés.
- **Enveloppes** : elles se répartissent les revenus du mois **plus l'argent déjà sur le compte au départ** (hors épargne et cagnottes), donc quand toutes sont pleines, le reste à vivre est à 0.
- **Enveloppes (principe)** : chaque enveloppe a un % du restant (revenus − charges fixes − épargne). Si l'une dépasse, les autres sont recalculées automatiquement ; une enveloppe 🔒 protégée n'est jamais réduite.
- **Réglages** : revenu de base, jour de début du mois, charges récurrentes, catégories et budgets.
