// Sistema: testar os CLIs (Claude, Codex, agy), que rodam no ia-cli.
(function () {
  const { aviso } = window.St;
  const post = (url, corpo) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: corpo ? JSON.stringify(corpo) : undefined })
    .then(async (r) => ({ ok: r.ok, j: await r.json().catch(() => ({})) }));

  document.querySelectorAll('.cli-linha').forEach((linha) => {
    const nome = linha.dataset.cli;
    const testar = linha.querySelector('[data-acao="testar"]');
    if (testar) testar.addEventListener('click', async () => {
      testar.disabled = true; testar.textContent = '⏳ Testando… (até 3 min)';
      let r;
      try { r = await post('/sistema/cli/' + nome + '/testar'); }
      catch (e) { r = { ok: false, j: { erro: 'a conexão caiu antes da resposta (' + e.message + ')' } }; }
      testar.disabled = false; testar.textContent = '🧪 Testar';
      // A situação da linha passa a mostrar o resultado do teste.
      const situ = linha.querySelector('[data-situacao]');
      if (situ && r.j.situacao) situ.textContent = '· ' + r.j.situacao;
      aviso(r.j.ok ? '✅ Funcionando' + (r.j.modelo ? ' · modelo: ' + r.j.modelo : '') : '❌ ' + (r.j.erro || 'falhou').slice(0, 200));
    });
  });
})();

// 🎧 Testar voz do Gemini: manda texto, voz e estilo; toca o mp3 que volta.
(function () {
  const caixa = document.getElementById('voz-teste');
  if (!caixa) return;
  const q = (s) => caixa.querySelector(s);
  const botao = q('[data-voz-ouvir]'), status = q('[data-voz-status]'), audio = q('[data-voz-audio]');
  botao.addEventListener('click', async () => {
    botao.disabled = true; status.textContent = 'Gerando a voz… (até 1 minuto)';
    const inicio = Date.now();
    try {
      const r = await fetch('/sistema/voz-teste', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ texto: q('[data-voz-texto]').value, voz: q('[data-voz-nome]').value, estilo: q('[data-voz-estilo]').value }) });
      if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.erro || 'erro ' + r.status); }
      const blob = await r.blob();
      if (audio.src) URL.revokeObjectURL(audio.src);
      audio.src = URL.createObjectURL(blob); audio.hidden = false; audio.play().catch(() => {});
      status.textContent = 'Pronto em ' + Math.round((Date.now() - inicio) / 1000) + ' s ✓';
    } catch (e) { status.textContent = 'Não deu: ' + e.message; }
    botao.disabled = false;
  });
})();
