//! Pedido à IA: schema da resposta, prompt da história e ajuste da resposta às regras do app.

use serde_json::{json, Value};

use super::deteccao::PersonagemIA;
use super::{faixa_texto, regras_faixa, Bloco, Conteudo, MembroCoro, NaCena, Secundario, ANIMACOES, FAIXAS};

pub fn schema_historia() -> Value {
    // À parte: o json! inteiro passa do limite de recursão da macro.
    let coro = json!({
        "type": "array", "description": "só com quem = \"coro\": quem fala junto; senão []",
        "items": { "type": "object", "additionalProperties": false, "required": ["quem", "nome"],
                   "properties": { "quem": { "type": "string", "description": "slug do personagem ou \"voz:<id>\" do secundário" },
                                   "nome": { "type": "string", "description": "nome do secundário (com voz:<id>); senão \"\"" } } }
    });
    json!({
        "type": "object",
                    "additionalProperties": false,
        "required": ["titulo", "faixa", "secundarios", "lugares", "paginas", "memoria"],
        "properties": {
            "titulo": { "type": "string" },
            "memoria": {
                "type": "array",
                "description": "marcações curtas para guardar na memória desta história, SÓ se o briefing ou as instruções pedirem para gravar ou lembrar algo (ex.: cada palavra em inglês ensinada, \"apple (maçã)\"); senão, lista vazia",
                "items": { "type": "string" }
            },
            "lugares": {
                "type": "array",
                "description": "lugares inventados nesta história (não os da lista LUGARES DA FAMÍLIA), com a aparência fixa",
                "items": {
                    "type": "object", "additionalProperties": false, "required": ["nome", "descricao"],
                    "properties": { "nome": { "type": "string" }, "descricao": { "type": "string" } }
                }
            },
            "secundarios": {
                "type": "array",
                "description": "personagens sem ficha que aparecem nas ilustrações, com a aparência fixa",
                "items": {
                    "type": "object", "additionalProperties": false, "required": ["nome", "tipo", "descricao"],
                    "properties": { "nome": { "type": "string" },
                                    "tipo": { "type": "string", "enum": crate::personagens::TIPOS.iter().map(|(k, _)| *k).collect::<Vec<_>>() },
                                    "descricao": { "type": "string" } }
                }
            },
            "faixa": { "type": "string", "description": "público / faixa etária desta história (ex.: 4-6, 8-10, 13-17, adulto)" },
            "paginas": {
                "type": "array",
                "items": {
                    "type": "object",
                    "additionalProperties": false,
                    "required": ["cena", "personagens", "secundarios", "lugar", "animacao", "blocos"],
                    "properties": {
                        "lugar": { "type": "string",
                                   "description": "onde a cena acontece: o slug de um lugar da família, o nome de um lugar da lista lugares, ou \"\"" },
                        "cena": { "type": "string", "description": "Descrição visual da ilustração da página (para o gerador de imagem)" },
                        "personagens": {
                            "type": "array",
                            "items": {
                                "type": "object",
                    "additionalProperties": false,
                                "required": ["slug", "variante"],
                                "properties": { "slug": { "type": "string" }, "variante": { "type": "string" } }
                            }
                        },
                        "secundarios": { "type": "array", "items": { "type": "string" },
                                         "description": "nomes dos secundários (da lista secundarios) que aparecem nesta ilustração" },
                        "animacao": { "type": "string", "enum": ANIMACOES },
                        "blocos": {
                            "type": "array",
                            "items": {
                                "type": "object",
                    "additionalProperties": false,
                                "required": ["quem", "texto", "voz", "nome", "tom", "velocidade", "coro"],
                                "properties": { "quem": { "type": "string" }, "texto": { "type": "string" },
                                                "voz": { "type": "string", "description": "\"\" (voz normal) ou o slug da voz extra do personagem" },
                                                "nome": { "type": "string", "description": "só com quem = \"voz:<id>\": nome do personagem secundário; senão \"\"" },
                                                "tom": { "type": "integer", "description": "só com quem = \"voz:<id>\": -60 (grave) a 60 (agudo); senão 0" },
                                                "velocidade": { "type": "integer", "description": "só com quem = \"voz:<id>\": -40 a 40 (%); senão 0" },
                                                "coro": coro }
                            }
                        }
                    }
                }
            }
        }
    })
}

pub const SISTEMA: &str = "Você é um autor de livros ilustrados em português do Brasil: cada página tem uma ilustração e um texto. \
Cada livro tem uma faixa etária (o público). Adapte tom, temas, vocabulário, tamanho do texto, vilões, conflitos e finais a essa faixa: \
o que serve para 3 anos não serve para 15 nem para adultos, e o contrário também. \
Respeite a ficha de cada personagem (aparência, personalidade, jeito de falar e relações com os outros: quem é irmão, filho, primo de quem). \
A descrição de uma variante diz só o que muda nela (roupa, forma, poderes); o resto da aparência é o da ficha. \
Responda apenas com o JSON pedido.";

