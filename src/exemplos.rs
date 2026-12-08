//! Exemplos das vozes pagas (Gemini e ElevenLabs): a família gera uma vez, num botão (ação manual), uma frase
//! de exemplo de cada voz; depois o ▶ das listas toca o exemplo guardado, sem pagar de novo.
//! Os exemplos ficam no cache de áudio da família (midia.audios), pela voz + o texto fixo.

use std::sync::Mutex;

use axum::{
    extract::State,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{auth::Sessao, tts::Voz, AppState};

/// Frase dos exemplos (igual para todas as vozes, para comparar).
pub const TEXTO: &str = "Olá! Esta é a minha voz. Era uma vez uma aventura incrível!";

/// Famílias gerando exemplos agora (um lote por vez em cada família).
static GERANDO: Mutex<Vec<Uuid>> = Mutex::new(Vec::new());
/// Resultado do último lote de cada família com falha: (família, "N falharam: motivo").
static FALHAS: Mutex<Vec<(Uuid, String)>> = Mutex::new(Vec::new());

/// As vozes pagas da família: as do Gemini (com chave) e as da conta ElevenLabs (com chave). (voz, nome, grupo)
async fn vozes_pagas(st: &AppState, familia: Uuid) -> (Vec<(Voz, String, &'static str)>, Option<String>) {
    let mut v = Vec::new();
    let mut erro = None;
    if crate::voz_gemini::chave(st, familia).await.is_some() {
        for g in crate::voz_gemini::lista_json() {
            let id = g["id"].as_str().unwrap_or_default();
            let voz = Voz { motor: "gemini".into(), id: id.into(), tom: 0, velocidade: 0, nome: String::new(), reserva: String::new() }.validada();
            v.push((voz, g["nome"].as_str().unwrap_or(id).to_string(), "Gemini"));
        }
    }
    if let Some((k, _)) = crate::elevenlabs::chave_da_familia(st, familia).await {
        match crate::elevenlabs::vozes(&k).await {
            Ok(lista) => {
                for x in lista {
                    let voz = Voz { motor: "eleven".into(), id: x.id, tom: 0, velocidade: 0, nome: x.nome.clone(), reserva: x.reserva }.validada();
                    v.push((voz, x.nome, "ElevenLabs"));
                }
            }
            Err(e) => erro = Some(format!("ElevenLabs: {e:#}")),
        }
    }
    (v, erro)
}

/// GET /vozes/exemplos: as vozes pagas e se cada uma já tem exemplo.
pub async fn listar(State(st): State<AppState>, s: Sessao) -> Response {
    let (vozes, erro) = vozes_pagas(&st, s.familia_id).await;
    let mut itens = Vec::new();
    for (voz, nome, grupo) in vozes {
        let audio = crate::tts::guardado(&st, s.familia_id, &voz, TEXTO).await.ok().flatten();
        itens.push(json!({ "voz": voz, "nome": nome, "grupo": grupo, "audio": audio.map(|a| format!("/midia/{}", a.arquivo)) }));
    }
    let gerando = GERANDO.lock().map(|g| g.contains(&s.familia_id)).unwrap_or(false);
    let falha = FALHAS.lock().ok().and_then(|f| f.iter().find(|(x, _)| *x == s.familia_id).map(|(_, m)| m.clone()));
    Json(json!({ "itens": itens, "gerando": gerando, "erro": erro.or(falha), "texto": TEXTO })).into_response()
}

/// POST /vozes/exemplos/gerar: gera, em segundo plano, os exemplos que faltam (paga uma vez cada voz).
pub async fn gerar(State(st): State<AppState>, s: Sessao) -> Response {
    if !s.admin_familia() {
        return crate::web::erro_json("Só quem administra a família pode gerar os exemplos.");
    }
    {
        let Ok(mut g) = GERANDO.lock() else { return crate::web::erro_json("tente de novo") };
        if g.contains(&s.familia_id) {
            return Json(json!({ "ok": true, "ja": true })).into_response();
        }
        g.push(s.familia_id);
    }
    let (familia, slug) = (s.familia_id, s.familia_slug.clone());
    tokio::spawn(async move {
        let (vozes, _) = vozes_pagas(&st, familia).await;
        let (mut feitos, mut falhas) = (0, 0);
        let mut motivo = String::new();
        for (voz, nome, _) in vozes {
            if crate::tts::guardado(&st, familia, &voz, TEXTO).await.ok().flatten().is_some() {
                continue;
            }
            // Sem a reserva grátis: exemplo só vale se veio da própria voz paga.
            match crate::tts::sintetizar_sem_reserva(&st, familia, &slug, TEXTO, &voz).await {
                Ok(_) => feitos += 1,
                Err(e) => {
                    falhas += 1;
                    if motivo.is_empty() {
                        motivo = format!("{e:#}");
                    }
                    tracing::warn!("exemplo da voz {nome} falhou: {e:#}");
                }
            }
        }
        tracing::info!("exemplos de voz: {feitos} gerado(s), {falhas} falha(s) (família {familia})");
        if let Ok(mut f) = FALHAS.lock() {
            f.retain(|(x, _)| *x != familia);
            if falhas > 0 {
                f.push((familia, format!("{falhas} exemplo(s) não saíram: {motivo}")));
            }
        }
        if let Ok(mut g) = GERANDO.lock() {
            g.retain(|f| *f != familia);
        }
    });
    Json(json!({ "ok": true })).into_response()
}

/// É voz paga (só toca exemplo guardado no ▶, não gera)?
pub fn paga(voz: &Voz) -> bool {
    voz.motor == "gemini" || voz.motor == "eleven"
}

/// Resposta do ▶ de uma voz paga: o exemplo guardado, ou o aviso de que ainda não tem.
pub async fn tocar(st: &AppState, familia: Uuid, voz: &Voz) -> Result<Value, String> {
    match crate::tts::guardado(st, familia, voz, TEXTO).await {
        Ok(Some(a)) => Ok(json!({ "audio": format!("/midia/{}", a.arquivo), "duracao": a.duracao, "palavras": a.palavras })),
        _ => Err("Esta voz ainda não tem exemplo: gere em Família → 🎧 Exemplos das vozes pagas.".into()),
    }
}
