import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { addDaysUTC, today } from '../src/common/dates.js';
import { isoWeekday, meetingPeriods } from '../src/meetings/meeting-dates.js';

// ========== Points de réunion FICTIFS pour l'entreprise de démonstration (réunion du lundi) ==========
// Usage local    : npm run db:seed:meetings
// Usage Supabase : npm run db:seed:meetings:remote   (utilise REMOTE_DATABASE_URL)
// Remplit la séance du dernier lundi écoulé ; les participations déjà saisies ne sont jamais modifiées.
const EMAIL = process.env.DEMO_COMPANY_EMAIL ?? 'helloentreprise@gmail.com';

const remote = process.env.SEED_TARGET === 'remote';
const url = new URL(remote ? process.env.REMOTE_DATABASE_URL! : process.env.DATABASE_URL!);
url.searchParams.delete('sslmode');
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.toString(), ...(remote ? { ssl: { rejectUnauthorized: false } } : {}) }) });

type Item = [title: string, detail: string];
interface Report { activities: Item[]; plans: Item[] }

// ========== Exemples de points par service (code du département) ==========
const REPORTS: Record<string, Report[]> = {
  DG: [{
    activities: [['Comité de direction', 'Revue des objectifs du trimestre et arbitrage des priorités des services.'], ['Rendez-vous partenaires', 'Deux rencontres avec des partenaires à Ouagadougou pour le renouvellement des contrats.']],
    plans: [['Budget 2027', 'Consolider les propositions des services et préparer la version à valider.']],
  }],
  RH: [{
    activities: [['Dossiers du personnel', 'Mise à jour de six dossiers et relance des pièces manquantes.'], ['Recrutement', 'Entretiens de trois candidats pour le poste de commercial.']],
    plans: [['Contrats à échéance', 'Préparer les renouvellements du mois de janvier.'], ['Formation', 'Planifier la session sécurité au travail.']],
  }],
  FIN: [{
    activities: [['Clôture de novembre', 'Rapprochement bancaire terminé et écritures de fin de mois passées.'], ['Factures fournisseurs', 'Contrôle et règlement des factures arrivées à échéance.']],
    plans: [['Préparation de la paie', 'Vérifier les variables de décembre avant le calcul.'], ['Trésorerie', 'Actualiser le prévisionnel jusqu\'à fin janvier.']],
  }],
  COM: [{
    activities: [['Prospection', 'Visite de huit prospects au secteur 15 et à la zone commerciale.'], ['Devis envoyés', 'Cinq devis transmis, dont deux déjà confirmés.']],
    plans: [['Relance des clients', 'Relancer les devis en attente de réponse.'], ['Fêtes de fin d\'année', 'Préparer les offres promotionnelles.']],
  }],
  MKT: [{
    activities: [['Réseaux sociaux', 'Publication du calendrier de la semaine et réponses aux messages reçus.'], ['Supports imprimés', 'Validation de la maquette des dépliants.']],
    plans: [['Campagne de fin d\'année', 'Lancer la campagne et suivre les premiers retours.']],
  }],
  LOG: [{
    activities: [['Livraisons clients', 'Douze livraisons effectuées, sans incident.'], ['Inventaire du dépôt', 'Comptage des stocks et saisie des écarts.']],
    plans: [['Entretien des véhicules', 'Programmer la vidange de deux véhicules.'], ['Réapprovisionnement', 'Passer commande des articles sous le seuil.']],
  }],
  SI: [{
    activities: [['Assistance utilisateurs', 'Neuf demandes traitées, principalement messagerie et imprimantes.'], ['Sauvegardes', 'Test de restauration réussi sur le serveur de fichiers.']],
    plans: [['Mises à jour', 'Déployer les correctifs sur les postes du siège.']],
  }],
  SG: [{
    activities: [['Fournitures', 'Réception et distribution des fournitures de bureau.'], ['Maintenance', 'Réparation de la climatisation de la salle de réunion.']],
    plans: [['Contrat de nettoyage', 'Demander deux devis pour comparaison.']],
  }],
};
const FALLBACK = REPORTS['SG'][0];
const toJson = (items: Item[]) => items.map(([title, detail]) => ({ title, detail }));

async function main() {
  const user = await prisma.user.findUnique({ where: { email: EMAIL }, include: { memberships: true } });
  const companyId = user?.memberships[0]?.companyId;
  if (!companyId) throw new Error('Entreprise de démonstration introuvable : lancer d\'abord db:seed:burkina');

  const date = addDaysUTC(today(), -((isoWeekday(today()) - 1) || 7));

  // ========== Réunion fixée au lundi ; comme dans l'application, les séances à venir vides suivent le nouveau jour ==========
  const settings = await prisma.companySettings.findUnique({ where: { companyId } });
  if (settings?.meetingWeekday !== 1) {
    const data = { meetingWeekday: 1, meetingTime: settings?.meetingTime ?? '09:00' };
    await prisma.companySettings.upsert({ where: { companyId }, update: data, create: { companyId, ...data } });
    await prisma.meeting.deleteMany({ where: { companyId, date: { gte: today() }, participations: { none: {} } } });
  }

  const meeting = await prisma.meeting.upsert({
    where: { companyId_date: { companyId, date } }, update: {}, create: { companyId, date, ...meetingPeriods(date) },
  });

  const employees = await prisma.employee.findMany({
    where: { companyId, status: { not: 'EXITED' } }, orderBy: { employeeNumber: 'asc' },
    include: { assignments: { where: { effectiveTo: null }, include: { department: true } } },
  });

  // ========== Sur dix employés : la plupart présents avec point, un présent sans point, un absent sans rien, un absent avec point ==========
  const at = (daysFromMeeting: number, hour: number, minute: number) => new Date(addDaysUTC(date, daysFromMeeting).getTime() + (hour * 60 + minute) * 60_000);
  const rows = employees.flatMap((e, i) => {
    const slot = i % 10;
    if (slot === 8) return [];
    const present = slot !== 9;
    const submitted = slot !== 6;
    const report = REPORTS[e.assignments[0]?.department.code ?? '']?.[0] ?? FALLBACK;
    return [{
      companyId, meetingId: meeting.id, employeeId: e.id,
      presentAt: present ? at(0, 8, 50 + (i % 10)) : null,
      submittedAt: submitted ? (i % 3 === 0 ? at(-3, 16, 10 + i) : at(0, 7, 15 + i)) : null,
      activities: submitted ? toJson(report.activities) : [],
      plans: submitted ? toJson(report.plans) : [],
    }];
  });
  const { count } = await prisma.meetingParticipation.createMany({ data: rows, skipDuplicates: true });

  const [present, sent] = await Promise.all([
    prisma.meetingParticipation.count({ where: { meetingId: meeting.id, presentAt: { not: null } } }),
    prisma.meetingParticipation.count({ where: { meetingId: meeting.id, submittedAt: { not: null } } }),
  ]);
  console.log(`Réunion du ${date.toISOString().slice(0, 10)} : ${count} participations ajoutées, ${present} présents, ${sent} points reçus sur ${employees.length} employés`);
}

main().finally(() => prisma.$disconnect());