#[allow(clippy::too_many_arguments)]
pub fn montar_prompt(
    briefing: &str,
    faixa: &str,
    narracao: &str,
    citados: &[NaCena],
    todos: &[PersonagemIA],
    estilo: &str,
    instrucoes: &str,
    referencias: &[(String, String)],
    vozes_usadas: &[String],
) -> String {
    // Faixa etária: a da história (escolhida pela família) ou, vazia, a IA escolhe pelo briefing e pelas fichas.
    let regras: Vec<String> = FAIXAS
        .iter()
        .map(|f| {
            let (pmin, pmax, wmin, wmax) = regras_faixa(f);
            format!("  {}: {pmin} a {pmax} páginas, {wmin} a {wmax} palavras por página", faixa_texto(f))
        })
        .collect();
    let faixa = faixa.trim();
    let regra_faixa = if faixa.is_empty() {
        "- Faixa etária: escolha em \"faixa\" o público que combina com o briefing (se ele citar idade, série ou para quem é, siga) \
           e com as fichas (ex.: protagonista \"menino de 4 anos\" → 4-6). Na dúvida, 4-6.".to_string()
    } else {
        format!("- Faixa etária: \"{faixa}\" (escolhida pela família; devolva igual em \"faixa\"). Escreva para esse público.")
    };
    let fichas: Vec<Value> = citados
        .iter()
        .filter_map(|c| todos.iter().find(|p| p.slug == c.slug).map(|p| (c, p)))
        .map(|(c, p)| {
            let var_slug = c.variante.clone().or_else(|| p.variante_atual.clone());
            let variante = p
                .variantes
                .as_array()
                .and_then(|a| a.iter().find(|v| Some(v["slug"].as_str().unwrap_or_default().to_string()) == var_slug))
                .cloned();
            // Voz extra pedida no briefing: como o personagem fala nesta história.
            let extra = c.voz.as_ref().and_then(|v| {
                p.vozes_extras.as_array()?.iter().find(|x| x["slug"] == *v).cloned()
            });
            let falas = extra.map(|x| {
                let (vs, lingua) = (x["slug"].as_str().unwrap_or_default(), x["lingua"].as_str().unwrap_or("Português"));
                let em = if lingua == "Português" { String::new() } else { format!(", escritas em {lingua} (frases curtas e palavras simples, para quem está aprendendo)") };
                if c.misto {
                    format!("{} MISTURA as línguas: algumas falas curtas usam voz = \"{vs}\"{em}; logo depois, em outro bloco com voz = \"\", ele mesmo repete ou explica em português, para o leitor aprender.", p.nome)
                } else {
                    format!("TODAS as falas de {} usam voz = \"{vs}\"{em}. O narrador pode contar em português o que ele disse.", p.nome)
                }
            });
            // Sem pedido no briefing: a IA ainda conhece as vozes extras e usa quando a fala for toda naquela língua.
            let falas = falas.or_else(|| falas_livres(&p.nome, &p.vozes_extras));
            json!({
                "slug": p.slug, "nome": p.nome, "tipo": p.tipo,
                "ficha": p.ficha,
                "falas": falas,
                "variante_a_usar": variante.map(|v| json!({
                    "slug": v["slug"], "nome": v["nome"], "forma": v["forma"], "estilo": v["estilo"], "descricao": v["descricao"]
                })),
                // Variantes também citadas no briefing (transformação etc.): a IA usa cada uma onde fizer sentido.
                "tambem_citadas": c.tambem.iter().filter_map(|t| {
                    p.variantes.as_array()?.iter().find(|v| v["slug"] == *t).map(|v| json!({
                        "slug": v["slug"], "nome": v["nome"], "forma": v["forma"], "estilo": v["estilo"], "descricao": v["descricao"]
                    }))
                }).collect::<Vec<_>>(),
                "outras_variantes": p.variantes.as_array().map(|a| {
                    a.iter().filter(|v| v["arquivada"] != true).map(|v| v["slug"].clone()).collect::<Vec<_>>()
                }),
            })
        })
        .collect();

    let modo = if narracao == "narrador" {
        "Narração SÓ COM NARRADOR: cada página tem exatamente UM bloco, com quem = \"narrador\". As falas dos personagens entram no texto do narrador com travessão (— Vamos lá! — disse Léo.)."
    } else {
        "Narração POR PERSONAGEM: cada página tem vários blocos em sequência. Trechos narrados usam quem = \"narrador\"; cada fala usa quem = slug do personagem que fala, com o texto só da fala (sem \"disse fulano\"). Alterne narrador e falas de forma natural. Em cada bloco, voz = \"\", salvo quando o campo \"falas\" do personagem pedir outra. \
         Personagens SECUNDÁRIOS sem ficha (ex.: um vilão só desta história, um bichinho, a professora) também podem falar: \
         use quem = \"voz:<id>\" com uma das VOZES DO SISTEMA abaixo, \"nome\" com o nome dele, e \"tom\"/\"velocidade\" para dar personalidade \
         (vilão: tom grave e mais lento; criaturinha: tom agudo e rápido). Mantenha a MESMA voz, nome, tom e velocidade para o mesmo secundário na história toda, \
         e não deixe dois secundários com a mesma voz E o mesmo tom. Vozes marcadas \"só inglês\" apenas para falas em inglês; \
         se um secundário falar português E palavras em outra língua, use uma voz Multilingual (as que não dizem \"BR\" nem \"só inglês\"), \
         porque as vozes brasileiras sem \"Multilingual\" pronunciam mal outras línguas. \
         Nos blocos dos personagens com ficha e do narrador: nome = \"\", tom = 0, velocidade = 0. \
         Quando VÁRIOS falam a mesma coisa ao mesmo tempo (\"todos gritaram\", \"responderam juntos\"), use UM bloco com quem = \"coro\", \
         o texto da fala e \"coro\" com cada um que fala ({quem: slug, nome: \"\"} ou {quem: \"voz:<id>\" do secundário, nome: nome dele}), \
         em vez de pôr a fala só em um deles. A fala do coro é CURTA: uma frase só, de até 8 palavras, sem vírgulas no meio \
         (\"Até amanhã, tia!\", \"Vamos lá!\"); se o grupo tiver mais a dizer, o resto vai em falas separadas de cada um, \
         porque num coro comprido as vozes se desencontram. Nos outros blocos, coro = []. \
         Somos falantes de PORTUGUÊS DO BRASIL: para os secundários, prefira sempre as vozes brasileiras (as marcadas \"BR\"); \
         se precisar de mais vozes, pode repetir uma brasileira em outro secundário (mesmo que o narrador ou um personagem da família já a use) \
         com \"tom\" bem diferente (30 ou mais de diferença) \
         ou usar uma Multilingual sem sotaque. As vozes \"sotaque leve\" são SÓ para personagem estrangeiro ou quando o briefing pedir."
    };
    let briefing = if briefing.trim().is_empty() {
        "(sem briefing: invente uma história divertida com os personagens disponíveis)".to_string()
    } else {
        briefing.trim().to_string()
    };

    let estilo = if estilo.trim().is_empty() {
        String::new()
    } else {
        format!("- Universo/estilo desta coleção: {}. Mantenha o clima desse universo no texto e nas cenas.\n", estilo.trim())
    };
    let secundarios = if narracao == "narrador" {
        "Personagens secundários sem ficha podem aparecer só na narração."
    } else {
        "Personagens secundários sem ficha podem aparecer e falar com as VOZES DO SISTEMA (quem = \"voz:<id>\")."
    };
    let vozes_sistema = if narracao == "narrador" {
        String::new()
    } else {
        // Sem as vozes que o narrador e os personagens da família já usam (para não confundir quem fala); as
        // brasileiras ficam sempre (são poucas: sem elas a IA só teria vozes estrangeiras), para usar com outro tom.
        let lista: Vec<String> = crate::tts::VOZES
            .iter()
            .filter(|(id, _)| id.starts_with("pt-BR") || !vozes_usadas.iter().any(|u| u == id))
            .map(|(id, n)| format!("- voz:{id} — {n}"))
            .collect();
        format!("VOZES DO SISTEMA (para secundários sem ficha):\n{}\n\n", lista.join("\n"))
    };
    // Instruções da estante (ex.: "Let's learn English": ensinar palavras em inglês).
    let instrucoes = if instrucoes.trim().is_empty() {
        String::new()
    } else {
        format!("INSTRUÇÕES DESTA COLEÇÃO (valem para toda história dela; siga junto com o briefing):\n{}\n\n", instrucoes.trim())
    };
    let anteriores = if referencias.is_empty() {
        String::new()
    } else {
        let lista: Vec<String> = referencias.iter().map(|(t, m)| format!("- \"{t}\": {m}")).collect();
        format!(
            "HISTÓRIAS ANTERIORES (esta história continua a partir delas; respeite o que aconteceu e pode citar):\n{}\n\n",
            lista.join("\n")
        )
    };
    format!(
        "Escreva um livro ilustrado.\n{estilo}\
         {regra_faixa} Tamanho de referência (ajuste à faixa; para outras idades, siga a mais próxima):\n{}\n\
         - {modo}\n\
         - Em cada página: \"cena\" descreve a ilustração (lugar, ação, expressões, enquadramento), sem texto escrito na imagem; \
           \"personagens\" lista quem aparece na ilustração com slug e variante (use a variante_a_usar, salvo se o briefing pedir outra; as variantes em tambem_citadas também foram pedidas: use cada uma nas páginas em que fizer sentido, por exemplo depois de uma transformação, e escreva a cena com a aparência da variante daquela página); \
           \"animacao\" é um efeito leve que combine com a cena, ou \"nenhuma\".\n\
         - Personagens SECUNDÁRIOS (sem ficha) que aparecem nas ilustrações: descreva cada um uma vez em \"secundarios\" \
           (nome, tipo — crianca, animal, robo, vilao, adulto ou criatura — e aparência FIXA e detalhada, como uma ficha para o ilustrador: espécie/idade, corpo, rosto, roupa, cores, acessórios), \
           e em cada página liste em \"secundarios\" os nomes dos que aparecem na ilustração. A aparência não muda entre as páginas.\n\
         - O público fala PORTUGUÊS DO BRASIL: escreva em português brasileiro, com nomes e expressões daqui; palavras ou falas em outra língua \
           só se o briefing ou as instruções da coleção pedirem.\n\
         - Use SOMENTE os personagens abaixo (pelos slugs). {secundarios}\n         - \"memoria\": só se GRAVAR NA MEMÓRIA, o briefing ou as instruções pedirem para gravar ou lembrar algo; uma marcação curta por item \
           (ex.: cada palavra em inglês ensinada, \"apple (maçã)\"). Senão, lista vazia.\n\n\
         PERSONAGENS:\n{}\n\n\
         {vozes_sistema}\
         {anteriores}\
         {instrucoes}\
         BRIEFING DA FAMÍLIA:\n{briefing}\n",
        regras.join("\n"),
        serde_json::to_string_pretty(&fichas).unwrap_or_default()
    )
}

