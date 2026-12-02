-- =====================================================================
-- Multi-currency prices. A product/variant can carry several official
-- prices (e.g. USD from the web store, EGP from the merchant's price list).
-- Prices are NEVER converted: a design in EGP only uses EGP prices.
-- =====================================================================

create table product_prices (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references products(id) on delete cascade,
  variant_id uuid references product_variants(id) on delete cascade,  -- null = product-level price (no variants)
  currency text not null references currencies(code),
  price_minor bigint not null check (price_minor > 0),
  source text not null,          -- woocommerce_store_api | merchant_price_list_csv | manual
  external_ref text,             -- merchant's own id for this price row (e.g. SKU "P1012")
  updated_at timestamptz not null default now()
);
create unique index product_prices_uniq on product_prices (product_id, coalesce(variant_id, '00000000-0000-0000-0000-000000000000'::uuid), currency);
create index product_prices_currency_idx on product_prices (currency, product_id);

-- Where a variant came from, so a store re-sync never deletes price-list-only sizes.
alter table product_variants add column source text not null default 'woocommerce_store_api';

-- Backfill from the original single-currency columns.
insert into product_prices (product_id, variant_id, currency, price_minor, source)
select v.product_id, v.id, v.currency, v.price_minor, 'woocommerce_store_api'
  from product_variants v where v.price_minor is not null and v.price_minor > 0
on conflict do nothing;

insert into product_prices (product_id, variant_id, currency, price_minor, source)
select p.id, null, p.currency, p.min_price_minor, p.source
  from products p
 where p.min_price_minor is not null and p.min_price_minor > 0
   and not exists (select 1 from product_variants v where v.product_id = p.id)
on conflict do nothing;

-- Per-currency price range per product, used by retrieval and listings.
create view product_price_ranges as
select product_id, currency, min(price_minor) as min_price_minor, max(price_minor) as max_price_minor, count(*) as price_count
  from product_prices group by product_id, currency;
