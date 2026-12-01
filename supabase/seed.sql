-- Reference data required by the app. Idempotent; safe to re-run.
-- No fictional products are seeded: the catalog comes from the merchant import.
insert into currencies(code, minor_unit, symbol) values
  ('EGP', 2, 'E£'), ('USD', 2, '$'), ('EUR', 2, '€'), ('SAR', 2, 'SAR'), ('AED', 2, 'AED')
on conflict (code) do nothing;

insert into markets(code, name_en, name_ar, default_currency) values
  ('EG', 'Egypt', 'مصر', 'EGP')
on conflict (code) do nothing;

-- Plan shells. Prices are intentionally NOT set: the founder decides after validation.
insert into plans(code, audience, name, price_note, entitlements) values
  ('customer_free',    'customer', 'Free',         'Free',       '{"monthly_credits":30,"max_projects":5,"max_image_px":1024}'),
  ('customer_premium', 'customer', 'Premium',      'TBD',        '{"monthly_credits":300,"max_projects":50,"max_image_px":2048}'),
  ('designer_pro',     'designer', 'Professional', 'TBD',        '{"monthly_credits":600,"max_projects":200,"max_image_px":2048,"clients":true}'),
  ('designer_studio',  'designer', 'Studio',       'TBD',        '{"monthly_credits":2000,"max_projects":1000,"max_image_px":2048,"clients":true,"members":10}'),
  ('merchant_starter', 'merchant', 'Starter',      'TBD',        '{"max_products":500,"analytics":true,"members":3}'),
  ('merchant_growth',  'merchant', 'Growth',       'TBD',        '{"max_products":5000,"analytics":true,"members":10}'),
  ('merchant_enterprise','merchant','Enterprise',  'TBD',        '{"max_products":null,"analytics":true,"members":null}')
on conflict (code) do nothing;

insert into feature_flags(key, enabled, description) values
  ('sponsored_placements', false, 'Sponsored product placements (post-MVP)'),
  ('pdf_proposals', false, 'Branded PDF proposals (post-MVP)')
on conflict (key) do nothing;
