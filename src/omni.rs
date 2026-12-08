//! Animação das páginas pelo Gemini Omni Flash (API do Gemini, chave paga da família ou do sistema).
//! Substitui o Veo 3.1 Lite, desligado na API do Gemini em 22/10/2026.
//!
//! API (Interactions): POST {base}/interactions?key=… com a imagem (base64) e o texto; a resposta já traz o
//! vídeo em base64 (passo `model_output`, conteúdo `video`). O vídeo vem com som: o som é tirado aqui
//! (a narração e a música são as do app). Pedido síncrono: se o app reiniciar no meio, o pedido é refeito.

use std::time::Duration;

use anyhow::Context;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{util::OuPadrao, AppState};

/// Fila (trabalhador) dos vídeos do Omni.
pub const FILA: &str = "omni";

const BASE: &str = "https://generativelanguage.googleapis.com/v1beta";
const MODELO_PADRAO: &str = "gemini-omni-1.2-flash";

pub struct Ajustes {
    pub modelo: String,
    pub resolucao: String,
    pub duracao: u32,
    pub preco_segundo: f64,
}

/// Preço por segundo (US$) pela resolução: US$ 12 por milhão de tokens de saída; 720p = 5.792 tokens/s.
fn preco(resolucao: &str) -> f64 {
    let tokens = match resolucao {
        "360p" => 1931.0,
        "1080p" => 8688.0,
        _ => 5792.0,
    };
    tokens * 12.0 / 1_000_000.0
}

pub fn ajustes() -> Ajustes {
    let r = crate::config::get_ou("OMNI_RESOLUCAO", "720p");
    let resolucao = if ["360p", "720p", "1080p"].contains(&r.as_str()) { r } else { "720p".into() };
    Ajustes {
        modelo: crate::config::get_ou("OMNI_MODELO", MODELO_PADRAO),
        preco_segundo: preco(&resolucao),
        resolucao,
        duracao: crate::config::get_ou("OMNI_DURACAO", "5").parse::<u32>().unwrap_or(5).clamp(3, 15),
    }
}

/// O pedido: a imagem primeiro (vira o primeiro quadro, pelo texto), depois o movimento. Vídeo em pé (9:16).
pub fn corpo_pedido(a: &Ajustes, prompt: &str, mime: &str, imagem: &[u8]) -> Value {
    let texto = format!(
        "Use the attached illustration as the exact first frame of the video and keep its art style and characters. \
         No text, no subtitles, no music.\n{prompt}"
    );
    json!({
        "model": a.modelo,
        "input": [
            { "type": "image", "data": STANDARD.encode(imagem), "mime_type": mime },
            { "type": "text", "text": texto }
        ],
        "response_format": { "type": "video", "duration": format!("{}s", a.duracao), "aspect_ratio": "9:16", "resolution": a.resolucao }
    })
}

/// O vídeo (bytes) da resposta: passo `model_output`, conteúdo `video`, campo `data` (base64).
pub fn video_da_resposta(j: &Value) -> anyhow::Result<Vec<u8>> {
    let dados = j["steps"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|s| s["type"] == "model_output")
        .flat_map(|s| s["content"].as_array().into_iter().flatten())
        .find(|c| c["type"] == "video")
        .and_then(|c| c["data"].as_str());
    let Some(dados) = dados else {
        let status = j["status"].as_str().unwrap_or("?");
        let texto: String = j["steps"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|s| s["type"] == "model_output")
            .flat_map(|s| s["content"].as_array().into_iter().flatten())
            .filter_map(|c| c["text"].as_str())
            .collect::<Vec<_>>()
            .join(" ");
        anyhow::bail!("o Omni não devolveu vídeo (status {status}){}", if texto.is_empty() { String::new() } else { format!(": {}", texto.chars().take(200).collect::<String>()) });
    };
    STANDARD.decode(dados).context("vídeo do Omni em base64 inválido")
}

