//! Lugares da família: cenários fixos (o castelo, a casa da vovó) citados no briefing com `@lugar:slug`.
//! Têm uma descrição que nunca muda e imagens de referência; a luz, a hora e o clima vêm da cena de cada página.
//! Um lugar pode ficar dentro de outro (Orla › Passarela do Caranguejo › Caranguejo gigante), até 3 níveis:
//! cita-se qualquer nível pelo @ dele, e cada um tem as próprias fotos.

use crate::util::OuPadrao;
use askama::Template;
use axum::{
    extract::{Multipart, Path, Query, State},
    response::{IntoResponse, Redirect, Response},
    Form, Json,
};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{
    auth::Sessao,
    fila_imagens, midia, util,
    web::{erro_interno, erro_json, render},
    AppState,
};

#[derive(sqlx::FromRow, Clone, serde::Serialize)]
pub struct Lugar {
    pub id: Uuid,
    pub slug: String,
    pub nome: String,
    pub descricao: String,
    pub referencias: Vec<Uuid>,
    /// Lugar em que este fica (None = lugar de topo).
    pub pai_id: Option<Uuid>,
}

/// Níveis de lugar dentro de lugar (Orla › Passarela › Caranguejo).
pub const NIVEIS: usize = 3;
const CAMPOS: &str = "id, slug, nome, descricao, referencias, pai_id";

/// Lugares acima deste, do mais perto ao mais longe (o pai, o avô...).
pub fn ancestrais<'a>(todos: &'a [Lugar], l: &Lugar) -> Vec<&'a Lugar> {
    let mut v: Vec<&Lugar> = Vec::new();
    let mut pai = l.pai_id;
    while let Some(p) = pai.and_then(|id| todos.iter().find(|x| x.id == id)) {
        // Proteção contra laço (não deveria existir) e contra árvore funda demais.
        if v.len() >= 8 || v.iter().any(|x| x.id == p.id) || p.id == l.id {
            break;
        }
        v.push(p);
        pai = p.pai_id;
    }
    v
}

/// Lugares de dentro deste, em ordem de árvore (cada um seguido dos seus), com o nível relativo (1 = filho).
pub fn descendentes<'a>(todos: &'a [Lugar], id: Uuid) -> Vec<(&'a Lugar, usize)> {
    fn descer<'a>(todos: &'a [Lugar], id: Uuid, nivel: usize, v: &mut Vec<(&'a Lugar, usize)>) {
        if nivel > 8 {
            return;
        }
        for f in todos.iter().filter(|x| x.pai_id == Some(id)) {
            if v.iter().any(|(x, _)| x.id == f.id) {
                continue;
            }
            v.push((f, nivel));
            descer(todos, f.id, nivel + 1, v);
        }
    }
    let mut v = Vec::new();
    descer(todos, id, 1, &mut v);
    v
}

/// "Orla de Aracaju › Passarela do Caranguejo": onde o lugar fica ("" = lugar de topo).
pub fn fica_em(todos: &[Lugar], l: &Lugar) -> String {
    let mut nomes: Vec<&str> = ancestrais(todos, l).iter().map(|x| x.nome.as_str()).collect();
    nomes.reverse();
    nomes.join(" › ")
}

/// A lista inteira em ordem de árvore, com o nível de cada um (0 = topo). `todos` já vem por nome.
pub fn arvore(todos: &[Lugar]) -> Vec<(&Lugar, usize)> {
    let mut v = Vec::new();
    // Topo: sem pai, ou com pai que não está na lista.
    for raiz in todos.iter().filter(|l| l.pai_id.is_none_or(|p| !todos.iter().any(|x| x.id == p))) {
        v.push((raiz, 0));
        v.extend(descendentes(todos, raiz.id).into_iter().map(|(l, n)| (l, n)));
    }
    v
}

/// Fotos de um lugar para as histórias: até 2 dele; sem nenhuma, a primeira do lugar de cima mais próximo que tenha.
pub fn fotos_para_historia(todos: &[Lugar], slug: &str) -> Vec<Uuid> {
    let Some(l) = todos.iter().find(|x| x.slug == slug) else { return Vec::new() };
    if !l.referencias.is_empty() {
        return l.referencias.iter().take(2).copied().collect();
    }
    ancestrais(todos, l).iter().find_map(|a| a.referencias.first().copied()).into_iter().collect()
}

