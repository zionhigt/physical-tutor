# CDC – Outil pédagogue GeoGebra

5 décembre 2026 · Sébastien

## Contexte et objectif

L'outil est une page web locale où un agent pédagogue pose des exercices de modélisation physique, et où l'apprenant y répond avec GeoGebra. Le but est de transformer une intuition physique en modèle mathématique, avec une pédagogie qui cible les défauts récurrents de l'apprenant.

- **Apprenant** : intuition physique présente, formalisme mathématique à acquérir. Pas de LaTeX en saisie.
- **Agent** : Claude Code en CLI, en local, sur l'abonnement (pas d'API, pour des raisons de coût). Agent purement textuel, sans navigateur.
- **Principe** : un seul écosystème. L'énoncé, les échanges et les graphiques vivent dans la même page.
- **Méthode pédagogique** : intuition en français, puis traduction mot à mot en notation, puis tests de cas limites et d'unités. Un outil mathématique à la fois.

## Architecture

```
┌──────────────┐  message, état   ┌──────────────────┐   claude -p    ┌──────────────────┐
│   Page web   │ ───────────────▶ │   Serveur Node   │ ─────────────▶ │  Claude Code CLI │
│ 2 panneaux GG│                  │ Routes, SSE, /mcp│                │ Agent pédagogue  │
│ Chat + KaTeX │ ◀─────────────── │ Lance claude -p  │ ◀───────────── │ (Sonnet)         │
│ Applet test  │       SSE        │ Seul écrivain    │   outils MCP   │ Sans navigateur  │
└──────────────┘                  └────────┬─────────┘                └──────────────────┘
                                           │ lit, écrit
                                           ▼
                         ┌───────────────────────────────────────┐
                         │ sessions/<thème>/                     │
                         │   bus.jsonl · meta.json ·             │
                         │   user-panel.json · agent-panel.json  │
                         │   saves/                              │
                         │ profil.md (racine, commun aux thèmes) │
                         └───────────────────────────────────────┘
```

La page et l'agent ne se parlent jamais directement. Le serveur relaie les messages et lance l'agent, et c'est lui seul qui écrit dans les fichiers. Cela vaut aussi quand l'agent agit : ses outils MCP s'exécutent dans le processus du serveur, et Claude Code CLI n'écrit jamais lui-même sur le disque.

## Page web

La page réunit trois zones : deux panneaux GeoGebra séparés et un chat. Chacun a son propre panneau, pour qu'aucun des deux ne marche sur l'autre.

| Zone | Piloté par | Rôle |
| --- | --- | --- |
| Panneau apprenant | Apprenant | Saisie des formules en syntaxe GeoGebra. L'agent peut le lire, mais pas y écrire. |
| Panneau agent | Agent | Exemples, corrections, tracés de comparaison. Lecture seule pour l'apprenant. |
| Chat | Les deux | Énoncés, messages, réponses. Rendu des formules de l'agent en LaTeX. |

