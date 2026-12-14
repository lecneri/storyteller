//! Compartilhamento: conexões entre famílias, visibilidade (item vence grupo), cópia e links públicos.

use crate::util::OuPadrao;
use askama::Template;
use axum::{
    body::Body,
    extract::{Path, RawForm, State},
    http::{header, StatusCode},
    response::{IntoResponse, Redirect, Response},
    Json,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use rand::RngCore;
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{
    auth::{self, Sessao},
    player, tts, util,
    web::{erro_interno, render},
    AppState,
};

// ───────────── conexões ─────────────

pub async fn conectado(st: &AppState, a: Uuid, b: Uuid) -> bool {
    a == b
        || sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS (SELECT 1 FROM partilha.conexoes WHERE estado = 'aceita'
                              AND ((de = $1 AND para = $2) OR (de = $2 AND para = $1)))",
        )
        .bind(a)
        .bind(b)
        .fetch_one(&st.db)
        .await
        .unwrap_or(false)
}

/// Famílias conectadas: (id, nome, slug).
pub async fn conectadas(st: &AppState, familia: Uuid) -> Result<Vec<(Uuid, String, String)>, sqlx::Error> {
    sqlx::query_as(
        "SELECT f.id, f.nome, f.slug FROM partilha.conexoes c
           JOIN acesso.familias f ON f.id = CASE WHEN c.de = $1 THEN c.para ELSE c.de END
          WHERE c.estado = 'aceita' AND (c.de = $1 OR c.para = $1) ORDER BY f.nome",
    )
    .bind(familia)
    .fetch_all(&st.db)
    .await
}

/// Pedidos de conexão recebidos (id, nome, slug).
pub async fn pedidos_recebidos(st: &AppState, familia: Uuid) -> Result<Vec<(Uuid, String, String)>, sqlx::Error> {
    sqlx::query_as(
        "SELECT f.id, f.nome, f.slug FROM partilha.conexoes c JOIN acesso.familias f ON f.id = c.de
          WHERE c.para = $1 AND c.estado = 'pendente' ORDER BY c.criado_em",
    )
    .bind(familia)
    .fetch_all(&st.db)
    .await
}

fn campos(corpo: &[u8]) -> Vec<(String, String)> {
    serde_urlencoded::from_bytes(corpo).unwrap_or_default()
}

/// POST /familia/conexoes (slug=@nome-unico)
pub async fn conectar(State(st): State<AppState>, s: Sessao, RawForm(corpo): RawForm) -> Response {
    if !s.admin_familia() {
        return Redirect::to("/familia").into_response();
    }
    let form = campos(&corpo);
    let slug = util::slug(form.iter().find(|(k, _)| k == "slug").map(|(_, v)| v.as_str()).unwrap_or_default());
    let outra: Option<Uuid> = sqlx::query_scalar("SELECT id FROM acesso.familias WHERE slug = $1")
        .bind(&slug)
        .fetch_optional(&st.db)
        .await
        .unwrap_or(None);
    let Some(outra) = outra.filter(|o| *o != s.familia_id) else {
        return Redirect::to("/familia?conexao=nao-encontrada").into_response();
    };
    // Se a outra família já tinha pedido, aceita; senão cria o pedido.
    let r = async {
        let aceitou = sqlx::query("UPDATE partilha.conexoes SET estado = 'aceita' WHERE de = $2 AND para = $1")
            .bind(s.familia_id)
            .bind(outra)
            .execute(&st.db)
            .await?
            .rows_affected();
        if aceitou == 0 {
            sqlx::query("INSERT INTO partilha.conexoes (de, para) VALUES ($1, $2) ON CONFLICT DO NOTHING")
                .bind(s.familia_id)
                .bind(outra)
                .execute(&st.db)
                .await?;
        }
        Ok::<_, sqlx::Error>(())
    }
    .await;
    match r {
        Ok(()) => Redirect::to("/familia?conexao=enviada").into_response(),
        Err(e) => erro_interno(e.into()),
    }
}

pub async fn aceitar(State(st): State<AppState>, s: Sessao, Path(de): Path<Uuid>) -> Response {
    if !s.admin_familia() {
        return Redirect::to("/familia").into_response();
    }
    match sqlx::query("UPDATE partilha.conexoes SET estado = 'aceita' WHERE de = $1 AND para = $2")
        .bind(de)
        .bind(s.familia_id)
        .execute(&st.db)
        .await
    {
        Ok(_) => Redirect::to("/familia").into_response(),
        Err(e) => erro_interno(e.into()),
    }
}

