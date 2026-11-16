# 🥧 pi.tmktools.com — Calcul et retranscription en temps réel des décimales de π

Dépôt de travail **unique** regroupant les deux moitiés du projet :

| Dossier | Rôle |
|---------|------|
| `calculator/` | Calcul **infini** des décimales de π (algorithme de **Chudnovsky**, BigInt Python), supervisé par systemd sur le poste Linux. Produit `calculator/pi_complet.txt` et l'uploade automatiquement en production. |
| racine + `public/` + `data/` | Site **https://pi.tmktools.com** : serveur Node.js/Express qui lit `pi_complet.txt`, diffuse les décimales en Server-Sent Events, génère les snapshots `pi_N.txt` et expose une page de statut. |
| `scripts/` | Déploiement en production (o2switch, PM2 sur le port 3001), synchronisation des données, surveillance PM2. |
| `docs/` | Mémo des commandes utiles. |

> Historique : `calculator/` est l'ancien dépôt `PIpi4` (calculateur, jadis sur un Raspberry Pi 4) et la racine est l'ancien dépôt `picalc`. Les deux historiques git ont été fusionnés le 5 septembre 2026 (voir `git log`).

## 📁 Arborescence

```
pi.tmktools.com/
├── server.js                 → Backend Express : lecture de pi_complet.txt + SSE + API
├── package.json / package-lock.json
├── ecosystem.config.js       → Configuration PM2 (production)
├── .htaccess                 → Apache : proxy inverse de tout le site vers Node (port 3001)
├── public/
│   ├── index.html            → Page principale (retranscription en direct, exploration, pédagogie)
│   ├── status.html           → Page d'état du service (/api/health)
│   ├── styles.css            → Système de design partagé avec phi.tmktools.com (accent cyan pour π)
│   ├── app.js                → Logique du frontend (SSE, compteur, grille, recherches, snapshots)
│   ├── theme-init.js         → Thème clair/sombre appliqué avant le premier rendu (clé « pi-theme »)
│   ├── fonts/                → Space Grotesk et JetBrains Mono auto-hébergées
│   ├── manifest.webmanifest  → Manifeste PWA (installation de l'application)
│   ├── sw.js                 → Service worker : coquille hors ligne, mises à jour proposées
│   ├── icons/ · og-image.png → Icônes PWA et image Open Graph (générées par scripts/generate-icons.mjs)
│   └── favicon.svg
├── data/                     → (non versionné) données servies par le site
│   ├── pi_complet.txt        → copie déployée / uploadée du fichier π
│   ├── pi_N.txt              → UN SEUL snapshot : le dernier palier atteint (un palier par million)
│   └── calculator_heartbeat.json, health_state.json, pi_history.log
├── calculator/
│   ├── calculate_pi.py       → Programme principal de calcul (mode infini, reprise, upload)
│   ├── pi-calculate.service  → Unité systemd utilisateur (copie de référence)
│   ├── run_background.sh     → Lancement manuel en tâche de fond (Linux)
│   ├── watch_and_restart.sh  → Watchdog (relance si le processus meurt)
│   ├── run_local.ps1 / run_local.bat / stop_local.ps1 → lanceurs Windows
│   ├── tests/                → tests de l'algorithme (test_chud*.py)
│   └── (non versionné) pi_complet.txt, pi_checkpoint.json, pi_progress.txt,
│       pi_calculate.log, pi_calculate.pid, pi_calculate.lock, calculator_heartbeat.json
├── scripts/
│   ├── deploy.sh                    → Déploie le code seul (rsync + PM2 reload)
│   ├── deploy-with-data.sh          → Déploie code + pi_complet.txt
│   ├── sync-pi-data.sh              → Copie calculator/pi_complet.txt → data/
│   ├── sync-and-deploy.sh           → sync-pi-data + deploy-with-data
│   ├── remote-keepalive.sh          → (côté serveur, cron) relance PM2 si le port 3001 ne répond plus
│   ├── install-remote-keepalive.sh  → Installe le cron ci-dessus sur le serveur
│   ├── remote-status.sh             → État PM2 / port / décimales publiées
│   └── legacy/                      → anciens scripts Raspberry Pi (conservés pour mémoire)
└── docs/                       → commandes-utiles.txt, crontab-serveur.txt, SUIVI.md (journal des interventions)
```

