//! Apagar um personagem da família (ex.: salvo sem querer de uma história). Nas histórias em que ele aparece,
//! volta a ser personagem só da história: as falas ficam com a voz dele (do sistema ou do Gemini) e o nome,
//! e a descrição da ficha vira a descrição do secundário. As imagens e variantes dele são apagadas.

use axum::{
    extract::{Path, State},
    response::{IntoResponse, Redirect, Response},
};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{auth::Sessao, tts::Voz, AppState};

/// Quem fala no lugar do personagem: a voz dele como voz direta ("voz:<id>", "voz:gemini:<id>").
/// Voz da ElevenLabs vira a grátis de reserva (a voz direta não leva ElevenLabs).
pub fn quem_da_voz(voz: &Voz) -> String {
    match voz.motor.as_str() {
        "gemini" => format!("voz:gemini:{}", voz.id),
        "eleven" => format!("voz:{}", voz.de_reserva().id),
        _ => format!("voz:{}", voz.id),
    }
}

/// Tira o personagem `slug` do conteúdo de uma história. Devolve se mudou algo.
pub fn tirar_da_historia(c: &mut Value, slug: &str, nome: &str, descricao: &str, tipo: &str, voz: &Voz) -> bool {
    let quem = quem_da_voz(voz);
    let mut mudou = false;
    for p in c["paginas"].as_array_mut().into_iter().flatten() {
        let mut na_pagina = false;
        if let Some(ns) = p["personagens"].as_array_mut() {
            let antes = ns.len();
            ns.retain(|n| n["slug"] != slug);
            na_pagina = ns.len() != antes;
        }
        for b in p["blocos"].as_array_mut().into_iter().flatten() {
            if b["quem"] == slug {
                b["quem"] = json!(quem);
                b["nome"] = json!(nome);
                if voz.motor == "edge" && voz.tom != 0 {
                    b["tom"] = json!(voz.tom);
                }
                if voz.motor == "edge" && voz.velocidade != 0 {
                    b["velocidade"] = json!(voz.velocidade);
                }
                if let Some(o) = b.as_object_mut() {
                    o.remove("voz");
                }
                na_pagina = true;
            }
            // No coro, ele continua falando junto, com a mesma voz (e o tom/velocidade dela).
            for m in b["coro"].as_array_mut().into_iter().flatten() {
                if m["quem"] == slug {
                    let (t, v) = if voz.motor == "edge" { (voz.tom, voz.velocidade) } else { (0, 0) };
                    m["quem"] = json!(if t == 0 && v == 0 { quem.clone() } else { format!("{quem}|{t}|{v}") });
                    m["nome"] = json!(nome);
                    na_pagina = true;
                }
            }
        }
        if na_pagina {
            mudou = true;
            if !p["secundarios"].is_array() {
                p["secundarios"] = json!([]);
            }
            let sec = p["secundarios"].as_array_mut().expect("lista");
            if !sec.iter().any(|n| n == nome) {
                sec.push(json!(nome));
            }
        }
    }
    if mudou {
        if !c["secundarios"].is_array() {
            c["secundarios"] = json!([]);
        }
        let lista = c["secundarios"].as_array_mut().expect("lista");
        if !lista.iter().any(|x| x["nome"] == nome) {
            let mut s = json!({ "nome": nome, "descricao": descricao, "tipo": tipo });
            if voz.motor != "eleven" {
                s["voz"] = json!(quem.trim_start_matches("voz:"));
            }
            lista.push(s);
        }
    }
    mudou
}

/// POST /personagens/{slug}/apagar
pub async fn apagar(State(st): State<AppState>, s: Sessao, Path(slug): Path<String>) -> Response {
    match executar(&st, s.familia_id, &slug).await {
        Ok(()) => Redirect::to("/personagens").into_response(),
        Err(e) => super::paginas::detalhe_com(&st, s, &slug, Some(format!("Não consegui apagar: {e:#}"))).await,
    }
}

async fn executar(st: &AppState, familia: Uuid, slug: &str) -> anyhow::Result<()> {
    let mut tx = st.db.begin().await?;
    let linha: Option<(Uuid, String, String, Value, Value)> = sqlx::query_as(
        "SELECT id, nome, tipo, ficha, voz_padrao FROM conteudo.personagens WHERE familia_id = $1 AND slug = $2 FOR UPDATE",
    )
    .bind(familia)
    .bind(slug)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((id, nome, tipo, ficha, voz_padrao)) = linha else {
        anyhow::bail!("personagem não encontrado");
    };
    let voz = Voz::de_json(&voz_padrao).unwrap_or_else(|| crate::tts::voz_por_tipo(&tipo));
    let descricao = ficha["aparencia"].as_str().unwrap_or_default().to_string();
    let historias: Vec<(Uuid, Value)> =
        sqlx::query_as("SELECT id, conteudo FROM conteudo.historias WHERE familia_id = $1").bind(familia).fetch_all(&mut *tx).await?;
    for (hid, mut c) in historias {
        if tirar_da_historia(&mut c, slug, &nome, &descricao, &tipo, &voz) {
            sqlx::query("UPDATE conteudo.historias SET conteudo = $2, atualizado_em = now(), versao = versao + 1 WHERE id = $1")
                .bind(hid)
                .bind(&c)
                .execute(&mut *tx)
                .await?;
        }
    }
    sqlx::query("DELETE FROM conteudo.personagens WHERE id = $1").bind(id).execute(&mut *tx).await?;
    tx.commit().await?;
    tracing::info!("personagem {slug} apagado (família {familia})");
    Ok(())
}

#[cfg(test)]
mod testes {
    use super::*;

    #[test]
    fn personagem_apagado_vira_secundario() {
        let voz = Voz::de_json(&json!({ "motor": "edge", "id": "pt-BR-FranciscaNeural", "tom": 10 })).unwrap();
        let mut c = json!({
            "paginas": [
                { "personagens": [{ "slug": "lurdinha" }, { "slug": "pedro" }], "blocos": [
                    { "quem": "lurdinha", "texto": "Oi", "voz": "ingles" }, { "quem": "pedro", "texto": "Olá" } ] },
                { "blocos": [{ "quem": "narrador", "texto": "Fim" }] }
            ]
        });
        assert!(tirar_da_historia(&mut c, "lurdinha", "Dona Lurdinha", "senhora de óculos", "adulto", &voz));
        let p = &c["paginas"][0];
        assert_eq!(p["personagens"], json!([{ "slug": "pedro" }]));
        assert_eq!(p["secundarios"], json!(["Dona Lurdinha"]));
        let b = &p["blocos"][0];
        assert_eq!((b["quem"].as_str(), b["nome"].as_str(), b["tom"].as_i64()), (Some("voz:pt-BR-FranciscaNeural"), Some("Dona Lurdinha"), Some(10)));
        assert!(b.get("voz").is_none());
        assert_eq!(p["blocos"][1]["quem"], "pedro");
        assert_eq!(c["secundarios"][0]["descricao"], "senhora de óculos");
        // Outra história sem ela: nada muda.
        let mut outra = json!({ "paginas": [{ "blocos": [{ "quem": "pedro", "texto": "x" }] }] });
        assert!(!tirar_da_historia(&mut outra, "lurdinha", "Dona Lurdinha", "", "adulto", &voz));
        // Voz do Gemini fica do Gemini.
        let g = Voz::de_json(&json!({ "motor": "gemini", "id": "Kore" })).unwrap();
        assert_eq!(quem_da_voz(&g), "voz:gemini:Kore");
    }
}
