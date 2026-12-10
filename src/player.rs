//! Player: o livro (imagem | texto) com leitura livre ou narração.

use askama::Template;
use axum::{
    extract::{Path, Query, State},
    response::{IntoResponse, Redirect, Response},
};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::util::OuPadrao;
use crate::{
    auth::Sessao,
    historias::Conteudo,
    tts,
    web::{erro_interno, render},
    AppState,
};

#[derive(sqlx::FromRow)]
struct HistoriaPlayer {
    id: Uuid,
    titulo: String,
    familia_id: Uuid,
    narracao: String,
    conteudo: Value,
    capa: Option<Uuid>,
    musica: Option<Uuid>,
    musica_volume: f32,
    musica_credito: Option<String>,
}

/// Como escolher as vozes de cada trecho.
enum Vozes {
    /// Vozes da família que está lendo; personagem que ela não tem usa a voz padrão do tipo.
    Familia(tts::VozesFamilia),
    /// Link público: só vozes genéricas de IA.
    Genericas,
}

impl Vozes {
    /// `quem`: "narrador", slug ou chave de voz extra ("pedro+ingles").
    fn de(&self, quem: &str, tipo: &str) -> tts::Voz {
        let extra = tts::separar(quem).1.is_some();
        if let Vozes::Genericas = self {
            return tts::voz_generica(quem, tipo);
        }
        if let Some(v) = tts::voz_direta(quem) {
            return v;
        }
        match self {
            Vozes::Familia(v) if quem == "narrador" => v.narrador.clone(),
            Vozes::Familia(v) => v
                .extras
                .iter()
                .chain(v.personagens.iter())
                .find(|(s, _)| s == quem)
                .map(|(_, voz)| voz.clone())
                .unwrap_or_else(|| if extra { tts::generica_extra(tipo) } else { tts::voz_por_tipo(tipo) }),
            Vozes::Genericas => tts::voz_generica(quem, tipo),
        }
    }

    /// Voz de um trecho; no coro, cada um com a voz dele (`tipo_de` dá o tipo de cada personagem).
    fn do_trecho(&self, quem: &str, tipo: &str, tipo_de: impl Fn(&str) -> String) -> tts::Voz {
        if quem.starts_with("coro:") {
            return tts::voz_coro(quem, |m| self.de(m, &tipo_de(tts::separar(m).0))).unwrap_or_else(tts::narrador_padrao);
        }
        self.de(quem, if quem == "narrador" { "narrador" } else { tipo })
    }
}

/// "Ana", "Ana e Bia", "Ana, Bia e Caio" (coro sem ninguém: "Todos").
pub fn juntar_nomes(nomes: &[String]) -> String {
    match nomes {
        [] => "Todos".into(),
        [a] => a.clone(),
        [inicio @ .., ultimo] => format!("{} e {ultimo}", inicio.join(", ")),
    }
}