## 🔗 Flux de données

```
calculator/calculate_pi.py ──écrit──▶ calculator/pi_complet.txt ──scp (chaque palier)──▶ serveur : ~/pi.tmktools.com/data/pi_complet.txt
        │                                        │                                                     │
        └── heartbeat toutes les 60 s ───────────┼──scp──▶ data/calculator_heartbeat.json              │
                                                 │                                                     ▼
                                    server.js local lit directement                       server.js (PM2, port 3001) ◀── Apache (.htaccess)
                                    calculator/pi_complet.txt                              https://pi.tmktools.com
```

Le serveur choisit **toujours la source la plus fournie** parmi `data/pi_complet.txt`, `calculator/pi_complet.txt` et les snapshots `data/pi_N.txt` : un fichier plus petit ne peut jamais faire régresser l'affichage. Le calculateur applique la même règle avant chaque upload.

---

## 🧮 Calculateur (`calculator/`)

### Caractéristiques

- **♾️ Calcul non borné** par paliers d'un million de décimales, jusqu'à arrêt manuel. Chaque palier ajoute un bloc de termes par scission binaire, puis doit prolonger exactement le précédent et retrouver les décimales de référence 999 991 à 1 000 000 avant d'être publié.
- **💾 Checkpoint v3** : grands entiers en hexadécimal (écriture et relecture linéaires). Les checkpoints v1/v2, produits par l'ancien moteur faux au-delà de 14 182 décimales, sont refusés ; le calculateur reconstruit alors son état depuis zéro en un seul bloc (≈ 3 min et ≈ 2 Go pour 175 M de décimales).
- **🔄 Reprise automatique** depuis `pi_checkpoint.json` (écriture atomique).
- **💾 Sauvegardes locales** : les 3 dernières copies de `pi_complet.txt` dans `/home/mitchlab/Documents`.
- **☁️ Upload automatique** de `pi_complet.txt`, du checkpoint (avec historique des 10 derniers) et d'un heartbeat vers `vote1550@109.234.165.174:/home/vote1550/pi.tmktools.com/data/`.
- **🛡️ Anti-régression** : un fichier local moins avancé n'écrase jamais le distant ; un checkpoint distant plus avancé est adopté au démarrage.
- **📸 Dernier palier** : le site ne conserve qu'un seul snapshot `data/pi_N.txt`, celui du dernier palier atteint (un palier par million de décimales) ; à chaque nouveau palier, le fichier précédent est supprimé et le nouveau créé depuis `pi_complet.txt`. Un fichier dont l'en-tête ne correspond pas à son nom est supprimé.
- **📸 Secours** : sans checkpoint valide, l'état est reconstruit depuis le meilleur snapshot (distant, backups locaux, snapshots `data/pi_N.txt`).
- **🔒 Verrou** `pi_calculate.lock` contre les doubles instances ; **📝 log** `pi_calculate.log` avec emojis ; **👁️ aperçu** `pi_progress.txt`.

Le script se place lui-même dans `calculator/` au démarrage : il peut être lancé depuis n'importe quel répertoire courant.

### Exécution permanente sous Linux (systemd) — mode recommandé

Unité : `~/.config/systemd/user/pi-calculate.service` (copie de référence : `calculator/pi-calculate.service`).

```bash
systemctl --user status pi-calculate.service     # état
systemctl --user start|stop|restart pi-calculate.service
systemctl --user enable pi-calculate.service     # démarrage au boot
journalctl --user -u pi-calculate.service -n 50  # tracebacks éventuels (le log métier reste calculator/pi_calculate.log)
tail -f calculator/pi_calculate.log              # progression
```