pub async fn desconectar(State(st): State<AppState>, s: Sessao, Path(outra): Path<Uuid>) -> Response {
    if !s.admin_familia() {
        return Redirect::to("/familia").into_response();
    }
    match sqlx::query("DELETE FROM partilha.conexoes WHERE (de = $1 AND para = $2) OR (de = $2 AND para = $1)")
        .bind(s.familia_id)
        .bind(outra)
        .execute(&st.db)
        .await
    {
        Ok(_) => Redirect::to("/familia").into_response(),
        Err(e) => erro_interno(e.into()),
    }
}

// ───────────── regra de visibilidade (item → estante → família) ─────────────

async fn destinos(st: &AppState, tipo: &str, id: Uuid) -> Vec<Uuid> {
    destinos_ou_erro(st, tipo, id).await.ou_padrao("partilha::destinos")
}

/// Para decidir quem pode ler: um erro do banco não pode virar "lista vazia" (que significa "todas as conectadas").
async fn destinos_ou_erro(st: &AppState, tipo: &str, id: Uuid) -> Result<Vec<Uuid>, sqlx::Error> {
    sqlx::query_scalar("SELECT familia_id FROM partilha.destinos WHERE item_tipo = $1 AND item_id = $2")
        .bind(tipo)
        .bind(id)
        .fetch_all(&st.db)
        .await
}

/// Um nível explícito libera a leitora? (compartilhado/público com lista vazia = todas as conectadas)
async fn nivel_libera(st: &AppState, nivel: &str, tipo: &str, id: Uuid, leitora: Uuid) -> Option<bool> {
    match nivel {
        "privado" => Some(false),
        "compartilhado" | "publico" => {
            // Erro ao consultar: nega (não libera por engano).
            match destinos_ou_erro(st, tipo, id).await {
                Ok(d) => Some(d.is_empty() || d.contains(&leitora)),
                Err(e) => {
                    tracing::error!("partilha: não li os destinos de {tipo} {id}: {e:#}");
                    Some(false)
                }
            }
        }
        _ => None, // herdar
    }
}

async fn padrao_familia(st: &AppState, familia: Uuid) -> bool {
    sqlx::query_scalar::<_, String>("SELECT visibilidade_padrao FROM acesso.familias WHERE id = $1")
        .bind(familia)
        .fetch_one(&st.db)
        .await
        .map(|v| v == "compartilhado")
        .unwrap_or(false)
}

/// A família `leitora` pode ler a história?
pub async fn pode_ler_historia(st: &AppState, leitora: Uuid, historia: Uuid) -> bool {
    let Ok(Some((dona, nivel))) = sqlx::query_as::<_, (Uuid, String)>(
        "SELECT familia_id, visibilidade FROM conteudo.historias WHERE id = $1",
    )
    .bind(historia)
    .fetch_optional(&st.db)
    .await
    else {
        return false;
    };
    if dona == leitora {
        return true;
    }
    if !conectado(st, dona, leitora).await {
        return false;
    }
    if let Some(r) = nivel_libera(st, &nivel, "historia", historia, leitora).await {
        return r; // o item vence o grupo
    }
    // Herdar: basta uma estante liberar.
    let estantes: Vec<(Uuid, String)> = match sqlx::query_as(
        "SELECT e.id, e.visibilidade FROM conteudo.estante_historias eh
           JOIN conteudo.estantes e ON e.id = eh.estante_id WHERE eh.historia_id = $1",
    )
    .bind(historia)
    .fetch_all(&st.db)
    .await
    {
        Ok(e) => e,
        // Erro ao consultar: nega (sem estantes cairia no padrão da família, que pode ser "compartilhado").
        Err(e) => {
            tracing::error!("partilha: não li as estantes da história {historia}: {e:#}");
            return false;
        }
    };
    if estantes.is_empty() {
        return padrao_familia(st, dona).await;
    }
    for (eid, ev) in estantes {
        let libera = match nivel_libera(st, &ev, "estante", eid, leitora).await {
            Some(r) => r,
            None => padrao_familia(st, dona).await,
        };
        if libera {
            return true;
        }
    }
    false
}

/// Histórias de outras famílias que a leitora pode ler: (id, titulo, familia_nome, capa).
pub async fn compartilhadas_comigo(st: &AppState, leitora: Uuid) -> Vec<(Uuid, String, String, Option<String>)> {
    let candidatas: Vec<(Uuid, String, String, Option<String>)> = sqlx::query_as(
        "SELECT h.id, h.titulo, f.nome,
                COALESCE(h.capa::text, (SELECT pg->'midia'->>'id' FROM jsonb_array_elements(h.conteudo->'paginas') pg
                                         WHERE pg->'midia'->>'tipo' LIKE 'image/%' LIMIT 1))
           FROM conteudo.historias h JOIN acesso.familias f ON f.id = h.familia_id
          WHERE h.familia_id IN (SELECT CASE WHEN de = $1 THEN para ELSE de END FROM partilha.conexoes
                                  WHERE estado = 'aceita' AND (de = $1 OR para = $1))
            AND jsonb_array_length(h.conteudo->'paginas') > 0
          ORDER BY h.atualizado_em DESC",
    )
    .bind(leitora)
    .fetch_all(&st.db)
    .await
    .ou_padrao("partilha::compartilhadas_comigo");
    let mut v = Vec::new();
    for c in candidatas {
        if pode_ler_historia(st, leitora, c.0).await {
            v.push(c);
        }
    }
    v
}

