//! Catálogo de vozes: o ÚNICO lugar que diz quais vozes uma família pode usar e como aparecem nas telas.
//! Cada voz tem um id direto (o que vai depois de "voz:" numa fala: "pt-BR-AntonioNeural", "gemini:Kore",
//! "eleven:<id>"), o nome para mostrar e a `Voz` completa (para a ficha do personagem e a prévia).
//! As telas só desenham o que vem daqui (GET /vozes e os dados do editor); voz nova entra aqui e aparece em todas.

use serde::Serialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{tts::Voz, AppState};

#[derive(Serialize, Clone)]
pub struct Entrada {
    /// Id direto: "pt-BR-AntonioNeural", "gemini:Kore", "eleven:<id>" ou "eleven:<id>:f".
    pub id: String,
    pub nome: String,
    pub voz: Voz,
}

#[derive(Serialize, Clone)]
pub struct Grupo {
    /// "eleven", "gemini" ou "gratis".
    pub chave: &'static str,
    pub rotulo: &'static str,
    pub icone: &'static str,
    pub vozes: Vec<Entrada>,
}

pub struct Catalogo {
    /// Só os grupos que a família tem, na ordem das listas: ElevenLabs, Gemini, grátis.
    pub grupos: Vec<Grupo>,
    /// A conta ElevenLabs não respondeu (chave errada, sem rede...): as outras vozes seguem valendo.
    pub eleven_erro: Option<String>,
}

/// Id direto de uma voz (o inverso de `tts::voz_direta`, sem o "voz:" nem tom/velocidade).
pub fn id_direto(voz: &Voz) -> String {
    match voz.motor.as_str() {
        "gemini" => format!("gemini:{}", voz.id),
        "eleven" => format!("eleven:{}{}", voz.id, if voz.reserva.contains("Thalita") { ":f" } else { "" }),
        _ => voz.id.clone(),
    }
}

fn entrada(voz: Voz, nome: String) -> Entrada {
    Entrada { id: id_direto(&voz), nome, voz }
}

/// As vozes grátis (valem para todos).
fn gratis() -> Grupo {
    let vozes = crate::tts::VOZES.iter().map(|(id, nome)| entrada(Voz::nova(id, 0, 0).validada(), nome.to_string())).collect();
    Grupo { chave: "gratis", rotulo: "Vozes grátis", icone: "🗣️", vozes }
}

/// As vozes do Gemini (pagas), para quem tem chave do Gemini (da família ou do sistema).
fn gemini() -> Grupo {
    let vozes = crate::voz_gemini::lista_json()
        .into_iter()
        .map(|g| {
            let id = g["id"].as_str().unwrap_or_default();
            let voz = Voz { motor: "gemini".into(), id: id.into(), tom: 0, velocidade: 0, nome: String::new(), reserva: String::new() }.validada();
            entrada(voz, g["nome"].as_str().unwrap_or(id).to_string())
        })
        .collect();
    Grupo { chave: "gemini", rotulo: "Gemini (pagas, mais expressivas)", icone: "✨", vozes }
}

/// As vozes que a família pode usar. `com_eleven` consulta a conta ElevenLabs dela (uma chamada à internet):
/// a abertura do editor passa `false` para não esperar e busca o catálogo inteiro depois, por GET /vozes.
pub async fn catalogo(st: &AppState, familia: Uuid, com_eleven: bool) -> Catalogo {
    let mut grupos = Vec::new();
    let mut eleven_erro = None;
    if com_eleven {
        if let Some((chave, _)) = crate::elevenlabs::chave_da_familia(st, familia).await {
            match crate::elevenlabs::vozes(&chave).await {
                Ok(lista) if !lista.is_empty() => {
                    let vozes = lista
                        .into_iter()
                        .map(|x| {
                            let voz = Voz { motor: "eleven".into(), id: x.id, tom: 0, velocidade: 0, nome: x.nome.clone(), reserva: x.reserva }.validada();
                            entrada(voz, x.nome)
                        })
                        .collect();
                    grupos.push(Grupo { chave: "eleven", rotulo: "ElevenLabs (usa créditos)", icone: "🎙️", vozes });
                }
                Ok(_) => {}
                Err(e) => eleven_erro = Some(format!("{e:#}")),
            }
        }
    }
    if crate::voz_gemini::chave(st, familia).await.is_some() {
        grupos.push(gemini());
    }
    grupos.push(gratis());
    Catalogo { grupos, eleven_erro }
}

impl Catalogo {
    pub fn json(&self) -> Value {
        json!(self.grupos)
    }
    /// As vozes pagas (ElevenLabs e Gemini), com o nome do grupo: para a tela de exemplos.
    pub fn pagas(self) -> Vec<(Voz, String, &'static str)> {
        self.grupos
            .into_iter()
            .filter(|g| g.chave != "gratis")
            .flat_map(|g| {
                let grupo = if g.chave == "eleven" { "ElevenLabs" } else { "Gemini" };
                g.vozes.into_iter().map(move |e| (e.voz, e.nome, grupo))
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tts::voz_direta;

    #[test]
    fn id_direto_volta_a_mesma_voz() {
        for g in [gratis(), gemini()] {
            assert!(!g.vozes.is_empty());
            for e in g.vozes {
                assert_eq!(voz_direta(&format!("voz:{}", e.id)).as_ref(), Some(&e.voz), "{}", e.id);
            }
        }
        let fem = Voz { motor: "eleven".into(), id: "21m00Tcm4TlvDq8ikWAM".into(), tom: 0, velocidade: 0, nome: "Bella".into(), reserva: "pt-BR-ThalitaMultilingualNeural".into() };
        assert_eq!(id_direto(&fem), "eleven:21m00Tcm4TlvDq8ikWAM:f");
        let v = voz_direta(&format!("voz:{}", id_direto(&fem))).unwrap();
        assert_eq!((v.motor.as_str(), v.id.as_str(), v.reserva.as_str()), ("eleven", "21m00Tcm4TlvDq8ikWAM", "pt-BR-ThalitaMultilingualNeural"));
    }
}
