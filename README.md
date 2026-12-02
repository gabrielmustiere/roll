# PIXEL ROLL 🎲

Petite app web pour se départager entre potes : on crée une session, on partage le lien, chacun lance un d100 (0 → 100) et la règle choisie désigne une ou plusieurs personnes. Tout est synchronisé en temps réel, avec des effets pixel art (particules, confettis, tremblements d'écran, sons 8‑bit).

- **Aucune dépendance** : Node.js ≥ 18 uniquement.
- **Pas de back‑office ni de base de données** : les sessions vivent en mémoire et disparaissent après 12 h d'inactivité.
- **Pas de triche** : les tirages sont faits côté serveur (`crypto.randomInt`) ; chaque joueur a une clé secrète locale, les autres ne voient que son identifiant public.

## Lancer

```bash
npm start            # http://localhost:3000
PORT=8080 npm start  # autre port
npm run dev          # redémarre à chaque modif du serveur
npm test             # tests des règles (node:test)
```

## Règles

1. **Créer une session** → l'URL `/s/CODE` est le lien à partager (bouton « COPIER LE LIEN »).
2. Avant le premier lancer, n'importe qui choisit la **règle** de la manche (elle est ensuite verrouillée) :
   - **HAUT** : les plus hauts sont désignés ;
   - **BAS** : les plus bas sont désignés ;
   - **CIBLE** : le serveur tire un nombre au hasard, affiché dès qu'on choisit la règle ; les plus proches sont désignés ;
   - **DÉSIGNÉS** : combien de personnes la manche désigne (1 à 9).
3. Chaque joueur choisit un pseudo puis clique sur **ROLL !** (ou appuie sur Espace) — un seul lancer par manche.
4. Quand tous les joueurs connectés ont lancé, les désignés sont annoncés chez tout le monde. Si quelqu'un ne lance pas, n'importe qui peut cliquer sur **TERMINER LA MANCHE** : les absents sont ignorés.
   Une fois le résultat annoncé, la manche est **figée** : un retardataire attend la manche suivante.
5. **Égalité** pour la dernière place → bouton **DÉPARTAGER** : ceux qui sont devant sont assurés, seuls les ex æquo relancent pour les places restantes.
6. **NOUVELLE MANCHE** : n'importe qui peut relancer une manche (la règle est conservée) ; les 10 dernières sont dans l'historique.

Bonus : un lancer parfait selon la règle déclenche CRITIQUE (100 en HAUT, 0 en BAS, pile sur la cible), le pire déclenche FUMBLE. Clique sur ton nom pour changer de pseudo.

## Architecture

| Fichier | Rôle |
|---|---|
| `server.js` | Serveur HTTP natif : fichiers statiques, API JSON, flux temps réel en Server‑Sent Events |
| `public/index.html` | Les 3 écrans (accueil, session, session introuvable) |
| `public/style.css` | Style pixel art (bordures crantées en `box-shadow`, scanlines CRT) |
| `public/app.js` | Client : synchro SSE, animations, particules sur canvas basse résolution, sons WebAudio |

API :

- `POST /api/sessions` → `{ id }`
- `GET /api/sessions/:id/stream?key=…&name=…` → flux SSE (`hello`, `state`, `roll`, `round`, `rule`, `closed`, `join`, `leave`)
- `POST /api/sessions/:id/rule` `{ key, round, type: "high" | "low" | "target", count }` — refusé dès le premier lancer
- `POST /api/sessions/:id/roll` `{ key, rule }` — refusé si `rule` ne correspond plus à la règle en cours
- `POST /api/sessions/:id/close` `{ key, round }` — TERMINER : fige la manche sans attendre ceux qui n'ont pas lancé
- `POST /api/sessions/:id/new-round` `{ key, round, mode: "new" | "tiebreak" }`
- `POST /api/sessions/:id/rename` `{ key, name }`

## Déploiement (roll.mustiere.fr)

`./deploy.sh` déploie sur le serveur ce qui est **poussé sur git** : clone/pull dans `/var/www/$SITE_NAME`, build et démarrage du conteneur (Docker Compose, port `127.0.0.1:$PROJECT_PORT`), puis ajout du site au Caddy hôte (reload, HTTPS automatique).

Une seule fois :

1. Enregistrement DNS `roll.mustiere.fr` → IP du serveur (Caddy en a besoin pour le certificat).
2. `cp environments/prod/.env.script.example environments/prod/.env.script` et vérifier les valeurs (notamment que `PROJECT_PORT` est libre sur le serveur).

Puis à chaque mise à jour :

```bash
git push && ./deploy.sh
```

Limite connue : les sessions sont en mémoire, un déploiement ou redémarrage efface celles en cours (les joueurs voient « GAME OVER » et peuvent en recréer une).