/// Trecho do prompt sobre lugares: os da família citados (com descrição) e como preencher "lugar" e "lugares".
/// Memória citada (#historia:memoria, #memoria) ou da estante (caixa marcada): marcações de outras histórias.
pub fn bloco_memoria(memoria: &[(String, Vec<String>)]) -> String {
    if memoria.is_empty() {
        return String::new();
    }
    let lista: Vec<String> = memoria.iter().map(|(t, itens)| format!("- \"{t}\": {}", itens.join("; "))).collect();
    format!(
        "\nMEMÓRIA (marcações gravadas em outras histórias; use como base, por exemplo para revisar o que já foi aprendido \
         e ensinar coisas novas sem repetir tudo):\n{}\n",
        lista.join("\n")
    )
}

/// Campo "gravar na memória" da nova história: o que a IA deve listar em "memoria".
pub fn bloco_gravar(gravar: &str) -> String {
    let g = gravar.trim();
    if g.is_empty() {
        return String::new();
    }
    format!("\nGRAVAR NA MEMÓRIA (liste em \"memoria\", uma marcação curta por item, só o que aparece nesta história): {g}\n")
}

/// Personagens de uma história continuada (#historia): os da família que estavam nela (com a variante usada)
/// e os secundários dela (nome, aparência e tipo), para a nova história seguir com eles.
pub fn herdar_personagens(conteudo: &Value, todos: &[PersonagemIA]) -> (Vec<NaCena>, Vec<Secundario>) {
    let mut da_familia: Vec<NaCena> = Vec::new();
    let mut somar = |slug: &str, variante: Option<&str>| {
        if !todos.iter().any(|t| t.slug == slug) {
            return;
        }
        let variante = variante.map(str::trim).filter(|v| !v.is_empty()).map(String::from);
        match da_familia.iter_mut().find(|c| c.slug == slug) {
            Some(c) if c.variante.is_none() => c.variante = variante,
            Some(_) => {}
            None => da_familia.push(NaCena { slug: slug.into(), variante, voz: None, misto: false, tambem: Vec::new() }),
        }
    };
    for pg in conteudo["paginas"].as_array().into_iter().flatten() {
        for n in pg["personagens"].as_array().into_iter().flatten() {
            somar(n["slug"].as_str().unwrap_or_default(), n["variante"].as_str());
        }
        for b in pg["blocos"].as_array().into_iter().flatten() {
            somar(b["quem"].as_str().unwrap_or_default(), None);
        }
    }
    let mut secundarios: Vec<Secundario> = serde_json::from_value(conteudo["secundarios"].clone()).unwrap_or_default();
    normalizar_secundarios(&mut secundarios);
    (da_familia, secundarios)
}

