// Configurar voz (narrador ou personagem): escolher voz, tom e velocidade, ouvir prévia e salvar.
// Uso: <div data-voz data-quem="narrador|slug" data-salvar="/url" data-exemplo="texto"></div>
(function () {
  const { el, aviso, seletorVoz } = window.St;
  const caixas = document.querySelectorAll('[data-voz]');
  if (!caixas.length) return;

  let tocando = null;
  async function tocar(voz, texto, botao, exemplo) {
    const rotulo = botao.textContent;
    botao.disabled = true; botao.textContent = '⏳ Gerando…';
    try {
      const r = await fetch('/tts/previa', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ voz, texto, exemplo: !!exemplo }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.erro || 'erro');
      if (tocando) tocando.pause();
      tocando = new Audio(j.audio);
      await tocando.play();
    } catch (e) {
      aviso('Não deu para ouvir: ' + e.message);
    } finally {
      botao.disabled = false; botao.textContent = rotulo;
    }
  }

  fetch('/vozes').then((r) => r.json()).then((dados) => {
    caixas.forEach((caixa) => {
      const quem = caixa.dataset.quem;
      const atual = quem === 'narrador' ? dados.narrador : ((dados.personagens.find((p) => p.slug === quem) || {}).voz || dados.narrador);
      const voz = { ...atual };
      const sel = seletorVoz(dados, voz, () => { tom.value = voz.tom; tom.disabled = voz.motor === 'eleven' || voz.motor === 'gemini'; vel.disabled = voz.motor === 'gemini'; vel.value = voz.velocidade; atualiza(); });
      const rotTom = el('span', { class: 'suave' });
      const rotVel = el('span', { class: 'suave' });
      const atualiza = () => {
        rotTom.textContent = (voz.tom > 0 ? '+' : '') + voz.tom + ' (' + (voz.tom > 0 ? 'mais agudo' : voz.tom < 0 ? 'mais grave' : 'normal') + ')';
        rotVel.textContent = (voz.velocidade > 0 ? '+' : '') + voz.velocidade + '%';
      };
      const tom = el('input', { type: 'range', min: -60, max: 60, step: 5, value: voz.tom, oninput: (e) => { voz.tom = +e.target.value; atualiza(); } });
      const vel = el('input', { type: 'range', min: -40, max: 40, step: 5, value: voz.velocidade, oninput: (e) => { voz.velocidade = +e.target.value; atualiza(); } });
      const texto = el('input', { value: caixa.dataset.exemplo || 'Era uma vez uma aventura incrível!' });
      const ouvir = el('button', { type: 'button', class: 'secundario', title: 'Gera a frase de teste (voz paga: cobra)', onclick: () => tocar(voz, texto.value, ouvir) }, '▶ Ouvir');
      // Exemplo guardado (Família → Exemplos das vozes pagas): não paga de novo.
      const exemplo = el('button', { type: 'button', class: 'secundario', title: 'Toca o exemplo guardado desta voz (sem custo)', onclick: () => tocar(voz, '', exemplo, true) }, '🎧 Exemplo');
      const salvar = async (valor) => {
        const r = await fetch(caixa.dataset.salvar, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ voz: valor }) });
        aviso(r.ok ? 'Voz salva ✓' : 'Não salvou');
        if (r.ok && valor === null) location.reload();
      };
      tom.disabled = voz.motor === 'eleven' || voz.motor === 'gemini'; vel.disabled = voz.motor === 'gemini';
      atualiza();
      caixa.replaceChildren(el('div', { class: 'grade-form' },
        el('label', { class: 'inteiro' }, 'Voz', sel),
        dados.eleven_erro ? el('p', { class: 'inteiro erro' }, 'ElevenLabs: ' + dados.eleven_erro) : null,
        el('label', {}, 'Tom ', rotTom, tom),
        el('label', {}, 'Velocidade ', rotVel, vel),
        el('label', { class: 'inteiro' }, 'Frase de teste', texto),
        el('div', { class: 'inteiro linha' }, exemplo, ouvir,
          el('button', { type: 'button', onclick: () => salvar(voz) }, '💾 Salvar voz'),
          el('button', { type: 'button', class: 'link', onclick: () => salvar(null) }, '↺ voltar ao padrão'))));
    });
  });
})();