- **Thème** : un sélecteur choisit le thème en cours, ou en crée un nouveau. Chaque thème garde ses panneaux et son historique. L'agent peut aussi créer un thème ou passer dans un autre, avec l'accord de l'apprenant : la page y bascule d'elle-même et le signale.
- **GeoGebra** : applets indépendants de la Calculatrice graphique (`appName: 'graphing'`), avec leur interface native : vue algèbre (saisie, formules en notation mathématique, curseurs) et graphique. Le panneau agent n'a pas de barre de saisie et ses objets sont figés. Intégrés via `deployggb.js`, chargé depuis geogebra.org (connexion internet requise, dépendance assumée). Chacun est piloté par sa propre instance de l'API JavaScript.
- **Rendu des messages** : l'agent écrit naturellement en Markdown (gras, listes), avec ses formules dans le texte même, entre `$…$`. La page rend le Markdown, puis les formules avec l'auto-render de KaTeX. Côté apprenant, la vue algèbre de GeoGebra affiche déjà ses formules en notation mathématique : il s'habitue au formalisme sans avoir à l'écrire.
- **Sauvegarde du panneau apprenant** : l'état est exporté en JSON vers le serveur, au fil de l'eau, à chaque modification, avec un délai de regroupement (debounce). Ce délai est court-circuité, et la sauvegarde faite tout de suite, quand le panneau perd le focus et au clic sur Envoyer, avant l'envoi du message. L'agent lit ainsi toujours l'état que l'apprenant a sous les yeux.
- **Panneau agent** : la page applique les commandes GeoGebra que le serveur lui transmet.
- **Sauvegardes du panneau apprenant** : trois boutons, sur ce panneau seulement. « Sauvegarder » enregistre le panneau sous le nom du fichier ouvert, ou sous un nouveau nom s'il n'y en a pas. « Ouvrir » liste les sauvegardes du thème et en recharge une, qui devient le fichier ouvert, affiché à côté du titre. « Vider » vide le panneau, sans rien sauvegarder. Les panneaux ne sont jamais vidés automatiquement. Le panneau agent n'a pas de bouton : l'agent recharge ses propres sauvegardes par ses outils MCP (voir plus bas).
- **Mise à jour en direct** : la page reçoit les nouveaux événements du bus par SSE.
- **Messages de l'agent** : le texte que l'agent écrit tombe dans le chat, naturellement, au fil du tour. Seule sa réflexion interne, s'il en produit, est affichée sous le tour, dans un bloc replié par défaut.
- **Indicateur d'activité** : pendant un tour, la page affiche ce que fait l'agent (« réfléchit… », « teste une commande… »). Ces statuts arrivent par SSE mais ne sont pas écrits dans le bus. Les erreurs (quota atteint, plantage, tour trop long) s'affichent dans le chat.
- **Retour d'exécution** : pour chaque lot de commandes GeoGebra reçu, la page renvoie au serveur le résultat (`POST /geogebra/result`), avec l'identifiant de la demande : acceptée ou refusée, le message d'erreur et la valeur obtenue. L'agent n'a pas d'écran : c'est sa seule façon de savoir ce qui a été tracé.
- **Applet de test caché** : un troisième applet GeoGebra sert de bac à sable à l'agent. Il y essaie ses commandes sans toucher aux deux panneaux. L'applet est placé hors de l'écran avec une vraie taille, et non masqué par `display:none`, car GeoGebra s'initialise mal dans un conteneur de taille nulle. Ce bac à sable suppose que la page soit ouverte, ce qui est le cas pendant une session. Si plusieurs onglets sont ouverts, seul le dernier connecté exécute les commandes.

## Serveur Node

Un seul serveur Node local sert la page, fait le pont avec l'agent et expose le MCP. Les fichiers de séance sont la seule source de vérité : le serveur ne garde aucun état qu'il ne pourrait pas relire sur disque.

| Route | Rôle |
| --- | --- |
| `GET /` | Page et ses ressources statiques. |
| `GET /themes`, `POST /themes` | Liste des thèmes (dossiers de `sessions/`), création d'un thème. |
| `GET /events` | Flux SSE des nouvelles lignes du bus et des statuts de l'agent vers la page, ainsi que la liste des thèmes (avec la bascule demandée par l'agent), envoyée à toutes les pages quel que soit leur thème. Battement de cœur toutes les 15 secondes. Reprise après coupure grâce à l'identifiant du dernier événement (`Last-Event-ID`). |
| `POST /message` | Message de l'apprenant : ajouté au bus, puis transmis à l'agent. |
| `PUT /panel/user` | État du panneau apprenant, écrit dans `user-panel.json`. |
| `GET /panel/user`, `GET /panel/agent` | État d'un panneau, pour le recharger à l'ouverture de la page ou au changement de thème. |
| `GET /saves` | Liste des sauvegardes de l'apprenant dans le thème, ou contenu de l'une d'elles (`id`). |
| `POST /saves` | Sauvegarde le panneau apprenant sous un nom ; un nom déjà pris est écrasé. |
| `POST /geogebra/result` | Résultat d'exécution des commandes GeoGebra, renvoyé à l'outil MCP appelant grâce à l'identifiant de la demande. |
| `POST /agent/warmup` | Frappe dans le champ de message : préchauffe l'agent et réarme le minuteur. |
| `/mcp` | Serveur MCP en transport HTTP, auquel se connecte Claude Code. |

Les routes propres à un thème reçoivent le thème en cours en paramètre.

