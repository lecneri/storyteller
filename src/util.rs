/// Normaliza um nome: minúsculas, sem acento, espaços e símbolos viram "-".
/// "Família Silva" → "familia-silva", "Super Léo" → "super-leo".
pub fn slug(texto: &str) -> String {
    let ascii = deunicode::deunicode(texto).to_lowercase();
    let mut out = String::with_capacity(ascii.len());
    for c in ascii.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
    }
    out.trim_end_matches('-').to_string()
}

#[cfg(test)]
mod testes {
    use super::slug;

    #[test]
    fn normaliza_nomes() {
        assert_eq!(slug("Família Silva"), "familia-silva");
        assert_eq!(slug("  Super Léo!! "), "super-leo");
        assert_eq!(slug("Léo Mestre Pokémon"), "leo-mestre-pokemon");
    }
}

/// Resultado do banco que pode faltar sem quebrar a tela (lista vazia, contagem zero): em vez de engolir o erro,
/// registra no log com o contexto e segue com o valor padrão.
pub trait OuPadrao<T> {
    fn ou_padrao(self, contexto: &str) -> T;
}

impl<T: Default, E: std::fmt::Display> OuPadrao<T> for Result<T, E> {
    fn ou_padrao(self, contexto: &str) -> T {
        self.unwrap_or_else(|e| {
            tracing::warn!("{contexto}: {e}");
            T::default()
        })
    }
}
