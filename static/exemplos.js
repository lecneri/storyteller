// Família → 🎧 Exemplos das vozes pagas: lista as vozes do Gemini e da ElevenLabs, toca os exemplos guardados
// e gera os que faltam (ação manual, em segundo plano no servidor).
(function () {
  const { el, aviso } = window.St;
  const caixa = document.querySelector('[data-exemplos]');
  if (!caixa) return;
  let tocando = null;
  const tocar = (url) => { if (tocando) tocando.pause(); tocando = new Audio(url); tocando.play().catch((e) => aviso('Não tocou: ' + e.message)); };

  async function carregar() {
    let j;
    try { j = await (await fetch('/vozes/exemplos')).json(); } catch (_) { caixa.replaceChildren(el('p', { class: 'erro' }, 'Não carregou.')); return; }
    const itens = j.itens || [];
    if (!itens.length) {
      caixa.replaceChildren(el('p', { class: 'suave' }, 'Nenhuma voz paga: cadastre a chave do Gemini ou da ElevenLabs em Chaves.'), j.erro ? el('p', { class: 'erro' }, j.erro) : null);
      return;
    }
    const faltam = itens.filter((i) => !i.audio).length;
    const grupos = [...new Set(itens.map((i) => i.grupo))];
    caixa.replaceChildren(
      el('p', {}, '“' + j.texto + '” · ' + (itens.length - faltam) + ' de ' + itens.length + ' com exemplo'),
      j.erro ? el('p', { class: 'erro' }, j.erro) : null,
      el('div', { class: 'linha' },
        el('button', { type: 'button', disabled: j.gerando || !faltam, onclick: gerar },
          j.gerando ? '⏳ Gerando exemplos…' : faltam ? '🎧 Gerar os ' + faltam + ' exemplo(s) que faltam' : '✓ Todas as vozes têm exemplo')),
      grupos.map((g) => el('details', { class: 'memoria', open: true }, el('summary', {}, g + ' (' + itens.filter((i) => i.grupo === g).length + ')'),
        el('div', { class: 'exemplos-lista' }, itens.filter((i) => i.grupo === g).map((i) =>
          el('div', { class: 'linha exemplo-voz' },
            el('button', { type: 'button', class: 'pequeno secundario', disabled: !i.audio, title: i.audio ? 'Ouvir' : 'Ainda sem exemplo',
              onclick: () => tocar(i.audio) }, '▶'),
            el('span', { class: i.audio ? '' : 'suave' }, i.nome),
            // Baixar o exemplo (mp3): serve de amostra da voz para ferramentas de fora (fazer uma música com ela, p. ex.).
            i.audio ? el('a', { class: 'baixar-exemplo', href: i.audio, download: 'voz-' + i.nome.split(' · ')[0].trim().replace(/[^\p{L}\p{N}]+/gu, '-') + '.mp3',
              title: 'Baixar este exemplo (mp3)' }, '⬇') : null))))));
    if (j.gerando) setTimeout(carregar, 4000);
  }
  async function gerar(e) {
    e.currentTarget.disabled = true;
    const r = await fetch('/vozes/exemplos/gerar', { method: 'POST' });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { aviso(j.erro || 'Não começou'); }
    else aviso('Gerando os exemplos no servidor: pode sair da página.', 4000);
    setTimeout(carregar, 1500);
  }
  carregar();
})();
