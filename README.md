# Doxxss0's Wheel

Free challenge-wheel game for @Doxxss0. Node.js (Express) + Postgres.

Env vars: `DATABASE_URL` (Postgres), `ADMIN_PASSWORD`, `PORT` (set by Render).
Tables are created and the 12 challenges seeded automatically on first start.

- Player page: `/`
- Admin page: `/admin`

Local dev without Postgres: `USE_PGLITE=1 ADMIN_PASSWORD=... npm start`