/// Secundários que vêm da história continuada: a IA reaproveita com o mesmo nome e aparência.
pub fn bloco_herdados(herdados: &[Secundario]) -> String {
    if herdados.is_empty() {
        return String::new();
    }
    let lista: Vec<String> = herdados.iter().map(|s| format!("- {}: {}", s.nome, s.descricao)).collect();
    format!(
        "\n\nSECUNDÁRIOS DA HISTÓRIA ANTERIOR (esta história continua aquela): se aparecerem, use EXATAMENTE o mesmo nome e a mesma \
         aparência em \"secundarios\".\n{}",
        lista.join("\n")
    )
}

/// Põe na história nova os secundários da continuada: o mesmo nome fica com a aparência de antes; os que não vieram entram na lista.
pub fn juntar_herdados(c: &mut Conteudo, herdados: &[Secundario]) {
    for h in herdados {
        match c.secundarios.iter_mut().find(|s| s.nome.to_lowercase() == h.nome.to_lowercase()) {
            Some(s) => {
                s.descricao = h.descricao.clone();
                if s.tipo.is_empty() {
                    s.tipo = h.tipo.clone();
                }
            }
            None => c.secundarios.push(h.clone()),
        }
    }
}

pub fn bloco_lugares(da_familia: &[Value]) -> String {
    let lista = if da_familia.is_empty() {
        String::new()
    } else {
        format!(
            "LUGARES DA FAMÍLIA (use pelo slug em \"lugar\" nas páginas que se passam neles; a aparência é a da descrição). \
             \"fica_em\" diz dentro de qual lugar ele está: são pontos do mesmo lugar maior, e os personagens podem ir de um a outro. \
             Em cada página use o slug do ponto mais específico em que a cena acontece (o lugar maior só quando não for num ponto):\n{}\n",
            serde_json::to_string_pretty(da_familia).unwrap_or_default()
        )
    };
    format!(
        "\n{lista}- LUGARES: em cada página, \"lugar\" diz onde a cena acontece. Use o slug de um LUGAR DA FAMÍLIA quando for um deles; \
         se a história inventar um lugar que aparece em várias páginas (ex.: a caverna do vilão), descreva-o UMA vez em \"lugares\" \
         (nome e aparência FIXA: formato, cores, objetos marcantes, sem luz nem hora do dia) e use o nome dele em \"lugar\". \
         Lugar de uma página só pode ficar \"\" (a cena já descreve). A hora do dia, a luz e o clima ficam na \"cena\".\n"
    )
}

/// "lugar" de cada página: slug de um lugar da família, nome de um lugar da história, ou "".
pub fn ajustar_lugares(c: &mut super::Conteudo, slugs_familia: &[String]) {
    c.lugares.retain(|l| !l.nome.trim().is_empty());
    for l in &mut c.lugares {
        l.nome = l.nome.trim().to_string();
    }
    let nomes: Vec<String> = c.lugares.iter().map(|l| l.nome.clone()).collect();
    for p in &mut c.paginas {
        let v = p.lugar.trim().trim_start_matches('@').trim_start_matches("lugar:").to_string();
        p.lugar = if slugs_familia.contains(&v) {
            v
        } else if let Some(n) = nomes.iter().find(|n| n.eq_ignore_ascii_case(&v)) {
            n.clone()
        } else {
            String::new()
        };
    }
}

