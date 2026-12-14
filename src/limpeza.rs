//! Limpeza de arquivos: apaga mídias e áudios que nada mais usa (histórias apagadas, imagens trocadas,
//! trechos editados). Roda uma vez por dia e logo depois de apagar uma história.

use std::{collections::HashSet, time::Duration};

use serde_json::Value;
use uuid::Uuid;

use crate::{historias::Conteudo, tts, AppState};

/// Arquivos mais novos que isto nunca são apagados (um envio pode ainda não ter sido salvo na página).
const CARENCIA_HORAS: i32 = 24;

/// Hashes de áudio ainda úteis para uma família: todos os trechos das histórias dela com as vozes
/// atuais da família, e com as vozes genéricas só nas histórias que têm link público ativo.
async fn audios_em_uso(st: &AppState, familia: Uuid) -> anyhow::Result<HashSet<String>> {
    let vozes = tts::vozes_da_familia(st, familia).await?;
    let historias: Vec<(bool, String, Value)> = sqlx::query_as(
        "SELECT EXISTS (SELECT 1 FROM partilha.links l
                         WHERE NOT l.revogado AND NOT l.vozes_familia AND (l.expira_em IS NULL OR l.expira_em > now())
                           AND ((l.item_tipo = 'historia' AND l.item_id = h.id)
                             OR (l.item_tipo = 'estante' AND h.visibilidade <> 'privado' AND EXISTS (
                                   SELECT 1 FROM conteudo.estante_historias eh WHERE eh.estante_id = l.item_id AND eh.historia_id = h.id)))),
                h.narracao, h.conteudo
           FROM conteudo.historias h WHERE h.familia_id = $1",
    )
            .bind(familia)
            .fetch_all(&st.db)
            .await?;
    let tipos: Vec<(String, String)> = sqlx::query_as("SELECT slug, tipo FROM conteudo.personagens WHERE familia_id = $1")
        .bind(familia)
        .fetch_all(&st.db)
        .await?;
    let mut usados = HashSet::new();
    for (publica, narracao, conteudo) in historias {
        let c: Conteudo = serde_json::from_value(conteudo).unwrap_or_default();
        for b in c.paginas.iter().flat_map(|p| p.blocos.iter()) {
            let texto = b.texto.trim();
            if texto.is_empty() {
                continue;
            }
            let quem = if narracao == "narrador" { c.chave_narrador() } else { c.chave_voz(b) };
            let (base, _) = tts::separar(&quem);
            let tipo = tipos.iter().find(|(s, _)| s == base).map(|(_, t)| t.as_str()).unwrap_or("narrador");
            usados.insert(tts::hash_publico(&vozes.de(&quem), texto));
            if publica {
                usados.insert(tts::hash_publico(&tts::voz_generica(&quem, tipo), texto));
            }
        }
    }
    Ok(usados)
}

