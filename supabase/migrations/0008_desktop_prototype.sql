-- =====================================================================
-- Desktop prototype (update 10): app settings, 3-D asset preparation
-- jobs, user review of approximate meshes, edited 3-D scenes.
-- =====================================================================
create table if not exists app_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

-- "prepare_mesh": build/rebuild one product's 3-D model in the background (3-D Assets page, preparation queue).
alter table generation_jobs drop constraint if exists generation_jobs_kind_check;
alter table generation_jobs add constraint generation_jobs_kind_check check (kind in ('design','render','prepare_mesh'));
alter table generation_jobs alter column room_id drop not null;

-- The user's decision on an approximate reconstruction: approved = may be rendered, rejected = kept out until rebuilt.
alter table product_meshes add column if not exists review_decision text check (review_decision in ('approved','rejected'));
alter table product_meshes add column if not exists review_note text;
alter table product_meshes add column if not exists reviewed_at timestamptz;
alter table product_meshes add column if not exists build_seconds real;

-- Interactive 3-D editor: per-instance transforms the user set (moved / rotated / duplicated / deleted pieces).
alter table design_versions add column if not exists scene_edits jsonb;

-- Queue order: room design/render jobs first (priority 100), then the 3-D preparation queue (0, or 50 when the user
-- moves a product to the front). The preparation queue can be paused (app_settings 'prep_queue' = {"paused": true}).
alter table generation_jobs add column if not exists priority int not null default 0;
create index if not exists jobs_priority_idx on generation_jobs(status, priority desc, created_at);
update generation_jobs set priority = 100 where kind in ('design','render');