// ───────────── tela "Compartilhar" (história, estante, personagem) ─────────────

const TIPOS: [&str; 3] = ["historia", "estante", "personagem"];

fn tabela(tipo: &str) -> &'static str {
    match tipo {
        "historia" => "conteudo.historias",
        "estante" => "conteudo.estantes",
        _ => "conteudo.personagens",
    }
}

#[derive(Template)]
#[template(path = "compartilhar.html")]
struct PaginaCompartilhar {
    s: Sessao,
    tipo: String,
    id: Uuid,
    nome: String,
    voltar: String,
    visibilidade: String,
    conectadas: Vec<(Uuid, String, String)>,
    escolhidas: Vec<Uuid>,
    /// (hash, prazo, usa vozes da família)
    links: Vec<(String, String, bool)>,
    novo_link: Option<String>,
    pode_link: bool,
}

impl PaginaCompartilhar {
    fn marcada(&self, f: &Uuid) -> bool {
        self.escolhidas.contains(f)
    }
}

async fn carregar_item(st: &AppState, familia: Uuid, tipo: &str, id: Uuid) -> Option<(String, String, String)> {
    if !TIPOS.contains(&tipo) {
        return None;
    }
    let (col_nome, voltar) = match tipo {
        "historia" => ("titulo", format!("/historias/{id}")),
        "estante" => ("nome", String::new()),
        _ => ("nome", String::new()),
    };
    let sql = format!("SELECT {col_nome}, visibilidade, slug FROM {} WHERE id = $1 AND familia_id = $2", tabela(tipo));
    let (nome, vis, slug): (String, String, String) =
        sqlx::query_as(&sql).bind(id).bind(familia).fetch_optional(&st.db).await.ok()??;
    let voltar = match tipo {
        "estante" => format!("/estantes/{slug}"),
        "personagem" => format!("/personagens/{slug}"),
        _ => voltar,
    };
    Some((nome, vis, voltar))
}

async fn pagina(st: &AppState, s: Sessao, tipo: String, id: Uuid, novo_link: Option<String>) -> Response {
    let Some((nome, visibilidade, voltar)) = carregar_item(st, s.familia_id, &tipo, id).await else {
        return Redirect::to("/").into_response();
    };
    let conectadas = match conectadas(st, s.familia_id).await {
        Ok(c) => c,
        Err(e) => return erro_interno(e.into()),
    };
    let escolhidas = destinos(st, &tipo, id).await;
    let links: Vec<(String, String, bool)> = sqlx::query_as(
        "SELECT token_hash, COALESCE('vence ' || to_char(expira_em, 'DD/MM/YYYY'), 'sem prazo'), vozes_familia
           FROM partilha.links WHERE item_tipo = $1 AND item_id = $2 AND NOT revogado
            AND (expira_em IS NULL OR expira_em > now()) ORDER BY criado_em DESC",
    )
    .bind(&tipo)
    .bind(id)
    .fetch_all(&st.db)
    .await
    .ou_padrao("partilha::pagina");
    let pode_link = tipo != "personagem";
    render(PaginaCompartilhar { s, tipo, id, nome, voltar, visibilidade, conectadas, escolhidas, links, novo_link, pode_link })
}

pub async fn ver(State(st): State<AppState>, s: Sessao, Path((tipo, id)): Path<(String, Uuid)>) -> Response {
    pagina(&st, s, tipo, id, None).await
}

