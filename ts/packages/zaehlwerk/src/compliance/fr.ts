import type { ComplianceDescription } from './describe.js';
import { bullets, code, list, noPerson } from './render.js';

type D = ComplianceDescription;
type Locale = 'fr' | 'en';
type Verdict = 'met' | 'not_met' | 'operator';

/**
 * The words of the `audience-measurement-check` of the `fr` pack. The French
 * text needs a check by a native speaker before it is relied on.
 */
interface Words {
  title: string;
  intro: string;
  result: string;
  headings: [string, string, string, string];
  config: string;
  verdict: Record<Verdict, string>;
  never: Record<string, string>;
  /** One criterion at a time: the lines of the description it rests on. */
  purpose: (d: D) => string[];
  figures: (d: D) => string[];
  linking: (d: D) => string[];
  inform: string[];
  configuration: (d: D) => string[];
  /** A reservation on a result that is met. */
  exact: string;
}

const kind = (d: D) =>
  d.page_views.server !== 'none' || d.page_views.collector.enabled;

const FR: Words = {
  exact:
    'Les événements sans personne derrière eux sont comptés exactement, y compris sous le seuil k.',
  title: "Mesure d'audience : vérification des critères de la CNIL",
  intro:
    "Ce document confronte la configuration de Zählwerk, décrite sous « Configuration », aux critères que la CNIL retient pour une mesure d'audience exemptée de consentement. Il est généré à partir de cette configuration et dit, pour chaque critère, ce que la description permet d'affirmer. Il décrit le logiciel, pas la situation juridique : l'appréciation juridique reste à l'exploitant, y compris celle de savoir si l'exemption s'applique. Il ne remplace pas l'outil d'auto-évaluation de la CNIL.",
  result: 'Résultat',
  headings: [
    "1. Finalité limitée à la mesure d'audience",
    '2. Statistiques agrégées, sans donnée sur une personne seule',
    '3. Pas de recoupement ni de transmission',
    '4. Information et opposition des utilisateurs',
  ],
  config: 'Configuration',
  verdict: {
    met: 'remplie par la configuration',
    not_met: 'non remplie par la configuration',
    operator: "à confirmer par l'exploitant",
  },
  never: {
    full_urls: 'adresses complètes (URL) des pages',
    query_strings: 'paramètres de requête',
    ip_addresses: 'adresses IP',
    user_agents: 'user-agents (détails du navigateur et du système)',
    visitor_user_ids:
      "identifiants ou noms des visiteurs (un identifiant n'intervient que dans le code quotidien)",
    cookies_or_device_storage:
      "cookies ou toute autre information stockée sur l'appareil",
    referrer_host: 'le site référent',
    utm_source: 'paramètres de campagne (UTM)',
    country: 'le pays',
  },
  purpose: (d) => [
    "_Finalité de la mesure : à compléter par l'exploitant._",
    `Enregistré pour chaque page vue ou événement : l'heure (UTC), arrondie ${d.fields.time === 'day' ? 'au jour' : "à l'heure"} ; ${kind(d) ? 'la route de la page sous forme de modèle (par exemple `/items/:id`) ou ' : ''}le nom de l'événement ; les propriétés autorisées ; le code visiteur${d.fields.referrer_host ? " ; le nom d'hôte du site référent" : ''}${d.fields.utm_source ? ' ; la source de campagne (UTM)' : ''}${d.fields.country ? ' ; le pays' : ''} ; la classe d'appareil (ordinateur, mobile ou tablette).`,
    `Jamais enregistré : ${d.never_recorded.map((n) => FR.never[n] ?? n).join(' ; ')}.`,
    "Rien n'est stocké sur l'appareil du visiteur : ni cookie, ni stockage local.",
    "Les valeurs des propriétés sont transmises par l'application ; l'exploitant veille à ce qu'elles ne contiennent pas de données personnelles.",
  ],
  figures: (d) => [
    d.answers.per_person_views
      ? 'Certaines vues montrent des données sur une personne seule.'
      : 'Aucune vue ne montre de données sur une personne seule.',
    d.answers.k.value > 1
      ? `Les lignes de moins de ${String(d.answers.k.value)} visiteurs distincts sont ${d.answers.rows_below_k === 'left_out' ? 'omises' : 'affichées sans chiffres'}.`
      : 'Les chiffres sont affichés quelle que soit la taille du groupe (k = 1).',
    ...(noPerson(d).length > 0
      ? [
          `Les événements sans personne derrière eux (${list(noPerson(d))}) sont comptés exactement, y compris sous ce seuil.`,
        ]
      : []),
    `Plus petite unité de temps d'une réponse : ${d.answers.time_resolution === 'day' ? 'un jour' : 'une heure'}.`,
    `Le code visiteur est pseudonyme : il est calculé à partir ${d.visitor.identity.map((s) => (s === 'user_id' ? "de l'identifiant d'utilisateur que l'application transmet" : "de l'adresse IP et du user-agent")).join(', ou à défaut ')}, avec une valeur aléatoire renouvelée chaque jour. Il reconnaît le même visiteur au cours d'une journée. Ce document ne qualifie pas les statistiques d'anonymes : cette appréciation reste à l'exploitant.`,
  ],
  linking: () => [
    "Zählwerk lui-même enregistre les données uniquement dans la base de données de l'application et ne les transmet à personne, pas même à l'éditeur du logiciel.",
    "La valeur aléatoire du code visiteur est supprimée à la clôture de la journée : le code ne permet pas de suivre une personne d'un jour à l'autre.",
    "Zählwerk ne sait pas si les données sont rapprochées d'autres données de l'application ou de l'exploitant : la description ne le dit pas.",
    "_Absence de recoupement avec d'autres données : à confirmer par l'exploitant._",
  ],
  inform: [
    "La description ne contient ni information des visiteurs ni mécanisme d'opposition ; l'exploitant les met en place.",
    "_Information des visiteurs et moyen de s'opposer : à compléter par l'exploitant._",
    "Le document `privacy-policy` du pack `eu` décrit le traitement pour la rubrique d'information, en anglais et en allemand.",
  ],
  configuration: (d) => [
    `Zählwerk ${d.software.version}, profil ${code(d.profile.id)}, application ${code(d.app)}.`,
    `Fingerprint : ${code(d.fingerprint)}. Si la configuration en cours a un autre fingerprint, cette description ne s'applique plus.`,
  ],
};