/// Faz a limpeza completa. Devolve (arquivos apagados, bytes liberados).
pub async fn limpar(st: &AppState) -> anyhow::Result<(u64, i64)> {
    // 0) Registros que só cresciam: pedidos terminados há tempo, versões antigas e sessões vencidas.
    for sql in [
        "DELETE FROM jobs.fila WHERE estado IN ('feito', 'erro') AND atualizado_em < now() - interval '30 days'",
        "DELETE FROM jobs.imagens WHERE (estado IN ('erro', 'cancelado') AND atualizado_em < now() - interval '30 days')
            OR (estado = 'feito' AND atualizado_em < now() - interval '90 days')",
        // De cada história ficam as 20 versões mais novas.
        "DELETE FROM conteudo.versoes v USING (SELECT id, row_number() OVER (PARTITION BY historia_id ORDER BY id DESC) AS n
                                                 FROM conteudo.versoes) x WHERE v.id = x.id AND x.n > 20",
        "DELETE FROM acesso.sessoes WHERE expira_em < now()",
        "DELETE FROM acesso.redefinicoes WHERE expira_em < now() - interval '7 days'",
    ] {
        sqlx::query(sql).execute(&st.db).await?;
    }

    // 1) Áudios de narração que nenhum trecho atual usa.
    let familias: Vec<Uuid> = sqlx::query_scalar("SELECT id FROM acesso.familias").fetch_all(&st.db).await?;
    for f in familias {
        let usados: Vec<String> = audios_em_uso(st, f).await?.into_iter().collect();
        sqlx::query(
            "DELETE FROM midia.audios WHERE familia_id = $1 AND NOT (hash = ANY($2))
               AND criado_em < now() - make_interval(hours => $3)",
        )
        .bind(f)
        .bind(&usados)
        .bind(CARENCIA_HORAS)
        .execute(&st.db)
        .await?;
    }

    // 2) Arquivos sem nenhuma referência (páginas, capas, referências de variantes, fotos, áudios).
    let orfaos: Vec<(Uuid, String, i64)> = sqlx::query_as(
        "WITH usados AS (
            SELECT (pg->'midia'->>'id')::uuid AS id FROM conteudo.historias h, jsonb_array_elements(h.conteudo->'paginas') pg
             WHERE pg->'midia'->>'id' IS NOT NULL
            UNION SELECT (pg->'imagem'->>'id')::uuid FROM conteudo.historias h, jsonb_array_elements(h.conteudo->'paginas') pg
             WHERE pg->'imagem'->>'id' IS NOT NULL
            UNION SELECT capa FROM conteudo.historias WHERE capa IS NOT NULL
            UNION SELECT musica FROM conteudo.historias WHERE musica IS NOT NULL
            UNION SELECT (pg->'musica'->>'id')::uuid FROM conteudo.historias h, jsonb_array_elements(h.conteudo->'paginas') pg
             WHERE pg->'musica'->>'id' IS NOT NULL
            UNION SELECT (b->'gravacao'->>'id')::uuid FROM conteudo.historias h, jsonb_array_elements(h.conteudo->'paginas') pg,
                         jsonb_array_elements(pg->'blocos') b WHERE b->'gravacao'->>'id' IS NOT NULL
            UNION SELECT capa FROM conteudo.estantes WHERE capa IS NOT NULL
            UNION SELECT unnest(referencias) FROM conteudo.variantes
            UNION SELECT unnest(referencias) FROM conteudo.lugares
            UNION SELECT midia FROM conteudo.cenarios
            UNION SELECT (f)::uuid FROM conteudo.personagens p, jsonb_array_elements_text(COALESCE(p.ficha->'fotos', '[]')) f
            UNION SELECT arquivo FROM midia.audios
         )
         SELECT a.id, a.caminho, a.bytes FROM midia.arquivos a
          WHERE a.id NOT IN (SELECT id FROM usados WHERE id IS NOT NULL)
            AND a.criado_em < now() - make_interval(hours => $1)",
    )
    .bind(CARENCIA_HORAS)
    .fetch_all(&st.db)
    .await?;

    let mut apagados = 0u64;
    // Vídeos exportados com mais de 24 h (e temporários esquecidos).
    let mut liberado = crate::video::limpar_antigos(st).await as i64;
    for (id, caminho, bytes) in orfaos {
        sqlx::query("DELETE FROM midia.arquivos WHERE id = $1").bind(id).execute(&st.db).await?;
        // O mesmo arquivo pode estar em outra família (cópia de história): só apaga do disco se ninguém mais usa.
        let ainda_usado: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM midia.arquivos WHERE caminho = $1)
                OR EXISTS (SELECT 1 FROM midia.musicas_modelo WHERE caminho = $1)")
            .bind(&caminho)
            .fetch_one(&st.db)
            .await?;
        if !ainda_usado && tokio::fs::remove_file(st.data_dir.join(&caminho)).await.is_ok() {
            apagados += 1;
            liberado += bytes;
        }
    }
    if apagados > 0 {
        tracing::info!("limpeza: {apagados} arquivo(s) apagado(s), {} KB liberados", liberado / 1024);
    }
    Ok((apagados, liberado))
}

/// Worker: confere a cada hora e limpa se a última limpeza tem mais de 24 h. A data fica no banco
/// (LIMPEZA_ULTIMA), então reiniciar o servidor (deploy) não atrasa a limpeza.
pub async fn agendar(st: AppState) {
    tokio::time::sleep(Duration::from_secs(120)).await;
    loop {
        let agora = chrono::Utc::now().timestamp();
        let ultima: i64 = crate::config::get("LIMPEZA_ULTIMA").and_then(|v| v.parse().ok()).unwrap_or(0);
        if agora - ultima >= 24 * 3600 {
            registrar(&st, limpar(&st).await).await;
        }
        tokio::time::sleep(Duration::from_secs(3600)).await;
    }
}