/// `l` pode ficar dentro de `pai`? Não dentro de si mesmo nem de um dos seus, e sem passar de NIVEIS.
pub fn pode_ficar_em(todos: &[Lugar], l: &Lugar, pai: &Lugar) -> Result<(), &'static str> {
    if pai.id == l.id || descendentes(todos, l.id).iter().any(|(x, _)| x.id == pai.id) {
        return Err("Um lugar não pode ficar dentro dele mesmo nem de um ponto dele.");
    }
    let acima = ancestrais(todos, pai).len() + 1;
    let abaixo = descendentes(todos, l.id).iter().map(|(_, n)| *n).max().unwrap_or(0);
    if acima + abaixo + 1 > NIVEIS {
        return Err("São no máximo 3 níveis (ex.: Orla › Passarela › Caranguejo).");
    }
    Ok(())
}

/// Todos os lugares da família (para o editor, o briefing e a geração).
pub async fn da_familia(st: &AppState, familia: Uuid) -> Vec<Lugar> {
    sqlx::query_as(&format!("SELECT {CAMPOS} FROM conteudo.lugares WHERE familia_id = $1 ORDER BY nome"))
        .bind(familia)
        .fetch_all(&st.db)
        .await
        .ou_padrao("lugares::da_familia")
}

async fn buscar(st: &AppState, familia: Uuid, slug: &str) -> Option<Lugar> {
    sqlx::query_as(&format!("SELECT {CAMPOS} FROM conteudo.lugares WHERE familia_id = $1 AND slug = $2"))
        .bind(familia)
        .bind(slug)
        .fetch_optional(&st.db)
        .await
        .ok()
        .flatten()
}

/// Prompt do desenho de referência do lugar (sem personagens).
pub fn prompt_lugar(nome: &str, descricao: &str, com_imagens: bool) -> String {
    let mut p = format!(
        "Ilustração de livro, formato retrato 3:4: o cenário \"{nome}\", SEM nenhum personagem, pessoa ou animal.\n\
         Como é o lugar (sempre igual em todas as histórias): {}\n\
         Estilo: ilustração de livro, cores vivas, traço limpo. Luz de dia, enquadramento amplo mostrando o lugar inteiro.\n\
         Não escreva nenhum texto, letra ou número na imagem.",
        if descricao.trim().is_empty() { "(invente um visual marcante e fácil de reconhecer)" } else { descricao.trim() }
    );
    if com_imagens {
        p.push_str("\nAs imagens anexadas já são este lugar: mantenha o formato, os objetos e as cores delas.");
    }
    p
}

// ───────────── telas ─────────────

#[derive(Template)]
#[template(path = "lugares.html")]
struct PaginaLugares {
    s: Sessao,
    /// Em ordem de árvore.
    lugares: Vec<Linha>,
    /// Onde um lugar novo pode ficar: (slug, rótulo recuado).
    pais: Vec<(String, String)>,
    /// "Novo ponto aqui": lugar já escolhido no formulário.
    dentro: String,
    erro: Option<String>,
}

/// Um lugar numa lista em árvore.
struct Linha {
    l: Lugar,
    nivel: usize,
    fica_em: String,
}

fn linhas(todos: &[Lugar], itens: Vec<(&Lugar, usize)>) -> Vec<Linha> {
    itens.into_iter().map(|(l, nivel)| Linha { l: l.clone(), nivel, fica_em: fica_em(todos, l) }).collect()
}

/// Rótulo recuado para um <select>: "— — Caranguejo".
fn recuado(nome: &str, nivel: usize) -> String {
    format!("{}{nome}", "— ".repeat(nivel))
}

#[derive(Template)]
#[template(path = "lugar.html")]
struct PaginaLugar {
    s: Sessao,
    l: Lugar,
    /// Lugares acima, do topo até o pai.
    caminho: Vec<Lugar>,
    /// Lugares de dentro, em ordem de árvore.
    pontos: Vec<Linha>,
    /// Onde este lugar pode ficar: (slug, rótulo recuado, é o atual).
    pais: Vec<(String, String, bool)>,
    /// Sem foto própria: de quem vem a foto usada nas páginas.
    foto_de: Option<String>,
    /// Descrição pela IA: "pendente"/"rodando" ou "erro: …".
    descrevendo: Option<String>,
    imagem_api: bool,
    fila: Vec<fila_imagens::Situacao>,
    erro: Option<String>,
}

impl PaginaLugar {
    fn prompt(&self) -> String {
        prompt_lugar(&self.l.nome, &self.l.descricao, !self.l.referencias.is_empty())
    }
    fn descrevendo_agora(&self) -> bool {
        self.descrevendo.as_deref().is_some_and(|d| !d.starts_with("erro"))
    }
    fn erro_descricao(&self) -> Option<&str> {
        self.descrevendo.as_deref().and_then(|d| d.strip_prefix("erro: "))
    }
    fn cabe_ponto(&self) -> bool {
        self.caminho.len() + 1 < NIVEIS
    }
    fn na_fila(&self) -> Vec<&fila_imagens::Situacao> {
        self.fila.iter().filter(|i| i.ativo()).collect()
    }
    fn falha(&self) -> Option<String> {
        if !self.na_fila().is_empty() {
            return None;
        }
        self.fila.iter().rev().find(|i| i.estado == "erro").map(|i| i.rotulo())
    }
}