/// Tira o som do mp4 (copia o vídeo, sem recodificar).
async fn sem_som(video: &[u8]) -> anyhow::Result<Vec<u8>> {
    let dir = std::env::temp_dir();
    let id = Uuid::new_v4();
    let (ent, sai) = (dir.join(format!("omni-{id}.mp4")), dir.join(format!("omni-{id}-mudo.mp4")));
    tokio::fs::write(&ent, video).await?;
    let r = tokio::process::Command::new("ffmpeg")
        .args(["-y", "-loglevel", "error", "-i"])
        .arg(&ent)
        .args(["-an", "-c:v", "copy", "-movflags", "+faststart"])
        .arg(&sai)
        .kill_on_drop(true)
        .output()
        .await;
    let _ = tokio::fs::remove_file(&ent).await;
    let saida = r?;
    if !saida.status.success() {
        let _ = tokio::fs::remove_file(&sai).await;
        anyhow::bail!("ffmpeg: {}", String::from_utf8_lossy(&saida.stderr).trim());
    }
    let bytes = tokio::fs::read(&sai).await;
    let _ = tokio::fs::remove_file(&sai).await;
    Ok(bytes?)
}

/// Gera o vídeo de uma página (mp4 sem som).
pub async fn animar(st: &AppState, familia: Uuid, prompt: &str, imagem: Uuid) -> anyhow::Result<Vec<u8>> {
    let chave = crate::voz_gemini::chave(st, familia).await.context("sem chave do Gemini (Família → Chaves)")?;
    let refs = crate::imagem::carregar_refs(st, familia, &[imagem]).await;
    let r = refs.first().context("a página não tem imagem para animar")?;
    let corpo = corpo_pedido(&ajustes(), prompt, &r.mime, &r.bytes);
    let http = reqwest::Client::builder().timeout(Duration::from_secs(15 * 60)).build().unwrap_or_default();
    let resp = http.post(format!("{BASE}/interactions")).query(&[("key", chave.as_str())]).json(&corpo).send().await;
    // Sem o endereço no erro: ele leva a chave.
    let resp = resp.map_err(|e| anyhow::anyhow!("Omni: falha de rede ({})", if e.is_timeout() { "demorou demais" } else { "sem resposta" }))?;
    let status = resp.status();
    let j: Value = resp.json().await.ou_padrao("omni::animar");
    if !status.is_success() {
        // O erro vem como objeto ou dentro de uma lista ([{ "error": … }]).
        let e = if j.is_array() { &j[0]["error"] } else { &j["error"] };
        let msg: String = e["message"].as_str().unwrap_or("sem detalhe").chars().take(300).collect();
        if msg.contains("spending cap") || msg.contains("spend cap") {
            anyhow::bail!("o Google pausou: chegou no limite de gasto mensal do projeto. Aumente o limite (AI Studio → Billing / spend cap) ou espere");
        }
        anyhow::bail!("Omni {status}: {msg}");
    }
    sem_som(&video_da_resposta(&j)?).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pedido_com_imagem_primeiro_e_formato() {
        let a = Ajustes { modelo: "m".into(), resolucao: "720p".into(), duracao: 5, preco_segundo: 0.07 };
        let j = corpo_pedido(&a, "acena", "image/png", b"abc");
        assert_eq!(j["input"][0]["type"], "image");
        assert_eq!(j["input"][0]["data"], "YWJj");
        assert!(j["input"][1]["text"].as_str().unwrap().ends_with("acena"));
        assert_eq!(j["response_format"]["duration"], "5s");
        assert_eq!(j["response_format"]["aspect_ratio"], "9:16");
    }

    #[test]
    fn video_vem_do_model_output() {
        let j = json!({ "status": "completed", "steps": [
            { "type": "user_input", "content": [{ "type": "text", "text": "x" }] },
            { "type": "thought", "content": [{ "type": "thought", "text": "y" }] },
            { "type": "model_output", "content": [{ "type": "video", "mime_type": "video/mp4", "data": "YWJj" }] }
        ] });
        assert_eq!(video_da_resposta(&j).unwrap(), b"abc");
        let sem = json!({ "status": "completed", "steps": [{ "type": "model_output", "content": [{ "type": "text", "text": "não posso" }] }] });
        assert!(video_da_resposta(&sem).unwrap_err().to_string().contains("não posso"));
    }

    #[test]
    fn preco_por_resolucao() {
        assert!((preco("720p") - 0.0695).abs() < 0.001);
        assert!((preco("360p") - 0.0232).abs() < 0.001);
    }
}