pub async fn salvar(
    State(st): State<AppState>,
    s: Sessao,
    Path((tipo, id)): Path<(String, Uuid)>,
    RawForm(corpo): RawForm,
) -> Response {
    if carregar_item(&st, s.familia_id, &tipo, id).await.is_none() {
        return Redirect::to("/").into_response();
    }
    let form = campos(&corpo);
    let vis = form.iter().find(|(k, _)| k == "visibilidade").map(|(_, v)| v.as_str()).unwrap_or("herdar");
    let vis = if ["herdar", "privado", "compartilhado", "publico"].contains(&vis) { vis } else { "herdar" };
    let todas = form.iter().any(|(k, v)| k == "destino" && v == "todas");
    let escolhidas: Vec<Uuid> = form.iter().filter(|(k, _)| k == "destino").filter_map(|(_, v)| v.parse().ok()).collect();
    let r = async {
        let mut tx = st.db.begin().await?;
        sqlx::query(&format!("UPDATE {} SET visibilidade = $3 WHERE id = $1 AND familia_id = $2", tabela(&tipo)))
            .bind(id)
            .bind(s.familia_id)
            .bind(vis)
            .execute(&mut *tx)
            .await?;
        sqlx::query("DELETE FROM partilha.destinos WHERE item_tipo = $1 AND item_id = $2")
            .bind(&tipo)
            .bind(id)
            .execute(&mut *tx)
            .await?;
        if !todas {
            for f in escolhidas {
                sqlx::query("INSERT INTO partilha.destinos (item_tipo, item_id, familia_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING")
                    .bind(&tipo)
                    .bind(id)
                    .bind(f)
                    .execute(&mut *tx)
                    .await?;
            }
        }
        tx.commit().await
    }
    .await;
    if let Err(e) = r {
        return erro_interno(e.into());
    }
    // Público sem nenhum link ativo: já gera um (sem prazo) e mostra, senão "público" não leva a lugar nenhum.
    if vis == "publico" && tipo != "personagem" {
        let tem_link: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM partilha.links WHERE item_tipo = $1 AND item_id = $2 AND NOT revogado
                              AND (expira_em IS NULL OR expira_em > now()))",
        )
        .bind(&tipo)
        .bind(id)
        .fetch_one(&st.db)
        .await
        .unwrap_or(true);
        if !tem_link {
            return match gerar_link(&st, s.familia_id, &tipo, id, None, true).await {
                Ok(link) => pagina(&st, s, tipo, id, Some(link)).await,
                Err(e) => erro_interno(e.into()),
            };
        }
    }
    Redirect::to(&format!("/compartilhar/{tipo}/{id}")).into_response()
}

// ───────────── links públicos ─────────────

#[derive(Deserialize)]
pub struct FormLink {
    #[serde(default)]
    dias: String,
    /// checkbox "usar as vozes da família"
    #[serde(default)]
    vozes: Option<String>,
}

pub async fn criar_link(
    State(st): State<AppState>,
    s: Sessao,
    Path((tipo, id)): Path<(String, Uuid)>,
    axum::extract::Form(f): axum::extract::Form<FormLink>,
) -> Response {
    if tipo == "personagem" || carregar_item(&st, s.familia_id, &tipo, id).await.is_none() {
        return Redirect::to("/").into_response();
    }
    let dias: Option<i32> = f.dias.parse().ok().filter(|d| *d > 0);
    match gerar_link(&st, s.familia_id, &tipo, id, dias, f.vozes.is_some()).await {
        Ok(link) => pagina(&st, s, tipo, id, Some(link)).await,
        Err(e) => erro_interno(e.into()),
    }
}

/// Cria um link público (o token só existe aqui; no banco fica o hash) e devolve a URL.
async fn gerar_link(st: &AppState, familia: Uuid, tipo: &str, id: Uuid, dias: Option<i32>, vozes_familia: bool) -> Result<String, sqlx::Error> {
    let mut bytes = [0u8; 24];
    rand::thread_rng().fill_bytes(&mut bytes);
    let token = URL_SAFE_NO_PAD.encode(bytes);
    sqlx::query(
        "INSERT INTO partilha.links (token_hash, item_tipo, item_id, familia_id, expira_em, vozes_familia)
         VALUES ($1, $2, $3, $4, CASE WHEN $5::int IS NULL THEN NULL ELSE now() + make_interval(days => $5::int) END, $6)",
    )
    .bind(auth::hash_token(&token))
    .bind(tipo)
    .bind(id)
    .bind(familia)
    .bind(dias)
    .bind(vozes_familia)
    .execute(&st.db)
    .await?;
    narrar_link(st, familia, tipo, id, vozes_familia).await;
    Ok(format!("{}/p/{token}", crate::email::url_publica()))
}

/// Gera em segundo plano a narração das histórias do link (vozes da família ou genéricas),
/// para o link não ficar esperando cada trecho.
async fn narrar_link(st: &AppState, familia: Uuid, tipo: &str, id: Uuid, vozes_familia: bool) {
    // Já gera em segundo plano a narração com as vozes genéricas, para o link não ficar esperando cada trecho.
    let historias: Vec<Uuid> = if tipo == "historia" {
        vec![id]
    } else {
        sqlx::query_scalar(
            "SELECT h.id FROM conteudo.estante_historias eh JOIN conteudo.historias h ON h.id = eh.historia_id
              WHERE eh.estante_id = $1 AND h.visibilidade <> 'privado'",
        )
        .bind(id)
        .fetch_all(&st.db)
        .await
        .ou_padrao("partilha::narrar_link")
    };
    let job = if vozes_familia { "gerar_narracao" } else { "narrar_publico" };
    for h in historias {
        if let Err(e) = crate::jobs::enfileirar(st, job, familia, serde_json::json!({ "historia_id": h })).await {
            tracing::warn!("não enfileirei a narração do link: {e:#}");
        }
    }
}