/// Monta o "manifest" do livro: páginas, mídia, efeitos e o áudio já gerado de cada trecho.
async fn montar(
    st: &AppState,
    historia: Uuid,
    familia_cache: Uuid,
    vozes: Vozes,
    prefixo_midia: &str,
    audio_url: &str,
) -> anyhow::Result<Option<(String, Value)>> {
    let Some(h) = sqlx::query_as::<_, HistoriaPlayer>(
        "SELECT id, titulo, familia_id, narracao, conteudo, capa, musica, musica_volume, musica_credito FROM conteudo.historias WHERE id = $1",
    )
    .bind(historia)
    .fetch_optional(&st.db)
    .await?
    else {
        return Ok(None);
    };
    let nomes: Vec<(String, String, String)> =
        sqlx::query_as("SELECT slug, nome, tipo FROM conteudo.personagens WHERE familia_id = $1")
            .bind(h.familia_id)
            .fetch_all(&st.db)
            .await?;
    let c: Conteudo = serde_json::from_value(h.conteudo.clone()).unwrap_or_default();
    let url = |id: &Uuid| format!("{prefixo_midia}{id}");

    // Música de cada página (a geral, a trocada numa página anterior ou nenhuma) e os créditos de todas que tocam.
    let musicas = crate::historias::musicas_das_paginas(&c.paginas, h.musica.map(|m| (m, h.musica_credito.clone())));
    let mut creditos: Vec<String> = Vec::new();
    for c in h.musica_credito.iter().chain(musicas.iter().flatten().filter_map(|(_, c)| c.as_ref())) {
        if !c.trim().is_empty() && !creditos.contains(c) {
            creditos.push(c.clone());
        }
    }
    let mut paginas = Vec::new();
    for (pi, p) in c.paginas.iter().enumerate() {
        let mut blocos = Vec::new();
        for b in p.blocos.iter().filter(|b| !b.texto.trim().is_empty()) {
            let quem = if h.narracao == "narrador" { "narrador".to_string() } else { c.chave_voz(b) };
            // (nome, tipo): voz do sistema sem personagem usa o nome dado no editor (ou o da voz).
            let nome_de = |quem: &str, nome: &Option<String>| -> (String, String) {
                match quem.strip_prefix("voz:").map(|r| r.split('|').next().unwrap_or(r)) {
                    Some(id) => (nome.clone().filter(|n| !n.trim().is_empty()).unwrap_or_else(|| tts::nome_voz(id)), "voz".to_string()),
                    None => nomes
                        .iter()
                        .find(|(s, _, _)| *s == quem)
                        .map(|(_, n, t)| (n.clone(), t.clone()))
                        .unwrap_or_else(|| ("Narrador".into(), "narrador".into())),
                }
            };
            let coro = b.quem == "coro";
            let (nome, tipo) = if coro {
                let nomes_coro: Vec<String> = b.coro.iter().map(|m| nome_de(&m.quem, &m.nome).0).collect();
                (juntar_nomes(&nomes_coro), "coro".to_string())
            } else {
                nome_de(&b.quem, &b.nome)
            };
            let voz_trecho = vozes.do_trecho(&quem, &tipo, |m| nome_de(m, &None).1);
            // Voz gravada pela família vale mais que a automática.
            let audio = match &b.gravacao {
                Some(g) => Some(tts::Audio { arquivo: g.id, duracao: g.duracao, palavras: tts::palavras_estimadas(b.texto.trim(), g.duracao) }),
                None => tts::no_cache(st, familia_cache, &b.texto, &voz_trecho).await?,
            };
            blocos.push(json!({
                "quem": b.quem, "voz": quem, "nome": nome, "tipo": tipo, "texto": b.texto.trim(),
                "audio": audio.as_ref().map(|a| url(&a.arquivo)),
                "duracao": audio.as_ref().map(|a| a.duracao),
                "palavras": audio.as_ref().map(|a| a.palavras.clone()),
                "gravada": b.gravacao.is_some(),
            }));
        }
        paginas.push(json!({
            "musica": musicas[pi].as_ref().map(|(m, _)| url(m)),
            // Página animada: a imagem parada vira a capa do vídeo (aparece enquanto carrega ou se o celular não tocar).
            "midia": p.midia.as_ref().map(|m| json!({ "url": url(&m.id), "tipo": m.tipo,
                                                      "capa": p.imagem.as_ref().filter(|_| m.tipo.starts_with("video/")).map(|i| url(&i.id)) })),
            "animacao": p.animacao.clone().unwrap_or_else(|| "nenhuma".into()),
            "som": p.som.unwrap_or(true),
            "blocos": blocos,
        }));
    }
    // Capa: a definida, ou a primeira imagem do livro.
    let capa = h.capa.map(|c| url(&c)).or_else(|| {
        c.paginas
            .iter()
            .filter_map(|p| p.midia.as_ref())
            .find(|m| m.tipo.starts_with("image/"))
            .map(|m| url(&m.id))
    });
    Ok(Some((
        h.titulo.clone(),
        json!({ "id": h.id, "titulo": h.titulo, "capa": capa, "narracao": h.narracao,
                "audio_url": audio_url, "paginas": paginas,
                "musica": h.musica.map(|m| json!({ "url": url(&m), "volume": h.musica_volume, "credito": h.musica_credito })),
                // Volume comum a todas as músicas (a geral e as das páginas) e os créditos de todas que tocam.
                "musica_volume": h.musica_volume, "creditos_musica": creditos }),
    )))
}

