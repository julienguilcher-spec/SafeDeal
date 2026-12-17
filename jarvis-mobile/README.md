# Jarvis mobile

**En service : https://jarvis-sxb2.onrender.com**
Code d'accès dans les variables du service Render (`JARVIS_ACCESS_CODE`).
Hébergé sur Render, région Francfort, plan payant avec disque persistant : les rendez-vous
survivent aux redémarrages et aux mises à jour. Chaque envoi de code sur la branche
`claude/arguspro-access-check-2mjm80` déclenche un redéploiement automatique.

| Adresse | Ce qu'on y trouve |
|---|---|
| `/` | l'application du téléphone |
| `/console` | la console 3D |
| `/calendar.ics?key=…` | le flux pour l'application Calendrier |

Parler à Jarvis et à ses agents depuis le téléphone, tenir un agenda, envoyer un message.
Un petit serveur Node sert une page installable sur l'écran d'accueil de l'iPhone. Le serveur détient
la clé API, les accès au courriel et l'agenda : rien de sensible ne descend sur le téléphone.

```
jarvis-mobile/
  server/    serveur HTTP, agenda, outils de Jarvis, envoi de courriel
  public/    la page installable (conversation, dictée, agenda)
```

## Démarrer

```bash
npm install
```

```bash
cp .env.example .env
```

Renseigne au minimum `JARVIS_ACCESS_CODE` et `JARVIS_CALENDAR_KEY` (deux mots de passe longs, différents).
Ajoute `ANTHROPIC_API_KEY` pour une vraie conversation ; sans clé, Jarvis fonctionne quand même en mode local :
il tient l'agenda et répartit les tâches, par règles.

```bash
npm start
```

Le serveur affiche son adresse. Ouvre-la dans un navigateur, entre le code d'accès.

## Le plus simple : double-cliquer

Dans le Finder, double-clique **`demarrer-jarvis.command`**. Il fait tout :
il installe ce qu'il faut, crée un code d'accès, démarre Jarvis, ouvre un accès depuis
l'extérieur et affiche un carré à scanner avec l'appareil photo de l'iPhone.

La première fois, macOS refuse d'ouvrir un fichier venu d'internet : **clic droit sur le fichier,
puis « Ouvrir »**, et « Ouvrir » encore dans la fenêtre d'avertissement. Les fois suivantes, un double-clic suffit.

Jarvis tourne tant que la fenêtre reste ouverte. La fermer arrête tout.

Si Node.js n'est pas installé, le script ouvre la page de téléchargement et s'arrête : installe la version
« LTS », puis relance le fichier.

Pour obtenir l'adresse publique, le script télécharge `cloudflared`, le programme officiel de Cloudflare,
depuis ses pages de publication sur GitHub. Sans lui, Jarvis ne serait joignable que depuis le Mac.

## En commandes, si tu préfères

Deux minutes, sans compte ni déploiement :

```bash
npm start
```

Dans un second terminal, ouvre un tunnel public (une fois : `brew install cloudflared`) :

```bash
cloudflared tunnel --url http://localhost:8787
```

Il affiche une adresse en `https://…trycloudflare.com`. Ouvre-la sur l'iPhone, entre le code d'accès.
Le tunnel s'arrête quand tu fermes le terminal : c'est fait pour essayer, pas pour durer.

## Mettre en ligne

Le téléphone doit joindre le serveur, donc il faut une adresse publique en HTTPS. Trois voies, de la plus simple à la plus autonome :

| Voie | Pour qui | En deux mots |
|---|---|---|
| Render | le plus simple | `render.yaml` est à la racine du dépôt : « New », « Blueprint », choisis le dépôt, Render lit tout seul le dossier, la branche, la commande, le disque et la liste des variables à renseigner. |
| Railway | aussi simple | « New project », « Deploy from GitHub », dossier racine `jarvis-mobile`, puis ajoute un volume monté sur `/data` et la variable `JARVIS_DATA_DIR=/data`. Le fichier `railway.json` donne déjà la commande et la vérification de santé. |
| Un petit serveur à toi | contrôle total | `npm install`, `npm start`, et un reverse proxy en HTTPS devant. |
| Ton Mac | essai rapide | `npm start`, puis un tunnel (`cloudflared tunnel --url http://localhost:8787`) pour obtenir une adresse publique le temps d'un test. |

Le dossier `data/` contient l'agenda. C'est lui qu'il faut conserver entre deux déploiements.

Un `Dockerfile` est également fourni, pour Fly ou tout hébergeur qui prend des conteneurs. Il monte les données sur `/data`.

Vercel ne convient pas tel quel : ses fonctions n'ont pas de disque persistant, donc l'agenda disparaîtrait à chaque déploiement.

## Sur l'iPhone

1. Ouvre l'adresse du serveur dans Safari.
2. Bouton Partager, puis **Sur l'écran d'accueil**. L'icône Jarvis apparaît, et l'application s'ouvre en plein écran, sans barre de navigateur.
3. Entre le code d'accès une fois. Il est retenu.

Le micro et la lecture à voix haute exigent HTTPS, sauf en `localhost`.

## L'agenda dans l'application Calendrier d'Apple

Dans l'application, ouvre **Réglages**, section « Agenda sur l'iPhone », puis **Ouvrir dans Calendrier**.
iOS propose de s'abonner, et tous les rendez-vous inscrits par Jarvis apparaissent ensuite dans l'application
Calendrier, sur l'iPhone, le Mac et la Watch, sans rien faire de plus. iOS rafraîchit l'abonnement tout seul,
en général toutes les quinze minutes à une heure.