/// Guarda quando foi a última limpeza e o resultado (mostrado em ⚙️ Sistema).
pub async fn registrar(st: &AppState, r: anyhow::Result<(u64, i64)>) -> String {
    let texto = match &r {
        Ok((n, b)) => format!("{n} arquivo(s) apagado(s), {:.1} MB liberados", *b as f64 / 1048576.0),
        Err(e) => format!("falhou: {e:#}"),
    };
    if let Err(e) = &r {
        tracing::warn!("limpeza falhou: {e:#}");
    }
    let quando = chrono::Utc::now();
    let _ = crate::config::salvar(st, "LIMPEZA_ULTIMA", &quando.timestamp().to_string()).await;
    let _ = crate::config::salvar(st, "LIMPEZA_RESULTADO", &format!("{} — {texto}", quando.with_timezone(&chrono::FixedOffset::west_opt(3 * 3600).unwrap()).format("%d/%m %H:%M"))).await;
    texto
}

/// O que some ao apagar uma família (tela de confirmação em ⚙️ Sistema).
pub struct ResumoApagar {
    pub historias: i64,
    pub personagens: i64,
    pub arquivos: i64,
    pub mb: f64,
    /// Contas que somem junto: membros sem outra família (admin do sistema nunca).
    pub contas: Vec<String>,
    /// Famílias com histórias copiadas desta (os arquivos delas continuam).
    pub familias_com_copias: i64,
    /// Imagens, animações ou textos/narração em andamento agora (não deixa apagar).
    pub rodando: i64,
}

pub async fn resumo_apagar(st: &AppState, familia: Uuid) -> anyhow::Result<ResumoApagar> {
    let (historias, personagens, arquivos, bytes, familias_com_copias, rodando): (i64, i64, i64, i64, i64, i64) = sqlx::query_as(
        "SELECT (SELECT count(*) FROM conteudo.historias WHERE familia_id = $1),
                (SELECT count(*) FROM conteudo.personagens WHERE familia_id = $1),
                (SELECT count(*) FROM midia.arquivos WHERE familia_id = $1),
                (SELECT COALESCE(sum(bytes), 0)::bigint FROM midia.arquivos WHERE familia_id = $1),
                (SELECT count(DISTINCT o.familia_id) FROM midia.arquivos o JOIN midia.arquivos a ON a.caminho = o.caminho
                  WHERE a.familia_id = $1 AND o.familia_id <> $1),
                (SELECT count(*) FROM jobs.imagens WHERE familia_id = $1 AND estado = 'rodando')
                  + (SELECT count(*) FROM jobs.fila WHERE familia_id = $1 AND estado = 'rodando')",
    )
    .bind(familia)
    .fetch_one(&st.db)
    .await?;
    let contas: Vec<String> = sqlx::query_scalar(&format!(
        "SELECT u.nome || ' · ' || u.email FROM acesso.usuarios u WHERE {CONTAS_SO_DA_FAMILIA} ORDER BY u.nome"
    ))
    .bind(familia)
    .fetch_all(&st.db)
    .await?;
    Ok(ResumoApagar { historias, personagens, arquivos, mb: bytes as f64 / 1048576.0, contas, familias_com_copias, rodando })
}

/// Contas que só existem por causa da família $1 (sem ela, não conseguem mais entrar).
const CONTAS_SO_DA_FAMILIA: &str = "NOT u.admin_sistema
    AND EXISTS (SELECT 1 FROM acesso.membros m WHERE m.usuario_id = u.id AND m.familia_id = $1)
    AND NOT EXISTS (SELECT 1 FROM acesso.membros m WHERE m.usuario_id = u.id AND m.familia_id <> $1)";

