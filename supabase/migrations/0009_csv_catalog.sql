-- =====================================================================
-- Strict catalog policy (desktop prototype): only prices that came from the merchant's approved CSV price list.
create or replace view csv_price_ranges as
select product_id, currency, min(price_minor) as min_price_minor, max(price_minor) as max_price_minor, count(*) as price_count
  from product_prices where source = 'merchant_price_list_csv' group by product_id, currency;