/// Vozes extras disponíveis sem pedido no briefing: fala inteira na língua da voz → usa a voz;
/// fala em português ou misturada → voz normal.
fn falas_livres(nome: &str, vozes_extras: &Value) -> Option<String> {
    let lista: Vec<String> = vozes_extras
        .as_array()?
        .iter()
        .filter(|x| x["lingua"].as_str().is_some_and(|l| l != "Português"))
        .map(|x| format!("voz = \"{}\" quando a fala for INTEIRA em {}", x["slug"].as_str().unwrap_or_default(), x["lingua"].as_str().unwrap_or_default()))
        .collect();
    (!lista.is_empty()).then(|| {
        format!("{nome} tem vozes em outras línguas: {}. Falas em português ou misturadas usam voz = \"\" (se misturar, prefira separar a parte na outra língua num bloco próprio).", lista.join("; "))
    })
}

/// Ajusta a resposta da IA às regras do app: secundários com nome conhecido, personagens só os citados,
/// animação válida, quem inválido vira narrador, voz extra só se existir, modo narrador = 1 bloco por página.
pub fn normalizar(mut c: Conteudo, narracao: &str, citados: &[NaCena], todos: &[PersonagemIA]) -> Conteudo {
    let nomes = normalizar_secundarios(&mut c.secundarios);
    for p in &mut c.paginas {
        p.secundarios = secundarios_na_cena(&p.secundarios, &nomes);
        p.personagens.retain(|n| citados.iter().any(|c| c.slug == n.slug));
        for n in &mut p.personagens {
            if n.variante.as_deref().is_some_and(|v| v.trim().is_empty()) {
                n.variante = None;
            }
        }
        if p.animacao.as_deref().is_some_and(|a| !ANIMACOES.contains(&a)) {
            p.animacao = Some("nenhuma".into());
        }
        for b in &mut p.blocos {
            normalizar_bloco(b, narracao, citados, todos);
            // Gravação só vem do editor (a IA não inventa arquivo); a edição com IA devolve as que continuam valendo.
            b.gravacao = None;
        }
        p.blocos.retain(|b| !b.texto.is_empty());
        if narracao == "narrador" && p.blocos.len() > 1 {
            p.blocos = vec![juntar_em_narrador(&p.blocos)];
        }
    }
    c.paginas.retain(|p| !p.blocos.is_empty());
    acertar_vozes_do_coro(&mut c.paginas);
    c
}

/// Limpa a lista de secundários (sem nome vazio) e devolve os nomes.
fn normalizar_secundarios(lista: &mut Vec<Secundario>) -> Vec<String> {
    for sec in lista.iter_mut() {
        sec.nome = sec.nome.trim().to_string();
        sec.descricao = sec.descricao.trim().to_string();
        if !crate::personagens::TIPOS.iter().any(|(k, _)| *k == sec.tipo) {
            sec.tipo = String::new();
        }
    }
    lista.retain(|s| !s.nome.is_empty());
    lista.iter().map(|s| s.nome.clone()).collect()
}

/// Secundários de uma página: só nomes da lista (com a grafia dela, sem diferenciar maiúsculas), sem repetir.
fn secundarios_na_cena(pedidos: &[String], nomes: &[String]) -> Vec<String> {
    let mut na_cena: Vec<String> = Vec::new();
    for n in pedidos {
        if let Some(x) = nomes.iter().find(|x| x.to_lowercase() == n.trim().to_lowercase()) {
            if !na_cena.contains(x) {
                na_cena.push(x.clone());
            }
        }
    }
    na_cena
}

/// Um bloco: voz do sistema (secundário) mantém nome/tom/velocidade dentro dos limites;
/// os demais perdem esses campos, `quem` desconhecido vira narrador e voz extra inexistente sai.
fn normalizar_bloco(b: &mut Bloco, narracao: &str, citados: &[NaCena], todos: &[PersonagemIA]) {
    b.texto = b.texto.trim().to_string();
    if b.quem == "coro" && narracao != "narrador" {
        let coro = std::mem::take(&mut b.coro);
        for mut m in coro {
            // Secundário com tom/velocidade: "voz:<id>|tom|velocidade".
            let mut partes = m.quem.trim().split('|');
            let quem = partes.next().unwrap_or_default().to_string();
            let mut num = || partes.next().and_then(|x| x.parse::<i32>().ok()).filter(|x| *x != 0);
            let (tom, velocidade) = (num(), num());
            let mut x = Bloco { quem, nome: m.nome.take(), tom, velocidade, ..Bloco::vazio() };
            normalizar_bloco(&mut x, narracao, citados, todos);
            let chave = x.chave_voz();
            if x.quem != "narrador" && !chave.contains(';') && !b.coro.iter().any(|c| c.quem == chave) {
                b.coro.push(MembroCoro { quem: chave, nome: x.nome });
            }
        }
        (b.voz, b.nome, b.tom, b.velocidade) = (None, None, None, None);
        // Coro de um só vira a fala dele; sem ninguém, narrador.
        if b.coro.len() < 2 {
            let um = b.coro.pop();
            let mut partes = um.as_ref().map_or("narrador", |m| m.quem.as_str()).split('|');
            b.quem = partes.next().unwrap_or("narrador").to_string();
            b.tom = partes.next().and_then(|x| x.parse().ok());
            b.velocidade = partes.next().and_then(|x| x.parse().ok());
            b.nome = um.and_then(|m| m.nome);
        }
        return;
    }
    b.coro.clear();
    let sistema = b.quem.strip_prefix("voz:").is_some_and(crate::tts::voz_do_sistema);
    if sistema && narracao != "narrador" {
        b.nome = b.nome.take().map(|n| n.trim().chars().take(40).collect::<String>()).filter(|n| !n.is_empty());
        b.tom = b.tom.map(|t| t.clamp(-60, 60)).filter(|t| *t != 0);
        b.velocidade = b.velocidade.map(|v| v.clamp(-40, 40)).filter(|v| *v != 0);
        b.voz = None;
        return;
    }
    b.nome = None;
    b.tom = None;
    b.velocidade = None;
    if b.quem != "narrador" && !citados.iter().any(|c| c.slug == b.quem) {
        b.quem = "narrador".into();
    }
    let valida = b.voz.as_deref().is_some_and(|v| todos.iter().any(|p| p.slug == b.quem && p.tem_voz(v)));
    if !valida {
        b.voz = None;
    }
}