async fn lista_com(st: &AppState, s: Sessao, dentro: String, erro: Option<String>) -> Response {
    let todos = da_familia(st, s.familia_id).await;
    let arv = arvore(&todos);
    // Um lugar novo só cabe dentro de quem ainda não está no último nível.
    let pais = arv.iter().filter(|(_, n)| n + 1 < NIVEIS).map(|(l, n)| (l.slug.clone(), recuado(&l.nome, *n))).collect();
    let lugares = linhas(&todos, arv);
    render(PaginaLugares { s, lugares, pais, dentro, erro })
}

#[derive(Deserialize)]
pub struct FiltroLista {
    /// "➕ Novo ponto aqui": slug do lugar em que o novo vai ficar.
    #[serde(default)]
    dentro: String,
}

/// GET /lugares
pub async fn lista(State(st): State<AppState>, s: Sessao, Query(q): Query<FiltroLista>) -> Response {
    lista_com(&st, s, q.dentro, None).await
}

async fn detalhe_com(st: &AppState, s: Sessao, slug: &str, erro: Option<String>) -> Response {
    let todos = da_familia(st, s.familia_id).await;
    let Some(l) = todos.iter().find(|x| x.slug == slug).cloned() else { return Redirect::to("/lugares").into_response() };
    let acima = ancestrais(&todos, &l);
    let foto_de = if l.referencias.is_empty() { acima.iter().find(|a| !a.referencias.is_empty()).map(|a| a.nome.clone()) } else { None };
    let mut caminho: Vec<Lugar> = acima.into_iter().cloned().collect();
    caminho.reverse();
    let pontos = linhas(&todos, descendentes(&todos, l.id));
    let pais = arvore(&todos)
        .into_iter()
        .filter(|(p, _)| pode_ficar_em(&todos, &l, p).is_ok())
        .map(|(p, n)| (p.slug.clone(), recuado(&p.nome, n), l.pai_id == Some(p.id)))
        .collect();
    let imagem_api = crate::imagem::disponivel(st, s.familia_id).await;
    let fila = fila_imagens::do_lugar(st, s.familia_id, l.id).await;
    let descrevendo = situacao_descricao(st, l.id).await;
    render(PaginaLugar { s, l, caminho, pontos, pais, foto_de, descrevendo, imagem_api, fila, erro })
}

/// GET /lugares/{slug}
pub async fn detalhe(State(st): State<AppState>, s: Sessao, Path(slug): Path<String>) -> Response {
    detalhe_com(&st, s, &slug, None).await
}

/// Slug livre na família (castelo, castelo-2...).
async fn slug_livre(st: &AppState, familia: Uuid, base: &str, proprio: Option<Uuid>) -> anyhow::Result<String> {
    let base = Some(util::slug(base)).filter(|b| !b.is_empty()).unwrap_or_else(|| "lugar".into());
    for n in 1.. {
        let tentativa = if n == 1 { base.clone() } else { format!("{base}-{n}") };
        let existe: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM conteudo.lugares WHERE familia_id = $1 AND slug = $2 AND id IS DISTINCT FROM $3)",
        )
        .bind(familia)
        .bind(&tentativa)
        .bind(proprio)
        .fetch_one(&st.db)
        .await?;
        if !existe {
            return Ok(tentativa);
        }
    }
    unreachable!()
}

async fn inserir(st: &AppState, familia: Uuid, nome: &str, descricao: &str, pai: Option<Uuid>) -> anyhow::Result<String> {
    let slug = slug_livre(st, familia, nome, None).await?;
    sqlx::query("INSERT INTO conteudo.lugares (familia_id, slug, nome, descricao, pai_id) VALUES ($1, $2, $3, $4, $5)")
        .bind(familia)
        .bind(&slug)
        .bind(nome)
        .bind(descricao)
        .bind(pai)
        .execute(&st.db)
        .await?;
    Ok(slug)
}

