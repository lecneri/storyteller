//! Animação das páginas pelo Seedance (BytePlus ModelArk): a imagem da página vira o primeiro quadro de um
//! vídeo curto, sem som (a narração e a música são as do app).
//!
//! API: POST {base}/contents/generations/tasks cria a tarefa (devolve `id`); GET {base}/contents/generations/tasks/{id}
//! devolve `status` e, pronta, `content.video_url` (vale 24 h). O id da tarefa fica em jobs.imagens.tarefa_externa:
//! se o app reiniciar no meio, continua a mesma tarefa em vez de pagar outra.

use std::time::Duration;

use anyhow::Context;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{segredos, util::OuPadrao, AppState};

/// Fila (trabalhador) dos vídeos: separada das imagens, para um vídeo demorado não segurar os desenhos.
pub const FILA: &str = "seedance";

const BASE_PADRAO: &str = "https://ark.ap-southeast.bytepluses.com/api/v3";
const MODELO_PADRAO: &str = "dreamina-seedance-2-0-fast-260128";
/// Quanto esperar um vídeo ficar pronto antes de desistir.
const ESPERA_MAXIMA: Duration = Duration::from_secs(20 * 60);

pub struct Ajustes {
    pub modelo: String,
    pub resolucao: String,
    pub duracao: u32,
    /// Preço aproximado por segundo (US$), só para avisar antes de pedir.
    pub preco_segundo: f64,
}

/// Modelo, resolução, duração e preço (Sistema → Configurações), com padrões baratos.
pub fn ajustes() -> Ajustes {
    let resolucao = crate::config::get_ou("SEEDANCE_RESOLUCAO", "480p");
    Ajustes {
        modelo: crate::config::get_ou("SEEDANCE_MODELO", MODELO_PADRAO),
        resolucao: if ["480p", "720p", "1080p"].contains(&resolucao.as_str()) { resolucao } else { "480p".into() },
        duracao: crate::config::get_ou("SEEDANCE_DURACAO", "5").parse::<u32>().unwrap_or(5).clamp(4, 12),
        preco_segundo: crate::config::get_ou("SEEDANCE_PRECO_SEGUNDO", "0.07").replace(',', ".").parse().unwrap_or(0.07),
    }
}

/// Motores de animação, para o editor: id (= fila), nome, segundos, resolução, preço e se a família tem a chave.
pub async fn motores(st: &AppState, familia: Uuid) -> Vec<Value> {
    let omni = crate::omni::ajustes();
    let seed = ajustes();
    vec![
        json!({ "id": crate::omni::FILA, "nome": "Gemini Omni", "segundos": omni.duracao, "resolucao": omni.resolucao,
                "preco_segundo": omni.preco_segundo, "disponivel": crate::voz_gemini::chave(st, familia).await.is_some() }),
        json!({ "id": FILA, "nome": "Seedance", "segundos": seed.duracao, "resolucao": seed.resolucao,
                "preco_segundo": seed.preco_segundo, "disponivel": chave(st, familia).await.is_some() }),
    ]
}

/// Chave do Seedance da família (Família → Chaves). Vídeo é sempre pago: só com chave da própria família.
pub async fn chave(st: &AppState, familia: Uuid) -> Option<String> {
    let c: Option<Vec<u8>> = sqlx::query_scalar("SELECT cifrada FROM ia.chaves WHERE provedor = 'seedance' AND familia_id = $1")
        .bind(familia)
        .fetch_optional(&st.db)
        .await
        .ou_padrao("seedance::chave");
    c.and_then(|c| segredos::decifrar(&c).ok())
}

/// O pedido de criação: texto (o movimento) + a imagem da página como primeiro quadro, sem som e sem marca d'água.
pub fn corpo_pedido(a: &Ajustes, prompt: &str, mime: &str, imagem: &[u8]) -> Value {
    json!({
        "model": a.modelo,
        "content": [
            { "type": "text", "text": prompt },
            { "type": "image_url", "image_url": { "url": format!("data:{mime};base64,{}", STANDARD.encode(imagem)) }, "role": "first_frame" }
        ],
        "ratio": "adaptive",
        "resolution": a.resolucao,
        "duration": a.duracao,
        "generate_audio": false,
        "watermark": false
    })
}

/// Situação da tarefa pela resposta do GET.
#[derive(Debug, PartialEq)]
pub enum Situacao {
    Pronta(String),
    Falhou(String),
    Esperando,
}

pub fn situacao(j: &Value) -> Situacao {
    match j["status"].as_str().unwrap_or_default() {
        "succeeded" => match j["content"]["video_url"].as_str() {
            Some(u) => Situacao::Pronta(u.to_string()),
            None => Situacao::Falhou("o Seedance terminou sem o vídeo".into()),
        },
        s @ ("failed" | "cancelled" | "expired") => {
            let msg = j["error"]["message"].as_str().or(j["error"]["code"].as_str()).unwrap_or(s);
            Situacao::Falhou(format!("Seedance: {msg}"))
        }
        _ => Situacao::Esperando,
    }
}

