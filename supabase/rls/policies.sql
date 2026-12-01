-- =====================================================================
-- Supabase-only Row Level Security. Apply AFTER the migrations on a
-- Supabase project where profiles.id = auth.users.id. Not applied to the
-- local PGlite prototype (no auth schema there); local tenancy is enforced
-- in src/server/authorization.ts. NOT YET TESTED on Supabase.
-- The service role (server-side only) bypasses RLS; never expose it to the browser.
-- =====================================================================

create or replace function public.is_org_member(org uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from organization_members m where m.organization_id = org and m.user_id = auth.uid())
$$;

create or replace function public.can_access_project(pid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from projects p where p.id = pid and (p.owner_user_id = auth.uid() or public.is_org_member(p.organization_id)))
$$;

alter table profiles enable row level security;
create policy profiles_self on profiles for all using (id = auth.uid()) with check (id = auth.uid());

alter table organizations enable row level security;
create policy orgs_member_read on organizations for select using (public.is_org_member(id));

alter table organization_members enable row level security;
create policy members_read on organization_members for select using (public.is_org_member(organization_id));

alter table products enable row level security;
create policy products_public_read on products for select using (moderation_status = 'approved' and is_demo = false);
create policy products_merchant_all on products for all using (public.is_org_member(merchant_org_id)) with check (public.is_org_member(merchant_org_id));

alter table product_variants enable row level security;
create policy variants_read on product_variants for select using (exists (select 1 from products p where p.id = product_id and (p.moderation_status = 'approved' or public.is_org_member(p.merchant_org_id))));

alter table product_images enable row level security;
create policy images_read on product_images for select using (exists (select 1 from products p where p.id = product_id and (p.moderation_status = 'approved' or public.is_org_member(p.merchant_org_id))));

alter table projects enable row level security;
create policy projects_access on projects for all using (public.can_access_project(id)) with check (owner_user_id = auth.uid());

alter table rooms enable row level security;
create policy rooms_access on rooms for all using (public.can_access_project(project_id)) with check (public.can_access_project(project_id));

alter table room_images enable row level security;
create policy room_images_access on room_images for all using (exists (select 1 from rooms r where r.id = room_id and public.can_access_project(r.project_id)));

alter table design_versions enable row level security;
create policy versions_access on design_versions for select using (exists (select 1 from rooms r where r.id = room_id and public.can_access_project(r.project_id)));

alter table design_items enable row level security;
create policy items_access on design_items for select using (exists (select 1 from design_versions v join rooms r on r.id = v.room_id where v.id = design_version_id and public.can_access_project(r.project_id)));

alter table generation_jobs enable row level security;
create policy jobs_owner_read on generation_jobs for select using (owner_user_id = auth.uid());

alter table usage_ledger enable row level security;
create policy usage_owner_read on usage_ledger for select using (user_id = auth.uid());

alter table analytics_events enable row level security;
create policy analytics_merchant_read on analytics_events for select using (public.is_org_member(merchant_org_id));

-- Writes to jobs, ledger, versions, analytics, audit logs happen only via server code (service role).
alter table audit_logs enable row level security;
alter table sessions enable row level security;
alter table share_links enable row level security;
alter table subscriptions enable row level security;
create policy subs_owner_read on subscriptions for select using (user_id = auth.uid() or public.is_org_member(organization_id));
