# PIXEL ROLL 🎲

Petite app web pour se départager entre potes : on crée une session, on partage le lien, chacun lance un d100 (0 → 100), le plus haut gagne. Tout est synchronisé en temps réel, avec des effets pixel art (particules, confettis, tremblements d'écran, sons 8‑bit).

- **Aucune dépendance** : Node.js ≥ 18 uniquement.
- **Pas de back‑office ni de base de données** : les sessions vivent en mémoire et disparaissent après 12 h d'inactivité.
- **Pas de triche** : les tirages sont faits côté serveur (`crypto.randomInt`) ; chaque joueur a une clé secrète locale, les autres ne voient que son identifiant public.

## Lancer

```bash
npm start            # http://localhost:3000
PORT=8080 npm start  # autre port
npm run dev          # redémarre à chaque modif du serveur
```

## Règles

1. **Créer une session** → l'URL `/s/CODE` est le lien à partager (bouton « COPIER LE LIEN »).
2. Chaque joueur choisit un pseudo puis clique sur **ROLL !** (ou appuie sur Espace) — un seul lancer par manche.
3. Quand tous les joueurs connectés ont lancé, le gagnant est annoncé chez tout le monde.
4. **Égalité** au sommet → bouton **DÉPARTAGER** : nouvelle manche où seuls les ex æquo relancent.
5. **NOUVELLE MANCHE** : n'importe qui peut relancer une manche ; les 10 dernières sont dans l'historique.

Bonus : 100 = CRITIQUE (arc‑en‑ciel + explosion), 0 = FUMBLE. Clique sur ton nom pour changer de pseudo.

## Architecture

| Fichier | Rôle |
|---|---|
| `server.js` | Serveur HTTP natif : fichiers statiques, API JSON, flux temps réel en Server‑Sent Events |
| `public/index.html` | Les 3 écrans (accueil, session, session introuvable) |
| `public/style.css` | Style pixel art (bordures crantées en `box-shadow`, scanlines CRT) |
| `public/app.js` | Client : synchro SSE, animations, particules sur canvas basse résolution, sons WebAudio |

API :

- `POST /api/sessions` → `{ id }`
- `GET /api/sessions/:id/stream?key=…&name=…` → flux SSE (`hello`, `state`, `roll`, `round`, `join`, `leave`)
- `POST /api/sessions/:id/roll` `{ key }`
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