Points importants :

- `loginctl show-user mitchlab -p Linger` doit renvoyer `Linger=yes` (sinon : `loginctl enable-linger mitchlab`).
- `TimeoutStopSec=2400` : à l'arrêt, le script termine le palier en cours (quelques minutes depuis la scission binaire) avant d'écrire son checkpoint. Un arrêt brutal ne perd que le palier en cours, jamais le checkpoint précédent.
- Après modification de `calculator/pi-calculate.service` : `cp calculator/pi-calculate.service ~/.config/systemd/user/ && systemctl --user daemon-reload && systemctl --user restart pi-calculate.service`.

### Lancement manuel

```bash
systemctl --user stop pi-calculate.service        # obligatoire : run_background.sh refuse de démarrer si le service est actif
calculator/run_background.sh                      # mode infini
calculator/run_background.sh --digits 50000       # mode fini
calculator/run_background.sh --reset              # repart de zéro
```

Sous Windows : `calculator\run_local.ps1 [-Digits N] [-Reset]` et `calculator\stop_local.ps1`.

### Prérequis

- Python 3.9+ (BigInt natif, `zoneinfo`).
- Clé SSH autorisée vers la production : `ssh -F /dev/null -o BatchMode=yes vote1550@109.234.165.174 echo OK` (`-F /dev/null` contourne une configuration SSH système invalide sur le poste).

### Format de l'en-tête de `pi_complet.txt`

```text
# Pi Complet made with ♥ by PI RasberryPi4
# Derniere mise a jour : 2026-09-05T18:47:54.000+02:00
# Nombre total de decimales : 18,520,659
# Algorithme : Chudnovsky (BigInt)
#
3.14159265358979323846264338327950288419716939937510...
```

---

## 🌐 Site (`server.js`, `public/`, `data/`)

### Démarrage local

```bash
npm install
npm start          # → http://localhost:3001, lit calculator/pi_complet.txt en direct
npm run dev        # hot-reload
PI_SOURCE_FILE=/chemin/pi_complet.txt npm start   # forcer une source
```

Stack : Node.js 18+ · Express 4 · Vanilla JS · Server-Sent Events.

### Design partagé avec phi.tmktools.com

