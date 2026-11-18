-- Local fixture. Identity columns generate IDs; do not reset existing sequences.
INSERT INTO workspaces (name)
SELECT 'Example workspace'
WHERE NOT EXISTS (SELECT 1 FROM workspaces WHERE name = 'Example workspace');

INSERT INTO stages (workspace_id, name, position)
SELECT w.id, fixture.name, fixture.position
FROM (SELECT id FROM workspaces WHERE name = 'Example workspace' ORDER BY id LIMIT 1) w
CROSS JOIN (VALUES ('New', 0), ('Qualified', 1)) AS fixture(name, position)
ON CONFLICT (workspace_id, position) DO NOTHING;

SELECT w.id AS workspace_id, s.id AS stage_id, s.name AS stage_name
FROM workspaces w JOIN stages s ON s.workspace_id = w.id
WHERE w.id = (SELECT id FROM workspaces WHERE name = 'Example workspace' ORDER BY id LIMIT 1)
ORDER BY s.position;
