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

pub fn valida(voz: &str) -> bool {
    VOZES.iter().any(|(v, _)| *v == voz)
}

pub fn feminina(voz: &str) -> bool {
    FEMININAS.contains(&voz)
}

/// Nome para as listas de voz: "Kore · Gemini, feminina, firme".
pub fn rotulo(voz: &str) -> String {
    let jeito = VOZES.iter().find(|(v, _)| *v == voz).map(|(_, j)| *j).unwrap_or("");
    format!("{voz} · Gemini, {}, {jeito}", if feminina(voz) { "feminina" } else { "masculina" })
}

/// As vozes do Gemini para as listas do editor e da ficha (id e nome).
pub fn lista_json() -> Vec<Value> {
    let mut v: Vec<&str> = VOZES.iter().map(|(n, _)| *n).collect();
    v.sort_by_key(|n| (!feminina(n), *n));
    v.into_iter().map(|n| json!({ "id": n, "nome": rotulo(n) })).collect()
}

/// Jeito de falar de toda a narração (curto: o Gemini não lê o estilo em voz alta).
pub fn estilo_narracao() -> String {
    crate::config::get_ou("GEMINI_ESTILO_NARRACAO", "expressivo, contando uma história para crianças")
}

/// Conta o uso da voz do Gemini na narração (Sistema → uso de IA).
pub async fn registrar(st: &AppState, familia: Uuid) {
    sqlx::query("INSERT INTO ia.uso (familia_id, tarefa, via, provedor, modelo) VALUES ($1, 'voz', 'api', 'gemini', $2)")
        .bind(familia)
        .bind(crate::config::get_ou("GEMINI_MODELO_TTS", MODELO_PADRAO))
        .execute(&st.db)
        .await
        .map(|_| ())
        .ou_padrao("voz_gemini::registrar");
}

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

/// Modelos 3.8 em diante usam a API Interactions: lá o texto é lido ao pé da letra e o estilo vai à parte
/// (`speech_metadata.style`). Os anteriores (generateContent) entendem a direção escrita antes da fala.
pub fn usa_interactions(modelo: &str) -> bool {
    !["gemini-2.", "gemini-3.0", "gemini-3.1", "-preview-tts"].iter().any(|p| modelo.contains(p))
}

/// Pedido da API Interactions: só a fala no texto; o estilo (curto) à parte; áudio PCM 16 bits (24 kHz).
pub fn corpo_interactions(modelo: &str, texto: &str, voz: &str, estilo: &str) -> Value {
    let mut item = json!({ "type": "text", "text": texto.trim() });
    let estilo = estilo.trim();
    if !estilo.is_empty() {
        item["annotations"] = json!([{ "type": "speech_metadata", "style": estilo }]);
    }
    json!({
        "model": modelo,
        "input": [{ "type": "user_input", "content": [item] }],
        "response_format": { "type": "audio", "mime_type": "audio/l16", "sample_rate": 24000 },
        "generation_config": { "speech_config": [{ "voice": voz }] }
    })
}

/// Áudio (base64) da resposta da Interactions: último conteúdo `audio` de um passo `model_output`.
pub fn audio_da_resposta(j: &Value) -> Option<&str> {
    j["steps"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|s| s["type"] == "model_output")
        .flat_map(|s| s["content"].as_array().into_iter().flatten())
        .filter(|c| c["type"] == "audio")
        .filter_map(|c| c["data"].as_str())
        .last()
}

async fn sintetizar_interactions(chave: &str, modelo: &str, texto: &str, voz: &str, estilo: &str) -> anyhow::Result<Vec<u8>> {
    let http = reqwest::Client::builder().timeout(Duration::from_secs(120)).build().unwrap_or_default();
    let resp = http
        .post("https://generativelanguage.googleapis.com/v1beta/interactions")
        .header("x-goog-api-key", chave)
        .json(&corpo_interactions(modelo, texto, voz, estilo))
        .send()
        .await
        .map_err(|e| anyhow::anyhow!("Gemini voz: falha de rede ({})", if e.is_timeout() { "demorou demais" } else { "sem resposta" }))?;
    let status = resp.status();
    let j: Value = resp.json().await.ou_padrao("voz_gemini::interactions");
    if !status.is_success() {
        let e = if j.is_array() { &j[0]["error"] } else { &j["error"] };
        let msg: String = e["message"].as_str().unwrap_or("sem detalhe").chars().take(300).collect();
        anyhow::bail!("Gemini voz {status}: {msg}");
    }
    let dados = audio_da_resposta(&j).ok_or_else(|| anyhow::anyhow!("o Gemini não devolveu áudio (status {})", j["status"].as_str().unwrap_or("?")))?;
    let bytes = STANDARD.decode(dados)?;
    // Se mesmo assim vier WAV (cabeçalho RIFF), pula o cabeçalho de 44 bytes.
    let pcm = if bytes.starts_with(b"RIFF") && bytes.len() > 44 { bytes[44..].to_vec() } else { bytes };
    para_mp3(&pcm, 24_000).await
}

/// Fala em mp3 (volume igualado), na voz e no estilo pedidos.
pub async fn sintetizar(chave: &str, texto: &str, voz: &str, estilo: &str) -> anyhow::Result<Vec<u8>> {
    let modelo = crate::config::get_ou("GEMINI_MODELO_TTS", MODELO_PADRAO);
    if usa_interactions(&modelo) {
        return sintetizar_interactions(chave, &modelo, texto, voz, estilo).await;
    }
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
    #[test]
    fn estilo_vai_a_parte_no_modelo_novo() {
        assert!(usa_interactions("gemini-3.8-flash-tts"));
        assert!(usa_interactions("gemini-3.8-flash-lite-tts"));
        assert!(!usa_interactions("gemini-3.1-flash-tts-preview"));
        assert!(!usa_interactions("gemini-2.5-pro-preview-tts"));
        let j = corpo_interactions("gemini-3.8-flash-tts", " Oi! ", "Kore", "animado");
        let item = &j["input"][0]["content"][0];
        assert_eq!(item["text"], "Oi!");
        assert_eq!(item["annotations"][0]["style"], "animado");
        assert_eq!(j["generation_config"]["speech_config"][0]["voice"], "Kore");
        assert!(corpo_interactions("m", "Oi", "Kore", " ")["input"][0]["content"][0].get("annotations").is_none());
        let r = serde_json::json!({ "steps": [{ "type": "model_output", "content": [{ "type": "audio", "data": "YWJj" }] }] });
        assert_eq!(audio_da_resposta(&r), Some("YWJj"));
    }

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