L'interface reprend à l'identique le système de design de [phi.tmktools.com](https://phi.tmktools.com) (calculateur du nombre d'or) pour que les deux sites soient homogènes : mêmes jetons (fonds `#0b0f14` / `#f6f4ee`, bordures, rayons, ombres), mêmes polices auto-hébergées (Space Grotesk, JetBrains Mono), mêmes composants (en-tête avec marque, hero avec symbole et formule, cartes, boutons, badges, bascule de thème, toasts, grille pédagogique, pied de page croisé). Seul l'accent diffère : **cyan pour π**, doré pour φ. Le thème suit la préférence système par défaut et le choix manuel est mémorisé dans `localStorage` (`pi-theme`). Aucune ressource externe n'est chargée (polices et styles servis par le site).

### Application installable (PWA)

Comme φ, le site est une **Progressive Web App** : un bouton « Installer l'application » apparaît dans l'en-tête dès que le navigateur le propose (Chrome, Edge, Android), et l'application s'ouvre ensuite en fenêtre autonome avec l'icône π. Le service worker (`public/sw.js`) met en cache la coquille (pages, styles, script, polices, icônes) pour un chargement instantané et un affichage hors ligne ; le contenu vivant (flux SSE, API, fichiers π) passe **toujours** par le réseau. Quand une nouvelle version est déployée, un bandeau « Mettre à jour » est proposé au visiteur, qui choisit quand recharger.

Pour regénérer les icônes et l'image Open Graph après une modification du glyphe : `npm run icons` (dépendance de développement `sharp`).

### Routes API

| Méthode | Route | Description |
|---------|-------|-------------|
| GET | `/` | Frontend |
| GET | `/api/health` | Page de statut du service |
| GET | `/api/health/data` | Données JSON de supervision (heartbeat calculateur, continuité…) |
| GET | `/stream-continuous` | SSE — retranscription continue des décimales |
| GET | `/continuous-state` | État courant du fichier lu |
| GET | `/digit?rank=N` | Décimale au rang N |
| GET | `/digits-around?rank=N` | Bloc de ~500 décimales autour du rang N |
| GET | `/search-chain?q=14159` | Positions d'une chaîne de chiffres |
| GET | `/snapshots` · `/snapshot/:n` | Snapshot du dernier palier (`pi_n.txt`) et téléchargement |
| GET | `/complet` | Télécharger le fichier global |
| GET | `/stats` | Métriques du fichier global |
| POST | `/refresh-file` | Forcer une relecture immédiate du fichier |

---

## 🚀 Production (o2switch, `vote1550@109.234.165.174`)

- Dossier distant : `/home/vote1550/pi.tmktools.com` ; Node 22 ; PM2 (`ecosystem.config.js`, app `pi-tmktools`, port 3001).
- Apache (`.htaccess`) proxifie **tout** vers `http://127.0.0.1:3001`. Si rien n'écoute sur ce port, Apache renvoie **503 Service Unavailable**.

```bash
scripts/deploy.sh "feat(ui): …"               # code seul (git commit+push, rsync, npm install, pm2 reload)
scripts/deploy-with-data.sh "deploy(data): …"  # code + pi_complet.txt
scripts/remote-status.sh                       # état PM2 / port 3001 / décimales
```

### Surveillance PM2 (anti-503)

Sur l'hébergement mutualisé, le démon PM2 peut être tué (c'est ce qui a provoqué le 503 du 5 septembre 2026 : plus aucun processus PM2, port 3001 muet). `scripts/remote-keepalive.sh` est prévu pour tourner **sur le serveur** en cron toutes les 5 minutes : il teste `http://127.0.0.1:3001/stats` et relance `pm2 startOrRestart ecosystem.config.js` si nécessaire (journal : `~/pi.tmktools.com/logs/keepalive.log`).

```bash
scripts/install-remote-keepalive.sh    # (ré)installe le script et le cron sur le serveur
```

Relance manuelle : `ssh -F /dev/null vote1550@109.234.165.174 'cd ~/pi.tmktools.com && npx pm2 startOrRestart ecosystem.config.js && npx pm2 save'`.

### Démon PM2 partagé et mise à jour

Un seul démon PM2 (`~/.pm2`) fait tourner `pi-tmktools` (port 3001) et `linkfree` (port 3000). Depuis le 2026-11-16, ce démon est en v7.1.2.

Pour le mettre à jour, lancer `cd ~/pi.tmktools.com && npx pm2 update` : PM2 sauvegarde la liste des applis, remplace le démon et relance les deux. Vérifier ensuite qu'il ne reste qu'un démon avec `ps -eo pid,etime,args | grep "[G]od Daemon"`.

S'il en reste un ancien, l'arrêter par son PID exact avec `kill -9`. Un arrêt normal déclenche son nettoyage, qui supprimerait `pm2.pid` et les sockets du nouveau démon, partagés dans `~/.pm2`. Ne jamais utiliser `pkill -f` ni `pgrep -f` dans une session SSH : ces commandes reconnaissent aussi la ligne de commande du shell en cours et le tuent.

> ⚠️ Sur ce serveur cPanel, `/usr/bin/crontab` est un wrapper CageFS : ne jamais enchaîner `( crontab -l ; echo … ) | crontab -` dans un même tube, le crontab existant est perdu. Toujours passer par un fichier : `crontab -l > f ; … ; crontab f`. Le contenu complet attendu du crontab serveur est dans `docs/crontab-serveur.txt` (`crontab ~/pi.tmktools.com/docs/crontab-serveur.txt` le réinstalle intégralement).

