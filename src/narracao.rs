//! Rotas de voz e narração: prévia, voz de personagem/narrador, áudio por bloco e narração da história.

use axum::{
    extract::{Path, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::historias::Gravacao;
use crate::{
    auth::Sessao,
    historias::Conteudo,
    jobs,
    tts::{self, Voz},
    web::erro_interno,
    AppState,
};
use crate::web::erro_json as erro;


fn audio_json(a: &tts::Audio) -> Value {
    json!({ "audio": format!("/midia/{}", a.arquivo), "duracao": a.duracao, "palavras": a.palavras })
}

/// GET /vozes: o catálogo de vozes da família (`vozes::catalogo`) + as vozes atuais do narrador e dos personagens.
pub async fn vozes(State(st): State<AppState>, s: Sessao) -> Response {
    let c = crate::vozes::catalogo(&st, s.familia_id, true).await;
    match tts::vozes_da_familia(&st, s.familia_id).await {
        Ok(v) => Json(json!({
            "catalogo": c.json(),
            "eleven_erro": c.eleven_erro,
            "narrador": v.narrador,
            "personagens": v.personagens.into_iter().map(|(s, v)| json!({ "slug": s, "voz": v })).collect::<Vec<_>>(),
        }))
        .into_response(),
        Err(e) => erro_interno(e),
    }
}

#[derive(Deserialize)]
pub struct PedidoPrevia {
    voz: Voz,
    #[serde(default)]
    texto: String,
    /// ▶ de exemplo: frase fixa; voz paga só toca o exemplo guardado (não gera, não paga).
    #[serde(default)]
    exemplo: bool,
}

/// POST /tts/previa: gera (ou pega do cache) um áudio curto para ouvir a voz.
pub async fn previa(State(st): State<AppState>, s: Sessao, Json(p): Json<PedidoPrevia>) -> Response {
    let voz = p.voz.validada();
    if p.exemplo && crate::exemplos::paga(&voz) {
        return match crate::exemplos::tocar(&st, s.familia_id, &voz).await {
            Ok(j) => Json(j).into_response(),
            Err(e) => erro(e),
        };
    }
    let texto: String = if p.exemplo { crate::exemplos::TEXTO.into() } else { p.texto.trim().chars().take(300).collect() };
    if texto.is_empty() {
        return erro("Escreva um texto para ouvir.");
    }
    match tts::sintetizar(&st, s.familia_id, &s.familia_slug, &texto, &voz).await {
        Ok(a) => Json(audio_json(&a)).into_response(),
        Err(e) => {
            tracing::warn!("prévia de voz falhou: {e:#}");
            erro("Não consegui gerar a voz agora. Tente de novo.")
        }
    }
}

#[derive(Deserialize)]
pub struct PedidoVoz {
    /// null = volta para a voz padrão
    voz: Option<Voz>,
}

/// POST /personagens/{slug}/voz
pub async fn salvar_voz_personagem(
    State(st): State<AppState>,
    s: Sessao,
    Path(slug): Path<String>,
    Json(p): Json<PedidoVoz>,
) -> Response {
    let valor = p.voz.map(|v| json!(v.validada())).unwrap_or(json!({}));
    let r = sqlx::query("UPDATE conteudo.personagens SET voz_padrao = $3, atualizado_em = now() WHERE familia_id = $1 AND slug = $2")
        .bind(s.familia_id)
        .bind(&slug)
        .bind(valor)
        .execute(&st.db)
        .await;
    match r {
        Ok(_) => Json(json!({ "ok": true })).into_response(),
        Err(e) => erro_interno(e.into()),
    }
}

/// GET /personagens/{slug}/vozes-extras: as vozes extras do personagem + as línguas oferecidas.
pub async fn vozes_extras(State(st): State<AppState>, s: Sessao, Path(slug): Path<String>) -> Response {
    let v: Option<Value> = match sqlx::query_scalar("SELECT vozes_extras FROM conteudo.personagens WHERE familia_id = $1 AND slug = $2")
        .bind(s.familia_id)
        .bind(&slug)
        .fetch_optional(&st.db)
        .await
    {
        Ok(v) => v,
        Err(e) => return erro_interno(e.into()),
    };
    let Some(v) = v else { return StatusCode::NOT_FOUND.into_response() };
    Json(json!({
        "vozes_extras": v,
        "linguas": tts::LINGUAS.iter().map(|(n, f)| json!({ "nome": n, "exemplo": f })).collect::<Vec<_>>(),
    }))
    .into_response()
}

/// POST /personagens/{slug}/vozes-extras: grava a lista inteira ([{nome, lingua, voz}]).
pub async fn salvar_vozes_extras(
    State(st): State<AppState>,
    s: Sessao,
    Path(slug): Path<String>,
    Json(lista): Json<Vec<tts::VozExtra>>,
) -> Response {
    let mut limpas: Vec<tts::VozExtra> = Vec::new();
    for mut e in lista.into_iter().take(10) {
        e.nome = e.nome.trim().chars().take(40).collect();
        e.slug = crate::util::slug(&e.nome);
        if e.slug.is_empty() {
            return erro("Dê um nome para cada voz (ex.: Inglês).");
        }
        if limpas.iter().any(|x| x.slug == e.slug) {
            return erro("Duas vozes com o mesmo nome.");
        }
        if !tts::LINGUAS.iter().any(|(n, _)| *n == e.lingua) {
            e.lingua = "Português".into();
        }
        e.voz = e.voz.validada();
        limpas.push(e);
    }
    let r = sqlx::query("UPDATE conteudo.personagens SET vozes_extras = $3, atualizado_em = now() WHERE familia_id = $1 AND slug = $2")
        .bind(s.familia_id)
        .bind(&slug)
        .bind(json!(limpas))
        .execute(&st.db)
        .await;
    match r {
        Ok(_) => Json(json!({ "ok": true, "vozes_extras": limpas })).into_response(),
        Err(e) => erro_interno(e.into()),
    }
}

/// POST /familia/narrador
pub async fn salvar_narrador(State(st): State<AppState>, s: Sessao, Json(p): Json<PedidoVoz>) -> Response {
    let r = match p.voz {
        Some(v) => {
            sqlx::query("UPDATE acesso.familias SET config = jsonb_set(config, '{narrador}', $2) WHERE id = $1")
                .bind(s.familia_id)
                .bind(json!(v.validada()))
                .execute(&st.db)
                .await
        }
        None => {
            sqlx::query("UPDATE acesso.familias SET config = config - 'narrador' WHERE id = $1")
                .bind(s.familia_id)
                .execute(&st.db)
                .await
        }
    };
    match r {
        Ok(_) => Json(json!({ "ok": true })).into_response(),
        Err(e) => erro_interno(e.into()),
    }
}

#[derive(Deserialize)]
pub struct PedidoBloco {
    quem: String,
    texto: String,
    /// Gerar de novo mesmo já tendo áudio guardado (só a família dona da história).
    #[serde(default)]
    de_novo: bool,
}

/// POST /historias/{id}/bloco-audio: ouvir um bloco no editor (ou, com `de_novo`, narrar a fala outra vez).
pub async fn audio_bloco(
    State(st): State<AppState>,
    s: Sessao,
    Path(id): Path<Uuid>,
    Json(p): Json<PedidoBloco>,
) -> Response {
    if p.texto.trim().is_empty() {
        return erro("Bloco vazio.");
    }
    if !crate::partilha::pode_ler_historia(&st, s.familia_id, id).await {
        return StatusCode::NOT_FOUND.into_response();
    }
    let (narracao, conteudo): (String, Value) = match sqlx::query_as("SELECT narracao, conteudo FROM conteudo.historias WHERE id = $1")
        .bind(id)
        .fetch_one(&st.db)
        .await
    {
        Ok(n) => n,
        Err(e) => return erro_interno(e.into()),
    };
    // Só narrador: a voz do narrador desta história (ou a da família).
    let narrador = serde_json::from_value::<Conteudo>(conteudo).unwrap_or_default().chave_narrador();
    let quem = if narracao == "narrador" { narrador.as_str() } else { p.quem.as_str() };
    let voz = match crate::player::voz_para(&st, Some(s.familia_id), id, quem).await {
        Ok(v) => v,
        Err(e) => return erro_interno(e),
    };
    let de_novo = p.de_novo && matches!(crate::web::historia_da_familia(&st, s.familia_id, id).await, Ok(true));
    let r = if de_novo {
        tts::regerar(&st, s.familia_id, &s.familia_slug, &p.texto, &voz).await
    } else {
        tts::sintetizar(&st, s.familia_id, &s.familia_slug, &p.texto, &voz).await
    };
    match r {
        Ok(a) => Json(audio_json(&a)).into_response(),
        Err(e) => {
            tracing::warn!("áudio do bloco falhou: {e:#}");
            erro("Não consegui gerar a voz agora. Tente de novo.")
        }
    }
}

#[derive(sqlx::FromRow)]
struct HistoriaNarrar {
    familia_id: Uuid,
    familia_slug: String,
    narracao: String,
    conteudo: Value,
}

async fn carregar(st: &AppState, id: Uuid) -> anyhow::Result<HistoriaNarrar> {
    Ok(sqlx::query_as::<_, HistoriaNarrar>(
        "SELECT h.familia_id, f.slug AS familia_slug, h.narracao, h.conteudo
           FROM conteudo.historias h JOIN acesso.familias f ON f.id = h.familia_id WHERE h.id = $1",
    )
    .bind(id)
    .fetch_one(&st.db)
    .await?)
}

/// Lista (página, bloco, quem, texto, voz gravada) dos blocos com texto.
fn blocos(h: &HistoriaNarrar) -> Vec<(usize, usize, String, String, Option<Gravacao>)> {
    let c: Conteudo = serde_json::from_value(h.conteudo.clone()).unwrap_or_default();
    let mut v = Vec::new();
    for (pi, p) in c.paginas.iter().enumerate() {
        for (bi, b) in p.blocos.iter().enumerate() {
            if !b.texto.trim().is_empty() {
                let quem = if h.narracao == "narrador" { c.chave_narrador() } else { c.chave_voz(b) };
                v.push((pi, bi, quem, b.texto.clone(), b.gravacao.clone()));
            }
        }
    }
    v
}

/// Trechos que falharam, por voz (quem fala), com o primeiro motivo de cada uma: vai para o erro do job.
#[derive(Default)]
struct Falhas {
    total: usize,
    por_quem: Vec<(String, usize, String)>,
}

impl Falhas {
    fn somar(&mut self, quem: &str, erro: &str) {
        self.total += 1;
        match self.por_quem.iter_mut().find(|(q, _, _)| q == quem) {
            Some(x) => x.1 += 1,
            None => self.por_quem.push((quem.to_string(), 1, erro.chars().take(160).collect())),
        }
    }

    fn mensagem(&self) -> Option<String> {
        (self.total > 0).then(|| {
            let detalhes: Vec<String> = self.por_quem.iter().map(|(q, n, e)| format!("{q} ({n}): {e}")).collect();
            format!("{} trecho(s) não foram gerados — {}", self.total, detalhes.join(" | "))
        })
    }
}

/// Job: gera o áudio de todos os blocos (o que já está no cache é reaproveitado).
pub async fn executar_narracao(st: &AppState, payload: &Value) -> anyhow::Result<()> {
    let id: Uuid = payload["historia_id"].as_str().unwrap_or_default().parse()?;
    let h = carregar(st, id).await?;
    let vozes = tts::vozes_da_familia(st, h.familia_id).await?;
    let mut falhas = Falhas::default();
    // Fala com voz gravada não precisa da voz automática.
    for (_, _, quem, texto, _) in blocos(&h).into_iter().filter(|b| b.4.is_none()) {
        if let Err(e) = tts::sintetizar(st, h.familia_id, &h.familia_slug, &texto, &vozes.de(&quem)).await {
            tracing::warn!("narração: bloco de {quem} falhou: {e:#}");
            falhas.somar(&quem, &format!("{e:#}"));
        }
    }
    if let Some(msg) = falhas.mensagem() {
        anyhow::bail!("{msg}; tente de novo");
    }
    sqlx::query("UPDATE conteudo.historias SET estado = 'narracao', atualizado_em = now() WHERE id = $1 AND estado <> 'pronta'")
        .bind(id)
        .execute(&st.db)
        .await?;
    Ok(())
}

/// Job: gera o áudio de todos os trechos com as vozes genéricas (as do link público).
pub async fn executar_narracao_publica(st: &AppState, payload: &Value) -> anyhow::Result<()> {
    let id: Uuid = payload["historia_id"].as_str().unwrap_or_default().parse()?;
    let h = carregar(st, id).await?;
    let tipos: Vec<(String, String)> = sqlx::query_as("SELECT slug, tipo FROM conteudo.personagens WHERE familia_id = $1")
        .bind(h.familia_id)
        .fetch_all(&st.db)
        .await?;
    let mut falhas = Falhas::default();
    for (_, _, quem, texto, _) in blocos(&h).into_iter().filter(|b| b.4.is_none()) {
        let tipo = tipos.iter().find(|(s, _)| s == tts::separar(&quem).0).map(|(_, t)| t.as_str()).unwrap_or("");
        if let Err(e) = tts::sintetizar(st, h.familia_id, &h.familia_slug, &texto, &tts::voz_generica(&quem, tipo)).await {
            tracing::warn!("narração pública: trecho de {quem} falhou: {e:#}");
            falhas.somar(&quem, &format!("{e:#}"));
        }
    }
    if let Some(msg) = falhas.mensagem() {
        anyhow::bail!("{msg}");
    }
    Ok(())
}

/// POST /historias/{id}/narrar
pub async fn narrar(State(st): State<AppState>, s: Sessao, Path(id): Path<Uuid>) -> Response {
    let ok = crate::web::historia_da_familia(&st, s.familia_id, id).await;
    match ok {
        Ok(true) => {}
        Ok(false) => return StatusCode::NOT_FOUND.into_response(),
        Err(e) => return erro_interno(e.into()),
    }
    match jobs::enfileirar(&st, "gerar_narracao", s.familia_id, json!({ "historia_id": id })).await {
        Ok(_) => Json(json!({ "ok": true })).into_response(),
        Err(e) => erro_interno(e),
    }
}

/// GET /historias/{id}/narracao: quais blocos já têm áudio (com a voz atual) + estado do job.
pub async fn estado(State(st): State<AppState>, s: Sessao, Path(id): Path<Uuid>) -> Response {
    let h = match carregar(&st, id).await {
        Ok(h) if h.familia_id == s.familia_id => h,
        Ok(_) => return StatusCode::NOT_FOUND.into_response(),
        Err(e) => return erro_interno(e),
    };
    let vozes = match tts::vozes_da_familia(&st, h.familia_id).await {
        Ok(v) => v,
        Err(e) => return erro_interno(e),
    };
    let mut itens = Vec::new();
    let mut prontos = 0;
    let lista = blocos(&h);
    for (pi, bi, quem, texto, gravacao) in &lista {
        if let Some(g) = gravacao {
            prontos += 1;
            let audio = json!({ "audio": format!("/midia/{}", g.id), "duracao": g.duracao, "palavras": tts::palavras_estimadas(texto, g.duracao) });
            itens.push(json!({ "pagina": pi, "bloco": bi, "quem": quem, "texto": texto.trim(), "gravada": true, "audio": audio }));
            continue;
        }
        let a = match tts::no_cache(&st, h.familia_id, texto, &vozes.de(quem)).await {
            Ok(a) => a,
            Err(e) => return erro_interno(e),
        };
        if a.is_some() {
            prontos += 1;
        }
        itens.push(json!({ "pagina": pi, "bloco": bi, "quem": quem, "texto": texto.trim(), "audio": a.as_ref().map(audio_json) }));
    }
    let job: Option<(String, Option<String>)> = sqlx::query_as(
        "SELECT estado, erro FROM jobs.fila WHERE tipo = 'gerar_narracao' AND payload->>'historia_id' = $1
          ORDER BY id DESC LIMIT 1",
    )
    .bind(id.to_string())
    .fetch_optional(&st.db)
    .await
    .unwrap_or(None);
    Json(json!({
        "total": lista.len(),
        "prontos": prontos,
        "job": job.as_ref().map(|(e, _)| e.clone()),
        "erro": job.and_then(|(_, e)| e),
        "blocos": itens,
    }))
    .into_response()
}

/// Duração máxima de uma fala gravada (segundos).
const MAX_GRAVACAO_S: f32 = 120.0;
/// Duração máxima de um áudio pronto enviado para a fala (uma musiquinha), em segundos.
const MAX_ENVIADO_S: f32 = 240.0;

/// Filtros e formato do mp3 da fala. Gravação: mono, sem o silêncio do começo (o tempo de apertar o botão).
/// Arquivo enviado (música): estéreo e com mais qualidade, inteiro. Nos dois o volume fica parecido com o das vozes.
fn args_do_audio(enviado: bool) -> [&'static str; 10] {
    if enviado {
        ["-vn", "-ac", "2", "-ar", "44100", "-af", "loudnorm=I=-16:TP=-1.5", "-c:a", "libmp3lame", "-b:a"]
    } else {
        ["-vn", "-ac", "1", "-ar", "44100", "-af", "silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.15,loudnorm=I=-16:TP=-1.5", "-c:a", "libmp3lame", "-b:a"]
    }
}

/// POST /historias/{id}/gravacao — a família grava a própria voz para uma fala (multipart "arquivo",
/// o que o navegador gravou: webm/ogg/mp4) ou, com o campo "enviado", manda um áudio pronto (mp3, wav, m4a...:
/// uma musiquinha feita fora). Vira mp3 com volume ajustado (ver `args_do_audio`).
pub async fn gravar(State(st): State<AppState>, s: Sessao, Path(id): Path<Uuid>, mut multipart: axum::extract::Multipart) -> Response {
    match crate::web::historia_da_familia(&st, s.familia_id, id).await {
        Ok(true) => {}
        Ok(false) => return StatusCode::NOT_FOUND.into_response(),
        Err(e) => return erro_interno(e.into()),
    }
    let mut bytes = None;
    let mut enviado = false;
    while let Ok(Some(campo)) = multipart.next_field().await {
        if campo.name() == Some("enviado") {
            enviado = true;
        } else if campo.name() == Some("arquivo") {
            match campo.bytes().await {
                Ok(b) => bytes = Some(b),
                Err(_) => return crate::web::erro_json("A gravação não chegou inteira. Tente de novo."),
            }
        }
    }
    let Some(bytes) = bytes.filter(|b| !b.is_empty()) else {
        return crate::web::erro_json(if enviado { "O arquivo está vazio." } else { "Gravação vazia." });
    };
    if bytes.len() > crate::midia::LIMITE_BYTES {
        return crate::web::erro_json(if enviado { "Arquivo grande demais (o limite é 25 MB)." } else { "Gravação grande demais." });
    }
    match converter_gravacao(&st, s.familia_id, &bytes, enviado).await {
        Ok(g) => Json(json!(g)).into_response(),
        Err(e) => {
            tracing::warn!("gravação: {e:#}");
            crate::web::erro_json(format!("Não consegui usar {}: {e}", if enviado { "o áudio" } else { "a gravação" }))
        }
    }
}

async fn converter_gravacao(st: &AppState, familia_id: Uuid, bytes: &[u8], enviado: bool) -> anyhow::Result<Gravacao> {
    use anyhow::Context;
    let tmp = std::env::temp_dir();
    let nome = Uuid::new_v4();
    let entrada = tmp.join(format!("grav-{nome}.in"));
    let saida = tmp.join(format!("grav-{nome}.mp3"));
    tokio::fs::write(&entrada, bytes).await?;
    let r = async {
        let out = tokio::process::Command::new("ffmpeg")
            .args(["-hide_banner", "-loglevel", "error", "-y", "-i"])
            .arg(&entrada)
            .args(args_do_audio(enviado))
            .arg(if enviado { "160k" } else { "96k" })
            .arg(&saida)
            .kill_on_drop(true)
            .output();
        let out = tokio::time::timeout(std::time::Duration::from_secs(60), out).await.context("demorou demais")??;
        if !out.status.success() {
            anyhow::bail!("o arquivo de áudio não abriu");
        }
        let dur = tts::duracao_arquivo(&saida).await.unwrap_or(0.0);
        if dur < 0.3 {
            anyhow::bail!("não deu para ouvir nada");
        }
        if dur > if enviado { MAX_ENVIADO_S } else { MAX_GRAVACAO_S } {
            anyhow::bail!("passou de {} minutos", if enviado { 4 } else { 2 });
        }
        let mp3 = tokio::fs::read(&saida).await?;
        let slug: String = sqlx::query_scalar("SELECT slug FROM acesso.familias WHERE id = $1").bind(familia_id).fetch_one(&st.db).await?;
        let id = crate::midia::salvar(st, familia_id, &format!("familias/{slug}/gravacoes"), &mp3, "audio/mpeg", "mp3").await?;
        anyhow::Ok(Gravacao { id, duracao: (dur * 100.0).round() / 100.0, enviado })
    }
    .await;
    let _ = tokio::fs::remove_file(&entrada).await;
    let _ = tokio::fs::remove_file(&saida).await;
    r
}

#[cfg(test)]
mod tests {
    #[test]
    fn falhas_por_voz_com_motivo() {
        let mut f = super::Falhas::default();
        assert!(f.mensagem().is_none());
        f.somar("ricardo", "voz clonada: 503");
        f.somar("ricardo", "outro");
        f.somar("narrador", "timeout");
        assert_eq!(f.mensagem().unwrap(), "3 trecho(s) não foram gerados — ricardo (2): voz clonada: 503 | narrador (1): timeout");
    }
}