/// Apaga uma família inteira: banco (em cascata), as contas que só existiam por ela e os arquivos do disco.
/// Histórias de outras famílias copiadas desta continuam inteiras: a mídia desta família que elas usam passa
/// a ser delas antes (mesmo arquivo no disco, que então não é apagado).
pub async fn apagar_familia(st: &AppState, familia: Uuid) -> anyhow::Result<()> {
    let slug: String = sqlx::query_scalar("SELECT slug FROM acesso.familias WHERE id = $1").bind(familia).fetch_one(&st.db).await?;
    let caminhos: Vec<String> = sqlx::query_scalar("SELECT DISTINCT caminho FROM midia.arquivos WHERE familia_id = $1")
        .bind(familia)
        .fetch_all(&st.db)
        .await?;
    let mut tx = st.db.begin().await?;
    let adotadas = adotar_midia_usada_por_outras(&mut tx, familia).await?;
    // Compartilhamentos dos itens desta família com outras (sem chave estrangeira para o item).
    sqlx::query(
        "DELETE FROM partilha.destinos WHERE item_id IN (SELECT id FROM conteudo.historias WHERE familia_id = $1
                                                          UNION SELECT id FROM conteudo.estantes WHERE familia_id = $1
                                                          UNION SELECT id FROM conteudo.personagens WHERE familia_id = $1)",
    )
    .bind(familia)
    .execute(&mut *tx)
    .await?;
    sqlx::query("DELETE FROM partilha.destinos WHERE familia_id = $1").bind(familia).execute(&mut *tx).await?;
    sqlx::query("DELETE FROM partilha.links WHERE familia_id = $1").bind(familia).execute(&mut *tx).await?;
    let contas = sqlx::query(&format!("DELETE FROM acesso.usuarios u WHERE {CONTAS_SO_DA_FAMILIA}"))
        .bind(familia)
        .execute(&mut *tx)
        .await?
        .rows_affected();
    sqlx::query("DELETE FROM acesso.familias WHERE id = $1").bind(familia).execute(&mut *tx).await?;
    tx.commit().await?;

    // Disco: a pasta da família inteira (também arquivos esquecidos, sem registro) e os arquivos dela fora da
    // pasta. Só fica o que outra família (cópia de história) ou a música da plataforma ainda usa.
    let pasta = st.data_dir.join("familias").join(&slug);
    let mut candidatos: Vec<String> = arquivos_da_pasta(&pasta)
        .into_iter()
        .filter_map(|p| p.strip_prefix(&st.data_dir).ok().map(|r| r.to_string_lossy().replace('\\', "/")))
        .collect();
    candidatos.extend(caminhos);
    candidatos.sort();
    candidatos.dedup();
    let (mut apagados, mut mantidos) = (0, 0);
    for c in candidatos {
        let usado: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM midia.arquivos WHERE caminho = $1)
                 OR EXISTS (SELECT 1 FROM midia.musicas_modelo WHERE caminho = $1)",
        )
        .bind(&c)
        .fetch_one(&st.db)
        .await?;
        if usado {
            mantidos += 1;
        } else if tokio::fs::remove_file(st.data_dir.join(&c)).await.is_ok() {
            apagados += 1;
        }
    }
    remover_pastas_vazias(&pasta);
    tracing::info!(
        "família {slug} apagada: {contas} conta(s), {apagados} arquivo(s) do disco; {mantidos} mantido(s) para outras famílias ({adotadas} mídia(s) adotada(s))"
    );
    Ok(())
}

/// Mídia desta família usada nas histórias de outras (cópia feita antes de existir cópia completa, ou a imagem
/// parada de página animada): cria para a outra família uma linha nova apontando para o mesmo arquivo e troca o id
/// na história. Devolve quantas mídias foram adotadas.
async fn adotar_midia_usada_por_outras(tx: &mut sqlx::Transaction<'_, sqlx::Postgres>, familia: Uuid) -> anyhow::Result<usize> {
    let ids: HashSet<Uuid> =
        sqlx::query_scalar("SELECT id FROM midia.arquivos WHERE familia_id = $1").bind(familia).fetch_all(&mut **tx).await?.into_iter().collect();
    if ids.is_empty() {
        return Ok(0);
    }
    let outras: Vec<(Uuid, Uuid, Value, Option<Uuid>, Option<Uuid>)> =
        sqlx::query_as("SELECT id, familia_id, conteudo, capa, musica FROM conteudo.historias WHERE familia_id <> $1")
            .bind(familia)
            .fetch_all(&mut **tx)
            .await?;
    let mut adotadas = 0;
    for (hid, dona, mut conteudo, capa, musica) in outras {
        let mut usadas = HashSet::new();
        uuids_em(&conteudo, &ids, &mut usadas);
        usadas.extend([capa, musica].into_iter().flatten().filter(|i| ids.contains(i)));
        if usadas.is_empty() {
            continue;
        }
        let mut mapa = std::collections::HashMap::new();
        for antigo in usadas {
            let novo: Uuid = sqlx::query_scalar(
                "INSERT INTO midia.arquivos (familia_id, caminho, tipo_mime, bytes, sha256)
                 SELECT $1, caminho, tipo_mime, bytes, sha256 FROM midia.arquivos WHERE id = $2 RETURNING id",
            )
            .bind(dona)
            .bind(antigo)
            .fetch_one(&mut **tx)
            .await?;
            mapa.insert(antigo, novo);
        }
        adotadas += mapa.len();
        trocar_uuids(&mut conteudo, &mapa);
        let troca = |x: Option<Uuid>| x.map(|i| mapa.get(&i).copied().unwrap_or(i));
        sqlx::query("UPDATE conteudo.historias SET conteudo = $2, capa = $3, musica = $4 WHERE id = $1")
            .bind(hid)
            .bind(&conteudo)
            .bind(troca(capa))
            .bind(troca(musica))
            .execute(&mut **tx)
            .await?;
    }
    Ok(adotadas)
}

