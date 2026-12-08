//! Vozes do Gemini (TTS): fala com estilo em linguagem natural ("conte como para uma criança de 5 anos").
//! Fase de teste: o admin ouve em Sistema → Configurações antes de virar motor de narração.

use std::process::Stdio;
use std::time::Duration;

use axum::{
    extract::State,
    http::header,
    response::{IntoResponse, Response},
    Json,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::io::AsyncWriteExt;
use uuid::Uuid;

use crate::{auth::Sessao, segredos, util::OuPadrao, AppState};

/// Vozes prontas do Gemini (as do modelo de voz; os novos modelos aceitam outras pelo nome).
pub const VOZES: &[(&str, &str)] = &[
    ("Kore", "firme"),
    ("Puck", "animada"),
    ("Zephyr", "clara"),
    ("Charon", "informativa"),
    ("Fenrir", "empolgada"),
    ("Leda", "jovem"),
    ("Orus", "firme"),
    ("Aoede", "leve"),
    ("Callirrhoe", "tranquila"),
    ("Autonoe", "clara"),
    ("Enceladus", "sussurrada"),
    ("Iapetus", "clara"),
    ("Umbriel", "tranquila"),
    ("Algieba", "suave"),
    ("Despina", "suave"),
    ("Erinome", "clara"),
    ("Algenib", "rouca"),
    ("Rasalgethi", "informativa"),
    ("Laomedeia", "animada"),
    ("Achernar", "suave"),
    ("Alnilam", "firme"),
    ("Schedar", "equilibrada"),
    ("Gacrux", "madura"),
    ("Pulcherrima", "expressiva"),
    ("Achird", "amigável"),
    ("Zubenelgenubi", "casual"),
    ("Vindemiatrix", "gentil"),
    ("Sadachbia", "viva"),
    ("Sadaltager", "experiente"),
    ("Sulafat", "calorosa"),
];

/// Vozes femininas (as outras são masculinas), para agrupar na lista.
const FEMININAS: &[&str] = &[
    "Kore", "Zephyr", "Leda", "Aoede", "Callirrhoe", "Autonoe", "Despina", "Erinome", "Laomedeia", "Achernar", "Gacrux",
    "Pulcherrima", "Vindemiatrix", "Sulafat",
];

/// Vozes de um grupo ("feminina" ou "masculina"), para a lista do teste.
pub fn vozes_do_grupo(feminina: bool) -> Vec<(&'static str, &'static str)> {
    VOZES.iter().copied().filter(|(v, _)| FEMININAS.contains(v) == feminina).collect()
}

const MODELO_PADRAO: &str = "gemini-3.8-flash-tts";
const MODELO_RESERVA: &str = "gemini-3.1-flash-tts-preview";

/// O texto que vai ao Gemini: a direção (estilo) antes da fala; sem direção, só a fala.
pub fn texto_do_pedido(texto: &str, estilo: &str) -> String {
    let estilo = estilo.trim().trim_end_matches(':');
    if estilo.is_empty() {
        texto.trim().to_string()
    } else {
        format!("{estilo}:\n{}", texto.trim())
    }
}

/// Taxa do áudio cru pelo tipo que o Gemini manda ("audio/L16;codec=pcm;rate=24000"); padrão 24 kHz.
fn taxa_do_tipo(tipo: &str) -> u32 {
    tipo.split(';').find_map(|p| p.trim().strip_prefix("rate=")).and_then(|r| r.parse().ok()).unwrap_or(24_000)
}

/// Chave do Gemini: a da família; sem ela, a do sistema.
pub async fn chave(st: &AppState, familia: Uuid) -> Option<String> {
    let linhas: Vec<(Vec<u8>,)> = sqlx::query_as(
        "SELECT cifrada FROM ia.chaves WHERE provedor = 'gemini' AND (familia_id = $1 OR familia_id IS NULL)
          ORDER BY familia_id NULLS LAST",
    )
    .bind(familia)
    .fetch_all(&st.db)
    .await
    .ou_padrao("voz_gemini::chave");
    linhas.into_iter().find_map(|(c,)| segredos::decifrar(&c).ok())
}

/// Fala em mp3 (volume igualado), na voz e no estilo pedidos.
pub async fn sintetizar(chave: &str, texto: &str, voz: &str, estilo: &str) -> anyhow::Result<Vec<u8>> {
    let modelo = crate::config::get_ou("GEMINI_MODELO_TTS", MODELO_PADRAO);
    let corpo = json!({
        "contents": [{ "parts": [{ "text": texto_do_pedido(texto, estilo) }] }],
        "generationConfig": {
            "responseModalities": ["AUDIO"],
            "speechConfig": { "voiceConfig": { "prebuiltVoiceConfig": { "voiceName": voz } } }
        }
    });
    let j = crate::ia::gemini::gerar(chave, &modelo, MODELO_RESERVA, &corpo, Duration::from_secs(120)).await?;
    let parte = j["candidates"][0]["content"]["parts"]
        .as_array()
        .and_then(|ps| ps.iter().find(|p| p["inlineData"]["data"].is_string()))
        .cloned()
        .unwrap_or(Value::Null);
    let Some(dados) = parte["inlineData"]["data"].as_str() else {
        anyhow::bail!("o Gemini não devolveu áudio ({})", j["candidates"][0]["finishReason"].as_str().unwrap_or("sem motivo"));
    };
    let pcm = STANDARD.decode(dados)?;
    let taxa = taxa_do_tipo(parte["inlineData"]["mimeType"].as_str().unwrap_or_default());
    para_mp3(&pcm, taxa).await
}

/// PCM 16 bits mono → mp3, com o volume igualado (loudnorm), pelo ffmpeg.
async fn para_mp3(pcm: &[u8], taxa: u32) -> anyhow::Result<Vec<u8>> {
    let mut ff = tokio::process::Command::new("ffmpeg")
        .args(["-loglevel", "error", "-f", "s16le", "-ar", &taxa.to_string(), "-ac", "1", "-i", "pipe:0"])
        .args(["-af", "loudnorm=I=-16:TP=-1.5:LRA=11", "-ar", "24000", "-codec:a", "libmp3lame", "-b:a", "64k", "-f", "mp3", "pipe:1"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    let mut entrada = ff.stdin.take().expect("stdin do ffmpeg");
    let pcm = pcm.to_vec();
    let escrever = tokio::spawn(async move {
        let _ = entrada.write_all(&pcm).await;
    });
    let saida = ff.wait_with_output().await?;
    let _ = escrever.await;
    if !saida.status.success() {
        anyhow::bail!("ffmpeg: {}", String::from_utf8_lossy(&saida.stderr).trim());
    }
    Ok(saida.stdout)
}

#[derive(Deserialize)]
pub struct PedidoTeste {
    texto: String,
    voz: String,
    #[serde(default)]
    estilo: String,
}

/// POST /sistema/voz-teste: o admin ouve uma fala do Gemini (devolve o mp3).
pub async fn testar(State(st): State<AppState>, s: Sessao, Json(p): Json<PedidoTeste>) -> Response {
    if !s.admin_sistema {
        return (axum::http::StatusCode::FORBIDDEN, Json(json!({ "erro": "só o admin do sistema" }))).into_response();
    }
    let texto: String = p.texto.trim().chars().take(800).collect();
    let voz: String = p.voz.trim().chars().filter(|c| c.is_ascii_alphanumeric()).take(40).collect();
    if texto.is_empty() || voz.is_empty() {
        return (axum::http::StatusCode::BAD_REQUEST, Json(json!({ "erro": "escreva o texto e escolha a voz" }))).into_response();
    }
    let Some(k) = chave(&st, s.familia_id).await else {
        return (axum::http::StatusCode::BAD_REQUEST, Json(json!({ "erro": "nenhuma chave do Gemini cadastrada (Família → Chaves ou Sistema)" })))
            .into_response();
    };
    let estilo: String = p.estilo.trim().chars().take(400).collect();
    match sintetizar(&k, &texto, &voz, &estilo).await {
        Ok(mp3) => {
            sqlx::query("INSERT INTO ia.uso (familia_id, tarefa, via, provedor, modelo) VALUES ($1, 'voz', 'teste', 'gemini', $2)")
                .bind(s.familia_id)
                .bind(crate::config::get_ou("GEMINI_MODELO_TTS", MODELO_PADRAO))
                .execute(&st.db)
                .await
                .map(|_| ())
                .ou_padrao("voz_gemini::testar");
            ([(header::CONTENT_TYPE, "audio/mpeg"), (header::CACHE_CONTROL, "no-store")], mp3).into_response()
        }
        Err(e) => {
            tracing::warn!("teste de voz do Gemini falhou: {e:#}");
            (axum::http::StatusCode::BAD_GATEWAY, Json(json!({ "erro": format!("{e:#}") }))).into_response()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn estilo_vai_antes_da_fala() {
        assert_eq!(texto_do_pedido(" Oi! ", ""), "Oi!");
        assert_eq!(texto_do_pedido("Oi!", "Diga animado:"), "Diga animado:\nOi!");
        assert_eq!(taxa_do_tipo("audio/L16;codec=pcm;rate=24000"), 24_000);
        assert_eq!(taxa_do_tipo("audio/L16; rate=16000"), 16_000);
        assert_eq!(taxa_do_tipo(""), 24_000);
    }
}
