//! Imagens da história pela fila do servidor (crate::fila_imagens): o pedido volta na hora e o editor acompanha.
//! O editor monta o prompt e as referências; a imagem pronta vai direto para a página certa (pela `chave`
//! da página, que não muda se as páginas forem reordenadas) ou para a capa.
//!
//! Desenho do lugar ("cenário"): um lugar da família que aparece em várias páginas ganha, em cada história,
//! um desenho no estilo dela, feito das fotos do lugar. As páginas que dependem dele esperam na fila e o
//! levam como referência (ver `fila_imagens`).

use crate::util::OuPadrao;
use axum::{
    extract::{Multipart, Path, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;
use serde_json::json;
use uuid::Uuid;

use crate::{
    auth::Sessao,
    fila_imagens::{self, Pedido as PedidoFila, AVULSO, LOTE},
    web::{erro_interno, erro_json},
    AppState,
};

#[derive(Deserialize)]
pub struct PedidoPagina {
    chave: String,
    prompt: String,
    #[serde(default)]
    refs: Vec<Uuid>,
    /// Slug do lugar cujo desenho esta página espera (o servidor põe o desenho como última referência).
    #[serde(default)]
    cenario: Option<String>,
}

/// Desenho de um lugar da família no estilo desta história.
#[derive(Deserialize)]
pub struct PedidoCenario {
    slug: String,
    prompt: String,
    #[serde(default)]
    refs: Vec<Uuid>,
}

#[derive(Deserialize)]
pub struct Pedido {
    paginas: Vec<PedidoPagina>,
    /// Desenhos de lugar que as páginas esperam (só entram os que ainda não existem nem estão na fila).
    #[serde(default)]
    cenarios: Vec<PedidoCenario>,
}

async fn da_familia(st: &AppState, s: &Sessao, id: Uuid) -> Result<(), Response> {
    match crate::web::historia_da_familia(st, s.familia_id, id).await {
        Ok(true) => Ok(()),
        Ok(false) => Err(StatusCode::NOT_FOUND.into_response()),
        Err(e) => Err(erro_interno(e.into())),
    }
}

fn pedido_pagina(historia: Uuid, alvo: &'static str, chave: Option<String>, prompt: String, refs: Vec<Uuid>, cenario: Option<String>) -> PedidoFila {
    let pasta = format!("historias/{historia}/midia");
    PedidoFila { alvo, historia: Some(historia), chave, variante: None, lugar: None, cenario, prompt, refs, pasta, recortar: false }
}

/// Desenhos de lugar desta história: slug do lugar → mídia.
pub async fn cenarios(st: &AppState, historia: Uuid) -> serde_json::Value {
    let linhas: Vec<(String, Uuid)> = sqlx::query_as("SELECT lugar, midia FROM conteudo.cenarios WHERE historia_id = $1")
        .bind(historia)
        .fetch_all(&st.db)
        .await
        .ou_padrao("historias::imagens::cenarios");
    linhas.into_iter().map(|(slug, m)| (slug, json!({ "id": m }))).collect::<serde_json::Map<_, _>>().into()
}

/// Dos desenhos pedidos, os que faltam fazer: lugar que é da família, sem desenho nesta história (salvo `refazer`)
/// e sem pedido ativo na fila.
async fn cenarios_a_fazer(st: &AppState, s: &Sessao, historia: Uuid, pedidos: Vec<PedidoCenario>, refazer: bool) -> Vec<PedidoFila> {
    if pedidos.is_empty() {
        return Vec::new();
    }
    let da_familia: Vec<String> = crate::lugares::da_familia(st, s.familia_id).await.into_iter().map(|l| l.slug).collect();
    let prontos = cenarios(st, historia).await;
    let na_fila: Vec<String> = fila_imagens::da_historia(st, s.familia_id, historia)
        .await
        .into_iter()
        .filter(|i| i.ativo() && i.alvo == "cenario")
        .filter_map(|i| i.cenario)
        .collect();
    let mut v: Vec<PedidoFila> = Vec::new();
    for c in pedidos {
        let repetido = v.iter().any(|x| x.cenario.as_deref() == Some(c.slug.as_str()));
        if c.prompt.trim().is_empty() || repetido || !da_familia.contains(&c.slug) || na_fila.contains(&c.slug) {
            continue;
        }
        if !refazer && prontos.get(&c.slug).is_some() {
            continue;
        }
        v.push(pedido_pagina(historia, "cenario", None, c.prompt, c.refs, Some(c.slug)));
    }
    v
}

/// Páginas que a fila ainda vai preencher ou acabou de preencher: o salvar do editor (que pode estar
/// desatualizado) não troca a imagem delas.
pub async fn chaves_protegidas(st: &AppState, historia: Uuid) -> Vec<String> {
    sqlx::query_scalar(
        "SELECT DISTINCT chave FROM jobs.imagens WHERE historia_id = $1 AND alvo = 'pagina' AND chave IS NOT NULL
            AND (estado IN ('pendente', 'rodando', 'aguardando') OR (estado = 'feito' AND atualizado_em > now() - interval '2 minutes'))",
    )
    .bind(historia)
    .fetch_all(&st.db)
    .await
    .ou_padrao("historias::imagens::chaves_protegidas")
}

/// POST /historias/{id}/imagens: "Gerar todas" — uma imagem por página, todas na fila.
pub async fn pedir(State(st): State<AppState>, s: Sessao, Path(id): Path<Uuid>, Json(p): Json<Pedido>) -> Response {
    if let Err(r) = da_familia(&st, &s, id).await {
        return r;
    }
    if fila_imagens::da_historia(&st, s.familia_id, id).await.iter().any(|i| i.ativo() && i.lote.is_some() && i.alvo != "animacao") {
        return erro_json("As imagens desta história já estão sendo geradas.");
    }
    let paginas: Vec<PedidoFila> = p
        .paginas
        .into_iter()
        .filter(|x| !x.chave.trim().is_empty() && !x.prompt.trim().is_empty())
        .map(|x| pedido_pagina(id, "pagina", Some(x.chave), x.prompt, x.refs, x.cenario.filter(|c| !c.is_empty())))
        .collect();
    if paginas.is_empty() {
        return erro_json("Nenhuma página para gerar.");
    }
    // Os desenhos dos lugares entram antes das páginas (no mesmo lote).
    let mut pedidos = cenarios_a_fazer(&st, &s, id, p.cenarios, false).await;
    pedidos.extend(paginas);
    match fila_imagens::pedir(&st, s.familia_id, &s.familia_slug, pedidos, LOTE).await {
        Ok(_) => Json(json!({ "ok": true })).into_response(),
        Err(e) => erro_json(format!("{e:#}")),
    }
}

#[derive(Deserialize)]
pub struct PedidoAnimar {
    /// Páginas (chave) e o movimento de cada uma.
    paginas: Vec<PaginaAnimar>,
    /// Fila do motor: "omni" (Gemini Omni) ou "seedance".
    #[serde(default)]
    motor: String,
}

#[derive(Deserialize)]
pub struct PaginaAnimar {
    chave: String,
    prompt: String,
}

/// Imagem parada de cada página (pela chave), lida da história salva: a guardada (página já animada) ou a mídia, se for imagem.
fn imagens_das_paginas(conteudo: &serde_json::Value) -> Vec<(String, Uuid)> {
    conteudo["paginas"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|p| {
            let chave = p["chave"].as_str().filter(|c| !c.is_empty())?;
            let m = if p["imagem"]["id"].is_string() { &p["imagem"] } else { &p["midia"] };
            let e_imagem = m["tipo"].as_str().is_some_and(|t| t.starts_with("image/") && t != "image/gif");
            let id = m["id"].as_str().and_then(|i| i.parse().ok()).filter(|_| e_imagem)?;
            Some((chave.to_string(), id))
        })
        .collect()
}

/// POST /historias/{id}/animar: põe na fila de vídeos (Seedance) a animação das páginas pedidas.
pub async fn animar(State(st): State<AppState>, s: Sessao, Path(id): Path<Uuid>, Json(p): Json<PedidoAnimar>) -> Response {
    if let Err(r) = da_familia(&st, &s, id).await {
        return r;
    }
    let motores = crate::seedance::motores(&st, s.familia_id).await;
    let Some(motor) = motores.iter().filter(|m| m["disponivel"] == true).filter_map(|m| m["id"].as_str()).find(|m| *m == p.motor).map(str::to_string) else {
        return erro_json("Para animar, cadastre em Família → Chaves a chave do Gemini (pago) ou do Seedance.");
    };
    let conteudo: serde_json::Value = match sqlx::query_scalar("SELECT conteudo FROM conteudo.historias WHERE id = $1").bind(id).fetch_one(&st.db).await {
        Ok(c) => c,
        Err(e) => return erro_interno(e.into()),
    };
    let imagens = imagens_das_paginas(&conteudo);
    let na_fila: Vec<String> = fila_imagens::da_historia(&st, s.familia_id, id)
        .await
        .into_iter()
        .filter(|i| i.ativo() && i.alvo == "animacao")
        .filter_map(|i| i.chave)
        .collect();
    let pedidos: Vec<PedidoFila> = p
        .paginas
        .into_iter()
        .filter(|x| !na_fila.contains(&x.chave))
        .filter_map(|x| {
            let (_, imagem) = imagens.iter().find(|(c, _)| *c == x.chave)?;
            let prompt: String = x.prompt.trim().chars().take(2000).collect();
            Some(pedido_pagina(id, "animacao", Some(x.chave), prompt, vec![*imagem], None))
        })
        .collect();
    if pedidos.is_empty() {
        return erro_json("Nenhuma página com imagem para animar (salve a história e confira se as páginas têm imagem).");
    }
    let n = pedidos.len();
    match fila_imagens::pedir_em(&st, s.familia_id, &s.familia_slug, pedidos, if n > 1 { LOTE } else { 0 }, Some(&motor)).await {
        Ok(ids) => Json(json!({ "ok": true, "ids": ids })).into_response(),
        Err(e) => erro_json(format!("{e:#}")),
    }
}

#[derive(Deserialize)]
pub struct PedidoUma {
    prompt: String,
    #[serde(default)]
    refs: Vec<Uuid>,
    /// Página que recebe a imagem; sem chave e com `capa`, vai para a capa.
    #[serde(default)]
    chave: Option<String>,
    #[serde(default)]
    capa: bool,
    /// Slug do lugar cujo desenho esta imagem espera.
    #[serde(default)]
    cenario: Option<String>,
    /// O desenho desse lugar, para pedir junto se ainda não existe.
    #[serde(default)]
    cenarios: Vec<PedidoCenario>,
}

/// POST /historias/{id}/imagem-ia: ✨ Gerar de uma página ou da capa (passa na frente dos lotes).
pub async fn pedir_uma(State(st): State<AppState>, s: Sessao, Path(id): Path<Uuid>, Json(p): Json<PedidoUma>) -> Response {
    if let Err(r) = da_familia(&st, &s, id).await {
        return r;
    }
    let chave = p.chave.filter(|c| !c.trim().is_empty());
    let alvo = match (&chave, p.capa) {
        (_, true) => "capa",
        (Some(_), false) => "pagina",
        (None, false) => return erro_json("Salve a história antes de gerar a imagem."),
    };
    let ja = fila_imagens::da_historia(&st, s.familia_id, id)
        .await
        .into_iter()
        .any(|i| i.ativo() && i.alvo == alvo && (alvo == "capa" || i.chave == chave));
    if ja {
        return erro_json("Esta imagem já está na fila.");
    }
    let chave = if alvo == "capa" { None } else { chave };
    // O desenho do lugar (se falta) entra antes, como pedido avulso próprio.
    for c in cenarios_a_fazer(&st, &s, id, p.cenarios, false).await {
        if let Err(e) = fila_imagens::pedir(&st, s.familia_id, &s.familia_slug, vec![c], AVULSO).await {
            return erro_json(format!("{e:#}"));
        }
    }
    let pedido = pedido_pagina(id, alvo, chave, p.prompt, p.refs, p.cenario.filter(|c| !c.is_empty()));
    match fila_imagens::pedir(&st, s.familia_id, &s.familia_slug, vec![pedido], AVULSO).await {
        Ok(ids) => Json(json!({ "id": ids.first() })).into_response(),
        Err(e) => erro_json(format!("{e:#}")),
    }
}

/// POST /historias/{id}/cenario: desenha (ou desenha de novo) um lugar no estilo desta história.
pub async fn pedir_cenario(State(st): State<AppState>, s: Sessao, Path(id): Path<Uuid>, Json(c): Json<PedidoCenario>) -> Response {
    if let Err(r) = da_familia(&st, &s, id).await {
        return r;
    }
    let Some(pedido) = cenarios_a_fazer(&st, &s, id, vec![c], true).await.pop() else {
        return erro_json("Este desenho já está na fila (ou o lugar não é da família).");
    };
    match fila_imagens::pedir(&st, s.familia_id, &s.familia_slug, vec![pedido], AVULSO).await {
        Ok(ids) => Json(json!({ "id": ids.first() })).into_response(),
        Err(e) => erro_json(format!("{e:#}")),
    }
}

/// POST /historias/{id}/cenario/{slug}/enviar (multipart): usa uma imagem da família como desenho do lugar.
pub async fn enviar_cenario(State(st): State<AppState>, s: Sessao, Path((id, slug)): Path<(Uuid, String)>, mut mp: Multipart) -> Response {
    if let Err(r) = da_familia(&st, &s, id).await {
        return r;
    }
    if !crate::lugares::da_familia(&st, s.familia_id).await.iter().any(|l| l.slug == slug) {
        return erro_json("Lugar não encontrado.");
    }
    let bytes = loop {
        match mp.next_field().await {
            Ok(Some(campo)) if campo.file_name().is_some() => match campo.bytes().await {
                Ok(b) => break b,
                Err(_) => return erro_json("Arquivo grande demais."),
            },
            Ok(Some(_)) => continue,
            Ok(None) => return erro_json("Nenhum arquivo enviado."),
            Err(_) => return erro_json("Envio inválido."),
        }
    };
    let Some((mime, ext)) = crate::midia::tipo_imagem(&bytes) else {
        return erro_json("Só imagens PNG, JPG, WebP ou GIF.");
    };
    let pasta = format!("familias/{}/historias/{id}/midia", s.familia_slug);
    let midia = match crate::midia::salvar(&st, s.familia_id, &pasta, &bytes, mime, ext).await {
        Ok(m) => m,
        Err(e) => return erro_interno(e),
    };
    let r = sqlx::query(
        "INSERT INTO conteudo.cenarios (historia_id, lugar, midia) VALUES ($1, $2, $3)
         ON CONFLICT (historia_id, lugar) DO UPDATE SET midia = $3, criado_em = now()",
    )
    .bind(id)
    .bind(&slug)
    .bind(midia)
    .execute(&st.db)
    .await;
    match r {
        Ok(_) => Json(json!({ "id": midia })).into_response(),
        Err(e) => erro_interno(e.into()),
    }
}

/// POST /historias/{id}/cenario/{slug}/remover: a história volta a usar as fotos do lugar.
pub async fn remover_cenario(State(st): State<AppState>, s: Sessao, Path((id, slug)): Path<(Uuid, String)>) -> Response {
    if let Err(r) = da_familia(&st, &s, id).await {
        return r;
    }
    match sqlx::query("DELETE FROM conteudo.cenarios WHERE historia_id = $1 AND lugar = $2").bind(id).bind(&slug).execute(&st.db).await {
        Ok(_) => Json(json!({ "ok": true })).into_response(),
        Err(e) => erro_interno(e.into()),
    }
}

/// POST /historias/{id}/imagens/parar: tira da fila as páginas do lote que ainda não começaram.
pub async fn parar(State(st): State<AppState>, s: Sessao, Path(id): Path<Uuid>) -> Response {
    if let Err(r) = da_familia(&st, &s, id).await {
        return r;
    }
    match sqlx::query(
        "UPDATE jobs.imagens SET estado = 'cancelado', atualizado_em = now()
          WHERE historia_id = $1 AND familia_id = $2 AND lote IS NOT NULL AND estado IN ('pendente', 'aguardando')",
    )
    .bind(id)
    .bind(s.familia_id)
    .execute(&st.db)
    .await
    {
        Ok(_) => Json(json!({ "ok": true })).into_response(),
        Err(e) => erro_interno(e.into()),
    }
}

/// GET /historias/{id}/imagens: itens na fila (e os que terminaram há pouco) e a fonte da história.
pub async fn estado(State(st): State<AppState>, s: Sessao, Path(id): Path<Uuid>) -> Response {
    if let Err(r) = da_familia(&st, &s, id).await {
        return r;
    }
    let itens = fila_imagens::da_historia(&st, s.familia_id, id).await;
    let fonte: Option<String> = sqlx::query_scalar("SELECT fonte_imagem FROM conteudo.historias WHERE id = $1")
        .bind(id)
        .fetch_optional(&st.db)
        .await
        .ok()
        .flatten()
        .flatten();
    let filas = crate::imagem::filas(&st, s.familia_id).await.ou_padrao("historias::imagens::estado");
    Json(json!({
        "fonte": fonte.filter(|f| filas.contains(f)),
        "filas": filas.iter().map(|f| json!({ "id": f, "nome": crate::imagem::nome_fila(f) })).collect::<Vec<_>>(),
        "itens": itens.iter().map(fila_imagens::Situacao::json).collect::<Vec<_>>(),
        "cenarios": cenarios(&st, id).await,
    }))
    .into_response()
}

#[derive(Deserialize)]
pub struct Fonte {
    fonte: Option<String>,
}

/// POST /historias/{id}/fonte-imagem: troca quem desenha esta história (vale para os próximos pedidos).
pub async fn definir_fonte(State(st): State<AppState>, s: Sessao, Path(id): Path<Uuid>, Json(f): Json<Fonte>) -> Response {
    if let Err(r) = da_familia(&st, &s, id).await {
        return r;
    }
    let filas = crate::imagem::filas(&st, s.familia_id).await.ou_padrao("historias::imagens::definir_fonte");
    let fonte = f.fonte.filter(|x| filas.contains(x));
    match sqlx::query("UPDATE conteudo.historias SET fonte_imagem = $2 WHERE id = $1").bind(id).bind(&fonte).execute(&st.db).await {
        Ok(_) => Json(json!({ "ok": true, "fonte": fonte })).into_response(),
        Err(e) => erro_interno(e.into()),
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn imagem_parada_das_paginas() {
        let c = serde_json::json!({ "paginas": [
            { "chave": "a", "midia": { "id": "6f1f0c4e-0000-4000-8000-000000000001", "tipo": "image/png" } },
            { "chave": "b", "midia": { "id": "6f1f0c4e-0000-4000-8000-000000000002", "tipo": "video/mp4" },
              "imagem": { "id": "6f1f0c4e-0000-4000-8000-000000000003", "tipo": "image/jpeg" } },
            { "chave": "c", "midia": { "id": "6f1f0c4e-0000-4000-8000-000000000004", "tipo": "video/mp4" } },
            { "midia": { "id": "6f1f0c4e-0000-4000-8000-000000000005", "tipo": "image/png" } }
        ] });
        let v = super::imagens_das_paginas(&c);
        let chaves: Vec<&str> = v.iter().map(|(c, _)| c.as_str()).collect();
        assert_eq!(chaves, vec!["a", "b"]);
        assert_eq!(v[1].1.to_string(), "6f1f0c4e-0000-4000-8000-000000000003");
    }
}
