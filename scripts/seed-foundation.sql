-- Small local fixture only. Re-running it does not duplicate these records.
INSERT INTO workspaces (id, name)
VALUES ('11111111-1111-4111-8111-111111111111', 'Example workspace')
ON CONFLICT (id) DO NOTHING;

INSERT INTO stages (id, workspace_id, name, position) VALUES
  ('22222222-2222-4222-8222-222222222222', '11111111-1111-4111-8111-111111111111', 'New', 0),
  ('33333333-3333-4333-8333-333333333333', '11111111-1111-4111-8111-111111111111', 'Qualified', 1)
ON CONFLICT (id) DO NOTHING;
