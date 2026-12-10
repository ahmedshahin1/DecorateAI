-- =====================================================================
-- SFD 3-D asset library (update 8): one reconstructed mesh per product
-- variant reference and pipeline version. Original merchant photos stay
-- untouched in product_images; this only stores derived assets.
-- =====================================================================
create table product_meshes (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references products(id) on delete cascade,
  variant_key text not null default '',        -- '' = product default; 'single:<role>' = one piece of a set
  pipeline_version int not null,
  source_url text not null,                    -- the authentic photo the reference was cut from
  source_hash text not null,                   -- sha1 of the reference cut-out the mesh was built from
  status text not null check (status in ('ready','needs_review','failed')),
  mesh_path text,                              -- GLB (geometry + UVs + baseColor texture + PBR material), metres, +Y up, front +Z
  texture_path text,
  input_path text,                             -- the exact image the model saw
  views_path text,                             -- contact sheet of 6 views rendered from the mesh
  dims_cm jsonb,                               -- catalog W/H/D used for normalisation (verified vs typical)
  stats jsonb,                                 -- vertices, faces, size, deviation, timings, device
  quality jsonb,                               -- identity check (silhouette IoU, colour), confidence, reasons
  method text,
  confidence real not null default 0,
  processed_at timestamptz not null default now(),
  unique (product_id, variant_key, pipeline_version)
);
create index product_meshes_ready_idx on product_meshes (product_id, status);