/// POST /compartilhar/{tipo}/{id}/link/{hash}/vozes: liga/desliga as vozes da família num link existente.
pub async fn alternar_vozes_link(
    State(st): State<AppState>,
    s: Sessao,
    Path((tipo, id, hash)): Path<(String, Uuid, String)>,
) -> Response {
    let r: Result<Option<(bool, String, Uuid)>, _> = sqlx::query_as(
        "UPDATE partilha.links SET vozes_familia = NOT vozes_familia WHERE token_hash = $1 AND familia_id = $2
         RETURNING vozes_familia, item_tipo, item_id",
    )
    .bind(hash)
    .bind(s.familia_id)
    .fetch_optional(&st.db)
    .await;
    match r {
        // Narra o item do próprio link (não o da URL, que poderia apontar para a história de outra família).
        Ok(Some((v, item_tipo, item_id))) => {
            narrar_link(&st, s.familia_id, &item_tipo, item_id, v).await;
            Redirect::to(&format!("/compartilhar/{tipo}/{id}")).into_response()
        }
        Ok(None) => Redirect::to(&format!("/compartilhar/{tipo}/{id}")).into_response(),
        Err(e) => erro_interno(e.into()),
    }
}

pub async fn revogar_link(
    State(st): State<AppState>,
    s: Sessao,
    Path((tipo, id, hash)): Path<(String, Uuid, String)>,
) -> Response {
    match sqlx::query("UPDATE partilha.links SET revogado = true WHERE token_hash = $1 AND familia_id = $2")
        .bind(hash)
        .bind(s.familia_id)
        .execute(&st.db)
        .await
    {
        Ok(_) => Redirect::to(&format!("/compartilhar/{tipo}/{id}")).into_response(),
        Err(e) => erro_interno(e.into()),
    }
}

#[derive(sqlx::FromRow)]
struct LinkValido {
    item_tipo: String,
    item_id: Uuid,
    familia_id: Uuid,
    vozes_familia: bool,
}

async fn link_valido(st: &AppState, token: &str) -> Option<LinkValido> {
    sqlx::query_as::<_, LinkValido>(
        "SELECT item_tipo, item_id, familia_id, vozes_familia FROM partilha.links
          WHERE token_hash = $1 AND NOT revogado AND (expira_em IS NULL OR expira_em > now())",
    )
    .bind(auth::hash_token(token))
    .fetch_optional(&st.db)
    .await
    .ok()
    .flatten()
}

/// Histórias liberadas por um link: a própria história, ou as da estante que não estiverem privadas.
async fn historia_no_link(st: &AppState, l: &LinkValido, historia: Uuid) -> bool {
    if l.item_tipo == "historia" {
        return l.item_id == historia;
    }
    sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS (SELECT 1 FROM conteudo.estante_historias eh JOIN conteudo.historias h ON h.id = eh.historia_id
                         WHERE eh.estante_id = $1 AND h.id = $2 AND h.visibilidade <> 'privado')",
    )
    .bind(l.item_id)
    .bind(historia)
    .fetch_one(&st.db)
    .await
    .unwrap_or(false)
}

#[derive(Template)]
#[template(path = "publico_estante.html")]
struct PaginaPublicaEstante {
    token: String,
    nome: String,
    historias: Vec<(Uuid, String, Option<String>)>,
}

/// GET /p/{token}: abre o livro (link de história) ou a estante pública.
pub async fn publico(State(st): State<AppState>, Path(token): Path<String>) -> Response {
    let Some(l) = link_valido(&st, &token).await else {
        return (StatusCode::NOT_FOUND, "Link inválido ou vencido.").into_response();
    };
    if l.item_tipo == "historia" {
        return publico_historia(State(st), Path((token, l.item_id))).await;
    }
    let nome: String = sqlx::query_scalar("SELECT nome FROM conteudo.estantes WHERE id = $1")
        .bind(l.item_id)
        .fetch_one(&st.db)
        .await
        .ou_padrao("partilha::publico");
    let historias = historias_da_estante_publica(&st, l.item_id).await;
    render(PaginaPublicaEstante { token, nome, historias })
}