/// No coro, o secundário fala com a mesma voz (e tom/velocidade) das falas dele na história.
fn acertar_vozes_do_coro(paginas: &mut [super::Pagina]) {
    let vozes: Vec<(String, String)> = paginas
        .iter()
        .flat_map(|p| &p.blocos)
        .filter(|b| b.quem.starts_with("voz:"))
        .filter_map(|b| Some((b.nome.clone()?, b.chave_voz())))
        .collect();
    for b in paginas.iter_mut().flat_map(|p| &mut p.blocos) {
        for m in &mut b.coro {
            if let Some((_, chave)) = m.nome.as_ref().and_then(|n| vozes.iter().find(|(v, _)| v == n)) {
                if m.quem.starts_with("voz:") {
                    m.quem = chave.clone();
                }
            }
        }
    }
}

/// Modo "só narrador": a página vira um bloco único com todo o texto.
fn juntar_em_narrador(blocos: &[Bloco]) -> Bloco {
    let texto = blocos.iter().map(|b| b.texto.as_str()).collect::<Vec<_>>().join(" ");
    Bloco { quem: "narrador".into(), texto, ..Bloco::vazio() }
}


#[cfg(test)]
mod testes {
    use super::*;
    use crate::historias::deteccao::personagem_teste as p;

    #[test]
    fn continuar_historia_traz_os_personagens() {
        let todos = vec![p("pedro", "Pedro", &[], &["normal", "ranger"]), p("ana", "Ana", &[], &[])];
        let antiga = json!({
            "paginas": [
                { "personagens": [{ "slug": "pedro", "variante": "ranger" }, { "slug": "fantasma", "variante": null }],
                  "blocos": [{ "quem": "ana", "texto": "oi" }, { "quem": "narrador", "texto": "x" }] },
                { "personagens": [{ "slug": "pedro", "variante": "normal" }], "blocos": [] }
            ],
            "secundarios": [{ "nome": " Coruja ", "descricao": "coruja cinza de óculos", "tipo": "animal" }]
        });
        let (fam, sec) = herdar_personagens(&antiga, &todos);
        let pares: Vec<(&str, Option<&str>)> = fam.iter().map(|c| (c.slug.as_str(), c.variante.as_deref())).collect();
        assert_eq!(pares, vec![("pedro", Some("ranger")), ("ana", None)]);
        assert_eq!(sec.len(), 1);
        assert_eq!(sec[0].nome, "Coruja");
        assert!(bloco_herdados(&sec).contains("Coruja: coruja cinza de óculos"));

        let mut nova = Conteudo {
            secundarios: vec![Secundario { nome: "coruja".into(), descricao: "outra".into(), tipo: String::new(), voz: String::new() }],
            ..Default::default()
        };
        let mais = Secundario { nome: "Lobo".into(), descricao: "lobo azul".into(), tipo: "animal".into(), voz: String::new() };
        juntar_herdados(&mut nova, &[sec[0].clone(), mais]);
        assert_eq!(nova.secundarios.len(), 2);
        assert_eq!(nova.secundarios[0].descricao, "coruja cinza de óculos");
        assert_eq!(nova.secundarios[0].tipo, "animal");
        assert_eq!(nova.secundarios[1].nome, "Lobo");
    }

    /// Saída estruturada estrita (Anthropic/OpenAI): todo objeto precisa de additionalProperties=false
    /// e de todas as propriedades em "required". Se um campo novo esquecer disso, a IA recusa o pedido.
    fn conferir_estrito(v: &Value, caminho: &str) {
        if v["type"] == "object" {
            assert_eq!(v["additionalProperties"], false, "{caminho}: falta additionalProperties=false");
            let props: Vec<&String> = v["properties"].as_object().map(|o| o.keys().collect()).unwrap_or_default();
            let req: Vec<&str> = v["required"].as_array().map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
            for k in &props {
                assert!(req.contains(&k.as_str()), "{caminho}: \"{k}\" não está em required");
            }
            for (k, filho) in v["properties"].as_object().into_iter().flatten() {
                conferir_estrito(filho, &format!("{caminho}.{k}"));
            }
        }
        if v["type"] == "array" {
            conferir_estrito(&v["items"], &format!("{caminho}[]"));
        }
    }

    #[test]
    fn schema_da_historia_e_estrito() {
        conferir_estrito(&schema_historia(), "historia");
    }

    fn bloco(quem: &str, texto: &str) -> Bloco {
        Bloco { quem: quem.into(), texto: texto.into(), ..Bloco::vazio() }
    }

    fn cena(slug: &str) -> NaCena {
        NaCena { slug: slug.into(), variante: None, voz: None, misto: false, tambem: vec![] }
    }

