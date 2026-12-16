// Material de apoio (PDF ou .txt) na criação da história: o arquivo vai para /material/extrair, o texto volta e
// segue escondido no formulário junto do briefing. A IA tira dele os fatos (datas, nomes, lugares).
(function () {
  const { el } = window.St;
  // Envia o arquivo e devolve { nome, letras, cortado, texto } ou lança Error com a mensagem do servidor.
  async function extrair(arquivo) {
    const fd = new FormData();
    fd.append('arquivo', arquivo);
    const r = await fetch('/material/extrair', { method: 'POST', body: fd });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.erro || 'erro ' + r.status);
    return j;
  }
  // "12.345 letras" (+ aviso quando só o começo coube).
  const resumo = (j) => j.letras.toLocaleString('pt-BR') + ' letras' + (j.cortado ? ' — é grande: só o começo será usado' : '');
  window.St.material = { extrair, resumo };

  document.querySelectorAll('[data-material]').forEach((caixa) => {
    const arq = caixa.querySelector('input[type=file]');
    const texto = caixa.querySelector('[name=material]');
    const nome = caixa.querySelector('[name=material_nome]');
    const st = caixa.querySelector('[data-material-st]');
    const botoes = () => caixa.closest('form').querySelectorAll('button[type=submit]');
    const limpar = () => { texto.value = ''; nome.value = ''; arq.value = ''; st.textContent = ''; };
    arq.addEventListener('change', async () => {
      const f = arq.files[0];
      if (!f) { limpar(); return; }
      texto.value = ''; nome.value = '';
      st.textContent = 'Lendo ' + f.name + '…';
      botoes().forEach((b) => (b.disabled = true));
      try {
        const j = await extrair(f);
        texto.value = j.texto; nome.value = j.nome;
        st.replaceChildren('✓ ' + j.nome + ' (' + resumo(j) + ') ',
          el('button', { type: 'button', class: 'pequeno secundario', onclick: limpar }, '✕ tirar'));
      } catch (e) {
        arq.value = '';
        st.textContent = '⚠️ ' + e.message;
      }
      botoes().forEach((b) => (b.disabled = false));
    });
  });
})();