/// Manifest para uma família logada (dona ou com quem a história foi compartilhada).
pub async fn manifest(st: &AppState, historia: Uuid, familia_leitora: Uuid) -> anyhow::Result<Option<(String, Value)>> {
    let vozes = Vozes::Familia(tts::vozes_da_familia(st, familia_leitora).await?);
    montar(st, historia, familia_leitora, vozes, "/midia/", &format!("/historias/{historia}/bloco-audio")).await
}

/// Manifest de link público: vozes genéricas e mídia servida pelo link.
pub async fn manifest_publico(st: &AppState, historia: Uuid, dona: Uuid, token: &str, vozes_familia: bool) -> anyhow::Result<Option<(String, Value)>> {
    let vozes = if vozes_familia { Vozes::Familia(tts::vozes_da_familia(st, dona).await?) } else { Vozes::Genericas };
    montar(st, historia, dona, vozes, &format!("/p/{token}/midia/"), &format!("/p/{token}/bloco-audio")).await
}

/// Voz de um trecho para a família leitora (usada também pelo áudio sob demanda).
/// Voz de um trecho (a mesma que o player usa): da família leitora ou, sem família (link público), a genérica.
pub async fn voz_para(st: &AppState, familia_leitora: Option<Uuid>, historia: Uuid, quem: &str) -> anyhow::Result<tts::Voz> {
    let vozes = match familia_leitora {
        Some(f) => Vozes::Familia(tts::vozes_da_familia(st, f).await?),
        None => Vozes::Genericas,
    };
    let tipos: Vec<(String, String)> = sqlx::query_as(
        "SELECT p.slug, p.tipo FROM conteudo.personagens p JOIN conteudo.historias h ON h.familia_id = p.familia_id WHERE h.id = $1",
    )
    .bind(historia)
    .fetch_all(&st.db)
    .await?;
    let tipo_de = |slug: &str| -> String {
        if slug.starts_with("voz:") {
            return "voz".into();
        }
        tipos.iter().find(|(s, _)| s == slug).map(|(_, t)| t.clone()).unwrap_or_else(|| "narrador".into())
    };
    let tipo = tipo_de(tts::separar(quem).0);
    Ok(vozes.do_trecho(quem, &tipo, tipo_de))
}

#[derive(Template)]
#[template(path = "player.html")]
pub struct PaginaPlayer {
    pub titulo: String,
    pub dados: String,
    /// Para onde o botão "voltar" leva.
    pub voltar: String,
}

#[derive(serde::Deserialize)]
pub struct LerQuery {
    /// Estante por onde a história foi aberta (a sequência "anterior / próxima" segue ela).
    estante: Option<Uuid>,
}

/// Posição da história na lista da estante: (anterior, próxima).
#[test]
fn nomes_do_coro() {
    let n = |v: &[&str]| juntar_nomes(&v.iter().map(|s| s.to_string()).collect::<Vec<_>>());
    assert_eq!(n(&[]), "Todos");
    assert_eq!(n(&["Ana"]), "Ana");
    assert_eq!(n(&["Ana", "Bia"]), "Ana e Bia");
    assert_eq!(n(&["Ana", "Bia", "Caio"]), "Ana, Bia e Caio");
}

pub fn vizinhas_na_lista(lista: &[Uuid], atual: Uuid) -> (Option<usize>, Option<usize>) {
    match lista.iter().position(|h| *h == atual) {
        Some(i) => (i.checked_sub(1), Some(i + 1).filter(|&j| j < lista.len())),
        None => (None, None),
    }
}

