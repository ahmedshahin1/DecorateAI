-- =====================================================================
-- Reusable product asset library (update 7): quality gate, completion of
-- hidden / cut-off parts (estimated geometry, labelled), cache keys.
-- =====================================================================
alter table product_assets
  add column source_hash text,                 -- sha1 of the downloaded photo (reprocess when it changes)
  add column hidden jsonb,                     -- {cut_sides: [...], occluders: [{x,y,w,h}]} in cut-out pixels
  add column quality_status text,              -- ok | needs_completion | needs_review
  add column quality jsonb,                    -- silhouette metrics + reasons
  add column completed_path text,              -- completed reference (visible pixels kept, hidden part estimated)
  add column reconstruction jsonb,             -- {method, confidence, estimated_share, status, notes}
  add column supported_mounts jsonb,           -- from product semantics (floor / wall / ceiling / surface)
  add column viewing_angle text;               -- front | three_quarter | top | unknown
