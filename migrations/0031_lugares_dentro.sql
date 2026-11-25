-- Lugar dentro de lugar (a Orla tem os Arcos, a Passarela do Caranguejo...; a Passarela tem o Caranguejo gigante).
-- Cada um continua com nome, descrição e fotos próprias. Apagar o de cima solta os de dentro (o app decide se
-- eles sobem de nível ou são apagados junto).
ALTER TABLE conteudo.lugares ADD COLUMN pai_id uuid REFERENCES conteudo.lugares (id) ON DELETE SET NULL;
CREATE INDEX lugares_pai ON conteudo.lugares (pai_id);

-- Desenho de um lugar da família no estilo de uma história: feito uma vez a partir das fotos do lugar
-- (que podem ser reais) e usado como referência em todas as páginas que se passam ali.
CREATE TABLE conteudo.cenarios (
    historia_id uuid NOT NULL REFERENCES conteudo.historias (id) ON DELETE CASCADE,
    lugar       text NOT NULL,          -- slug do lugar da família
    midia       uuid NOT NULL,
    criado_em   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (historia_id, lugar)
);

-- Fila de imagens: alvo 'cenario' é o desenho do lugar; numa página, `cenario` diz de qual desenho ela depende
-- (a página espera o desenho ficar pronto e leva ele como última referência).
ALTER TABLE jobs.imagens ADD COLUMN cenario text;
ALTER TABLE jobs.imagens DROP CONSTRAINT IF EXISTS imagens_alvo_check;
ALTER TABLE jobs.imagens ADD CONSTRAINT imagens_alvo_check CHECK (alvo IN ('pagina', 'capa', 'variante', 'lugar', 'cenario'));