/// POST /lugares (multipart): nome, descrição, onde fica e, se quiser, as fotos de referência.
/// Com foto e sem descrição, a IA descreve o lugar pelas fotos em segundo plano ("descrever").
pub async fn criar(State(st): State<AppState>, s: Sessao, mp: Multipart) -> Response {
    let (campos, arquivos) = match crate::personagens::ler_multipart(mp).await {
        Ok(x) => x,
        Err(msg) => return lista_com(&st, s, String::new(), Some(msg)).await,
    };
    let campo = |k: &str| campos.get(k).map(|v| v.trim().to_string()).unwrap_or_default();
    let (nome, descricao, dentro) = (campo("nome"), campo("descricao"), campo("dentro"));
    if nome.is_empty() {
        return lista_com(&st, s, dentro, Some("Dê um nome para o lugar.".into())).await;
    }
    if arquivos.iter().any(|b| midia::tipo_imagem(b).is_none()) {
        return lista_com(&st, s, dentro, Some("Só imagens PNG, JPG, WebP ou GIF.".into())).await;
    }
    let pai = if dentro.is_empty() {
        None
    } else {
        let todos = da_familia(&st, s.familia_id).await;
        match todos.iter().find(|x| x.slug == dentro) {
            Some(p) if ancestrais(&todos, p).len() + 1 < NIVEIS => Some(p.id),
            Some(_) => return lista_com(&st, s, String::new(), Some("São no máximo 3 níveis (ex.: Orla › Passarela › Caranguejo).".into())).await,
            None => None,
        }
    };
    let slug = match inserir(&st, s.familia_id, &nome, &descricao, pai).await {
        Ok(sl) => sl,
        Err(e) => return erro_interno(e),
    };
    let Some(l) = buscar(&st, s.familia_id, &slug).await else { return Redirect::to("/lugares").into_response() };
    if let Err(msg) = guardar_fotos(&st, &s, &l, &arquivos).await {
        return detalhe_com(&st, s, &slug, Some(format!("O lugar foi criado, mas as fotos não: {msg}"))).await;
    }
    if !arquivos.is_empty() && descricao.is_empty() && campos.contains_key("descrever") {
        if let Err(e) = crate::jobs::enfileirar(&st, "descrever_lugar", s.familia_id, json!({ "lugar_id": l.id })).await {
            tracing::warn!("não pedi a descrição do lugar: {e:#}");
        }
    }
    if campos.contains_key("gerar") && crate::imagem::disponivel(&st, s.familia_id).await {
        if let Err(msg) = pedir_desenho(&st, &s, &slug).await {
            return detalhe_com(&st, s, &slug, Some(format!("O lugar foi criado, mas o desenho não entrou na fila: {msg}"))).await;
        }
    }
    Redirect::to(&format!("/lugares/{slug}")).into_response()
}

/// Guarda as fotos como imagens de referência do lugar (no fim da lista).
async fn guardar_fotos(st: &AppState, s: &Sessao, l: &Lugar, arquivos: &[Vec<u8>]) -> Result<(), String> {
    let pasta = format!("familias/{}/lugares/{}", s.familia_slug, l.slug);
    let mut ids = Vec::new();
    for bytes in arquivos {
        let (mime, ext) = midia::tipo_imagem(bytes).ok_or("Só imagens PNG, JPG, WebP ou GIF.")?;
        let id = midia::salvar(st, s.familia_id, &pasta, bytes, mime, ext).await.map_err(|e| {
            tracing::error!("foto do lugar: {e:#}");
            "Não consegui salvar a imagem.".to_string()
        })?;
        ids.push(id);
    }
    if ids.is_empty() {
        return Ok(());
    }
    sqlx::query("UPDATE conteudo.lugares SET referencias = referencias || $2, atualizado_em = now() WHERE id = $1")
        .bind(l.id)
        .bind(&ids)
        .execute(&st.db)
        .await
        .map(|_| ())
        .map_err(|e| {
            tracing::error!("fotos na ficha do lugar: {e:#}");
            "Não consegui guardar as imagens no lugar.".to_string()
        })
}

/// Pedido de descrição do lugar à IA de texto, a partir das fotos (até 3).
pub fn pedido_descricao(nome: &str, fica_em: &str, imagens: Vec<(String, Vec<u8>)>) -> crate::ia::PedidoTexto {
    crate::ia::PedidoTexto {
        sistema: "Você descreve cenários para ilustradores de livros infantis, em português do Brasil. Responda só com o JSON pedido.".into(),
        imagens,
        prompt: format!(
            "As imagens anexadas mostram o lugar \"{nome}\"{}.\n\
             Escreva em 2 a 4 frases curtas como o lugar é e que NUNCA muda: formato, construções, chão, plantas, \
             objetos marcantes e cores principais, para um ilustrador desenhar sempre igual.\n\
             NÃO descreva pessoas, animais, carros, placas, textos, logotipos, a luz, a hora do dia, o clima nem o céu. \
             Não diga que são fotos.",
            if fica_em.is_empty() { String::new() } else { format!(" (fica em {fica_em})") }
        ),
        schema: json!({
            "type": "object", "additionalProperties": false, "required": ["descricao"],
            "properties": { "descricao": { "type": "string" } }
        }),
    }
}