const EN: Words = {
  exact: 'Events with no person behind them are counted exactly, also below k.',
  title: 'Audience measurement: check against the CNIL criteria',
  intro:
    'This document sets the configuration of Zählwerk, described under "Configuration", against the criteria the CNIL applies to audience measurement exempt from consent. It is generated from that configuration and says, for each criterion, what the description allows it to state. It describes the software, not the legal position: the legal assessment stays with the operator, including whether the exemption applies. It does not replace the CNIL\'s self-assessment tool.',
  result: 'Result',
  headings: [
    '1. Purpose limited to audience measurement',
    '2. Aggregate statistics, no data on a single person',
    '3. No cross-referencing and no transmission',
    '4. Information and objection of users',
  ],
  config: 'Configuration',
  verdict: {
    met: 'met by the configuration',
    not_met: 'not met by the configuration',
    operator: 'to be confirmed by the operator',
  },
  never: {
    full_urls: 'full addresses (URLs) of pages',
    query_strings: 'query strings',
    ip_addresses: 'IP addresses',
    user_agents: 'user agents (browser and system details)',
    visitor_user_ids:
      'user ids or names of visitors (a user id is only used for the daily hash)',
    cookies_or_device_storage: 'cookies or anything else stored on the device',
    referrer_host: 'the referring site',
    utm_source: 'campaign parameters (UTM)',
    country: 'country',
  },
  purpose: (d) => [
    '_Purpose of the measurement: to be filled in by the operator._',
    `Stored for each page view or event: the time (UTC), truncated to the ${d.fields.time}; ${kind(d) ? 'the route of a page as a template (for example `/items/:id`) or ' : ''}the name of the event; the allowed properties; the visitor code${d.fields.referrer_host ? '; the host name of the referring site' : ''}${d.fields.utm_source ? '; the campaign source (UTM)' : ''}${d.fields.country ? '; the country' : ''}; the device class (desktop, mobile or tablet).`,
    `Never recorded: ${d.never_recorded.map((n) => EN.never[n] ?? n).join('; ')}.`,
    "Nothing is stored on the visitor's device: no cookies and no local storage.",
    'Property values are passed by the application; the operator makes sure they contain no personal data.',
  ],
  figures: (d) => [
    d.answers.per_person_views
      ? 'Some views show data for one person.'
      : 'No view shows data for one person.',
    d.answers.k.value > 1
      ? `Rows for fewer than ${String(d.answers.k.value)} distinct visitors are ${d.answers.rows_below_k === 'left_out' ? 'left out' : 'shown without numbers'}.`
      : 'Figures are shown whatever the size of the group (k = 1).',
    ...(noPerson(d).length > 0
      ? [
          `Events with no person behind them (${list(noPerson(d))}) are counted exactly, also below that limit.`,
        ]
      : []),
    `Smallest time unit in any answer: one ${d.answers.time_resolution}.`,
    `The visitor code is pseudonymous: it is computed from ${d.visitor.identity.map((s) => (s === 'user_id' ? 'the user id the application passes' : 'the IP address and user agent')).join(', or else from ')}, with a random value that is replaced every day. It recognises the same visitor within a day. This document does not call the statistics anonymous: that assessment stays with the operator.`,
  ],
  linking: () => [
    "Zählwerk itself stores the data only in the application's own database and sends it to no one, including the provider of the software.",
    'The random value of the visitor code is deleted at day close: the code cannot follow a person from one day to the next.',
    'Zählwerk does not know whether the data is combined with other data of the application or of the operator: the description does not say.',
    '_No cross-referencing with other data: to be confirmed by the operator._',
  ],
  inform: [
    'The description holds neither information for visitors nor a way to object; the operator provides them.',
    '_Information for visitors and a way to object: to be filled in by the operator._',
    'The `privacy-policy` document of the `eu` pack describes the processing for the information section, in English and German.',
  ],
  configuration: (d) => [
    `Zählwerk ${d.software.version}, profile ${code(d.profile.id)}, application ${code(d.app)}.`,
    `Fingerprint: ${code(d.fingerprint)}. If the running configuration has a different fingerprint, this description no longer applies.`,
  ],
};

