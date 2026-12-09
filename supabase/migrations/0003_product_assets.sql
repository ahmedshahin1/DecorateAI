-- =====================================================================
-- Processed product reference assets for room placement.
-- One row per (product photo × pipeline version). The renderer only uses
-- assets whose status is 'ready' or (flagged) 'ambiguous'.
-- =====================================================================
create table product_assets (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references products(id) on delete cascade,
  source_url text not null,                 -- original merchant photo
  pipeline_version int not null,
  status text not null check (status in ('ready','ambiguous','unusable')),
  -- isolated | staged_scene | multiple_instances | set | no_target
  classification text not null,
  target_count int not null default 0,      -- detected instances of the product type
  object_count int not null default 0,      -- all detected objects (targets + clutter)
  confidence real not null default 0,       -- 0..1
  box jsonb,                                -- chosen instance box in the photo (px)
  cutout_path text,                         -- processed reference (RGBA PNG, storage-relative)
  width_px int,
  height_px int,
  aspect real,                              -- height / width of the isolated object
  method text,
  notes jsonb not null default '[]'::jsonb, -- human-readable reasons (ambiguity, occlusion, ...)
  processed_at timestamptz not null default now(),
  unique (product_id, source_url, pipeline_version)
);
create index product_assets_best_idx on product_assets (product_id, status, confidence desc);

-- Normalised placement dimensions per product (cm) with their source and validation issues.
alter table products add column placement_dims jsonb;

-- Placement readiness per product: best processed asset (if any).
create view product_placement_readiness as
select p.id as product_id, p.name_en,
       coalesce(best.status, 'unprocessed') as readiness,
       best.classification, best.confidence, best.target_count, best.object_count, best.cutout_path
  from products p
  left join lateral (
    select a.* from product_assets a where a.product_id = p.id
     order by (a.status = 'ready') desc, (a.status = 'ambiguous') desc, a.confidence desc limit 1
  ) best on true;
