-- Exports one user's collections and forms from the old potteryribs.com database as JSON
-- (input for scripts/import-legacy.ts). Read-only. Usage:
--   psql "$DATABASE_URL" -v username=<username> -Atf scripts/export-legacy-user.sql > backups/<username>.json
\set QUIET on
BEGIN READ ONLY;
SELECT json_build_object(
  'exportedAt', now(),
  'collections', COALESCE(json_agg(c ORDER BY c.id), '[]'::json)
)
FROM (
  SELECT col.id, col.name,
    COALESCE((
      SELECT json_agg(json_build_object(
        'id', f.id, 'name', f.name, 'status', f.status,
        'diameter', f.diameter, 'height', f.height,
        'footDiameter', f."footDiameter", 'footHeight', f."footHeight",
        'ribWidth', f."ribWidth", 'shrinkage', f.shrinkage, 'cncThickness', f.cnc_thickness,
        'addBatLocator', f."addBatLocator", 'batDiameter', f."batDiameter", 'ribBevel', f."ribBevel",
        'dateCreated', f.date_created, 'dateModified', f.date_modified,
        'controlPoints', COALESCE((
          SELECT json_agg(json_build_object('x', p.x, 'y', p.y) ORDER BY p.id)
          FROM home_controlpoint p WHERE p.form_id = f.id), '[]'::json)
      ) ORDER BY f.id)
      FROM home_form f WHERE f.collection_id = col.id), '[]'::json) AS forms
  FROM home_collection col
  JOIN auth_user u ON u.id = col.user_id
  WHERE u.username = :'username'
) c;
COMMIT;