---

## 🛠️ Architecture du calcul

Version **incrémentale** de la formule de Chudnovsky :

```
π = C · √10005 / S,   S = Σ (-1)^k (6k)! (13591409 + 545140134k) / ((3k)! (k!)³ (-640320³)^k)
```

La somme partielle est maintenue sous la forme `S_n = P_n / (-640320³)^n`, ce qui permet d'ajouter des termes par blocs sans recalculer la série (≈ 14,18 décimales par terme). Tests : `python3 calculator/tests/test_chud_incremental.py`.

### Plafonds mémoire

Trois calculateurs tournent en permanence sur ce poste — π, φ et Fibonacci — et
se partageaient 14 Go sans arbitrage. Quand la mémoire manquait, le noyau
choisissait sa victime selon son propre score, pas forcément le service qui
dérapait : sur les sept jours précédant le 12 septembre 2026, π a été arrêté six
fois de cette manière.

Chaque calculateur a donc reçu un plafond, via un fichier *drop-in* plutôt qu'une
modification de son unité (réversible : il suffit de supprimer le fichier) :

| service | `MemoryHigh` | `MemoryMax` | pic mesuré |
|---|---|---|---|
| `pi-calculate` | 3 Go | 4,5 Go | 1,0 Go (11,8 Go avant GMP) |
| `phi-calculate` | 3,5 Go | 5 Go | 3,9 Go |
| `fibo-calculate` | 2 Go | 3 Go | 2,5 Go |

`MemoryHigh` est le mécanisme utile : au-delà, le noyau récupère agressivement la
mémoire de ce service, qui ralentit mais continue de tourner. `MemoryMax` est le
garde-fou : au-delà, c'est ce service-là qui est arrêté — et lui seul — puis
relancé par systemd depuis son dernier checkpoint.

Le drop-in de π est versionné (`calculator/pi-calculate.service.d/50-memoire.conf`) ;
ceux de φ et Fibonacci vivent dans leurs dépôts respectifs.

```bash
# Installation ou remise en place
mkdir -p ~/.config/systemd/user/pi-calculate.service.d
cp calculator/pi-calculate.service.d/50-memoire.conf ~/.config/systemd/user/pi-calculate.service.d/
systemctl --user daemon-reload     # s'applique à chaud, sans redémarrer le calcul

# Contrôle : les valeurs doivent apparaître dans le cgroup, pas seulement dans l'unité
systemctl --user show pi-calculate.service -p MemoryHigh -p MemoryMax -p MemoryCurrent -p MemoryPeak
```

Ces directives supposent cgroup v2 avec le contrôleur `memory` délégué aux
services utilisateur. À vérifier en cas de doute, sinon elles sont ignorées
silencieusement :

```bash
cat /sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/cgroup.controllers
```

#### Plafond collectif : `calculateurs.slice`

Les valeurs ci-dessus ne bornent que `pi-calculate`. La somme des `MemoryMax` des trois
calculateurs atteint 12,5 Go sur 14 Go de RAM : chacun peut rester dans son
plafond pendant que la machine, elle, est asphyxiée. `calculateurs.slice` borne
les trois réunis — 6 Go de freinage, 7 Go de garde-fou — et laisse donc en toutes
circonstances au moins 7 Go au système et aux sessions de travail.

```bash
cp calculator/calculateurs.slice ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user show calculateurs.slice -p MemoryHigh -p MemoryMax -p MemoryCurrent
systemd-cgtop --user      # consommation des trois calculateurs en direct
```

Le fichier est identique dans les trois dépôts ; c'est la ligne
`Slice=calculateurs.slice` du drop-in qui rattache le service à la tranche.

#### Bride de swap

