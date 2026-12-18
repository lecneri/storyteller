// Editor: quem fala, vozes (prévia, ouvir, gravar a própria voz) e a narração com IA.
// Recebe do editor (editor.js) o estado e as funções comuns em E.
window.EditorFalas = function (E) {
  const { el, aviso, postJson, estado, personagens, mudou, personagem, chaveVoz, nomeVoz, miniatura, vozesSistema, salvar, desenhar } = E;

  function avatar(quem, pag) {
    if (quem === 'narrador') return el('div', { class: 'avatar', title: 'Narrador' }, '🎙️');
    if (quem.startsWith('voz:')) return el('div', { class: 'avatar', title: 'Voz do sistema' }, '🎭');
    if (quem === 'coro') return el('div', { class: 'avatar', title: 'Coro' }, '👥');
    // Foto da variante que está na cena desta página (ex.: Ranger Vermelho), senão a atual.
    const naCena = ((pag && pag.personagens) || []).find((n) => n.slug === quem);
    const src = miniatura(quem, naCena && naCena.variante);
    const emoji = { animal: '🐶', robo: '🤖', vilao: '😈', adulto: '🧑', criatura: '🐉' }[(personagem(quem) || {}).tipo] || '🧒';
    return src ? el('img', { class: 'avatar', src, alt: '' }) : el('div', { class: 'avatar' }, emoji);
  }
  const nomeDe = (quem, b) => (quem === 'narrador' ? 'Narrador'
    : quem === 'coro' ? juntarNomes(((b && b.coro) || []).map((m) => nomeDe(m.quem, m)))
    : quem.startsWith('voz:') ? ((b && b.nome) || nomeVoz(quem.slice(4).split('|')[0]))
    : (personagem(quem) || {}).nome || quem);
  // Igual ao player (juntar_nomes): "Ana", "Ana e Bia", "Ana, Bia e Caio"; sem ninguém, "Coro".
  const juntarNomes = (ns) => (!ns.length ? 'Coro' : ns.length === 1 ? ns[0] : ns.slice(0, -1).join(', ') + ' e ' + ns[ns.length - 1]);

  // Coro ("todos falam juntos"): quem pode entrar são os que falam ou aparecem na história.
  function candidatosCoro(b, pag) {
    const lista = [];
    const por = (m) => (m.quem.startsWith('voz:') && m.nome ? 'n:' + m.nome : 'q:' + m.quem.split('|')[0]);
    const pôr = (m) => { if (m.quem && !lista.some((x) => por(x) === por(m))) lista.push(m); };
    (b.coro || []).forEach(pôr);
    for (const p of [pag, ...estado.paginas]) {
      (p.personagens || []).forEach((n) => pôr({ quem: n.slug }));
      for (const x of p.blocos || []) {
        if (x.quem === 'narrador' || x.quem === 'coro') (x.coro || []).forEach(pôr);
        else if (x.quem.startsWith('voz:')) { if (x.nome) pôr({ quem: chaveVoz(x), nome: x.nome }); }
        else pôr({ quem: x.quem });
      }
    }
    return { lista, por };
  }
  function coroUI(b, pag) {
    const { lista, por } = candidatosCoro(b, pag);
    const marcado = (m) => (b.coro || []).some((x) => por(x) === por(m));
    return el('div', { class: 'coro-membros' }, el('span', { class: 'suave' }, '👥 Falam juntos:'),
      lista.map((m) => el('button', { type: 'button', class: 'pequeno' + (marcado(m) ? '' : ' secundario'), onclick: () => {
        b.coro = marcado(m) ? b.coro.filter((x) => por(x) !== por(m)) : [...(b.coro || []), m];
        mudou(); desenhar();
      } }, (marcado(m) ? '✓ ' : '+ ') + nomeDe(m.quem, m))),
      (b.coro || []).length < 2 ? el('span', { class: 'suave' }, 'escolha pelo menos dois') : null);
  }

  // Prévia de uma voz na lista: personagem (com a voz dele) ou voz do sistema.
  // O objeto de voz de um id direto, como o catálogo dá (a prévia e o servidor falam essa língua).
  function vozDoCatalogo(id) {
    const e = window.St.vozes.achar(E.catalogoVozes, id);
    if (!e) throw new Error('essa voz não está mais na lista');
    return e.voz;
  }

  async function previaVoz(op, botao) {
    botao.textContent = '⏳';
    try {
      const r = op.sistema
        ? await fetch('/tts/previa', { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ voz: vozDoCatalogo(op.sistema), exemplo: true }) })
        : await fetch(location.pathname + '/bloco-audio', { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ quem: op.valor, texto: op.valor === 'narrador' ? 'Era uma vez, num lugar muito distante…' : 'Oi! Eu sou ' + op.nome + '!' }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.erro || 'erro');
      if (tocando) tocando.pause();
      tocando = new Audio(j.audio);
      await tocando.play();
    } catch (e) { aviso('Não deu para ouvir: ' + e.message); }
    finally { botao.textContent = '▶'; }
  }

  // Seletor de quem fala: personagens e, à parte, as vozes do sistema (para um vilão de uma história só,
  // sem criar personagem). Cada opção tem ▶ para ouvir antes de escolher.
  function seletorQuem(b, pag) {
    // Variante na cena desta página (se o personagem estiver nela).
    const cenaDe = (slug) => (pag.personagens || []).find((n) => n.slug === slug);
    const ops = [
      { grupo: 'Personagens' },
      { valor: 'narrador', nome: 'Narrador', rot: '🎙️ Narrador' },
      { valor: 'coro', nome: 'Coro', rot: '👥 Coro (a mesma fala, várias vozes)', semPrevia: true },
      ...personagens.flatMap((p) => {
        const vs = (p.variantes || []).filter((v) => !v.arquivada);
        // Com mais de uma variante, cada uma aparece abaixo do personagem: escolher põe essa variante na cena.
        return [{ valor: p.slug, nome: p.nome, rot: p.nome },
          ...(vs.length > 1 ? vs.map((v) => ({ valor: p.slug, variante: v.slug, nome: p.nome, rot: '↳ ' + v.nome })) : [])];
      }),
      // Vozes sem personagem: os grupos do catálogo (ElevenLabs, Gemini, grátis), como vierem.
      ...E.catalogoVozes.flatMap((g) => [{ grupo: 'Sem personagem · ' + g.rotulo },
        ...g.vozes.map((v) => ({ valor: 'voz:' + v.id, sistema: v.id, nome: v.nome.split(' · ')[0], rot: g.icone + ' ' + v.nome }))]),
    ];
    const vNaCena = (cenaDe(b.quem) || {}).variante;
    const vNome = vNaCena && ((((personagem(b.quem) || {}).variantes || []).filter((v) => !v.arquivada).length > 1
      && ((personagem(b.quem).variantes.find((v) => v.slug === vNaCena)) || {}).nome) || '');
    const botao = el('button', { type: 'button', class: 'quem-botao secundario' }, nomeDe(b.quem, b) + (vNome ? ' · ' + vNome : '') + ' ▾');
    if (estado.narracao === 'narrador') { botao.disabled = true; return botao; }
    const lista = el('div', { class: 'quem-lista', hidden: true },
      ops.map((op) => op.grupo ? el('div', { class: 'quem-grupo' }, op.grupo)
        : el('div', { class: 'quem-op' + (op.variante ? ' quem-sub' : '') + (op.valor === b.quem
            && (op.variante ? (cenaDe(op.valor) || {}).variante === op.variante : !(cenaDe(op.valor) || {}).variante) ? ' ativa' : '') },
            op.semPrevia ? el('span', { class: 'quem-sem-previa' })
              : el('button', { type: 'button', class: 'pequeno secundario', title: 'Ouvir', onclick: (e) => { e.stopPropagation(); previaVoz(op, e.currentTarget); } }, '▶'),
            el('button', { type: 'button', class: 'link quem-escolher', onclick: () => {
              if (b.quem !== op.valor) delete b.voz;
              if (op.valor === 'coro' && b.quem !== 'coro') {
                // Quem falava entra no coro.
                b.coro = b.quem === 'narrador' ? [] : [b.quem.startsWith('voz:') ? { quem: chaveVoz(b), nome: b.nome } : { quem: b.quem }];
              } else if (op.valor !== 'coro') delete b.coro;
              b.quem = op.valor; if (!op.sistema) { delete b.nome; delete b.tom; delete b.velocidade; }
              if (op.variante) {
                const n = cenaDe(op.valor);
                if (n) n.variante = op.variante; else (pag.personagens = pag.personagens || []).push({ slug: op.valor, variante: op.variante });
              }
              lista.hidden = true; mudou(); desenhar();
            } }, op.rot))));
    const fechar = (e) => { if (!caixa.contains(e.target)) { lista.hidden = true; document.removeEventListener('click', fechar); } };
    botao.addEventListener('click', () => {
      lista.hidden = !lista.hidden;
      if (!lista.hidden) setTimeout(() => document.addEventListener('click', fechar), 0);
    });
    const caixa = el('span', { class: 'quem-caixa' }, botao, lista);
    return caixa;
  }

  let tocando = null;
  async function ouvirBloco(b, botao) {
    if (b.gravacao) {
      if (tocando) tocando.pause();
      tocando = new Audio('/midia/' + b.gravacao.id);
      tocando.play().catch((e) => aviso('Não deu para ouvir: ' + e.message));
      return;
    }
    if (!(b.texto || '').trim()) { aviso('Bloco vazio.'); return; }
    botao.textContent = '⏳';
    try {
      const r = await fetch(location.pathname + '/bloco-audio', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ quem: vozDaFala(b), texto: b.texto }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.erro || 'erro');
      // Ouvir gera a voz da IA (fica guardada): a fala passa a contar como narrada.
      (narradas = narradas || new Set()).add(chaveFala(b));
      atualizarEstados();
      if (tocando) tocando.pause();
      tocando = new Audio(j.audio);
      await tocando.play();
    } catch (e) {
      aviso('Não deu para ouvir: ' + e.message);
    } finally {
      botao.textContent = '▶';
    }
  }

  // ───────────── Voz gravada (dublagem) ─────────────
  // A família grava a própria voz numa fala; ela toca no lugar da voz automática (leitor, vídeo, link).
  let gravando = null; // { b, rec, inicio, timer }
  const segundos = (d) => (Math.round(d * 10) / 10).toString().replace('.', ',') + ' s';
  async function gravarFala(b) {
    if (gravando) { if (gravando.b === b) gravando.rec.stop(); else aviso('Termine a outra gravação primeiro.'); return; }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) {
      aviso('Este navegador não grava áudio.'); return;
    }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (e) { aviso('Sem acesso ao microfone: libere o microfone para este site e tente de novo.', 5000); return; }
    const tipo = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'].find((t) => MediaRecorder.isTypeSupported(t));
    const rec = new MediaRecorder(stream, tipo ? { mimeType: tipo } : undefined);
    const partes = [];
    const g = gravando = { b, rec, inicio: Date.now(), timer: null };
    rec.ondataavailable = (e) => { if (e.data.size) partes.push(e.data); };
    rec.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      clearInterval(g.timer); gravando = null; desenhar();
      if (Date.now() - g.inicio < 500) { aviso('Gravação curta demais.'); return; }
      const fd = new FormData();
      fd.append('arquivo', new Blob(partes, { type: rec.mimeType || 'audio/webm' }), 'fala');
      aviso('Enviando a gravação…', 10000);
      try {
        const r = await fetch(location.pathname + '/gravacao', { method: 'POST', body: fd });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.erro || 'erro ' + r.status);
        b.gravacao = { id: j.id, duracao: j.duracao };
        mudou(); desenhar(); await salvar(); verNarracao();
        aviso('Voz gravada ✓ (' + segundos(j.duracao) + ')');
      } catch (e) { aviso('Não salvou a gravação: ' + e.message, 5000); }
    };
    rec.start();
    g.timer = setInterval(() => {
      const t = Math.floor((Date.now() - g.inicio) / 1000);
      document.querySelectorAll('[data-gravando]').forEach((x) => { x.textContent = '⏹ ' + t + 's'; });
      if (t >= 120) rec.stop();
    }, 250);
    desenhar();
  }
  // 📎 Áudio pronto na fala (uma musiquinha feita fora, um efeito): toca no lugar da voz, como a gravação.
  function enviarAudio(b) {
    if (gravando) { aviso('Termine a gravação primeiro.'); return; }
    const campo = el('input', { type: 'file', accept: 'audio/*,video/mp4,.mp3,.wav,.m4a,.ogg,.aac,.flac', 'data-sem-colar': '' });
    campo.onchange = async () => {
      const arq = campo.files[0];
      if (!arq) return;
      if (arq.size > 25 * 1024 * 1024) { aviso('Arquivo grande demais (o limite é 25 MB).', 5000); return; }
      const fd = new FormData();
      fd.append('enviado', '1');
      fd.append('arquivo', arq, 'audio');
      aviso('Enviando o áudio…', 60000);
      try {
        const r = await fetch(location.pathname + '/gravacao', { method: 'POST', body: fd });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.erro || 'erro ' + r.status);
        b.gravacao = { id: j.id, duracao: j.duracao, enviado: true };
        mudou(); desenhar(); await salvar(); verNarracao();
        aviso('Áudio na fala ✓ (' + segundos(j.duracao) + ')');
      } catch (e) { aviso('Não salvou o áudio: ' + e.message, 6000); }
    };
    campo.click();
  }
  // ───────────── Estado da narração de cada fala ─────────────
  // Voz com que a fala é lida: no modo "Só narrador", tudo é o narrador (como no servidor).
  const vozDaFala = (b) => chaveVoz(estado.narracao === 'narrador' ? { quem: 'narrador' } : b, estado.vozes);
  const chaveFala = (b) => vozDaFala(b) + '\u0000' + (b.texto || '').trim();
  let narradas = null; // Set das falas com voz da IA pronta (null = ainda não carregou)
  let linhasEstado = []; // [{ b, caixa }] da tela atual
  function preencherEstado(b, caixa) {
    const vazio = !(b.texto || '').trim();
    caixa.replaceChildren(...[
      b.gravacao ? [el('span', { class: 'estado-fala gravada' }, (b.gravacao.enviado ? '🎵 Áudio enviado (' : '🎤 Voz gravada (') + segundos(b.gravacao.duracao) + ')'),
        el('button', { type: 'button', class: 'link', onclick: async () => {
          if (!confirm('Tirar ' + (b.gravacao.enviado ? 'o áudio enviado' : 'a voz gravada') + ' desta fala? Ela volta a usar a voz da IA.')) return;
          delete b.gravacao; mudou(); desenhar(); await salvar(); verNarracao();
        } }, '✕ usar a voz da IA')]
      : vazio || !narradas ? null
      : narradas.has(chaveFala(b)) ? [el('span', { class: 'estado-fala ia' }, '🤖 Narrado por IA'),
        el('button', { type: 'button', class: 'link', title: 'Gera a voz desta fala outra vez (se saiu estranha, cortada ou sem som)',
          onclick: (e) => narrarFala(b, e.currentTarget, true) }, '↻ narrar de novo')]
      : el('button', { type: 'button', class: 'pequeno secundario', title: 'Gera a voz da IA só desta fala',
          onclick: (e) => narrarFala(b, e.currentTarget) }, '🤖 Narrar com IA'),
    ].flat().filter(Boolean));
  }
  function atualizarEstados() { linhasEstado = linhasEstado.filter((x) => x.caixa.isConnected); linhasEstado.forEach((x) => preencherEstado(x.b, x.caixa)); contarNarracao(); }
  // Contador "N/M trechos narrados", feito com o que está na tela (voz trocada ou texto mudado conta na hora,
  // mesmo antes de salvar): quem troca a voz vê quantas falas ficaram sem narração.
  let sufixoJob = '';
  let contarMarcado = false;
  function contarNarracao() {
    if (!narradas || sufixoJob.includes('gerando')) return;
    const falas = estado.paginas.flatMap((p) => p.blocos || []).filter((b) => (b.texto || '').trim());
    const prontas = falas.filter((b) => b.gravacao || narradas.has(chaveFala(b))).length;
    const faltam = falas.length - prontas;
    statusNarracao.textContent = '🎙️ ' + prontas + '/' + falas.length + ' trechos narrados' + (!faltam ? '' : sufixoJob || ' · ' + (faltam === 1 ? 'falta 1' : 'faltam ' + faltam));
  }
  function estadoUI(b) {
    const caixa = el('div', { class: 'linha-estado' });
    linhasEstado.push({ b, caixa });
    preencherEstado(b, caixa);
    // Um contador por redesenho (cada fala da tela passa por aqui).
    if (!contarMarcado) { contarMarcado = true; queueMicrotask(() => { contarMarcado = false; contarNarracao(); }); }
    return caixa;
  }
  async function narrarFala(b, botao, deNovo) {
    const rotulo = botao.textContent;
    botao.disabled = true; botao.textContent = '⏳ Narrando…';
    try {
      const r = await fetch(location.pathname + '/bloco-audio', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ quem: vozDaFala(b), texto: b.texto, de_novo: !!deNovo }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.erro || 'erro ' + r.status);
      (narradas = narradas || new Set()).add(chaveFala(b));
      if (deNovo) aviso('Fala narrada de novo ✓ Toque no ▶ para ouvir.', 4000);
      atualizarEstados();
      if (!E.sujo) verNarracao();
    } catch (e) {
      botao.disabled = false; botao.textContent = rotulo;
      aviso('Não narrou: ' + e.message);
    }
  }

  // Narração da história inteira (job no servidor) + progresso.
  const statusNarracao = el('span', { class: 'suave' }, '');
  async function verNarracao() {
    try {
      const j = await (await fetch(location.pathname + '/narracao')).json();
      narradas = new Set((j.blocos || []).filter((x) => x.audio && !x.gravada).map((x) => x.quem + '\u0000' + x.texto));
      const rodando = j.job === 'pendente' || j.job === 'rodando';
      sufixoJob = rodando ? ' · gerando…' : j.job === 'erro' && j.prontos < j.total ? ' · erro: ' + (j.erro || '').split(' — ')[0] + ' (toque para ver o motivo)' : '';
      statusNarracao.textContent = '🎙️ ' + j.prontos + '/' + j.total + ' trechos narrados' + sufixoJob;
      atualizarEstados();
      // O motivo inteiro (por voz) fica no título e aparece ao tocar.
      statusNarracao.title = j.job === 'erro' ? (j.erro || '') : '';
      statusNarracao.onclick = j.job === 'erro' ? () => alert(j.erro || '') : null;
      // Um acompanhamento só (várias chamadas não abrem várias cadeias de consulta).
      clearTimeout(timerNarracao);
      if (rodando) timerNarracao = setTimeout(verNarracao, 3000);
    } catch (_) { /* ignora */ }
  }
  // Apagar fala vale na hora, mas dá para voltar atrás por alguns segundos (os botões são pequenos e vizinhos).
  function apagarFala(pag, i) {
    const [b] = pag.blocos.splice(i, 1);
    mudou(); desenhar();
    if (!b || !(b.texto || '').trim()) return;
    const a = document.getElementById('aviso');
    if (!a) return;
    a.replaceChildren('Fala apagada · ', el('button', { type: 'button', class: 'link desfazer', onclick: () => {
      a.hidden = true;
      pag.blocos.splice(Math.min(i, pag.blocos.length), 0, b);
      mudou(); desenhar();
    } }, '↩ Desfazer'));
    a.hidden = false;
    clearTimeout(a._t); a._t = setTimeout(() => (a.hidden = true), 8000);
  }

  let timerNarracao = null;
  async function gerarNarracao() {
    if (E.sujo && !(await salvar())) { aviso('A história não salvou; a narração não foi pedida.', 6000); return; }
    try {
      await postJson(location.pathname + '/narrar');
    } catch (e) {
      statusNarracao.textContent = '🎙️ não deu para pedir a narração: ' + e.message;
      return;
    }
    statusNarracao.textContent = '🎙️ gerando…';
    clearTimeout(timerNarracao);
    timerNarracao = setTimeout(verNarracao, 1500);
  }
  const gravandoAgora = () => gravando;

  return { previaVoz, avatar, nomeDe, seletorQuem, coroUI, ouvirBloco, gravarFala, enviarAudio, atualizarEstados, estadoUI, statusNarracao, verNarracao, apagarFala, gerarNarracao, gravandoAgora };
};
