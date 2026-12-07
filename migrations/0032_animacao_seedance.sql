-- Animação das páginas (vídeo curto a partir da imagem) pela API do Seedance (BytePlus).
ALTER TABLE ia.chaves DROP CONSTRAINT IF EXISTS chaves_provedor_check;
ALTER TABLE ia.chaves ADD CONSTRAINT chaves_provedor_check
    CHECK (provedor IN ('anthropic', 'openai', 'gemini', 'kimi', 'elevenlabs', 'seedance'));

ALTER TABLE jobs.imagens DROP CONSTRAINT IF EXISTS imagens_alvo_check;
ALTER TABLE jobs.imagens ADD CONSTRAINT imagens_alvo_check
    CHECK (alvo IN ('pagina', 'capa', 'variante', 'lugar', 'cenario', 'animacao'));

-- Tarefa criada no serviço externo (Seedance): se o app reiniciar no meio, continua a mesma tarefa
-- em vez de pagar outra.
ALTER TABLE jobs.imagens ADD COLUMN IF NOT EXISTS tarefa_externa text;
