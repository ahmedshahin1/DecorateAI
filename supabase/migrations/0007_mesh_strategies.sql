-- =====================================================================
-- 3-D reconstruction quality upgrade: reconstruction states, strategy,
-- attempt log (every photo × strategy tried, with the exact failure).
-- =====================================================================
alter table product_meshes drop constraint if exists product_meshes_status_check;
alter table product_meshes add constraint product_meshes_status_check check (status in (
  'pending','processing','reconstructing','repairing','validating','ready','approximate','needs_review','failed'));
alter table product_meshes add column if not exists variant_label text;
alter table product_meshes add column if not exists shape_class text;
alter table product_meshes add column if not exists strategy text;
alter table product_meshes add column if not exists attempts jsonb not null default '[]'::jsonb;
alter table product_meshes add column if not exists stage_message text;
