//! Narração: vozes, síntese (edge-tts via script Python) e cache por (texto + voz).

use std::process::Stdio;

use anyhow::{bail, Context};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::{io::AsyncWriteExt, process::Command};
use uuid::Uuid;

use crate::{midia, AppState};

/// Vozes disponíveis (edge-tts). As "Multilingual" também falam português.
pub const VOZES: [(&str, &str); 21] = [
    ("pt-BR-FranciscaNeural", "Francisca · mulher (BR)"),
    ("pt-BR-AntonioNeural", "Antonio · homem (BR)"),
    ("pt-BR-ThalitaMultilingualNeural", "Thalita · mulher jovem (BR)"),
    ("en-US-AvaMultilingualNeural", "Ava · mulher, expressiva"),
    ("en-US-EmmaMultilingualNeural", "Emma · mulher, alegre"),
    ("en-US-AndrewMultilingualNeural", "Andrew · homem, caloroso"),
    ("en-US-BrianMultilingualNeural", "Brian · homem, descontraído"),
    ("fr-FR-VivienneMultilingualNeural", "Vivienne · mulher, sotaque leve"),
    ("fr-FR-RemyMultilingualNeural", "Remy · homem, sotaque leve"),
    ("it-IT-GiuseppeMultilingualNeural", "Giuseppe · homem, sotaque leve"),
    ("en-AU-WilliamMultilingualNeural", "William · homem, sotaque leve"),
    ("ko-KR-HyunsuMultilingualNeural", "Hyunsu · homem jovem, sotaque leve"),
    ("en-US-AnaNeural", "Ana · menina (só inglês)"),
    ("en-GB-MaisieNeural", "Maisie · menina (só inglês britânico)"),
    ("en-US-GuyNeural", "Guy · homem, animado (só inglês)"),
    ("en-US-RogerNeural", "Roger · homem, alegre (só inglês)"),
    ("en-US-ChristopherNeural", "Christopher · homem, voz de narrador (só inglês)"),
    ("en-US-EricNeural", "Eric · homem, calmo (só inglês)"),
    ("en-US-SteffanNeural", "Steffan · homem, sereno (só inglês)"),
    ("en-GB-RyanNeural", "Ryan · homem (só inglês britânico)"),
    ("en-GB-ThomasNeural", "Thomas · homem (só inglês britânico)"),
];

/// Línguas oferecidas para as vozes extras de um personagem (nome, frase de teste).
pub const LINGUAS: [(&str, &str); 9] = [
    ("Português", "Oi! Vamos brincar?"),
    ("Inglês", "Hello! Let's play together!"),
    ("Espanhol", "¡Hola! ¿Vamos a jugar?"),
    ("Francês", "Bonjour ! On joue ensemble ?"),
    ("Italiano", "Ciao! Giochiamo insieme?"),
    ("Alemão", "Hallo! Spielen wir zusammen?"),
    ("Japonês", "こんにちは！いっしょにあそぼう！"),
    ("Coreano", "안녕! 같이 놀자!"),
    ("Chinês", "你好！我们一起玩吧！"),
];

/// Uma voz extra do personagem (ex.: "Inglês").
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct VozExtra {
    #[serde(default)]
    pub slug: String,
    pub nome: String,
    #[serde(default = "lingua_padrao")]
    pub lingua: String,
    pub voz: Voz,
}

fn lingua_padrao() -> String {
    "Português".into()
}

/// Separa a chave de voz de um trecho: "pedro+ingles" → ("pedro", Some("ingles")).
pub fn separar(chave: &str) -> (&str, Option<&str>) {
    match chave.split_once('+') {
        Some((q, v)) if !v.is_empty() => (q, Some(v)),
        Some((q, _)) => (q, None),
        None => (chave, None),
    }
}

/// Fala com uma voz do sistema, sem personagem (ex.: o vilão de uma história só): quem = "voz:<id>".
/// A chave da voz pode trazer tom e velocidade: "voz:<id>|<tom>|<velocidade>".
pub fn voz_direta(chave: &str) -> Option<Voz> {
    let resto = chave.strip_prefix("voz:")?;
    let mut partes = resto.split('|');
    let id = partes.next()?;
    let tom = partes.next().and_then(|t| t.parse().ok()).unwrap_or(0);
    let vel = partes.next().and_then(|t| t.parse().ok()).unwrap_or(0);
    // Voz do Gemini: "voz:gemini:Kore".
    if let Some(g) = id.strip_prefix("gemini:") {
        let v = Voz { motor: "gemini".into(), id: g.into(), tom: 0, velocidade: 0, nome: String::new(), reserva: String::new() };
        return crate::voz_gemini::valida(g).then(|| v.validada());
    }
    // Voz da conta ElevenLabs da família: "voz:eleven:<id>" (não muda o tom; a velocidade vale).
    if let Some((e, feminina)) = eleven_direta(id) {
        let reserva = if feminina { "pt-BR-ThalitaMultilingualNeural" } else { "pt-BR-AntonioNeural" };
        return Some(Voz { motor: "eleven".into(), id: e.into(), tom: 0, velocidade: vel, nome: String::new(), reserva: reserva.into() }.validada());
    }
    VOZES.iter().any(|(v, _)| *v == id).then(|| Voz::nova(id, tom, vel).validada())
}