/// Job "descrever_lugar": a IA olha as fotos do lugar e escreve a descrição.
/// payload: { lugar_id, substituir } — sem `substituir`, só preenche se a descrição ainda estiver vazia.
pub async fn executar_descricao(st: &AppState, payload: &Value) -> anyhow::Result<()> {
    let id: Uuid = serde_json::from_value(payload["lugar_id"].clone())?;
    let familia: Uuid = sqlx::query_scalar("SELECT familia_id FROM conteudo.lugares WHERE id = $1").bind(id).fetch_one(&st.db).await?;
    let todos = da_familia(st, familia).await;
    let l = todos.iter().find(|x| x.id == id).ok_or_else(|| anyhow::anyhow!("lugar não encontrado"))?;
    let refs = crate::imagem::carregar_refs(st, familia, &l.referencias.iter().take(3).copied().collect::<Vec<_>>()).await;
    let imagens: Vec<(String, Vec<u8>)> = refs.iter().filter_map(|r| midia::foto_para_ia(&r.bytes)).collect();
    if imagens.is_empty() {
        anyhow::bail!("não consegui abrir as fotos do lugar (use PNG, JPG ou WebP)");
    }
    let v = crate::ia::gerar_texto(st, familia, &pedido_descricao(&l.nome, &fica_em(&todos, l), imagens)).await?;
    let descricao = v["descricao"].as_str().unwrap_or_default().trim();
    if descricao.is_empty() {
        anyhow::bail!("a IA não devolveu a descrição");
    }
    let substituir = payload["substituir"].as_bool() == Some(true);
    sqlx::query("UPDATE conteudo.lugares SET descricao = $2, atualizado_em = now() WHERE id = $1 AND ($3 OR descricao = '')")
        .bind(id)
        .bind(descricao)
        .bind(substituir)
        .execute(&st.db)
        .await?;
    Ok(())
}

/// Situação da descrição pela IA: Some("pendente"/"rodando") enquanto está na fila; Some("erro: …") se falhou há pouco.
async fn situacao_descricao(st: &AppState, lugar: Uuid) -> Option<String> {
    let linha: Option<(String, Option<String>)> = sqlx::query_as(
        "SELECT estado, erro FROM jobs.fila WHERE tipo = 'descrever_lugar' AND payload->>'lugar_id' = $1
            AND (estado IN ('pendente', 'rodando') OR (estado = 'erro' AND atualizado_em > now() - interval '15 minutes'))
          ORDER BY id DESC LIMIT 1",
    )
    .bind(lugar.to_string())
    .fetch_optional(&st.db)
    .await
    .ok()
    .flatten();
    linha.map(|(estado, erro)| if estado == "erro" { format!("erro: {}", erro.unwrap_or_default()) } else { estado })
}

/// POST /lugares/{slug}/descrever: a IA descreve o lugar pelas fotos (substitui a descrição atual).
pub async fn descrever(State(st): State<AppState>, s: Sessao, Path(slug): Path<String>) -> Response {
    let Some(l) = buscar(&st, s.familia_id, &slug).await else { return Redirect::to("/lugares").into_response() };
    if l.referencias.is_empty() {
        return detalhe_com(&st, s, &slug, Some("Envie uma foto do lugar primeiro.".into())).await;
    }
    if situacao_descricao(&st, l.id).await.is_some_and(|x| !x.starts_with("erro")) {
        return Redirect::to(&format!("/lugares/{slug}")).into_response();
    }
    match crate::jobs::enfileirar(&st, "descrever_lugar", s.familia_id, json!({ "lugar_id": l.id, "substituir": true })).await {
        Ok(_) => Redirect::to(&format!("/lugares/{slug}")).into_response(),
        Err(e) => erro_interno(e),
    }
}

#[derive(Deserialize)]
pub struct NovoDaHistoria {
    nome: String,
    #[serde(default)]
    descricao: String,
}

/// POST /lugares/da-historia (JSON): "Salvar como lugar" no editor. Devolve o slug.
pub async fn criar_da_historia(State(st): State<AppState>, s: Sessao, Json(n): Json<NovoDaHistoria>) -> Response {
    let nome = n.nome.trim();
    if nome.is_empty() {
        return erro_json("Lugar sem nome.");
    }
    match inserir(&st, s.familia_id, nome, n.descricao.trim(), None).await {
        Ok(slug) => Json(json!({ "slug": slug, "nome": nome, "descricao": n.descricao.trim(), "referencias": [], "pai_id": null })).into_response(),
        Err(e) => erro_interno(e),
    }
}