/// Ids (texto UUID em qualquer lugar do JSON) que estão em `ids`.
fn uuids_em(v: &Value, ids: &HashSet<Uuid>, achados: &mut HashSet<Uuid>) {
    match v {
        Value::String(s) => {
            if let Ok(u) = s.parse::<Uuid>() {
                if ids.contains(&u) {
                    achados.insert(u);
                }
            }
        }
        Value::Array(a) => a.iter().for_each(|x| uuids_em(x, ids, achados)),
        Value::Object(o) => o.values().for_each(|x| uuids_em(x, ids, achados)),
        _ => {}
    }
}

fn trocar_uuids(v: &mut Value, mapa: &std::collections::HashMap<Uuid, Uuid>) {
    match v {
        Value::String(s) => {
            if let Some(novo) = s.parse::<Uuid>().ok().and_then(|u| mapa.get(&u)) {
                *s = novo.to_string();
            }
        }
        Value::Array(a) => a.iter_mut().for_each(|x| trocar_uuids(x, mapa)),
        Value::Object(o) => o.values_mut().for_each(|x| trocar_uuids(x, mapa)),
        _ => {}
    }
}

/// Todos os arquivos dentro da pasta (e subpastas).
fn arquivos_da_pasta(dir: &std::path::Path) -> Vec<std::path::PathBuf> {
    let mut v = Vec::new();
    let Ok(entradas) = std::fs::read_dir(dir) else { return v };
    for e in entradas.flatten() {
        let p = e.path();
        if p.is_dir() {
            v.extend(arquivos_da_pasta(&p));
        } else {
            v.push(p);
        }
    }
    v
}

fn remover_pastas_vazias(dir: &std::path::Path) -> bool {
    let Ok(entradas) = std::fs::read_dir(dir) else { return false };
    let mut vazia = true;
    for e in entradas.flatten() {
        let p = e.path();
        if p.is_dir() {
            if !remover_pastas_vazias(&p) {
                vazia = false;
            }
        } else {
            vazia = false;
        }
    }
    vazia && std::fs::remove_dir(dir).is_ok()
}

#[cfg(test)]
mod testes {
    use super::*;

    #[test]
    fn troca_os_ids_da_midia_adotada() {
        let (a, b, c) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let mut v = serde_json::json!({ "paginas": [
            { "midia": { "id": a.to_string(), "tipo": "video/mp4" }, "imagem": { "id": b.to_string() },
              "blocos": [{ "quem": "pedro", "texto": a.to_string() }] },
            { "midia": { "id": c.to_string() } }
        ] });
        let ids: HashSet<Uuid> = [a, b].into_iter().collect();
        let mut achados = HashSet::new();
        uuids_em(&v, &ids, &mut achados);
        assert_eq!(achados, ids);
        let (na, nb) = (Uuid::new_v4(), Uuid::new_v4());
        trocar_uuids(&mut v, &[(a, na), (b, nb)].into_iter().collect());
        assert_eq!(v["paginas"][0]["midia"]["id"], na.to_string());
        assert_eq!(v["paginas"][0]["imagem"]["id"], nb.to_string());
        assert_eq!(v["paginas"][1]["midia"]["id"], c.to_string());
    }

    #[test]
    fn acha_arquivos_nas_subpastas() {
        let raiz = std::env::temp_dir().join(format!("st-teste-{}", Uuid::new_v4()));
        std::fs::create_dir_all(raiz.join("a/b")).unwrap();
        std::fs::write(raiz.join("x.png"), b"1").unwrap();
        std::fs::write(raiz.join("a/b/y.mp3"), b"2").unwrap();
        assert_eq!(arquivos_da_pasta(&raiz).len(), 2);
        std::fs::remove_dir_all(&raiz).unwrap();
    }

    #[test]
    fn remove_so_pastas_vazias() {
        let raiz = std::env::temp_dir().join(format!("st-teste-{}", Uuid::new_v4()));
        std::fs::create_dir_all(raiz.join("a/b/c")).unwrap();
        std::fs::create_dir_all(raiz.join("d")).unwrap();
        std::fs::write(raiz.join("d/arquivo.png"), b"x").unwrap();
        // "d" tem arquivo: a raiz não pode sumir, mas a/b/c (vazias) somem.
        assert!(!remover_pastas_vazias(&raiz));
        assert!(!raiz.join("a").exists());
        assert!(raiz.join("d/arquivo.png").exists());
        std::fs::remove_dir_all(&raiz).unwrap();
    }
}