/// Histórias que um link de estante mostra, na ordem: (id, título, capa).
async fn historias_da_estante_publica(st: &AppState, estante: Uuid) -> Vec<(Uuid, String, Option<String>)> {
    sqlx::query_as(
        "SELECT h.id, h.titulo,
                COALESCE(h.capa::text, (SELECT pg->'midia'->>'id' FROM jsonb_array_elements(h.conteudo->'paginas') pg
                                         WHERE pg->'midia'->>'tipo' LIKE 'image/%' LIMIT 1))
           FROM conteudo.estante_historias eh JOIN conteudo.historias h ON h.id = eh.historia_id
          WHERE eh.estante_id = $1 AND h.visibilidade <> 'privado' AND jsonb_array_length(h.conteudo->'paginas') > 0
          ORDER BY eh.ordem, h.criado_em",
    )
    .bind(estante)
    .fetch_all(&st.db)
    .await
    .ou_padrao("partilha::historias_da_estante_publica")
}

/// "◀ Anterior / Próxima ▶" no fim de uma história aberta por link de estante (links e capas pelo próprio link).
async fn vizinhas_publicas(st: &AppState, token: &str, estante: Uuid, historia: Uuid) -> Value {
    let lista = historias_da_estante_publica(st, estante).await;
    let ids: Vec<Uuid> = lista.iter().map(|(id, _, _)| *id).collect();
    if !ids.contains(&historia) {
        return Value::Null;
    }
    let (antes, depois) = player::vizinhas_na_lista(&ids, historia);
    let item = |i: Option<usize>| {
        i.map(|i| {
            let (id, titulo, capa) = &lista[i];
            json!({ "id": id, "titulo": titulo, "url": format!("/p/{token}/h/{id}"),
                    "capa": capa.as_ref().map(|c| format!("/p/{token}/midia/{c}")) })
        })
    };
    json!({ "estante": estante, "anterior": item(antes), "proxima": item(depois) })
}

/// GET /p/{token}/h/{historia}: player público (só vozes genéricas de IA).
pub async fn publico_historia(State(st): State<AppState>, Path((token, historia)): Path<(String, Uuid)>) -> Response {
    let Some(l) = link_valido(&st, &token).await else {
        return (StatusCode::NOT_FOUND, "Link inválido ou vencido.").into_response();
    };
    if !historia_no_link(&st, &l, historia).await {
        return (StatusCode::NOT_FOUND, "História não disponível neste link.").into_response();
    }
    match player::manifest_publico(&st, historia, l.familia_id, &token, l.vozes_familia).await {
        Ok(Some((titulo, mut dados))) => {
            if l.item_tipo == "estante" {
                dados["vizinhas"] = vizinhas_publicas(&st, &token, l.item_id, historia).await;
            }
            render(player::PaginaPlayer {
                titulo,
                dados: dados.to_string().replace("</", "<\\/"),
                voltar: if l.item_tipo == "estante" { format!("/p/{token}") } else { "about:blank".into() },
            })
        }
        Ok(None) => (StatusCode::NOT_FOUND, "História não encontrada.").into_response(),
        Err(e) => erro_interno(e),
    }
}

/// GET /p/{token}/midia/{id}: mídia da família dona do link.
pub async fn publico_midia(State(st): State<AppState>, Path((token, id)): Path<(String, Uuid)>) -> Response {
    let Some(l) = link_valido(&st, &token).await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let linha: Option<(String, String)> =
        sqlx::query_as("SELECT caminho, tipo_mime FROM midia.arquivos WHERE id = $1 AND familia_id = $2")
            .bind(id)
            .bind(l.familia_id)
            .fetch_optional(&st.db)
            .await
            .unwrap_or(None);
    let Some((caminho, tipo)) = linha else { return StatusCode::NOT_FOUND.into_response() };
    match tokio::fs::read(st.data_dir.join(caminho)).await {
        Ok(b) => ([(header::CONTENT_TYPE, tipo), (header::CACHE_CONTROL, "public, max-age=86400".into())], Body::from(b)).into_response(),
        Err(_) => StatusCode::NOT_FOUND.into_response(),
    }
}

/// A chave de voz de uma fala da história com este texto: a pedida, se alguma fala com o texto usa essa voz;
/// senão a da primeira fala com o texto. None = o texto não está na história.
async fn quem_da_fala(st: &AppState, historia: Uuid, texto: &str, pedida: &str) -> Option<String> {
    let (conteudo, narracao): (Value, String) = sqlx::query_as("SELECT conteudo, narracao FROM conteudo.historias WHERE id = $1")
        .bind(historia)
        .fetch_optional(&st.db)
        .await
        .ok()
        .flatten()?;
    let c: crate::historias::Conteudo = serde_json::from_value(conteudo).ok()?;
    vozes_do_texto(&c, &narracao, texto, pedida)
}

