-- Qual IA escreveu o texto da história (ex.: "Claude (assinatura)"), para mostrar no editor.
ALTER TABLE conteudo.historias ADD COLUMN IF NOT EXISTS escrita_por text;
