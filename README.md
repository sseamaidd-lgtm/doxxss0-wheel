# Dox's Wheel

Jeu de roue de défis gratuit pour Dox (@Doxxss0). Node.js (Express) + Postgres.

- Page joueur : `/`
- Classement : `/leaderboard`
- Admin : `/admin`

## Variables d'environnement

| Variable | Rôle |
|---|---|
| `DATABASE_URL` | Connexion Postgres (URL interne Render) |
| `ADMIN_PASSWORD` | Mot de passe de `/admin` |
| `PORT` | Fourni par Render |
| `PUBLIC_URL` | (optionnel) URL publique, utilisée pour les liens de partage |
| `TELEGRAM_BOT_TOKEN` | (optionnel) jeton du bot Telegram |
| `TELEGRAM_CHAT_ID` | (optionnel) ton chat id Telegram |
| `X_CLIENT_ID` / `X_CLIENT_SECRET` | (optionnel) connexion avec X (OAuth 2.0) |

Les tables sont créées et les défis sont pré-remplis automatiquement au démarrage. Les migrations sont additives : les données existantes sont conservées.

Dev local sans Postgres : `USE_PGLITE=1 ADMIN_PASSWORD=... npm start`

## Notifications Telegram (optionnel)

Quand `TELEGRAM_BOT_TOKEN` et `TELEGRAM_CHAT_ID` sont définis, le serveur t'envoie un message Telegram pour : nouveau joueur, chaque tour (pseudo + défi), mission terminée, confession, montée de rang, parrainage. Si elles ne sont pas définies, rien n'est envoyé.

1. Dans Telegram, ouvre **@BotFather**, envoie `/newbot`, choisis un nom puis un identifiant finissant par `bot`. BotFather répond avec le **token** (forme `123456789:ABC...`). C'est `TELEGRAM_BOT_TOKEN`.
2. Ouvre une conversation avec ton nouveau bot et envoie-lui n'importe quel message (par exemple `/start`).
3. Récupère ton **chat id** : ouvre `https://api.telegram.org/bot<TON_TOKEN>/getUpdates` dans un navigateur et lis `"chat":{"id":123456789,...}`. Autre solution : envoie un message à **@userinfobot**, qui répond avec ton id. C'est `TELEGRAM_CHAT_ID`.
4. Dans Render : service **doxxss0-wheel** → **Environment** → **Add Environment Variable** → ajoute les deux variables → **Save**. Le service redéploie.
5. Dans `/admin` → **Settings** → **Send test notification**. Tu dois recevoir « Dox wheel: test notification ».

## Connexion avec X (OAuth 2.0 PKCE, optionnel)

Sans ces variables, le joueur entre simplement son pseudo X (comme aujourd'hui). Avec elles, un bouton **Sign in with X** apparaît ; le pseudo est alors vérifié par X (`x_verified`).

1. Va sur https://developer.x.com et crée un projet + une app (le plan Free suffit pour la connexion).
2. Dans l'app → **User authentication settings** → **Set up**.
3. **App permissions** : Read. **Type of App** : Web App, Automated App or Bot (client confidentiel).
4. **Callback URI / Redirect URL** : `https://doxxss0-wheel.onrender.com/auth/x/callback`
5. **Website URL** : `https://doxxss0-wheel.onrender.com`
6. Enregistre, puis copie le **Client ID** et le **Client Secret** (OAuth 2.0).
7. Dans Render → **Environment**, ajoute `X_CLIENT_ID` et `X_CLIENT_SECRET`, puis **Save**.
8. Recharge le site : le bouton **Sign in with X** apparaît sur la page d'entrée.