/// Anterior e próxima na estante: a pedida (se a história está nela) ou a principal da história.
/// Estantes da família ou compartilhadas com ela (só as histórias que ela pode ler); no modo leitura, só as que
/// a criança vê. Histórias sem páginas ficam de fora.
async fn vizinhas(st: &AppState, s: &Sessao, historia: Uuid, pedida: Option<Uuid>) -> Value {
    let principal: Option<Uuid> = sqlx::query_scalar("SELECT estante_principal FROM conteudo.historias WHERE id = $1")
        .bind(historia)
        .fetch_optional(&st.db)
        .await
        .ou_padrao("player::vizinhas")
        .flatten();
    let visiveis = match &s.leitor {
        Some((leitor, _)) => crate::crianca::estantes_visiveis(st, *leitor).await,
        None => None,
    };
    for estante in [pedida, principal].into_iter().flatten() {
        let dados: Option<(String, String, Uuid)> = sqlx::query_as(
            "SELECT e.slug, e.nome, e.familia_id FROM conteudo.estantes e JOIN conteudo.estante_historias eh ON eh.estante_id = e.id
              WHERE e.id = $1 AND eh.historia_id = $2",
        )
        .bind(estante)
        .bind(historia)
        .fetch_optional(&st.db)
        .await
        .ou_padrao("player::vizinhas");
        let Some((slug, nome, dona)) = dados else { continue };
        let propria = dona == s.familia_id;
        // Estante de outra família: só se estiverem conectadas (o que dá para ler é conferido história a história).
        if !propria && !crate::partilha::conectado(st, dona, s.familia_id).await {
            continue;
        }
        if propria && visiveis.as_ref().is_some_and(|v| !v.contains(&slug)) {
            continue;
        }
        let lista: Vec<(Uuid, String, Option<String>)> = sqlx::query_as(
            "SELECT h.id, h.titulo, COALESCE(h.capa::text,
                    (SELECT pg->'midia'->>'id' FROM jsonb_array_elements(h.conteudo->'paginas') pg
                      WHERE pg->'midia'->>'tipo' LIKE 'image/%' LIMIT 1))
               FROM conteudo.estante_historias eh JOIN conteudo.historias h ON h.id = eh.historia_id
              WHERE eh.estante_id = $1 AND (h.id = $2 OR jsonb_array_length(COALESCE(h.conteudo->'paginas', '[]')) > 0)
              ORDER BY eh.ordem, h.criado_em",
        )
        .bind(estante)
        .bind(historia)
        .fetch_all(&st.db)
        .await
        .ou_padrao("player::vizinhas");
        let mut lista = lista;
        if !propria {
            let mut ok = Vec::new();
            for item in lista {
                if item.0 == historia || crate::partilha::pode_ler_historia(st, s.familia_id, item.0).await {
                    ok.push(item);
                }
            }
            lista = ok;
        }
        let ids: Vec<Uuid> = lista.iter().map(|(id, _, _)| *id).collect();
        let (antes, depois) = vizinhas_na_lista(&ids, historia);
        let item = |i: Option<usize>| {
            i.map(|i| {
                let (id, titulo, capa) = &lista[i];
                json!({ "id": id, "titulo": titulo, "capa": capa.as_ref().map(|c| format!("/midia/{c}")) })
            })
        };
        return json!({ "estante": estante, "nome": nome, "anterior": item(antes), "proxima": item(depois) });
    }
    Value::Null
}

/// GET /ler/{id}
pub async fn ler(State(st): State<AppState>, s: Sessao, Path(id): Path<Uuid>, Query(q): Query<LerQuery>) -> Response {
    if !crate::partilha::pode_ler_historia(&st, s.familia_id, id).await {
        return Redirect::to("/").into_response();
    }
    match manifest(&st, id, s.familia_id).await {
        Ok(Some((titulo, mut dados))) => render(PaginaPlayer {
            titulo,
            dados: {
                dados["vizinhas"] = vizinhas(&st, &s, id, q.estante).await;
                dados.to_string().replace("</", "<\\/")
            },
            voltar: if s.leitor.is_some() { "/crianca".into() } else { "/".into() },
        }),
        Ok(None) => Redirect::to("/").into_response(),
        Err(e) => erro_interno(e),
    }
}

#[cfg(test)]
mod tests_vizinhas {
    use super::vizinhas_na_lista;
    use uuid::Uuid;

    #[test]
    fn anterior_e_proxima_na_estante() {
        let (a, b, c) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let lista = [a, b, c];
        assert_eq!(vizinhas_na_lista(&lista, a), (None, Some(1)));
        assert_eq!(vizinhas_na_lista(&lista, b), (Some(0), Some(2)));
        assert_eq!(vizinhas_na_lista(&lista, c), (Some(1), None));
        assert_eq!(vizinhas_na_lista(&[a], a), (None, None));
        assert_eq!(vizinhas_na_lista(&lista, Uuid::new_v4()), (None, None));
    }
}
