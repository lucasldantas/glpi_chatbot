"""
Gera o SQL que injeta typebot/flow-template.json como um novo Typebot (rascunho
+ publicado) dentro do workspace do usuário já logado no builder.

Uso: python3 generate_typebot_sql.py <template.json> <typebot_id> <public_typebot_id>
                                     <public_id> <workspace_id> <name> <out.sql>
"""
import json
import sys

(template_path, typebot_id, public_typebot_id, public_id,
 workspace_id, name, out_path) = sys.argv[1:8]

d = json.load(open(template_path, encoding='utf-8'))
groups_json = json.dumps(d['groups'], ensure_ascii=False)
edges_json = json.dumps(d['edges'], ensure_ascii=False)
vars_json = json.dumps(d['variables'], ensure_ascii=False)
events_json = json.dumps(d['events'], ensure_ascii=False)

# name/publicId nunca contêm aspas simples nesse fluxo, mas escapamos por segurança
name_sql = name.replace("'", "''")


def esc(s: str) -> str:
    return s.replace("'", "''")


with open(out_path, 'w', encoding='utf-8') as f:
    # Remove qualquer instalação anterior deste mesmo bot (idempotente —
    # PublicTypebot cai em cascata pelo FK ON DELETE CASCADE)
    f.write(f"DELETE FROM \"Typebot\" WHERE \"workspaceId\" = '{esc(workspace_id)}' AND name = '{name_sql}';\n\n")

    f.write('INSERT INTO "Typebot" (\n')
    f.write('  id, name, groups, variables, edges, theme, settings, events,\n')
    f.write('  "publicId", "workspaceId", "isArchived", "isClosed", version,\n')
    f.write('  "createdAt", "updatedAt"\n')
    f.write(') VALUES (\n')
    f.write(f"  '{esc(typebot_id)}', '{name_sql}',\n")
    f.write(f'  $groups${groups_json}$groups$::jsonb,\n')
    f.write(f'  $vars${vars_json}$vars$::jsonb,\n')
    f.write(f'  $edges${edges_json}$edges$::jsonb,\n')
    f.write("  '{}'::jsonb,\n")
    f.write('  \'{"publicShare": {"isEnabled": false}}\'::jsonb,\n')
    f.write(f'  $events${events_json}$events$::jsonb,\n')
    f.write(f"  '{esc(public_id)}', '{esc(workspace_id)}', false, false, '6.1',\n")
    f.write('  NOW(), NOW()\n')
    f.write(');\n\n')

    f.write('INSERT INTO "PublicTypebot" (\n')
    f.write('  id, "typebotId", groups, variables, edges, theme, settings, events,\n')
    f.write('  version, "createdAt", "updatedAt"\n')
    f.write(') VALUES (\n')
    f.write(f"  '{esc(public_typebot_id)}', '{esc(typebot_id)}',\n")
    f.write(f'  $groups2${groups_json}$groups2$::jsonb,\n')
    f.write(f'  $vars2${vars_json}$vars2$::jsonb,\n')
    f.write(f'  $edges2${edges_json}$edges2$::jsonb,\n')
    f.write("  '{}'::jsonb,\n")
    f.write('  \'{"publicShare": {"isEnabled": false}}\'::jsonb,\n')
    f.write(f'  $events2${events_json}$events2$::jsonb,\n')
    f.write("  '6.1', NOW(), NOW()\n")
    f.write(');\n')