Le poste dispose de 12 Go de swap : 8 Go de fichiers sur NVMe (`/swap.img` et
`/swap2.img`) et 4 Go compressés en RAM par zram, servis en premier (priorité
100, compression zstd — à un ratio d'environ 3:1, ces 4 Go n'occupent qu'à peu
près 1,3 Go de RAM réelle). Deux réglages accompagnent ce montage :
`vm.swappiness = 100`, parce qu'avec zram en tête de file comprimer coûte moins
cher que jeter un cache qu'il faudra relire sur NVMe ; et `vm.page-cluster = 0`,
l'anticipation de lecture par blocs de huit pages n'ayant plus rien à amortir
faute de déplacement de tête. Le tout vit dans `/etc/systemd/zram-generator.conf`
et `/etc/sysctl.d/99-memoire.conf`, hors dépôt.

Ce confort n'est pas destiné aux calculateurs, d'où `MemorySwapMax=512M` par
service et 1 Go pour la tranche. La mémoire de travail d'un calcul en précision
arbitraire est relue en permanence : la faire descendre dans le swap, fût-il
compressé, ne libère rien durablement et fait passer la machine son temps à
paginer ou à décompresser. C'est ce blocage-là, et non le manque de RAM, que
l'on ressent en premier. Ces 512 Mo absorbent les pics sans laisser le calcul
s'y installer ; le swap du poste reste disponible pour les sessions de travail.

#### Lancement manuel

`calculator/run_background.sh` lancé hors systemd ne passait par aucun cgroup :
il échappait entièrement aux plafonds ci-dessus. Le script enveloppe désormais le
calcul dans un *scope* transitoire aux mêmes valeurs, rattaché à la même tranche.
`systemd-run` remplace le processus courant (`exec`), donc le PID affiché, le
fichier de lock et `stop.sh` restent valides.

```bash
systemctl --user status pi-calculate-manuel.scope
```


## ⚙️ Moteur arithmétique (GMP)

Le calculateur utilise **GMP** (via `gmpy2`) quand il est disponible, et retombe
sinon sur les entiers natifs de Python. Le résultat est rigoureusement identique
dans les deux cas ; seule la vitesse change.

L'écart vient de l'algorithme de multiplication : Python plafonne à Karatsuba
(temps en n^1,58), GMP passe en FFT (n^1,16). Mesures du 12 septembre 2026, sur
l'état réel à 18,7 M de décimales :

| | entiers natifs | GMP | gain |
|---|---|---|---|
| lecture du checkpoint (27 Mo) | 51,2 s | 1,5 s | **34×** |
| `isqrt` (37 M de chiffres, extrapolé) | 39,5 min | 2,4 s | **~1000×** |
| multiplication (extrapolée) | 55,8 s | 0,3 s | 164× |
| division (extrapolée) | 84,9 s | 0,8 s | 105× |

Le moteur retenu est écrit dans le journal à chaque démarrage :

```
⚙️  Moteur arithmetique : GMP 6.3.0 via gmpy2 2.3.1
```

### Installation

Les dépendances vivent dans `calculator/vendor/` (hors dépôt), que le calculateur
ajoute lui-même à `sys.path` : elles sont donc trouvées quel que soit le mode de
lancement — systemd, `run_background.sh` ou appel direct — sans environnement
virtuel à activer.

```bash
pip install --target calculator/vendor gmpy2
```

Sur cette machine, `/usr/bin/python3` n'a ni `pip` ni `ensurepip` ; le paquet a
été installé depuis un environnement virtuel temporaire avec `--target`. La
bibliothèque système `libgmp` était déjà présente.

### Sans GMP

Tout continue de fonctionner : `math.isqrt` (écrit en C) remplace alors la boucle
de Newton qui était auparavant écrite en Python — à elle seule, elle représentait
l'essentiel des ~50 minutes d'un palier. Le journal signale l'absence de GMP au
démarrage. Le format des checkpoints est inchangé et reste lisible dans les deux
sens, ce qui permet de revenir en arrière à tout moment.

## 📝 Licence

Projet personnel — fait avec ♥.
