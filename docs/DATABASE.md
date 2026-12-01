# Database

Source of truth: `supabase/migrations/*.sql` (portable Postgres) + `supabase/seed.sql` (reference data only).
Money = `bigint` minor units. Timestamps = `timestamptz` (UTC). UUID keys.

Relationships (main):
- profiles 1─* sessions; profiles *─* organizations via organization_members(role, permissions)
- organizations(kind=merchant) 1─1 merchant_profiles; 1─* products 1─* product_variants / product_images
- products *─* categories (product_categories); products *─* markets (product_market_availability)
- profiles 1─* projects 1─* rooms 1─* room_images; rooms 1─1 conversations 1─* messages
- rooms 1─* design_versions (parent_id chain) 1─* design_items (price/name snapshots)
- generation_jobs → rooms / design_versions; usage_ledger → generation_jobs (unique job_id+entry_type)
- share_links (token hash, revocable) → design_versions; analytics_events, audit_logs, plans, subscriptions, feature_flags

`products.search` (tsvector) is maintained by a trigger. `products.design_role` normalises merchant categories
for the planner (`ROLE_BY_CATEGORY` in `services/catalog-import.ts`).
Supabase-only RLS policies: `supabase/rls/policies.sql` (apply after linking profiles to `auth.users`).
Types: hand-written row types in services for now; generate with `supabase gen types` after the Supabase move.
