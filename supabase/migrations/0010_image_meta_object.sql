-- image_meta was written as the JSON value null (not SQL NULL) for new versions; merging a render error into it then
-- produced an array ([null, {...}]) the app could not read, so the exact failure reason was hidden behind a generic
-- message. Normalise: JSON null → SQL NULL; arrays → their last object element.
update design_versions set image_meta = null where jsonb_typeof(image_meta) = 'null';
update design_versions d set image_meta = (
  select e from jsonb_array_elements(d.image_meta) with ordinality as x(e, n) where jsonb_typeof(e) = 'object' order by n desc limit 1
) where jsonb_typeof(image_meta) = 'array';