/// "eleven:<id>" ou "eleven:<id>:f" → (id na ElevenLabs, é voz feminina). O ":f" só escolhe a voz grátis de
/// reserva (mulher), usada se a ElevenLabs falhar e nos links públicos.
fn eleven_direta(id: &str) -> Option<(&str, bool)> {
    let e = id.strip_prefix("eleven:")?;
    let (e, feminina) = match e.strip_suffix(":f") {
        Some(x) => (x, true),
        None => (e, false),
    };
    crate::elevenlabs::id_valido(e).then_some((e, feminina))
}

/// Id de voz que dá para usar direto: grátis da lista, do Gemini ("gemini:<nome>") ou da ElevenLabs ("eleven:<id>").
pub fn voz_do_sistema(id: &str) -> bool {
    VOZES.iter().any(|(v, _)| *v == id) || id.strip_prefix("gemini:").is_some_and(crate::voz_gemini::valida) || eleven_direta(id).is_some()
}

/// Chave de voz de um coro: "coro:pedro;voz:pt-BR-AntonioNeural;voz:gemini:Kore".
pub fn chave_coro<'a>(membros: impl Iterator<Item = &'a str>) -> String {
    let v: Vec<&str> = membros.filter(|m| !m.is_empty() && *m != "coro" && !m.contains(';')).collect();
    format!("coro:{}", v.join(";"))
}

/// Voz de um coro (motor "coro"): as vozes de cada um, resolvidas por `voz_de`, guardadas no id (JSON).
pub fn voz_coro(chave: &str, voz_de: impl Fn(&str) -> Voz) -> Option<Voz> {
    let resto = chave.strip_prefix("coro:")?;
    let membros: Vec<Voz> = resto.split(';').filter(|m| !m.is_empty() && !m.starts_with("coro")).map(&voz_de).collect();
    Some(match membros.len() {
        0 => narrador_padrao(),
        1 => membros.into_iter().next().expect("um"),
        _ => Voz { motor: "coro".into(), id: json!(membros).to_string(), tom: 0, velocidade: 0, nome: String::new(), reserva: String::new() },
    })
}

/// As vozes de quem fala num coro (vazio se não é coro).
pub fn membros(voz: &Voz) -> Vec<Voz> {
    if voz.motor != "coro" {
        return Vec::new();
    }
    serde_json::from_str::<Vec<Voz>>(&voz.id).unwrap_or_default().into_iter().map(Voz::validada).filter(|v| v.motor != "coro").collect()
}

/// Nome curto de uma voz do sistema ("Guy · homem, animado" → "Guy").
pub fn nome_voz(id: &str) -> String {
    if let Some(g) = id.strip_prefix("gemini:") {
        return g.to_string();
    }
    VOZES.iter().find(|(v, _)| *v == id).map(|(_, n)| n.split(" · ").next().unwrap_or(n).to_string()).unwrap_or_default()
}

/// Voz genérica (links públicos) de um trecho: `chave` é "narrador", o slug ou "slug+voz-extra".
pub fn voz_generica(chave: &str, tipo: &str) -> Voz {
    if let Some(v) = voz_coro(chave, |m| voz_generica(m, "")) {
        return v;
    }
    if let Some(v) = voz_direta(chave) {
        // Links públicos não gastam a chave paga: voz do Gemini ou da ElevenLabs vira a grátis equivalente.
        if v.motor == "gemini" || v.motor == "eleven" { v.de_reserva() } else { v }
    } else if chave == "narrador" || tipo.is_empty() || tipo == "narrador" {
        narrador_padrao()
    } else if separar(chave).1.is_some() {
        generica_extra(tipo)
    } else {
        voz_por_tipo(tipo)
    }
}