fn base() -> String {
    crate::config::get_ou("SEEDANCE_URL", BASE_PADRAO).trim_end_matches('/').to_string()
}

fn http() -> reqwest::Client {
    reqwest::Client::builder().timeout(Duration::from_secs(120)).build().unwrap_or_default()
}

fn erro_da_api(status: reqwest::StatusCode, j: &Value) -> anyhow::Error {
    let msg = j["error"]["message"].as_str().or(j["error"]["code"].as_str()).unwrap_or("sem detalhe");
    anyhow::anyhow!("Seedance {status}: {}", msg.chars().take(300).collect::<String>())
}

/// Gera o vídeo de uma página e devolve os bytes (mp4). `item` é o id em jobs.imagens (guarda o id da tarefa).
pub async fn animar(st: &AppState, familia: Uuid, item: i64, prompt: &str, imagem: Uuid) -> anyhow::Result<Vec<u8>> {
    let chave = chave(st, familia).await.context("a família não tem chave do Seedance (Família → Chaves)")?;
    let http = http();
    let tarefa: Option<String> = sqlx::query_scalar("SELECT tarefa_externa FROM jobs.imagens WHERE id = $1")
        .bind(item)
        .fetch_one(&st.db)
        .await?;
    let tarefa = match tarefa {
        Some(t) => t,
        None => {
            let refs = crate::imagem::carregar_refs(st, familia, &[imagem]).await;
            let r = refs.first().context("a página não tem imagem para animar")?;
            let corpo = corpo_pedido(&ajustes(), prompt, &r.mime, &r.bytes);
            let resp = http.post(format!("{}/contents/generations/tasks", base())).bearer_auth(&chave).json(&corpo).send().await?;
            let status = resp.status();
            let j: Value = resp.json().await.ou_padrao("seedance::animar");
            if !status.is_success() {
                return Err(erro_da_api(status, &j));
            }
            let id = j["id"].as_str().context("o Seedance não devolveu o id da tarefa")?.to_string();
            sqlx::query("UPDATE jobs.imagens SET tarefa_externa = $2, atualizado_em = now() WHERE id = $1")
                .bind(item)
                .bind(&id)
                .execute(&st.db)
                .await?;
            tracing::info!("seedance: tarefa {id} criada para o item {item}");
            id
        }
    };
    let inicio = std::time::Instant::now();
    loop {
        tokio::time::sleep(Duration::from_secs(10)).await;
        let resp = http.get(format!("{}/contents/generations/tasks/{tarefa}", base())).bearer_auth(&chave).send().await;
        let Ok(resp) = resp else {
            // Rede: tenta de novo na próxima volta.
            if inicio.elapsed() > ESPERA_MAXIMA {
                anyhow::bail!("o Seedance não respondeu em 20 minutos");
            }
            continue;
        };
        let status = resp.status();
        let j: Value = resp.json().await.ou_padrao("seedance::animar");
        if status.as_u16() == 404 {
            anyhow::bail!("a tarefa do Seedance não existe mais (vencida)");
        }
        if !status.is_success() && !status.is_server_error() && status.as_u16() != 429 {
            return Err(erro_da_api(status, &j));
        }
        match situacao(&j) {
            Situacao::Pronta(url) => {
                let bytes = http.get(&url).timeout(Duration::from_secs(300)).send().await?.error_for_status()?.bytes().await?;
                return Ok(bytes.to_vec());
            }
            Situacao::Falhou(msg) => anyhow::bail!(msg),
            Situacao::Esperando if inicio.elapsed() > ESPERA_MAXIMA => anyhow::bail!("o vídeo não ficou pronto em 20 minutos"),
            Situacao::Esperando => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pedido_com_primeiro_quadro_sem_som() {
        let a = Ajustes { modelo: "m".into(), resolucao: "480p".into(), duracao: 5, preco_segundo: 0.07 };
        let j = corpo_pedido(&a, "o menino acena", "image/png", b"abc");
        assert_eq!(j["content"][1]["image_url"]["url"], "data:image/png;base64,YWJj");
        assert_eq!(j["content"][1]["role"], "first_frame");
        assert_eq!(j["generate_audio"], false);
        assert_eq!(j["watermark"], false);
        assert_eq!(j["duration"], 5);
        assert_eq!(j["resolution"], "480p");
    }

    #[test]
    fn situacao_da_tarefa() {
        assert_eq!(situacao(&json!({ "status": "running" })), Situacao::Esperando);
        assert_eq!(situacao(&json!({ "status": "queued" })), Situacao::Esperando);
        assert_eq!(
            situacao(&json!({ "status": "succeeded", "content": { "video_url": "https://x/v.mp4" } })),
            Situacao::Pronta("https://x/v.mp4".into())
        );
        assert_eq!(
            situacao(&json!({ "status": "failed", "error": { "code": "X", "message": "imagem recusada" } })),
            Situacao::Falhou("Seedance: imagem recusada".into())
        );
        assert!(matches!(situacao(&json!({ "status": "succeeded", "content": {} })), Situacao::Falhou(_)));
    }
}