#[derive(Deserialize)]
pub struct FormFicha {
    nome: String,
    #[serde(default)]
    arroba: String,
    #[serde(default)]
    descricao: String,
    /// Slug do lugar em que este fica ("" = lugar de topo).
    #[serde(default)]
    dentro: String,
}

/// POST /lugares/{slug}: salva nome, @, descrição e onde fica. Trocar o @ não mexe nas histórias já escritas
/// (elas guardam o slug antigo; o editor mostra "lugar não encontrado" e dá para escolher de novo).
pub async fn salvar(State(st): State<AppState>, s: Sessao, Path(slug): Path<String>, Form(f): Form<FormFicha>) -> Response {
    let todos = da_familia(&st, s.familia_id).await;
    let Some(l) = todos.iter().find(|x| x.slug == slug).cloned() else { return Redirect::to("/lugares").into_response() };
    let nome = f.nome.trim();
    if nome.is_empty() {
        return detalhe_com(&st, s, &slug, Some("O nome não pode ficar vazio.".into())).await;
    }
    let pai = match todos.iter().find(|x| !f.dentro.is_empty() && x.slug == f.dentro) {
        Some(p) => match pode_ficar_em(&todos, &l, p) {
            Ok(()) => Some(p.id),
            Err(msg) => return detalhe_com(&st, s, &slug, Some(msg.into())).await,
        },
        None => None,
    };
    let pedido = util::slug(f.arroba.trim().trim_start_matches('@'));
    let novo = if pedido.is_empty() || pedido == l.slug {
        l.slug.clone()
    } else {
        match slug_livre(&st, s.familia_id, &pedido, Some(l.id)).await {
            Ok(x) => x,
            Err(e) => return erro_interno(e),
        }
    };
    let r = sqlx::query("UPDATE conteudo.lugares SET nome = $2, slug = $3, descricao = $4, pai_id = $5, atualizado_em = now() WHERE id = $1")
        .bind(l.id)
        .bind(nome)
        .bind(&novo)
        .bind(f.descricao.trim())
        .bind(pai)
        .execute(&st.db)
        .await;
    match r {
        Ok(_) => Redirect::to(&format!("/lugares/{novo}")).into_response(),
        Err(e) => erro_interno(e.into()),
    }
}

#[derive(Deserialize)]
pub struct FormApagar {
    /// Caixa "apagar também os pontos de dentro"; desmarcada, eles sobem de nível.
    #[serde(default)]
    pontos: Option<String>,
}

/// POST /lugares/{slug}/apagar: apaga o lugar. Os pontos de dentro são apagados junto (caixa marcada)
/// ou sobem para o lugar de cima (ou para o topo).
pub async fn apagar(State(st): State<AppState>, s: Sessao, Path(slug): Path<String>, Form(f): Form<FormApagar>) -> Response {
    let todos = da_familia(&st, s.familia_id).await;
    let Some(l) = todos.iter().find(|x| x.slug == slug) else { return Redirect::to("/lugares").into_response() };
    let mut apagar = vec![l.id];
    if f.pontos.is_some() {
        apagar.extend(descendentes(&todos, l.id).iter().map(|(x, _)| x.id));
    }
    let r = async {
        let mut tx = st.db.begin().await?;
        // Quem fica sobe para o lugar de cima do apagado.
        sqlx::query("UPDATE conteudo.lugares SET pai_id = $3 WHERE familia_id = $1 AND pai_id = $2 AND NOT (id = ANY($4))")
            .bind(s.familia_id)
            .bind(l.id)
            .bind(l.pai_id)
            .bind(&apagar)
            .execute(&mut *tx)
            .await?;
        sqlx::query("DELETE FROM conteudo.lugares WHERE familia_id = $1 AND id = ANY($2)").bind(s.familia_id).bind(&apagar).execute(&mut *tx).await?;
        tx.commit().await
    }
    .await;
    match r {
        Ok(()) => Redirect::to("/lugares").into_response(),
        Err(e) => erro_interno(e.into()),
    }
}

/// POST /lugares/{slug}/principal/{ref}: põe a imagem em primeiro (as primeiras são as que vão para as páginas).
pub async fn tornar_principal(State(st): State<AppState>, s: Sessao, Path((slug, ref_id)): Path<(String, Uuid)>) -> Response {
    let r = sqlx::query(
        "UPDATE conteudo.lugares SET referencias = $3 || array_remove(referencias, $3), atualizado_em = now()
          WHERE familia_id = $1 AND slug = $2 AND $3 = ANY(referencias)",
    )
    .bind(s.familia_id)
    .bind(&slug)
    .bind(ref_id)
    .execute(&st.db)
    .await;
    match r {
        Ok(_) => Redirect::to(&format!("/lugares/{slug}")).into_response(),
        Err(e) => erro_interno(e.into()),
    }
}