fn vozes_do_texto(c: &crate::historias::Conteudo, narracao: &str, texto: &str, pedida: &str) -> Option<String> {
    let chaves: Vec<String> = c
        .paginas
        .iter()
        .flat_map(|p| &p.blocos)
        .filter(|b| b.texto.trim() == texto.trim())
        .map(|b| if narracao == "narrador" { c.chave_narrador() } else { c.chave_voz(b) })
        .collect();
    chaves.iter().find(|k| *k == pedida).or(chaves.first()).cloned()
}

#[derive(Deserialize)]
pub struct PedidoBloco {
    historia: Uuid,
    quem: String,
    texto: String,
}

/// POST /p/{token}/bloco-audio: gera áudio com a voz genérica ou, se o link permitir, com a voz da família.
pub async fn publico_audio(State(st): State<AppState>, Path(token): Path<String>, Json(p): Json<PedidoBloco>) -> Response {
    let Some(l) = link_valido(&st, &token).await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    if !historia_no_link(&st, &l, p.historia).await {
        return StatusCode::NOT_FOUND.into_response();
    }
    // O texto precisa existir na história e a voz é a que a fala tem lá (não é um TTS aberto para qualquer
    // texto nem para qualquer voz: cada combinação nova gera um áudio e pode gastar créditos da família).
    let Some(quem) = quem_da_fala(&st, p.historia, &p.texto, &p.quem).await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let p = PedidoBloco { quem, ..p };
    let voz = match player::voz_para(&st, l.vozes_familia.then_some(l.familia_id), p.historia, &p.quem).await {
        Ok(v) => v,
        Err(_) => tts::voz_generica(&p.quem, ""),
    };
    let slug: String = sqlx::query_scalar("SELECT slug FROM acesso.familias WHERE id = $1")
        .bind(l.familia_id)
        .fetch_one(&st.db)
        .await
        .ou_padrao("partilha::publico_audio");
    match tts::sintetizar(&st, l.familia_id, &slug, &p.texto, &voz).await {
        Ok(a) => Json(json!({ "audio": format!("/p/{token}/midia/{}", a.arquivo), "duracao": a.duracao, "palavras": a.palavras }))
            .into_response(),
        Err(e) => {
            tracing::warn!("áudio público falhou: {e:#}");
            StatusCode::SERVICE_UNAVAILABLE.into_response()
        }
    }
}

// ───────────── copiar para minha família ─────────────

