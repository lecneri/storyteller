-- Material de apoio da história (texto de um PDF enviado junto do briefing): a IA tira dele os fatos.
ALTER TABLE conteudo.historias ADD COLUMN IF NOT EXISTS material text;
ALTER TABLE conteudo.historias ADD COLUMN IF NOT EXISTS material_nome text;
