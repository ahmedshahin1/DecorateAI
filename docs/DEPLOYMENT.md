# Deployment (not done — requires founder approval; $0 rule)

Target (later): Vercel (web) + Supabase (Postgres/Auth/Storage) + an always-on Node host for the worker
(Vercel functions cannot host the long-running worker). Steps when approved:
1. Create Supabase project; apply `supabase/migrations/*`, `supabase/seed.sql`, then `supabase/rls/policies.sql`.
2. Replace local auth in `src/server/auth/session.ts` with Supabase SSR auth; move `lib/storage.ts` to Supabase Storage signed URLs.
3. Set env vars (see `.env.example`); `NODE_ENV=production` refuses mock AI and the default `AUTH_SECRET`.
4. Run `pnpm worker:dev` (or `tsx workers/generation/index.ts`) on the worker host with the same `DATABASE_URL`.