/// POST /historias/{id}/copiar: a cópia passa a ser da família de quem copiou.
pub async fn copiar_historia(State(st): State<AppState>, s: Sessao, Path(id): Path<Uuid>) -> Response {
    if !pode_ler_historia(&st, s.familia_id, id).await {
        return Redirect::to("/").into_response();
    }
    let r = async {
        let mut tx = st.db.begin().await?;
        let (titulo, faixa, narracao, conteudo, dona, musica, musica_volume, musica_credito): (String, String, String, Value, Uuid, Option<Uuid>, f32, Option<String>) = sqlx::query_as(
            "SELECT titulo, faixa, narracao, conteudo, familia_id, musica, musica_volume, musica_credito FROM conteudo.historias WHERE id = $1",
        )
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
        // Mídia: novas linhas apontando para os mesmos arquivos, agora da família que copiou.
        let mut conteudo = conteudo;
        if let Some(paginas) = conteudo["paginas"].as_array_mut() {
            for p in paginas {
                if let Some(mid) = p["midia"]["id"].as_str().and_then(|m| m.parse::<Uuid>().ok()) {
                    let novo: Option<Uuid> = sqlx::query_scalar(
                        "INSERT INTO midia.arquivos (familia_id, caminho, tipo_mime, bytes, sha256)
                         SELECT $1, caminho, tipo_mime, bytes, sha256 FROM midia.arquivos WHERE id = $2 AND familia_id = $3
                         RETURNING id",
                    )
                    .bind(s.familia_id)
                    .bind(mid)
                    .bind(dona)
                    .fetch_optional(&mut *tx)
                    .await?;
                    match novo {
                        Some(n) => p["midia"]["id"] = json!(n),
                        None => p["midia"] = Value::Null,
                    }
                }
                // Imagem parada da página animada: idem.
                if let Some(mid) = p["imagem"]["id"].as_str().and_then(|m| m.parse::<Uuid>().ok()) {
                    let novo: Option<Uuid> = sqlx::query_scalar(
                        "INSERT INTO midia.arquivos (familia_id, caminho, tipo_mime, bytes, sha256)
                         SELECT $1, caminho, tipo_mime, bytes, sha256 FROM midia.arquivos WHERE id = $2 AND familia_id = $3
                         RETURNING id",
                    )
                    .bind(s.familia_id)
                    .bind(mid)
                    .bind(dona)
                    .fetch_optional(&mut *tx)
                    .await?;
                    match (novo, p.as_object_mut()) {
                        (Some(n), _) => p["imagem"]["id"] = json!(n),
                        (None, Some(o)) => {
                            o.remove("imagem");
                        }
                        _ => {}
                    }
                }
                // Música trocada na página: o arquivo passa a ser da família que copiou (sem ele, a página só continua a anterior).
                if let Some(mid) = p["musica"]["id"].as_str().and_then(|m| m.parse::<Uuid>().ok()) {
                    let novo: Option<Uuid> = sqlx::query_scalar(
                        "INSERT INTO midia.arquivos (familia_id, caminho, tipo_mime, bytes, sha256)
                         SELECT $1, caminho, tipo_mime, bytes, sha256 FROM midia.arquivos WHERE id = $2 AND familia_id = $3
                         RETURNING id",
                    )
                    .bind(s.familia_id)
                    .bind(mid)
                    .bind(dona)
                    .fetch_optional(&mut *tx)
                    .await?;
                    match (novo, p.as_object_mut()) {
                        (Some(n), _) => p["musica"]["id"] = json!(n),
                        (None, Some(o)) => {
                            o.remove("musica");
                        }
                        _ => {}
                    }
                }
                // Vozes gravadas das falas: também passam a ser da família que copiou.
                for b in p["blocos"].as_array_mut().into_iter().flatten() {
                    let Some(gid) = b["gravacao"]["id"].as_str().and_then(|m| m.parse::<Uuid>().ok()) else { continue };
                    let novo: Option<Uuid> = sqlx::query_scalar(
                        "INSERT INTO midia.arquivos (familia_id, caminho, tipo_mime, bytes, sha256)
                         SELECT $1, caminho, tipo_mime, bytes, sha256 FROM midia.arquivos WHERE id = $2 AND familia_id = $3
                         RETURNING id",
                    )
                    .bind(s.familia_id)
                    .bind(gid)
                    .bind(dona)
                    .fetch_optional(&mut *tx)
                    .await?;
                    match (novo, b.as_object_mut()) {
                        (Some(n), _) => b["gravacao"]["id"] = json!(n),
                        (None, Some(o)) => {
                            o.remove("gravacao");
                        }
                        _ => {}
                    }
                }
            }
        }
        // Música de fundo: mesma ideia (nova linha, mesmo arquivo).
        let musica: Option<Uuid> = match musica {
            Some(m) => sqlx::query_scalar(
                "INSERT INTO midia.arquivos (familia_id, caminho, tipo_mime, bytes, sha256)
                 SELECT $1, caminho, tipo_mime, bytes, sha256 FROM midia.arquivos WHERE id = $2 AND familia_id = $3
                 RETURNING id",
            )
            .bind(s.familia_id)
            .bind(m)
            .bind(dona)
            .fetch_optional(&mut *tx)
            .await?,
            None => None,
        };
        let novo = Uuid::new_v4();
        sqlx::query(
            "INSERT INTO conteudo.historias (id, familia_id, slug, titulo, faixa, narracao, estado, conteudo, criado_por, visibilidade, musica, musica_volume, musica_credito)
             VALUES ($1, $2, $3, $4, $5, $6, 'texto', $7, $8, 'privado', $9, $10, $11)",
        )
        .bind(novo)
        .bind(s.familia_id)
        .bind(format!("copia-{}", &novo.to_string()[..8]))
        .bind(format!("{titulo} (cópia)"))
        .bind(faixa)
        .bind(narracao)
        .bind(conteudo)
        .bind(s.usuario_id)
        .bind(musica)
        .bind(musica_volume)
        .bind(musica_credito)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok::<Uuid, sqlx::Error>(novo)
    }
    .await;
    match r {
        Ok(novo) => Redirect::to(&format!("/historias/{novo}")).into_response(),
        Err(e) => erro_interno(e.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn link_publico_so_narra_com_a_voz_da_fala() {
        let c: crate::historias::Conteudo = serde_json::from_value(json!({ "paginas": [{ "cena": "", "blocos": [
            { "quem": "pedro", "voz": "ingles", "texto": "Hello!" },
            { "quem": "narrador", "texto": "Era uma vez." },
            { "quem": "ana", "texto": "Hello!" }
        ] }] }))
        .unwrap();
        assert_eq!(vozes_do_texto(&c, "vozes", "Hello!", "ana").as_deref(), Some("ana"));
        assert_eq!(vozes_do_texto(&c, "vozes", " Hello! ", "voz:qualquer|60|40").as_deref(), Some("pedro+ingles"));
        assert_eq!(vozes_do_texto(&c, "narrador", "Hello!", "pedro").as_deref(), Some("narrador"));
        assert_eq!(vozes_do_texto(&c, "vozes", "Outro texto", "pedro"), None);
    }
}