/// POST /lugares/{slug}/refs: envia imagens prontas.
pub async fn enviar_refs(State(st): State<AppState>, s: Sessao, Path(slug): Path<String>, mp: Multipart) -> Response {
    let Some(l) = buscar(&st, s.familia_id, &slug).await else { return Redirect::to("/lugares").into_response() };
    let (_, arquivos) = match crate::personagens::ler_multipart(mp).await {
        Ok(x) => x,
        Err(msg) => return detalhe_com(&st, s, &slug, Some(msg)).await,
    };
    match guardar_fotos(&st, &s, &l, &arquivos).await {
        Ok(()) => Redirect::to(&format!("/lugares/{slug}")).into_response(),
        Err(msg) => detalhe_com(&st, s, &slug, Some(msg)).await,
    }
}

/// POST /lugares/{slug}/tirar-ref/{ref}
pub async fn tirar_ref(State(st): State<AppState>, s: Sessao, Path((slug, ref_id)): Path<(String, Uuid)>) -> Response {
    if let Err(e) = sqlx::query(
        "UPDATE conteudo.lugares SET referencias = array_remove(referencias, $3), atualizado_em = now() WHERE familia_id = $1 AND slug = $2",
    )
    .bind(s.familia_id)
    .bind(&slug)
    .bind(ref_id)
    .execute(&st.db)
    .await
    {
        return erro_interno(e.into());
    }
    Redirect::to(&format!("/lugares/{slug}")).into_response()
}

async fn pedir_desenho(st: &AppState, s: &Sessao, slug: &str) -> Result<(), String> {
    let l = buscar(st, s.familia_id, slug).await.ok_or("Lugar não encontrado.")?;
    let pedido = fila_imagens::Pedido {
        alvo: "lugar",
        historia: None,
        chave: None,
        variante: None,
        lugar: Some(l.id),
        cenario: None,
        prompt: prompt_lugar(&l.nome, &l.descricao, !l.referencias.is_empty()),
        refs: l.referencias.iter().take(2).copied().collect(),
        pasta: format!("lugares/{}", l.slug),
        recortar: false,
    };
    fila_imagens::pedir(st, s.familia_id, &s.familia_slug, vec![pedido], fila_imagens::AVULSO).await.map(|_| ()).map_err(|e| format!("{e:#}"))
}

/// POST /lugares/{slug}/gerar: pede um desenho do lugar à fila de imagens.
pub async fn gerar(State(st): State<AppState>, s: Sessao, Path(slug): Path<String>) -> Response {
    match pedir_desenho(&st, &s, &slug).await {
        Ok(()) => Redirect::to(&format!("/lugares/{slug}")).into_response(),
        Err(msg) => detalhe_com(&st, s, &slug, Some(msg)).await,
    }
}

/// Quantos pontos de dentro vão para a IA junto de um lugar citado.
const MAX_PONTOS_IA: usize = 15;

/// Lugares para a IA: os citados no briefing e os que a história já usa, cada um com onde fica ("fica_em")
/// e, logo depois, os pontos de dentro dele (a história pode ir de um ponto a outro).
pub fn para_ia(lugares: &[Lugar], slugs: &[String]) -> Vec<Value> {
    let ficha = |l: &Lugar| {
        let mut v = json!({ "slug": l.slug, "nome": l.nome, "descricao": l.descricao });
        let onde = fica_em(lugares, l);
        if !onde.is_empty() {
            v["fica_em"] = json!(onde);
        }
        v
    };
    let mut v: Vec<Value> = Vec::new();
    let tem = |v: &Vec<Value>, slug: &str| v.iter().any(|x| x["slug"] == slug);
    for l in lugares.iter().filter(|l| slugs.contains(&l.slug)) {
        if !tem(&v, &l.slug) {
            v.push(ficha(l));
        }
        for (d, _) in descendentes(lugares, l.id).into_iter().take(MAX_PONTOS_IA) {
            if !tem(&v, &d.slug) {
                v.push(ficha(d));
            }
        }
    }
    v
}

#[cfg(test)]
mod testes {
    use super::*;