- **Diffusion** : le serveur est le seul à écrire dans les fichiers, il sait donc quand une ligne arrive. Il pousse chaque nouvel événement en SSE au moment où il l'écrit, sans surveiller les fichiers. Les écritures dans le bus sont faites l'une après l'autre, si bien qu'aucune ligne n'est lue à moitié écrite.
- **Préchauffage de l'agent** : à chaque frappe dans le champ de message, la page le signale au serveur (`POST /agent/warmup`). Si aucun processus ne tourne, le serveur lance Claude Code en mode flux JSON (`claude -p --input-format stream-json --output-format stream-json`), avec `--resume <id>` si une session est ouverte, et sans `--resume` sinon. Le processus démarre, se connecte à `/mcp` et attend sur son entrée.
- **Inactivité (debounce)** : après 10 secondes sans frappe (valeur réglable), le serveur tue le processus. Chaque frappe réarme le minuteur. Le texte déjà saisi reste dans le champ, et la frappe suivante relance un préchauffage. Un seul minuteur couvre tous les cas : champ vidé, sortie du champ ou simple pause.
- **Envoi** : le message est écrit sur l'entrée du processus s'il est prêt. Sinon, le serveur le lance à l'envoi : démarrage à froid, plus lent, mais sans perte. Seul le temps de démarrage est gagné, car la réflexion du modèle ne commence qu'à l'envoi.
- **Panneau modifié** : chaque message transmis à l'agent précise si le panneau apprenant a changé depuis la dernière lecture de l'agent (`read_user_panel`). L'agent sait ainsi quand le relire, sans lecture systématique.
- **Lecture du flux** : le serveur lit le flux JSON de l'agent. Chaque bloc de texte est ajouté au bus en `message` dès qu'il arrive, et apparaît dans le chat. La réflexion interne va en `thought`. Chaque étape (réflexion, appel d'outil) envoie aussi un statut SSE à la page.
- **Fin de tour** : la fin de la réponse est repérée par l'événement `result` du flux JSON. Le serveur enregistre dans `meta.json` l'identifiant de session qu'il porte, ferme l'entrée, et le processus s'arrête. Un processus qui répond n'est jamais tué par le minuteur.
- **Erreurs** : quota atteint, plantage du processus ou tour plus long que la durée maximale (réglable) : le processus est arrêté et un événement `error` est ajouté au bus.
- **Un seul processus à la fois** : les messages reçus pendant un tour sont mis en file d'attente.

## Cycle d'une session

Une session est un exercice. Elle commence quand l'apprenant demande un sujet neuf. Elle se termine quand on aboutit à une solution, ou quand l'apprenant passe au suivant. Les sessions sont numérotées dans chaque thème.

Chaque session a sa propre session Claude Code, fraîche. Le contexte de l'agent ne grossit donc pas d'un exercice à l'autre : ce qui doit passer d'une session à la suivante passe par le profil et l'historique du bus.

- **Ouverture** : quand aucune session n'est ouverte dans le thème, le message suivant de l'apprenant en ouvre une. Le serveur lance Claude Code sans `--resume`, et l'agent commence par lire le profil.
- **Pendant la session** : chaque tour reprend la session ouverte avec `--resume <id>`. L'identifiant vient de l'événement `result` du tour précédent, enregistré dans `meta.json`.
- **Clôture** : quand la solution est atteinte, ou que l'apprenant demande à passer au suivant, l'agent met à jour le profil, puis appelle `end_session`. Si le message qui fait passer au suivant demande déjà un nouveau sujet, l'agent appelle `end_session` avec `forward_message`, et le serveur transmet ce message, mot pour mot, à une session fraîche.

## Formalisme d'échange

Tout passe par du texte : l'agent ne voit jamais d'image. Les sessions sont rangées par thème, avec un dossier par thème (par exemple `sessions/exponentielle/`) qui contient le bus, l'état de la session en cours, les deux états de panneau et leurs sauvegardes. Le profil d'apprenant est unique : il est placé à la racine et partagé par tous les thèmes.

| Fichier | Format | Écrit par | Contenu |
| --- | --- | --- | --- |
| `bus.jsonl` | JSONL, ajout seul | Serveur (messages de l'apprenant et de l'agent, réflexion, erreurs), agent via MCP | Conversation et actions, une ligne par événement. C'est aussi l'historique du thème. |
| `meta.json` | JSON | Serveur | Numéro de la session en cours, ouverte ou close, et identifiant de sa session Claude Code. |
| `user-panel.json` | JSON | Page, via le serveur | État du panneau apprenant : objets, fichier ouvert, et état GeoGebra complet (base64) pour le recharger à l'identique. L'agent ne lit que les objets. |
| `agent-panel.json` | JSON | Agent, via MCP | État voulu du panneau agent : libellé et commandes acceptées, avec les noms des objets créés. |
| `saves/user/*.json`, `saves/agent/*.json` | JSON | Serveur | Sauvegardes, au même format que les panneaux, avec leur date. Celles de l'apprenant sont faites par « Sauvegarder » et nommées par lui ; celles de l'agent sont faites avant chaque remplacement de son panneau. L'agent ne lit jamais le contenu des sauvegardes. |
| `profil.md` | Markdown | Agent, relu et corrigé par l'apprenant | Profil d'apprenant (voir plus bas). |

Le bus est en ajout seul : on n'y réécrit jamais de ligne. Une ligne du bus ressemble à ceci :

```json
{"id": 42, "ts": "2026-12-05T10:15:00Z", "session": 12, "from": "agent", "type": "message", "text": "Écris $E(t+1)$ en fonction de $E(t)$."}
```

Chaque ligne est horodatée (`ts`) et porte le numéro de sa session (`session`). Dans un même thème, on peut ainsi découper l'historique exercice par exercice et suivre la progression dans le temps.

Types d'événements :

- `message` : message de l'apprenant, ou texte écrit par l'agent ;
- `exercise` : nouvel énoncé ;
- `panel_update` : le panneau agent a changé ;
- `hint` : indice ;
- `check` : verdict de l'agent sur une formule ;
- `session_end` : clôture de la session ;
- `thought` : réflexion interne de l'agent, affichée repliée ;
- `error` : erreur de l'agent ou du serveur.

Le panneau apprenant n'est pas historisé : seul son état au moment du message compte. Les essais que l'apprenant corrige lui-même avant d'envoyer ne sont pas conservés, et c'est voulu. Les erreurs utiles sont celles qu'il ne voit pas, et les garder coûterait du contexte.

Les deux états de panneau partagent un même format, qui est la liste des objets GeoGebra :

```json
{"objects": [{"name": "f", "type": "function", "command": "f(x) = 20 + 60*0.9^x", "value": "f(x) = 20 + 60 * 0.9^x", "visible": true}]}
```

- **Lecture** : la page construit cette liste avec `getAllObjectNames`, `getCommandString` et `getValueString`, en noms de commandes non traduits (paramètre `localize` à `false`). Si `getCommandString` est vide, par exemple pour un objet défini par une simple expression comme `f(x) = …`, la `command` est reconstruite à partir de `getValueString`.
- **Écriture** : la page vide le panneau agent, puis rejoue chaque `command`. L'agent écrit donc des commandes GeoGebra, jamais du XML.
- **Rechargement du panneau apprenant** : par l'état GeoGebra complet (base64) enregistré avec les objets, et non en rejouant les commandes, ce qui perdrait les curseurs et les dépendances.

## Outils MCP de l'agent

L'agent lit le panneau de l'apprenant quand il en a besoin, pas à chaque message, ce qui économise son contexte. En dehors de son texte, que le serveur relaie dans le chat, tout ce qu'il produit passe par ces outils, jamais par une écriture directe dans les fichiers.

| Outil | Entrée | Effet |
| --- | --- | --- |
| `read_user_panel` | aucune | Renvoie `user-panel.json`. |
| `test_geogebra` | liste de commandes GeoGebra, option `with_user_panel` | Exécute les commandes dans l'applet de test caché, puis le vide. Avec l'option, les objets du panneau apprenant y sont chargés d'abord : l'agent peut évaluer la formule de l'apprenant sur des cas limites (f(0), f(1000)…) sans rien lui demander. Renvoie, pour chaque commande, acceptée ou refusée, l'erreur et la valeur obtenue. Si la page ne répond pas dans le délai, renvoie une erreur. |
| `set_agent_panel` | liste de commandes GeoGebra, libellé optionnel | Sauvegarde l'état actuel du panneau agent dans `saves/`, puis remplace `agent-panel.json`, ajoute un `panel_update` au bus et renvoie le résultat de chaque commande. Le libellé nomme le nouvel état : c'est sous ce nom qu'il sera sauvegardé quand il sera remplacé. |
| `list_saves` | nombre (optionnel) | Renvoie les dernières sauvegardes du panneau agent dans le thème, des plus récentes aux plus anciennes : identifiant, date, libellé et noms des objets, sans les commandes. |
| `restore_agent_panel` | identifiant de sauvegarde | Recharge la sauvegarde dans le panneau agent, avec les mêmes effets que `set_agent_panel`. L'agent n'a pas besoin d'en relire le contenu. |
| `post_message` | texte (formules entre `$…$`), type | Ajoute un événement typé au bus : `exercise`, `hint` ou `check`. Les messages ordinaires n'en ont pas besoin, car le texte de l'agent tombe directement dans le chat. |
| `read_history` | nombre de lignes | Renvoie les dernières lignes du bus, sans les `thought`. |
| `read_profile` | aucune | Renvoie `profil.md`. |
| `update_profile` | section, contenu | Modifie une section de `profil.md`. |
| `create_theme` | nom, mots de l'apprenant, option `forward_message` | Crée un thème et y fait basculer la page ; la session en cours est close. Avec l'option, le message de l'apprenant est transmis à une session fraîche du nouveau thème. |
| `switch_theme` | thème, mots de l'apprenant, option `forward_message` | Même chose vers un thème existant. |
| `end_session` | option `forward_message` | Clôt la session en cours et ajoute un `session_end` au bus. Avec l'option, le serveur transmet le dernier message de l'apprenant à une session fraîche. |

**Approbation d'un changement de thème.** L'agent ne change de thème qu'avec l'accord de l'apprenant : directement s'il le demande explicitement, sinon après le lui avoir proposé. Le serveur le vérifie : `create_theme` et `switch_theme` exigent les mots exacts de l'apprenant (sa demande, ou sa réponse), qui doivent figurer dans son message en cours. Sinon l'outil refuse et demande à l'agent de proposer d'abord.

**Isolement de l'agent.** `--allowedTools` ne retire aucun outil : il pré-autorise seulement ceux qu'on lui donne. L'agent est donc lancé avec :

- `--tools ""` : aucun outil natif (fichiers, Bash, web) ;
- `--strict-mcp-config --mcp-config <fichier>` : seul le MCP du serveur est chargé ;
- `--allowedTools mcp__<serveur>` : pré-autorise les outils MCP, que le mode non interactif refuserait sinon ;
- `--model sonnet` et `--append-system-prompt` (voir plus bas) ;
- un dossier de travail dédié, hors de l'arborescence du projet de développement, avec `--setting-sources` restreint, pour ne charger ni le CLAUDE.md du projet ni la configuration utilisateur ;
- `--disable-slash-commands` : les skills et commandes de l'utilisateur ne sont pas listés dans le contexte de l'agent.

L'agent ne peut ainsi écrire que par ces outils, qui valident le format. L'option `--bare` ne convient pas : elle exige une clé d'API et ignore la connexion par abonnement.

## Profil d'apprenant et rôle de l'agent

Le profil est un fichier Markdown local, que l'apprenant peut relire et corriger. L'agent le lit en début de session et le met à jour à la fin, avant `end_session`, pour que chaque session reparte de là où la précédente s'est arrêtée.

Sections de `profil.md` :

1. **Format** : expériences de pensée, calcul de tête, le modèle plutôt que les chiffres, pas de boucles de code, une seule notion nouvelle à la fois.
2. **Acquis** : linéaire, fonctions par morceaux, composition, loi carré-cube, exponentielle, modèle logistique. Chaque acquis porte la date où il a été validé.
3. **Défauts récurrents** : variable t oubliée, signes inversés en isolant une variable, point de départ confondu avec le point d'arrivée, formule plaquée au lieu de sa propre phrase traduite, outil trop avancé pour le problème, complémentaire inversé. Chaque défaut porte sa date de première et de dernière apparition.
4. **Ce qui marche** : traduction mot à mot, tests de cas limites et d'unités, dérouler deux ou trois pas pour voir le motif.
5. **Prochaines étapes** : vitesse non constante, accumulation.
6. **Journal de progression** : une ligne datée par session, avec le thème, l'exercice, les notions travaillées et les défauts observés. L'agent s'en sert pour voir ce qui progresse et ce qui revient.

Le prompt système de l'agent (`--append-system-prompt`) fixe son comportement :

- poser un exercice à la fois, qui piège un ou deux défauts du profil sans prévenir ;
- demander d'abord l'intuition en français, puis la notation ;
- ne jamais donner la solution, sauf si l'apprenant la demande explicitement : d'abord un test de cas limite, puis des indices ;
- formuler chaque indice en langage naturel, sous forme de question qui amène vers la solution, jamais comme un morceau de solution ;
- comprendre que l'apprenant dit en langage naturel quand il bloque ou qu'il veut la solution : « je bloque » appelle un nouvel indice, et seule une demande explicite de solution la débloque ;
- lire les mots de l'apprenant tels qu'il les écrit, sans lui prêter une idée qu'il n'a pas eue ;
- utiliser son panneau pour montrer, par exemple la courbe correcte superposée à celle de l'apprenant, qu'il y recopie après l'avoir lue avec `read_user_panel` ;
- tester ses commandes avec `test_geogebra` avant de les tracer ;
- écrire ses messages à l'apprenant directement en texte, formules entre `$…$`, et réserver `post_message` aux énoncés, indices et verdicts ;
- clore la session (mise à jour du profil, puis `end_session`) quand la solution est atteinte ou que l'apprenant passe au suivant.

## Stack technique

Le projet repose sur une stack Node classique, avec un front React servi par Vite et un développement piloté par les tests.

| Couche | Choix |
| --- | --- |
| Front | React, bundlé par Vite |
| Développement | Serveur de dev Vite (rechargement à chaud), avec un proxy vers Express pour `/themes`, `/events`, `/message`, `/panel`, `/saves`, `/geogebra` et `/agent`. Claude Code se connecte à `/mcp` directement sur le port d'Express. |
| Back | Node + Express : routes, SSE, et le build Vite servi en statique hors développement |
| MCP | SDK MCP officiel, en transport HTTP monté sur Express |
| Agent de session | Claude Code CLI sur le modèle Sonnet (`--model sonnet`) |
| Rendu | GeoGebra via `deployggb.js` (chargé depuis geogebra.org), KaTeX avec auto-render pour le LaTeX |
| Tests | TDD, avec Vitest pour le front et le back. Un agent factice, qui parle le protocole flux JSON de Claude Code et appelle les outils MCP, permet de tester le serveur sans consommer de quota. Tests de bout en bout avec Playwright, dans Chromium, sur une instance isolée (ports et dossier dédiés) avec ce même agent factice. |

## Ordre de réalisation

1. Chat, bus et SSE, avec l'agent lancé à froid à chaque message.
2. Cycle de session : ouverture, reprise, clôture, `meta.json` et profil.
3. Panneaux apprenant et agent, avec leurs outils MCP, la sauvegarde et le vidage.
4. Bac à sable `test_geogebra`.
5. Préchauffage, une fois le démarrage à froid mesuré. Il ne fait gagner que ce temps-là, pour la logique la plus délicate du serveur. Premier essai réel : environ 2 s de démarrage, pour des tours complets de 3 à 7 s.

## Contraintes

- Serveur, données et agent en local. Aucun appel à l'API Claude : seul Claude Code CLI est utilisé, sur l'abonnement. Une connexion internet est requise (Claude Code, GeoGebra chargé depuis geogebra.org), et c'est assumé.
- Conception entièrement pensée pour un agent CLI textuel. Aucune brique ne suppose un agent API ou un navigateur.
- Économie de ressources : pas d'état complet envoyé à chaque message, lectures à la demande, bus en ajout seul, session Claude fraîche à chaque exercice.
- Développement en local dans VS Code. Ce document ne couvre que la spécification, pas l'implémentation.

**Hors périmètre** : multi-utilisateur, authentification, hébergement distant, saisie en LaTeX par l'apprenant. Pour l'instant, sont aussi hors périmètre l'analyse pédagogique automatisée (critères de validation des acquis, suivi chiffré des défauts) et le rechargement du panneau agent par l'apprenant.

**Points ouverts** : aucun pour l'instant.

**À vérifier pendant l'implémentation** :

- Le comportement de `getCommandString` et `getValueString` sur les objets définis par une expression et sur les curseurs (bornes, pas).
- Le message d'erreur renvoyé à l'agent pour une commande refusée : précis si l'API GeoGebra le fournit (`asyncEvalCommandGetLabels`), générique sinon.
