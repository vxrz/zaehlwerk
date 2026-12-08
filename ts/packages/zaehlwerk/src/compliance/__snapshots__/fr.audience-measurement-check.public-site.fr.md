# Mesure d'audience : vérification des critères de la CNIL

Ce document confronte la configuration de Zählwerk, décrite sous « Configuration », aux critères que la CNIL retient pour une mesure d'audience exemptée de consentement. Il est généré à partir de cette configuration et dit, pour chaque critère, ce que la description permet d'affirmer. Il décrit le logiciel, pas la situation juridique : l'appréciation juridique reste à l'exploitant, y compris celle de savoir si l'exemption s'applique. Il ne remplace pas l'outil d'auto-évaluation de la CNIL.

## Résultat

- 1. Finalité limitée à la mesure d'audience : à confirmer par l'exploitant.
- 2. Statistiques agrégées, sans donnée sur une personne seule : non remplie par la configuration.
- 3. Pas de recoupement ni de transmission : à confirmer par l'exploitant.
- 4. Information et opposition des utilisateurs : à confirmer par l'exploitant.

## 1. Finalité limitée à la mesure d'audience

- _Finalité de la mesure : à compléter par l'exploitant._
- Enregistré pour chaque page vue ou événement : l'heure (UTC), arrondie à l'heure ; la route de la page sous forme de modèle (par exemple `/items/:id`) ou le nom de l'événement ; les propriétés autorisées ; le code visiteur ; le nom d'hôte du site référent ; la classe d'appareil (ordinateur, mobile ou tablette).
- Jamais enregistré : adresses complètes (URL) des pages ; paramètres de requête ; adresses IP ; user-agents (détails du navigateur et du système) ; identifiants ou noms des visiteurs (un identifiant n'intervient que dans le code quotidien) ; cookies ou toute autre information stockée sur l'appareil ; paramètres de campagne (UTM) ; le pays.
- Rien n'est stocké sur l'appareil du visiteur : ni cookie, ni stockage local.
- Les valeurs des propriétés sont transmises par l'application ; l'exploitant veille à ce qu'elles ne contiennent pas de données personnelles.
- **Résultat :** à confirmer par l'exploitant.

## 2. Statistiques agrégées, sans donnée sur une personne seule

- Aucune vue ne montre de données sur une personne seule.
- Les chiffres sont affichés quelle que soit la taille du groupe (k = 1).
- Plus petite unité de temps d'une réponse : une heure.
- Le code visiteur est pseudonyme : il est calculé à partir de l'adresse IP et du user-agent, avec une valeur aléatoire renouvelée chaque jour. Il reconnaît le même visiteur au cours d'une journée. Ce document ne qualifie pas les statistiques d'anonymes : cette appréciation reste à l'exploitant.
- **Résultat :** non remplie par la configuration.

## 3. Pas de recoupement ni de transmission

- Zählwerk lui-même enregistre les données uniquement dans la base de données de l'application et ne les transmet à personne, pas même à l'éditeur du logiciel.
- La valeur aléatoire du code visiteur est supprimée à la clôture de la journée : le code ne permet pas de suivre une personne d'un jour à l'autre.
- Zählwerk ne sait pas si les données sont rapprochées d'autres données de l'application ou de l'exploitant : la description ne le dit pas.
- _Absence de recoupement avec d'autres données : à confirmer par l'exploitant._
- **Résultat :** à confirmer par l'exploitant.

## 4. Information et opposition des utilisateurs

- La description ne contient ni information des visiteurs ni mécanisme d'opposition ; l'exploitant les met en place.
- _Information des visiteurs et moyen de s'opposer : à compléter par l'exploitant._
- Le document `privacy-policy` du pack `eu` décrit le traitement pour la rubrique d'information, en anglais et en allemand.
- **Résultat :** à confirmer par l'exploitant.

## Configuration

- Zählwerk 0.0.0-test, profil `public-site`, application `default`.
- Fingerprint : `sha256:79157c735cfa62da9fe6f5fb115677b66a199a13701ce530d3f1fad8b74081fc`. Si la configuration en cours a un autre fingerprint, cette description ne s'applique plus.