    fn lugar(id: u128, slug: &str, pai: Option<u128>, fotos: &[u128]) -> Lugar {
        Lugar {
            id: Uuid::from_u128(id),
            slug: slug.into(),
            nome: slug.to_uppercase(),
            descricao: format!("como é {slug}"),
            referencias: fotos.iter().map(|f| Uuid::from_u128(*f)).collect(),
            pai_id: pai.map(Uuid::from_u128),
        }
    }

    /// orla › (arcos, passarela › caranguejo) e a escola à parte.
    fn orla() -> Vec<Lugar> {
        vec![
            lugar(2, "arcos", Some(1), &[]),
            lugar(4, "caranguejo", Some(3), &[]),
            lugar(5, "escola", None, &[]),
            lugar(1, "orla", None, &[10]),
            lugar(3, "passarela", Some(1), &[20, 21, 22]),
        ]
    }

    #[test]
    fn lugar_dentro_de_lugar() {
        let t = orla();
        let slugs = |v: Vec<(&Lugar, usize)>| v.into_iter().map(|(l, n)| format!("{}{n}", l.slug)).collect::<Vec<_>>();
        assert_eq!(slugs(arvore(&t)), ["escola0", "orla0", "arcos1", "passarela1", "caranguejo2"]);
        assert_eq!(slugs(descendentes(&t, t[3].id)), ["arcos1", "passarela1", "caranguejo2"]);
        assert_eq!(fica_em(&t, &t[1]), "ORLA › PASSARELA");
        assert_eq!(fica_em(&t, &t[3]), "");
        // Até 2 fotos do próprio lugar; sem foto, a primeira do lugar de cima mais próximo que tenha.
        assert_eq!(fotos_para_historia(&t, "passarela"), [Uuid::from_u128(20), Uuid::from_u128(21)]);
        assert_eq!(fotos_para_historia(&t, "caranguejo"), [Uuid::from_u128(20)]);
        assert_eq!(fotos_para_historia(&t, "arcos"), [Uuid::from_u128(10)]);
        assert!(fotos_para_historia(&t, "escola").is_empty());
    }

    #[test]
    fn onde_um_lugar_pode_ficar() {
        let t = orla();
        let (arcos, caranguejo, escola, orla, passarela) = (&t[0], &t[1], &t[2], &t[3], &t[4]);
        assert!(pode_ficar_em(&t, escola, orla).is_ok());
        assert!(pode_ficar_em(&t, escola, passarela).is_ok());
        // Seria o 4º nível.
        assert!(pode_ficar_em(&t, escola, caranguejo).is_err());
        // A orla já tem 3 níveis: não cabe dentro de outro lugar.
        assert!(pode_ficar_em(&t, orla, escola).is_err());
        // Nem dentro de si mesma nem de um ponto dela.
        assert!(pode_ficar_em(&t, orla, orla).is_err());
        assert!(pode_ficar_em(&t, orla, caranguejo).is_err());
        assert!(pode_ficar_em(&t, passarela, arcos).is_err());
        assert!(pode_ficar_em(&t, caranguejo, arcos).is_ok());
    }

    #[test]
    fn ia_recebe_o_lugar_citado_e_os_pontos_dele() {
        let t = orla();
        let v = para_ia(&t, &["passarela".into()]);
        assert_eq!(v.iter().map(|x| x["slug"].as_str().unwrap()).collect::<Vec<_>>(), ["passarela", "caranguejo"]);
        assert_eq!(v[0]["fica_em"], "ORLA");
        assert_eq!(v[1]["fica_em"], "ORLA › PASSARELA");
        let v = para_ia(&t, &["orla".into(), "caranguejo".into()]);
        assert_eq!(v.iter().map(|x| x["slug"].as_str().unwrap()).collect::<Vec<_>>(), ["caranguejo", "orla", "arcos", "passarela"]);
        assert!(v[1].get("fica_em").is_none());
    }

    #[test]
    fn descricao_pelas_fotos_sem_gente_nem_luz() {
        let p = pedido_descricao("Passarela", "Orla de Aracaju", vec![("image/png".into(), vec![1])]);
        assert!(p.prompt.contains("\"Passarela\" (fica em Orla de Aracaju)"));
        assert!(p.prompt.contains("NÃO descreva pessoas"));
        assert_eq!(p.imagens.len(), 1);
        assert!(!pedido_descricao("Praça", "", Vec::new()).prompt.contains("fica em"));
    }

    #[test]
    fn prompt_do_lugar_sem_personagens() {
        let p = prompt_lugar("Castelo", "castelo de areia com 3 torres e bandeira azul", false);
        assert!(p.contains("SEM nenhum personagem"));
        assert!(p.contains("3 torres"));
        assert!(!p.contains("anexadas"));
        assert!(prompt_lugar("Castelo", "", true).contains("anexadas"));
    }
}
