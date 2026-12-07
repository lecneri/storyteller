# Arquitetura

Como o Storyteller funciona por dentro: para quem vai mexer no código. O README conta o que ele faz.

## Visão geral

Um binário Rust (axum) serve as páginas (askama, geradas no servidor), a API JSON do editor e os arquivos de
mídia. O Postgres guarda tudo, inclusive as filas de tarefas. As mídias (imagens, áudios, músicas) ficam em
`DATA_DIR` (padrão `/data`), registradas em `midia.arquivos`.

```
navegador ──► axum (src/web.rs: rotas, cabeçalhos de segurança)
                │
                ├── páginas (templates/*.html) + JS sem framework (static/)
                ├── Postgres: acesso · conteudo · partilha · midia · ia · jobs
                ├── trabalhadores em segundo plano (mesmo processo):
                │     jobs.fila     → texto, narração, descrição de lugar   (src/jobs.rs)
                │     jobs.imagens  → uma tarefa por fila de imagem          (src/fila_imagens.rs)
                │     limpeza       → mídias sem uso e registros antigos      (src/limpeza.rs)
                ├── IA de texto/imagem: CLIs de assinatura (serviço ia-cli) ou APIs (src/ia/, src/imagem.rs)
                ├── voz: edge-tts (scripts/st-tts.py) ou ElevenLabs (src/tts.rs, src/elevenlabs.rs)
                └── recorte de fundo: serviço `recorte` (rembg), só na rede interna
```

## Banco

| Schema | O que guarda |
|---|---|
| `acesso` | usuários, famílias, membros, sessões (hash do token), convites, leitores (crianças), redefinição de senha |
| `conteudo` | histórias (`conteudo` jsonb com páginas e blocos; `versao` para salvar sem sobrescrever), personagens e variantes, estantes, lugares (`pai_id`: até 3 níveis), desenhos de lugar por história (`cenarios`), versões antigas |
| `partilha` | conexões entre famílias, itens compartilhados, links públicos |
| `midia` | arquivos (caminho em `DATA_DIR`, tipo, dono) |
| `ia` | configuração, chaves criptografadas, uso (limite semanal conta só `tarefa = 'texto'`) |
| `jobs` | `fila` (tarefas gerais) e `imagens` (fila de imagens) |

As migrações ficam em `migrations/` e rodam sozinhas na subida (`sqlx::migrate!`). As consultas são strings
(`sqlx::query`/`query_as`), sem checagem na compilação: `scripts/checar-sql.sh` confere todas contra o banco
local (`PREPARE` dentro de uma transação desfeita, sem executar), com tabelas, colunas e tipos. Rode depois de
mexer em SQL ou criar migração (com o `docker compose --profile dev` no ar).

## Histórias

1. **Briefing → pedido à IA** (`src/historias/geracao.rs`): `@personagem[:variante]`, `@grupo:`, `@lugar:slug`
   e `#historia` são detectados em `deteccao.rs`. Os padrões da estante entram sempre. Uma história citada com `#`
   entra pelo resumo (`referencia`) e traz os personagens dela: os da família com a variante usada e os
   secundários com nome e aparência.
2. **Prompt e schema** em `prompt.rs`. A resposta da IA passa por `normalizar` (só personagens citados, vozes que
   existem, animações válidas, secundários com o nome da lista).
3. **Gravação** (`gravar`): título, slug livre, conteúdo, memória e uma cópia em `conteudo.versoes`
   (a limpeza mantém as 20 últimas).
4. A família pode pedir com a IA do site (fila) ou copiar o prompt e colar a resposta de uma IA externa
   ("Importar resposta"); os dois caminhos usam o mesmo `gravar`.

## Fila de tarefas (`jobs.fila`)

Uma linha por tarefa: `tipo`, `payload` (jsonb), `estado` (`pendente` → `rodando` → `feito`/`erro`), `erro`.
O trabalhador pega com `FOR UPDATE SKIP LOCKED`. Tipos: `gerar_historia`, `editar_historia`, `gerar_narracao`,
`narrar_publico`, `descrever_lugar`. Na subida, o que ficou `rodando` volta para `pendente`.

A narração que falha guarda o motivo por voz (`ricardo (14): …`); no editor, tocar no erro mostra o texto todo.

## Fila de imagens (`jobs.imagens`)

