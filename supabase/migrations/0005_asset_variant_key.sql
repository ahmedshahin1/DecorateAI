-- =====================================================================
-- Asset cache per product AND variant: a variant that is one piece of a
-- set ("1 Wall Sconce", "Mirror Only") needs its own reference (one piece
-- cut out), not the whole-set reference of the same photo.
-- '' = the product's default reference.
-- =====================================================================
alter table product_assets add column variant_key text not null default '';
alter table product_assets drop constraint product_assets_product_id_source_url_pipeline_version_key;
alter table product_assets add constraint product_assets_variant_unique unique (product_id, variant_key, source_url, pipeline_version);