L'abonnement est en lecture seule : Jarvis écrit, le Calendrier affiche. Pour ajouter un rendez-vous, parle à Jarvis
ou utilise l'onglet Agenda.

L'adresse du flux contient `JARVIS_CALENDAR_KEY` : quiconque l'a peut lire ton agenda. Ne la publie pas.

## Parler

- Appuie sur le micro et parle. Jarvis envoie tout seul après une courte pause.
- Un deuxième appui sur le micro envoie immédiatement.
- Le micro se coupe pendant que Jarvis répond, pour qu'il ne s'entende pas parler.
- Le sélecteur en haut à gauche choisit l'interlocuteur : Jarvis, ou l'un des dix-neuf agents.

Exemples qui fonctionnent sans rien configurer :

- « Note la signature du contrat Martin jeudi à 15h »
- « Déjeuner avec Dupont vendredi à 13h »
- « Rappelle-moi d'appeler le fournisseur dans 3 jours »
- « Qu'est-ce que j'ai cette semaine ? »
- « Demande au Design de refaire la maquette mobile »

Avec une clé API, Jarvis comprend des formulations libres, croise l'agenda, et peut envoyer un courriel.

## La clé API

Sans clé, Jarvis note les rendez-vous formulés simplement. Avec une clé, il comprend des phrases libres,
croise l'agenda et rédige. Pour l'obtenir :

1. Va sur `console.anthropic.com`, crée un compte, puis **Billing** et ajoute un crédit (cinq dollars suffisent pour commencer).
2. **API keys**, puis **Create key**. Copie la clé, qui commence par `sk-ant-`. Elle ne sera plus affichée ensuite.
3. Dans Jarvis sur le téléphone : icône des réglages, section **Clé API Anthropic**, colle-la, **Enregistrer**.

La clé est vérifiée sans rien consommer, puis gardée sur le serveur, dans le dossier des données.
Elle ne redescend jamais sur le téléphone. Sur un hébergeur, tu peux aussi la mettre dans la variable
`ANTHROPIC_API_KEY`, qui a la priorité.

## Courriel

Renseigne `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` et `MAIL_DEFAULT_TO`.
Avec Gmail, crée un **mot de passe d'application** dans ton compte Google et mets-le dans `SMTP_PASS` :
le mot de passe habituel est refusé. Sans ces variables, Jarvis ne propose pas d'envoyer de message.

## Parler à Jarvis par mail

Tu peux aussi lui écrire depuis n'importe quelle boîte : il relève la tienne toutes les trois
minutes, exécute la demande et te répond par retour de courriel.

Ouvre les réglages de l'application, rubrique **Parler à Jarvis par mail**, et choisis un
**mot de passage**. Il devra figurer dans l'objet de chaque message : `réunion lundi — grenouille`.

Ce mot est la vraie serrure. L'expéditeur d'un courriel se falsifie en trois lignes, donc le fait
qu'un message vienne de ton adresse ne prouve rien ; c'est le mot qui autorise l'exécution. Garde-le
pour toi, ne le mets pas dans une signature, et change-le si tu l'as écrit quelque part.

Tant qu'aucun mot n'est défini, la fonction reste éteinte et rien n'est relevé. Pour une adresse
autre que Gmail, Outlook, Yahoo ou iCloud, renseigne `IMAP_HOST`.

## La console 3D, à la même adresse

Le serveur sert aussi la console 3D, sur **`/console`**. Un seul hébergement, une seule adresse :

- `https://ton-adresse/` : l'application du téléphone
- `https://ton-adresse/console` : la console 3D

Servie ainsi, la console se relie toute seule au serveur et partage sa session : rien à saisir.
Elles ont alors le même agenda, les mêmes tâches et le même journal. Ce que tu dis au téléphone
apparaît dans la console en moins de quinze secondes.

Si tu ouvres la console ailleurs (en local, par exemple), renseigne l'adresse du serveur et son
code dans son panneau **JARVIS**, puis **Relier**.

## Interface de programmation

Toutes les routes `/api/` exigent l'en-tête `X-Jarvis-Code`, sauf `/api/sante`. Le flux calendrier utilise sa propre clé.

| Route | Effet |
|---|---|
| `GET /api/sante` | état du serveur : cerveau, courriel, fuseau, nombre d'événements |
| `POST /api/chat` | `{ message, agent, history }` → `{ reply, actions, agenda }` |
| `GET /api/agenda` | prochains événements |
| `POST /api/agenda` | `{ texte }` en français, ou `{ titre, debut, duree_minutes }` |
| `PATCH /api/agenda/:id` | déplacer ou modifier |
| `DELETE /api/agenda/:id` | supprimer |
| `GET /api/agents` | les dix-neuf agents et leurs écosystèmes |
| `GET /api/calendrier` | adresse d'abonnement, clé comprise |
| `POST /api/mail` | `{ destinataire, sujet, corps }` |
| `GET /calendar.ics?key=…` | flux iCalendar |

Outils que Claude peut déclencher de lui-même : inscrire, déplacer ou supprimer un événement, lire l'agenda,
envoyer un courriel, confier une tâche à un agent.

## Tests

```bash
npm test
```

Trente-quatre tests : lecture des dates en français, conformité du flux iCalendar, routes du serveur, code d'accès,
état partagé, flux des étapes, requêtes croisées, et la boucle d'outils de Claude vérifiée contre un faux service,
sans dépenser de crédit.