Cada item é uma imagem (página, capa, variante de personagem, lugar ou desenho de lugar da história, `alvo`).
Há um trabalhador por fila (`codex`, `agy`, `api`), um item por vez em cada uma.

```
pendente ──► rodando ──► feito (aplica na página/capa/variante/lugar)
                 │
                 └─ falhou ─► próxima fila da família que ainda não tentou ─► pendente
                                 └─ se a próxima é a API paga e a família não liberou ─► aguardando
                                       └─ família decide no editor: "Usar API paga" ou "Fazer manual" (cancelado)
                 └─ sem mais filas ─► erro
```

- **Lote** ("Gerar todas"): os itens têm o mesmo `lote`. "Parar" cancela os que não começaram; a imagem que já
  começou termina.
- **Animação** (`alvo = 'animacao'`): vídeo curto sem som a partir da imagem da página, na fila do motor escolhido:
  `omni` (Gemini Omni Flash, chave do Gemini; pedido síncrono, o som é tirado com ffmpeg) ou `seedance` (BytePlus,
  chave da família; o id da tarefa fica em `tarefa_externa`, reiniciar não paga de novo, consulta a cada 10 s).
  O mp4 vai para a página. A imagem parada fica em `pagina.imagem`
  ("↩ Voltar para a imagem", animar de novo, e a limpeza não apaga). Falhou: `erro`, sem outra fila.
- **Desenho do lugar** (`alvo = 'cenario'`): páginas de um lugar com foto esperam o desenho dele no estilo da
  história; o desenho vai como última referência da página.
- **Chave da página**: cada página tem uma `chave` fixa, para a imagem achar a página mesmo que ela mude de
  posição.

## Editor (`static/`)

| Arquivo | Parte |
|---|---|
| `editor.js` | estado da história, páginas e blocos, salvar (fila de salvamentos, versão, conflito 409), desenhar a tela |
| `editor-falas.js` | quem fala, vozes (prévia, ouvir, gravar a própria voz), narração com IA |
| `editor-imagens.js` | envio de mídia, fila de imagens, "gerar todas", aviso da API paga, prévia |
| `editor-paineis.js` | painéis de cima: capa, música, referência, memória, ajuda da IA, personagens conhecidos, personagens e lugares só desta história |
| `editor-logica.js` | regras sem tela (prompts de imagem, referências, lugares): testadas em `tests/js/` |

As partes recebem do `editor.js` um objeto `E` com o estado e as funções comuns. O que muda de valor é lido por
`E` (`E.sujo`, `E.capa`). A tela é redesenhada inteira em `desenhar()`; texto não salvo dos painéis fica em
`rascunho` para sobreviver ao redesenho.

## Segurança

- Sessão em cookie `st_sessao`; no banco só o hash. Rotas JSON sem sessão respondem 401 (o editor avisa e não
  perde o texto).
- Limite de tentativas em memória (`src/limite.rs`): login, "esqueci a senha" e PIN.
- Segredos (chaves de API, tokens) criptografados com AES-256-GCM; a chave mestra fica em `DATA_DIR/segredos`.
- Cabeçalhos: `nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: same-origin`.
- `cargo audit`: os avisos ignorados estão explicados em `.cargo/audit.toml`.

## Operação

- **Logs:** na tela (`docker logs`, até 3 × 10 MB) e em `DATA_DIR/logs/storyteller.AAAA-MM-DD.log` (um por dia,
  14 dias). Os arquivos sobrevivem à troca do contêiner. Erros do banco que não quebram a tela (lista vazia,
  contagem zero) aparecem como `WARN` com o lugar (`modulo::funcao`).
- **Deploy:** `scripts/subir.sh` roda os testes, compila para ARM64 no PC, envia o binário e sobe com
  `docker-compose.prod.yml`. Antes de subir, confira se não há imagem ou narração rodando (a troca do contêiner
  interrompe a tarefa, que volta para a fila).
- **Limpeza** diária: mídias sem uso, tarefas antigas (30 dias; imagens feitas, 90), sessões vencidas.
- **Backup:** banco **e** `DATA_DIR` (mídias e chave mestra).

## Testes

```bash
./scripts/testar.sh
```

Rust (`cargo test`, no Docker) e JavaScript (`node --test tests/js/*.test.js`). Cobrem as regras sem banco.