    #[test]
    fn coro_so_com_quem_esta_na_cena() {
        let citados = vec![cena("pedro")];
        let membro = |q: &str, n: &str| MembroCoro { quem: q.into(), nome: (!n.is_empty()).then(|| n.into()) };
        let mut b = Bloco {
            quem: "coro".into(),
            texto: " Buuu! ".into(),
            coro: vec![membro("pedro", ""), membro("pedro", ""), membro("ana", ""), membro("voz:pt-BR-AntonioNeural", " Vampiro "), membro("voz:xx", "X")],
            ..Bloco::vazio()
        };
        normalizar_bloco(&mut b, "personagens", &citados, &[]);
        assert_eq!((b.quem.as_str(), b.texto.as_str()), ("coro", "Buuu!"));
        assert_eq!(b.coro, vec![membro("pedro", ""), membro("voz:pt-BR-AntonioNeural", "Vampiro")]);
        // Sobrou um: vira a fala dele.
        let mut b = Bloco { quem: "coro".into(), texto: "Oi".into(), coro: vec![membro("voz:pt-BR-AntonioNeural", "Vampiro"), membro("ana", "")], ..Bloco::vazio() };
        normalizar_bloco(&mut b, "personagens", &citados, &[]);
        assert_eq!((b.quem.as_str(), b.nome.as_deref(), b.coro.len()), ("voz:pt-BR-AntonioNeural", Some("Vampiro"), 0));
        // Secundário com tom/velocidade continua com eles.
        let mut b = Bloco { quem: "coro".into(), texto: "Oi".into(), coro: vec![membro("voz:pt-BR-AntonioNeural|-30|0", "Vampiro"), membro("pedro", "")], ..Bloco::vazio() };
        normalizar_bloco(&mut b, "personagens", &citados, &[]);
        assert_eq!(b.coro[0].quem, "voz:pt-BR-AntonioNeural|-30|0");
        // A voz do secundário no coro é a das falas dele.
        let mut paginas = vec![super::super::Pagina { blocos: vec![
            Bloco { quem: "voz:pt-BR-AntonioNeural".into(), nome: Some("Vampiro".into()), tom: Some(-40), texto: "x".into(), ..Bloco::vazio() },
            Bloco { quem: "coro".into(), texto: "y".into(), coro: vec![membro("voz:pt-BR-AntonioNeural", "Vampiro"), membro("pedro", "")], ..Bloco::vazio() },
        ], ..Default::default() }];
        acertar_vozes_do_coro(&mut paginas);
        assert_eq!(paginas[0].blocos[1].coro[0].quem, "voz:pt-BR-AntonioNeural|-40|0");
        // Fala normal não leva coro.
        let mut b = Bloco { quem: "pedro".into(), texto: "Oi".into(), coro: vec![membro("ana", "")], ..Bloco::vazio() };
        normalizar_bloco(&mut b, "personagens", &citados, &[]);
        assert!(b.coro.is_empty());
    }

    fn conteudo(blocos: Vec<Bloco>) -> Conteudo {
        serde_json::from_value(json!({ "paginas": [{ "cena": "", "blocos": blocos }] })).unwrap()
    }

    #[test]
    fn quem_desconhecido_vira_narrador_e_vazios_somem() {
        let c = conteudo(vec![bloco("leo", " Oi! "), bloco("intruso", "Olá"), bloco("leo", "   ")]);
        let c = normalizar(c, "por-personagem", &[cena("leo")], &[p("leo", "Léo", &[], &[])]);
        let b = &c.paginas[0].blocos;
        assert_eq!(b.len(), 2);
        assert_eq!((b[0].quem.as_str(), b[0].texto.as_str()), ("leo", "Oi!"));
        assert_eq!(b[1].quem, "narrador");
    }

    #[test]
    fn voz_extra_so_se_o_personagem_tiver() {
        let mut ok = bloco("leo", "Hello");
        ok.voz = Some("ingles".into());
        let mut ruim = bloco("leo", "Bonjour");
        ruim.voz = Some("frances".into());
        let c = normalizar(conteudo(vec![ok, ruim]), "por-personagem", &[cena("leo")], &[p("leo", "Léo", &[], &[])]);
        assert_eq!(c.paginas[0].blocos[0].voz.as_deref(), Some("ingles"));
        assert_eq!(c.paginas[0].blocos[1].voz, None);
    }

    #[test]
    fn secundario_com_voz_do_sistema_mantem_nome_e_limita_ajustes() {
        let mut b = bloco("voz:en-US-GuyNeural", "Arrr!");
        b.nome = Some("  Capitão  ".into());
        b.tom = Some(-200);
        b.velocidade = Some(0);
        let c = normalizar(conteudo(vec![b, bloco("voz:voz-inventada", "x")]), "por-personagem", &[], &[]);
        let b = &c.paginas[0].blocos;
        assert_eq!(b[0].quem, "voz:en-US-GuyNeural");
        assert_eq!((b[0].nome.as_deref(), b[0].tom, b[0].velocidade), (Some("Capitão"), Some(-60), None));
        // Voz que não existe: vira narrador.
        assert_eq!(b[1].quem, "narrador");
    }

    #[test]
    fn modo_narrador_junta_tudo_num_bloco() {
        let c = conteudo(vec![bloco("narrador", "Era uma vez."), bloco("leo", "— Oi! — disse Léo.")]);
        let c = normalizar(c, "narrador", &[cena("leo")], &[]);
        assert_eq!(c.paginas[0].blocos.len(), 1);
        assert_eq!(c.paginas[0].blocos[0].texto, "Era uma vez. — Oi! — disse Léo.");
    }