/// Voz genérica (links públicos) para uma voz extra: precisa ser multilíngue.
pub fn generica_extra(tipo: &str) -> Voz {
    let v = voz_por_tipo(tipo);
    if v.id.contains("Multilingual") { v } else { Voz { id: "en-US-AndrewMultilingualNeural".into(), ..v } }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Voz {
    #[serde(default = "motor_padrao")]
    pub motor: String,
    pub id: String,
    /// Ajuste de tom em Hz (-60 a +60)
    #[serde(default)]
    pub tom: i32,
    /// Ajuste de velocidade em % (-40 a +40)
    #[serde(default)]
    pub velocidade: i32,
    /// Nome para a tela (vozes da ElevenLabs, que não estão na lista fixa).
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub nome: String,
    /// Voz grátis usada quando a ElevenLabs falha (sem chave, sem créditos...).
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub reserva: String,
}

fn motor_padrao() -> String {
    "edge".into()
}

impl Voz {
    pub fn nova(id: &str, tom: i32, velocidade: i32) -> Self {
        Voz { motor: "edge".into(), id: id.into(), tom, velocidade, nome: String::new(), reserva: String::new() }
    }
    /// Garante valores aceitos (voz conhecida e ajustes dentro dos limites).
    pub fn validada(mut self) -> Self {
        if self.motor == "coro" {
            let ms = membros(&self);
            if ms.len() < 2 {
                return ms.into_iter().next().unwrap_or_else(narrador_padrao);
            }
            return Voz { motor: "coro".into(), id: json!(ms).to_string(), tom: 0, velocidade: 0, nome: String::new(), reserva: String::new() };
        }
        if self.motor == "gemini" && crate::voz_gemini::valida(&self.id) {
            self.nome = self.id.clone();
            self.reserva = if crate::voz_gemini::feminina(&self.id) { "pt-BR-ThalitaMultilingualNeural" } else { "pt-BR-AntonioNeural" }.into();
            // O Gemini não muda tom nem velocidade (o jeito de falar vem do estilo).
            self.tom = 0;
            self.velocidade = 0;
            return self;
        }
        if self.motor == "eleven" && crate::elevenlabs::id_valido(&self.id) {
            self.nome = self.nome.trim().chars().take(80).collect();
            if !VOZES.iter().any(|(id, _)| *id == self.reserva) {
                self.reserva = "pt-BR-AntonioNeural".into();
            }
            self.tom = 0; // a ElevenLabs não muda o tom
            self.velocidade = self.velocidade.clamp(-30, 20);
            return self;
        }
        self.nome.clear();
        self.reserva.clear();
        if !VOZES.iter().any(|(id, _)| *id == self.id) {
            self.id = VOZES[0].0.into();
        }
        self.motor = "edge".into();
        self.tom = self.tom.clamp(-60, 60);
        self.velocidade = self.velocidade.clamp(-40, 40);
        self
    }
    /// A voz grátis que substitui uma voz da ElevenLabs quando ela falha.
    pub fn de_reserva(&self) -> Voz {
        Voz::nova(&self.reserva, 0, self.velocidade).validada()
    }
    pub fn de_json(v: &Value) -> Option<Voz> {
        serde_json::from_value::<Voz>(v.clone()).ok().map(Voz::validada)
    }
}

pub fn narrador_padrao() -> Voz {
    Voz::nova("pt-BR-FranciscaNeural", 0, 0)
}

/// Voz padrão de um personagem sem voz configurada, pelo tipo.
pub fn voz_por_tipo(tipo: &str) -> Voz {
    match tipo {
        "crianca" => Voz::nova("pt-BR-ThalitaMultilingualNeural", 25, 5),
        "animal" => Voz::nova("pt-BR-AntonioNeural", 35, 10),
        "vilao" => Voz::nova("pt-BR-AntonioNeural", -20, -10),
        "robo" => Voz::nova("en-US-AndrewMultilingualNeural", -15, -5),
        "criatura" => Voz::nova("en-US-BrianMultilingualNeural", -25, -5),
        _ => Voz::nova("pt-BR-AntonioNeural", 0, 0),
    }
}

#[derive(Serialize, Clone, Debug)]
pub struct Audio {
    pub arquivo: Uuid,
    pub duracao: f32,
    pub palavras: Value,
}

fn hash(voz: &Voz, texto: &str) -> String {
    // "coro2": a mistura do coro mudou (vozes com a mesma duração); os coros antigos são gerados de novo.
    let motor = if voz.motor == "coro" { "coro2" } else { voz.motor.as_str() };
    let chave = json!([motor, voz.id, voz.tom, voz.velocidade, texto]).to_string();
    format!("{:x}", Sha256::digest(chave.as_bytes()))
}

/// Hash do cache de áudio (usado também pela limpeza).
pub fn hash_publico(voz: &Voz, texto: &str) -> String {
    hash(voz, texto.trim())
}

/// Áudio já guardado desta voz e texto (sem gerar).
pub async fn guardado(st: &AppState, familia_id: Uuid, voz: &Voz, texto: &str) -> anyhow::Result<Option<Audio>> {
    do_cache(st, familia_id, &hash(voz, texto.trim())).await
}

async fn do_cache(st: &AppState, familia_id: Uuid, h: &str) -> anyhow::Result<Option<Audio>> {
    let r: Option<(Uuid, f32, Value)> =
        sqlx::query_as("SELECT arquivo, duracao, palavras FROM midia.audios WHERE familia_id = $1 AND hash = $2")
            .bind(familia_id)
            .bind(h)
            .fetch_optional(&st.db)
            .await?;
    Ok(r.map(|(arquivo, duracao, palavras)| Audio { arquivo, duracao, palavras }))
}

/// Devolve o áudio do cache ou gera (ElevenLabs ou edge-tts).
/// Se a ElevenLabs falhar, usa a voz grátis de reserva — guardada com a chave dela, para
/// tentar a ElevenLabs de novo da próxima vez (quando os créditos voltarem).
pub async fn sintetizar(st: &AppState, familia_id: Uuid, familia_slug: &str, texto: &str, voz: &Voz) -> anyhow::Result<Audio> {
    let texto = texto.trim();
    if texto.is_empty() {
        bail!("texto vazio");
    }
    let h = hash(voz, texto);
    if let Some(a) = do_cache(st, familia_id, &h).await? {
        return Ok(a);
    }
    if voz.motor == "coro" {
        return gerar_coro(st, familia_id, familia_slug, texto, voz, &h).await;
    }
    let reserva;
    let mut voz = voz;
    let mut h = h;
    if voz.motor == "eleven" || voz.motor == "gemini" {
        let r = if voz.motor == "gemini" {
            gerar_gemini(st, familia_id, familia_slug, texto, voz, &h).await
        } else {
            gerar_eleven(st, familia_id, familia_slug, texto, voz, &h).await
        };
        match r {
            Ok(a) => return Ok(a),
            Err(e) => tracing::warn!("{} falhou, usando voz grátis: {e:#}", voz.motor),
        }
        reserva = voz.de_reserva();
        voz = &reserva;
        h = hash(voz, texto);
        if let Some(a) = do_cache(st, familia_id, &h).await? {
            return Ok(a);
        }
    }

    // O serviço de voz às vezes falha por instabilidade de rede: tenta até 3 vezes.
    let mut ultima = None;
    for tentativa in 0..3u64 {
        if tentativa > 0 {
            tokio::time::sleep(std::time::Duration::from_millis(800 * tentativa)).await;
        }
        match gerar(st, familia_id, familia_slug, texto, voz, &h).await {
            Ok(a) => return Ok(a),
            Err(e) => {
                tracing::warn!("TTS tentativa {} falhou: {e:#}", tentativa + 1);
                ultima = Some(e);
            }
        }
    }
    Err(ultima.unwrap_or_else(|| anyhow::anyhow!("falha no TTS")))
}

/// Coro: a mesma frase em cada voz (cada uma do cache ou gerada), juntas num áudio só, com um pequeno
/// atraso entre elas para soar como várias pessoas falando juntas.
async fn gerar_coro(st: &AppState, familia_id: Uuid, familia_slug: &str, texto: &str, voz: &Voz, h: &str) -> anyhow::Result<Audio> {
    let ms = membros(voz);
    if ms.is_empty() {
        bail!("coro sem vozes");
    }
    let mut caminhos = Vec::new();
    for m in &ms {
        let a = Box::pin(sintetizar(st, familia_id, familia_slug, texto, m)).await?;
        let c: String = sqlx::query_scalar("SELECT caminho FROM midia.arquivos WHERE id = $1").bind(a.arquivo).fetch_one(&st.db).await?;
        caminhos.push(st.data_dir.join(c));
    }
    // 1) Cada voz sem o silêncio das pontas (cada motor deixa um tanto diferente), para medir só a fala.
    let pasta = std::env::temp_dir();
    let lote = Uuid::new_v4();
    let aparadas: Vec<std::path::PathBuf> = (0..caminhos.len()).map(|i| pasta.join(format!("st-coro-{lote}-{i}.wav"))).collect();
    let tmp = pasta.join(format!("st-coro-{lote}.mp3"));
    let r = async {
        let mut duracoes = Vec::new();
        for (c, a) in caminhos.iter().zip(&aparadas) {
            let saida = Command::new("ffmpeg")
                .args(["-y", "-v", "error", "-i"])
                .arg(c)
                .args(["-af", APARAR_SILENCIO, "-ar", "24000", "-ac", "1"])
                .arg(a)
                .kill_on_drop(true)
                .output()
                .await
                .context("não consegui preparar as vozes do coro")?;
            if !saida.status.success() {
                bail!("ffmpeg (coro): {}", String::from_utf8_lossy(&saida.stderr).trim());
            }
            duracoes.push(duracao_arquivo(a).await.unwrap_or(0.0) as f64);
        }
        // 2) Todas com a mesma duração (a do meio), mudando só a velocidade, e misturadas.
        let mut cmd = Command::new("ffmpeg");
        cmd.args(["-y", "-v", "error"]);
        for a in &aparadas {
            cmd.arg("-i").arg(a);
        }
        cmd.args(["-filter_complex", &filtro_coro(&ritmos_do_coro(&duracoes)), "-map", "[saida]", "-ar", "24000", "-codec:a", "libmp3lame", "-b:a", "64k"]).arg(&tmp);
        let saida = cmd.kill_on_drop(true).output().await.context("não consegui juntar as vozes do coro")?;
        if !saida.status.success() {
            bail!("ffmpeg (coro): {}", String::from_utf8_lossy(&saida.stderr).trim());
        }
        anyhow::Ok((tokio::fs::read(&tmp).await?, duracao_arquivo(&tmp).await.unwrap_or(0.0)))
    }
    .await;
    for a in aparadas.iter().chain([&tmp]) {
        let _ = tokio::fs::remove_file(a).await;
    }
    let (bytes, duracao) = r?;
    guardar(st, familia_id, familia_slug, h, &bytes, duracao, palavras_estimadas(texto, duracao)).await
}

/// Tira o silêncio do começo e do fim de uma voz (o do meio, as pausas da fala, fica).
const APARAR_SILENCIO: &str = "silenceremove=start_periods=1:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_threshold=-45dB,areverse";

/// Quanto acelerar (>1) ou atrasar (<1) cada voz do coro para todas durarem o mesmo: a duração do meio (mediana).
/// No máximo 20% mais devagar ou 25% mais rápido, para a voz não ficar estranha (o que passar disso sobra um pouco).
pub fn ritmos_do_coro(duracoes: &[f64]) -> Vec<f64> {
    let mut validas: Vec<f64> = duracoes.iter().copied().filter(|d| *d > 0.05).collect();
    if validas.len() < 2 {
        return vec![1.0; duracoes.len()];
    }
    validas.sort_by(|a, b| a.total_cmp(b));
    let alvo = validas[validas.len() / 2];
    duracoes.iter().map(|d| if *d > 0.05 { (d / alvo).clamp(0.8, 1.25) } else { 1.0 }).collect()
}

/// Filtro do ffmpeg do coro: cada voz no ritmo dado (`ritmos_do_coro`) e entrando 40 ms depois da anterior
/// (para soar como grupo, não como uma voz só); mistura e iguala o volume.
pub fn filtro_coro(ritmos: &[f64]) -> String {
    let n = ritmos.len();
    let mut f = String::new();
    for (i, r) in ritmos.iter().enumerate() {
        let atraso = i * 40;
        f.push_str(&format!("[{i}:a]aresample=24000,aformat=channel_layouts=mono,atempo={r:.4},adelay={atraso}:all=1[v{i}];"));
    }
    for i in 0..n {
        f.push_str(&format!("[v{i}]"));
    }
    f.push_str(&format!("amix=inputs={n}:duration=longest:normalize=1,loudnorm=I=-16:TP=-1.5:LRA=11[saida]"));
    f
}

/// Gera com a própria voz paga (Gemini ou ElevenLabs), sem cair na voz grátis (para os exemplos).
pub async fn sintetizar_sem_reserva(st: &AppState, familia_id: Uuid, familia_slug: &str, texto: &str, voz: &Voz) -> anyhow::Result<Audio> {
    let texto = texto.trim();
    let h = hash(voz, texto);
    if let Some(a) = do_cache(st, familia_id, &h).await? {
        return Ok(a);
    }
    match voz.motor.as_str() {
        "gemini" => gerar_gemini(st, familia_id, familia_slug, texto, voz, &h).await,
        "eleven" => gerar_eleven(st, familia_id, familia_slug, texto, voz, &h).await,
        _ => sintetizar(st, familia_id, familia_slug, texto, voz).await,
    }
}

/// Gera de novo o áudio desta voz e texto, mesmo já guardado (a fala saiu estranha, cortada ou muda).
/// Sem voz de reserva: se a voz paga falhar, o áudio antigo volta e o erro aparece.
pub async fn regerar(st: &AppState, familia_id: Uuid, familia_slug: &str, texto: &str, voz: &Voz) -> anyhow::Result<Audio> {
    let texto = texto.trim();
    if texto.is_empty() {
        bail!("texto vazio");
    }
    let h = hash(voz, texto);
    let antigo: Option<(Uuid, f32, Value)> =
        sqlx::query_as("DELETE FROM midia.audios WHERE familia_id = $1 AND hash = $2 RETURNING arquivo, duracao, palavras")
            .bind(familia_id)
            .bind(&h)
            .fetch_optional(&st.db)
            .await?;
    let r = sintetizar_sem_reserva(st, familia_id, familia_slug, texto, voz).await;
    if let (Err(_), Some((arquivo, duracao, palavras))) = (&r, antigo) {
        sqlx::query("INSERT INTO midia.audios (familia_id, hash, arquivo, duracao, palavras) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (familia_id, hash) DO NOTHING")
            .bind(familia_id)
            .bind(&h)
            .bind(arquivo)
            .bind(duracao)
            .bind(&palavras)
            .execute(&st.db)
            .await?;
    }
    r
}

/// Voz do Gemini (chave da família ou do sistema). Sem marcas de palavra: estima pelo tamanho de cada uma.
async fn gerar_gemini(st: &AppState, familia_id: Uuid, familia_slug: &str, texto: &str, voz: &Voz, h: &str) -> anyhow::Result<Audio> {
    let Some(chave) = crate::voz_gemini::chave(st, familia_id).await else {
        bail!("sem chave do Gemini");
    };
    let bytes = crate::voz_gemini::sintetizar(&chave, texto, &voz.id, &crate::voz_gemini::estilo_narracao()).await?;
    crate::voz_gemini::registrar(st, familia_id).await;
    let tmp = std::env::temp_dir().join(format!("st-tts-{h}-{}.mp3", Uuid::new_v4()));
    tokio::fs::write(&tmp, &bytes).await?;
    let duracao = duracao_arquivo(&tmp).await.unwrap_or(0.0);
    let _ = tokio::fs::remove_file(&tmp).await;
    guardar(st, familia_id, familia_slug, h, &bytes, duracao, palavras_estimadas(texto, duracao)).await
}

async fn gerar_eleven(st: &AppState, familia_id: Uuid, familia_slug: &str, texto: &str, voz: &Voz, h: &str) -> anyhow::Result<Audio> {
    let Some((chave, modelo)) = crate::elevenlabs::chave_da_familia(st, familia_id).await else {
        bail!("a família não tem chave da ElevenLabs");
    };
    let (bytes, palavras) = crate::elevenlabs::sintetizar(&chave, &modelo, &voz.id, texto, voz.velocidade).await?;
    let tmp = std::env::temp_dir().join(format!("st-tts-{h}-{}.mp3", Uuid::new_v4()));
    tokio::fs::write(&tmp, &bytes).await?;
    let duracao = duracao_arquivo(&tmp).await.unwrap_or(0.0);
    let _ = tokio::fs::remove_file(&tmp).await;
    guardar(st, familia_id, familia_slug, h, &bytes, duracao, palavras).await
}

async fn gerar(st: &AppState, familia_id: Uuid, familia_slug: &str, texto: &str, voz: &Voz, h: &str) -> anyhow::Result<Audio> {
    let tmp = std::env::temp_dir().join(format!("st-tts-{h}-{}.mp3", Uuid::new_v4()));
    let entrada = json!({
        "texto": texto,
        "voz": voz.id,
        "tom": format!("{:+}Hz", voz.tom),
        "velocidade": format!("{:+}%", voz.velocidade),
        "saida": tmp,
    });
    let mut filho = Command::new("python3")
        .arg("/usr/local/bin/st-tts.py")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .context("não consegui iniciar o TTS")?;
    if let Some(mut stdin) = filho.stdin.take() {
        stdin.write_all(entrada.to_string().as_bytes()).await?;
    }
    let saida = tokio::time::timeout(std::time::Duration::from_secs(90), filho.wait_with_output())
        .await
        .context("o TTS demorou demais")??;
    if !saida.status.success() {
        let _ = tokio::fs::remove_file(&tmp).await;
        // A última linha do traceback é a que explica o erro.
        let stderr = String::from_utf8_lossy(&saida.stderr);
        bail!("falha no TTS: {}", stderr.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("?"));
    }
    let palavras = serde_json::from_slice::<Value>(&saida.stdout)
        .ok()
        .and_then(|v| v.get("palavras").cloned())
        .unwrap_or(json!([]));
    let bytes = tokio::fs::read(&tmp).await.context("o TTS não gerou o arquivo")?;
    let duracao = duracao_arquivo(&tmp).await.unwrap_or(0.0);
    let _ = tokio::fs::remove_file(&tmp).await;
    guardar(st, familia_id, familia_slug, h, &bytes, duracao, palavras).await
}

async fn guardar(st: &AppState, familia_id: Uuid, familia_slug: &str, h: &str, bytes: &[u8], duracao: f32, palavras: Value) -> anyhow::Result<Audio> {
    let pasta = format!("familias/{familia_slug}/audio");
    let arquivo = midia::salvar(st, familia_id, &pasta, bytes, "audio/mpeg", "mp3").await?;
    sqlx::query(
        "INSERT INTO midia.audios (familia_id, hash, arquivo, duracao, palavras) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (familia_id, hash) DO NOTHING",
    )
    .bind(familia_id)
    .bind(h)
    .bind(arquivo)
    .bind(duracao)
    .bind(&palavras)
    .execute(&st.db)
    .await?;
    Ok(Audio { arquivo, duracao, palavras })
}

pub async fn duracao_arquivo(caminho: &std::path::Path) -> anyhow::Result<f32> {
    let out = Command::new("ffprobe")
        .args(["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0"])
        .arg(caminho)
        .output()
        .await?;
    Ok(String::from_utf8_lossy(&out.stdout).trim().parse()?)
}

/// Marcas de palavra [início, duração, palavra] estimadas para um áudio sem marcas (voz gravada):
/// divide a duração pelo tamanho de cada palavra, para o destaque acompanhar mais ou menos a fala.
pub fn palavras_estimadas(texto: &str, duracao: f32) -> Value {
    let palavras: Vec<&str> = texto.split_whitespace().filter(|p| p.chars().any(char::is_alphanumeric)).collect();
    let peso = |p: &str| p.chars().filter(|c| c.is_alphanumeric()).count().max(1) as f64 + 1.0;
    let total: f64 = palavras.iter().map(|p| peso(p)).sum();
    if palavras.is_empty() || duracao <= 0.0 {
        return json!([]);
    }
    let duracao = f64::from(duracao);
    let mut t = 0.0;
    let marcas: Vec<Value> = palavras
        .iter()
        .map(|p| {
            let d = duracao * peso(p) / total;
            let m = json!([(t * 1000.0f64).round() / 1000.0, (d * 1000.0f64).round() / 1000.0, p]);
            t += d;
            m
        })
        .collect();
    json!(marcas)
}

/// Só consulta o cache (não gera).
pub async fn no_cache(st: &AppState, familia_id: Uuid, texto: &str, voz: &Voz) -> anyhow::Result<Option<Audio>> {
    do_cache(st, familia_id, &hash(voz, texto.trim())).await
}

/// Vozes de uma família: narrador + cada personagem (configurada ou padrão pelo tipo) + vozes extras.
pub struct VozesFamilia {
    pub narrador: Voz,
    pub personagens: Vec<(String, Voz)>,
    /// ("pedro+ingles", voz)
    pub extras: Vec<(String, Voz)>,
}

impl VozesFamilia {
    /// `quem` é "narrador", o slug do personagem ou a chave de uma voz extra ("pedro+ingles").
    pub fn de(&self, quem: &str) -> Voz {
        if let Some(v) = voz_coro(quem, |m| self.de(m)) {
            return v;
        }
        if quem == "narrador" {
            return self.narrador.clone();
        }
        if let Some(v) = voz_direta(quem) {
            return v;
        }
        if let Some((_, v)) = self.extras.iter().find(|(k, _)| k == quem) {
            return v.clone();
        }
        let (base, _) = separar(quem);
        self.personagens
            .iter()
            .find(|(s, _)| s == base)
            .map(|(_, v)| v.clone())
            .unwrap_or_else(|| self.narrador.clone())
    }
}

pub async fn vozes_da_familia(st: &AppState, familia_id: Uuid) -> anyhow::Result<VozesFamilia> {
    let config: Value = sqlx::query_scalar("SELECT config FROM acesso.familias WHERE id = $1")
        .bind(familia_id)
        .fetch_one(&st.db)
        .await?;
    let narrador = Voz::de_json(&config["narrador"]).unwrap_or_else(narrador_padrao);
    let linhas: Vec<(String, String, Value, Value)> =
        sqlx::query_as("SELECT slug, tipo, voz_padrao, vozes_extras FROM conteudo.personagens WHERE familia_id = $1")
            .bind(familia_id)
            .fetch_all(&st.db)
            .await?;
    let mut personagens = Vec::new();
    let mut extras = Vec::new();
    for (slug, tipo, v, ex) in linhas {
        for e in serde_json::from_value::<Vec<VozExtra>>(ex).unwrap_or_default() {
            extras.push((format!("{slug}+{}", e.slug), e.voz.validada()));
        }
        personagens.push((slug, Voz::de_json(&v).unwrap_or_else(|| voz_por_tipo(&tipo))));
    }
    Ok(VozesFamilia { narrador, personagens, extras })
}

#[cfg(test)]
mod testes {
    use super::*;

    #[test]
    fn coro_junta_as_vozes() {
        let chave = chave_coro(["pedro", "voz:pt-BR-AntonioNeural", "coro", ""].into_iter());
        assert_eq!(chave, "coro:pedro;voz:pt-BR-AntonioNeural");
        let v = voz_coro(&chave, |m| voz_direta(m).unwrap_or_else(narrador_padrao)).unwrap();
        assert_eq!(v.motor, "coro");
        let ms = membros(&v);
        assert_eq!(ms.len(), 2);
        assert_eq!(ms[1].id, "pt-BR-AntonioNeural");
        // Um só vira a voz dele; nenhum, o narrador.
        assert_eq!(voz_coro("coro:voz:pt-BR-AntonioNeural", |m| voz_direta(m).unwrap()).unwrap().id, "pt-BR-AntonioNeural");
        assert_eq!(voz_coro("coro:", |_| unreachable!()).unwrap(), narrador_padrao());
        assert!(voz_coro("pedro", |_| narrador_padrao()).is_none());
        // Link público: Gemini no coro vira a grátis.
        let g = voz_generica("coro:voz:gemini:Kore;voz:pt-BR-AntonioNeural", "");
        assert!(membros(&g).iter().all(|m| m.motor == "edge"));
        let f = filtro_coro(&[1.0, 0.9, 1.25]);
        assert!(f.contains("atempo=0.9000,adelay=40:all=1") && f.contains("adelay=80:all=1") && f.contains("amix=inputs=3"));
        // Durações diferentes → todas no tempo da do meio (3 s), dentro do limite.
        let r = ritmos_do_coro(&[2.7, 3.0, 4.5]);
        assert!((r[0] - 0.9).abs() < 1e-9 && r[1] == 1.0 && r[2] == 1.25);
        assert_eq!(ritmos_do_coro(&[3.0, 0.0]), vec![1.0, 1.0]);
    }

    #[test]
    fn voz_da_elevenlabs_nas_falas() {
        let v = voz_direta("voz:eleven:21m00Tcm4TlvDq8ikWAM|20|10").unwrap();
        assert_eq!((v.motor.as_str(), v.id.as_str(), v.tom, v.velocidade, v.reserva.as_str()), ("eleven", "21m00Tcm4TlvDq8ikWAM", 0, 10, "pt-BR-AntonioNeural"));
        assert_eq!(voz_direta("voz:eleven:21m00Tcm4TlvDq8ikWAM:f").unwrap().reserva, "pt-BR-ThalitaMultilingualNeural");
        assert!(voz_direta("voz:eleven:x y").is_none());
        assert!(voz_do_sistema("eleven:21m00Tcm4TlvDq8ikWAM:f") && !voz_do_sistema("eleven:"));
        // Link público: vira a grátis de reserva (não gasta créditos da família).
        let g = voz_generica("voz:eleven:21m00Tcm4TlvDq8ikWAM:f", "");
        assert_eq!((g.motor.as_str(), g.id.as_str()), ("edge", "pt-BR-ThalitaMultilingualNeural"));
        // No coro também.
        let c = voz_generica("coro:voz:eleven:21m00Tcm4TlvDq8ikWAM;voz:pt-BR-AntonioNeural", "");
        assert!(membros(&c).iter().all(|m| m.motor == "edge"));
    }

    #[test]
    fn voz_do_gemini_nas_falas() {
        let v = voz_direta("voz:gemini:Kore|20|10").unwrap();
        assert_eq!((v.motor.as_str(), v.id.as_str(), v.tom, v.velocidade), ("gemini", "Kore", 0, 0));
        assert_eq!(v.reserva, "pt-BR-ThalitaMultilingualNeural");
        assert!(voz_direta("voz:gemini:Inventada").is_none());
        // Link público: vira a voz grátis equivalente (não gasta a chave).
        assert_eq!(voz_generica("voz:gemini:Puck", "").motor, "edge");
        assert_eq!(voz_generica("voz:gemini:Puck", "").id, "pt-BR-AntonioNeural");
        // Da ficha (JSON): voz desconhecida do Gemini vira voz grátis válida.
        let x = Voz::de_json(&json!({ "motor": "gemini", "id": "Nada" })).unwrap();
        assert_eq!(x.motor, "edge");
    }

    #[test]
    fn palavras_estimadas_cobrem_a_duracao() {
        let m = palavras_estimadas("Oi, vovó! — tudo bem?", 4.0);
        let m = m.as_array().unwrap();
        assert_eq!(m.len(), 4);
        assert_eq!(m[0][0], 0.0);
        assert_eq!(m[1][2], "vovó!");
        let fim = m[3][0].as_f64().unwrap() + m[3][1].as_f64().unwrap();
        assert!((fim - 4.0).abs() < 0.01);
        assert_eq!(palavras_estimadas("", 3.0), json!([]));
    }

    #[test]
    fn valida_voz() {
        let v = Voz::nova("voz-inexistente", 500, -500).validada();
        assert_eq!(v.id, VOZES[0].0);
        assert_eq!((v.tom, v.velocidade), (60, -40));
        assert_ne!(hash(&narrador_padrao(), "oi"), hash(&narrador_padrao(), "olá"));
        assert_eq!(separar("pedro+ingles"), ("pedro", Some("ingles")));
        assert_eq!(separar("pedro"), ("pedro", None));
        assert_eq!(separar("pedro+"), ("pedro", None));
    }

    #[test]
    fn voz_do_sistema_com_ajustes() {
        let v = voz_direta("voz:en-US-GuyNeural|-30|10").unwrap();
        assert_eq!((v.id.as_str(), v.tom, v.velocidade), ("en-US-GuyNeural", -30, 10));
        // Ajustes fora do limite são cortados; sem ajustes = 0.
        let v = voz_direta("voz:en-US-GuyNeural|-999|999").unwrap();
        assert_eq!((v.tom, v.velocidade), (-60, 40));
        assert_eq!(voz_direta("voz:en-US-GuyNeural").unwrap().tom, 0);
        assert!(voz_direta("voz:inventada").is_none());
        assert!(voz_direta("pedro").is_none());
        assert_eq!(nome_voz("en-US-GuyNeural"), "Guy");
    }

    #[test]
    fn vozes_genericas_dos_links_publicos() {
        assert_eq!(voz_generica("narrador", "narrador"), narrador_padrao());
        assert_eq!(voz_generica("pedro", "crianca"), voz_por_tipo("crianca"));
        assert_eq!(voz_generica("pedro", ""), narrador_padrao());
        assert_eq!(voz_generica("voz:en-US-GuyNeural", "").id, "en-US-GuyNeural");
        // Voz extra (outra língua) precisa ser multilíngue.
        for tipo in ["crianca", "animal", "vilao", "robo", "criatura", "adulto"] {
            assert!(voz_generica("pedro+ingles", tipo).id.contains("Multilingual"), "{tipo}");
        }
    }

    #[test]
    fn vozes_da_familia_resolvem_extras_e_sistema() {
        let v = VozesFamilia {
            narrador: narrador_padrao(),
            personagens: vec![("pedro".into(), Voz::nova("en-US-AndrewMultilingualNeural", 25, 5))],
            extras: vec![("pedro+ingles".into(), Voz::nova("en-US-AnaNeural", 0, 0))],
        };
        assert_eq!(v.de("narrador"), narrador_padrao());
        assert_eq!(v.de("pedro").id, "en-US-AndrewMultilingualNeural");
        assert_eq!(v.de("pedro+ingles").id, "en-US-AnaNeural");
        // Voz extra que não existe mais: volta para a voz do personagem.
        assert_eq!(v.de("pedro+frances").id, "en-US-AndrewMultilingualNeural");
        assert_eq!(v.de("voz:en-US-GuyNeural").id, "en-US-GuyNeural");
        assert_eq!(v.de("desconhecido"), narrador_padrao());
    }

    #[test]
    fn todas_as_vozes_da_lista_sao_validas() {
        for (id, nome) in VOZES {
            assert_eq!(Voz::nova(id, 0, 0).validada().id, id);
            assert!(!nome.is_empty());
        }
        assert!(LINGUAS.iter().any(|(n, _)| *n == "Inglês"));
    }
}