const WORDS: Record<Locale, Words> = { fr: FR, en: EN };

/** The verdict of each criterion, read from the description. */
export function criteriaVerdicts(d: D): [Verdict, Verdict, Verdict, Verdict] {
  return [
    'operator',
    !d.answers.per_person_views && d.answers.k.value > 1 ? 'met' : 'not_met',
    'operator',
    'operator',
  ];
}

/** The `audience-measurement-check` of the `fr` pack. */
export function renderAudienceMeasurementCheck(d: D, locale: Locale): string {
  const w = WORDS[locale];
  const verdicts = criteriaVerdicts(d);
  const sections = [w.purpose(d), w.figures(d), w.linking(d), w.inform];
  const colon = locale === 'fr' ? ' :' : ':';
  const result = (i: number) => {
    const v = verdicts[i] ?? 'operator';
    const reserve = i === 1 && v === 'met' && noPerson(d).length > 0;
    return `${w.verdict[v]}.${reserve ? ` ${w.exact}` : ''}`;
  };
  return (
    [
      `# ${w.title}`,
      w.intro,
      `## ${w.result}`,
      bullets(w.headings.map((h, i) => `${h}${colon} ${result(i)}`)),
      ...w.headings.flatMap((h, i) => [
        `## ${h}`,
        bullets([
          ...(sections[i] ?? []),
          `**${locale === 'fr' ? 'Résultat' : 'Result'}${colon}** ${result(i)}`,
        ]),
      ]),
      `## ${w.config}`,
      bullets(w.configuration(d)),
    ].join('\n\n') + '\n'
  );
}