    #[test]
    fn secundarios_usam_a_grafia_da_lista_e_paginas_vazias_somem() {
        let c: Conteudo = serde_json::from_value(json!({
            "secundarios": [{ "nome": " Pirata Caveira ", "tipo": "vilao", "descricao": " esqueleto " }, { "nome": "  ", "descricao": "x" },
                            { "nome": "Fada", "tipo": "princesa", "descricao": "asas" }],
            "paginas": [
                { "secundarios": ["pirata caveira", "Pirata Caveira", "Fantasma"], "personagens": [{ "slug": "leo", "variante": "" }, { "slug": "zorgo" }],
                  "animacao": "fogos", "blocos": [{ "quem": "narrador", "texto": "a" }] },
                { "blocos": [{ "quem": "narrador", "texto": " " }] }
            ]
        })).unwrap();
        let c = normalizar(c, "por-personagem", &[cena("leo")], &[]);
        assert_eq!(c.secundarios.len(), 2);
        assert_eq!(c.secundarios[0].descricao, "esqueleto");
        assert_eq!(c.secundarios[0].tipo, "vilao");
        // Tipo que não existe fica vazio (o editor deduz pela descrição).
        assert_eq!(c.secundarios[1].tipo, "");
        assert_eq!(c.paginas.len(), 1);
        let p0 = &c.paginas[0];
        assert_eq!(p0.secundarios, vec!["Pirata Caveira".to_string()]);
        assert_eq!(p0.personagens.len(), 1);
        assert_eq!(p0.personagens[0].variante, None);
        assert_eq!(p0.animacao.as_deref(), Some("nenhuma"));
    }

    #[test]
    fn vozes_extras_vao_para_a_ia_mesmo_sem_pedido() {
        let extras = json!([{ "slug": "ingles", "nome": "Inglês", "lingua": "Inglês" }, { "slug": "robo", "nome": "Robô", "lingua": "Português" }]);
        let t = falas_livres("Pedro", &extras).unwrap();
        assert!(t.contains("voz = \"ingles\" quando a fala for INTEIRA em Inglês"));
        assert!(!t.contains("robo"), "voz extra em português não é de outra língua");
        assert_eq!(falas_livres("Noob", &json!([])), None);
        // No prompt, sem @pedro!ingles: a ficha leva o aviso das vozes.
        let t = montar_prompt("Pedro aprende inglês", "", "por-personagem", &[cena("leo")], &[p("leo", "Léo", &[], &[])], "", "", &[], &[]);
        assert!(t.contains("quando a fala for INTEIRA em Inglês"));
    }

    #[test]
    fn bloco_gravar_so_com_pedido() {
        assert_eq!(bloco_gravar("  "), "");
        assert!(bloco_gravar("as cores em inglês").contains("GRAVAR NA MEMÓRIA (liste em \"memoria\""));
    }

    #[test]
    fn prompt_traz_faixas_e_tira_vozes_ja_usadas() {
        let todos = vec![p("leo", "Léo", &[], &[])];
        let usadas = vec!["pt-BR-FranciscaNeural".to_string(), "en-US-AvaMultilingualNeural".to_string()];
        let t = montar_prompt("O @leo na lua", "13-17", "por-personagem", &[cena("leo")], &todos, "", "", &[], &usadas);
        for f in FAIXAS {
            assert!(t.contains(&format!("{}:", faixa_texto(f))), "falta a regra da faixa {f}");
        }
        assert!(t.contains("\"13-17\" (escolhida pela família"));
        assert!(!t.contains("infantil"));
        assert!(t.contains("voz:en-US-GuyNeural"));
        assert!(!t.contains("voz:en-US-AvaMultilingualNeural"), "voz estrangeira já usada não vai para secundários");
        assert!(t.contains("voz:pt-BR-FranciscaNeural"), "as brasileiras ficam sempre (com outro tom)");
        assert!(t.contains("PORTUGUÊS DO BRASIL") && t.contains("A fala do coro é CURTA"));
        // Só narrador: sem lista de vozes do sistema.
        let t = montar_prompt("", "", "narrador", &[], &todos, "", "", &[], &[]);
        assert!(!t.contains("VOZES DO SISTEMA"));
        assert!(t.contains("sem briefing"));
        assert!(!t.contains("INSTRUÇÕES DESTA COLEÇÃO"));
        let t = montar_prompt("", "", "narrador", &[], &todos, "", "Ensine palavras em inglês", &[], &[]);
        assert!(t.contains("INSTRUÇÕES DESTA COLEÇÃO (valem para toda história dela; siga junto com o briefing):\nEnsine palavras em inglês"));
    }

    #[test]
    fn lugar_da_pagina_e_da_familia_ou_da_historia() {
        let mut c: Conteudo = serde_json::from_value(json!({
            "lugares": [{ "nome": "Caverna do Zorgo", "descricao": "pedras roxas" }, { "nome": " ", "descricao": "" }],
            "paginas": [{ "lugar": "castelo" }, { "lugar": "@lugar:castelo" }, { "lugar": "caverna do zorgo" }, { "lugar": "lua" }, {}]
        }))
        .unwrap();
        ajustar_lugares(&mut c, &["castelo".into()]);
        let l: Vec<&str> = c.paginas.iter().map(|p| p.lugar.as_str()).collect();
        assert_eq!(l, vec!["castelo", "castelo", "Caverna do Zorgo", "", ""]);
        assert_eq!(c.lugares.len(), 1);
        assert!(bloco_lugares(&[json!({ "slug": "castelo" })]).contains("LUGARES DA FAMÍLIA"));
        assert!(!bloco_lugares(&[]).contains("LUGARES DA FAMÍLIA"));
    }

}
