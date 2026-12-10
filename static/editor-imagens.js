// Editor: imagens das páginas e da capa (envio, fila de IA, "gerar todas", API paga) e a prévia da mídia.
// Recebe do editor (editor.js) o estado e as funções comuns em E; a capa escolhida fica em E.capa.
window.EditorImagens = function (E) {
  const { el, aviso, dados, raiz, estado, mudou, cenarios, pedidoDaPagina, salvar, desenhar, copiarTexto, promptAnimacao } = E;

  async function enviarArquivo(pag, arquivo) {
    const fd = new FormData();
    fd.append('arquivo', arquivo);
    aviso('Enviando…');
    try {
      const r = await fetch(location.pathname + '/midia', { method: 'POST', body: fd });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.erro || 'erro ' + r.status);
      pag.midia = { id: j.id, tipo: j.tipo };
      delete pag.imagem; // imagem nova: a página deixa de ser animada
      mudou(); desenhar(); await salvar();
      aviso('Mídia recebida e salva ✓');
    } catch (e) {
      aviso('Não enviou: ' + e.message);
    }
  }
  // ───────────── Fila de imagens ─────────────
  // Todo pedido de imagem (página, capa, "gerar todas") vai para a fila do servidor e volta na hora.
  // O editor acompanha: mostra "⏳ Na fila (2º)" / "🎨 Desenhando…" e põe cada imagem no lugar quando fica pronta.
  // Pode fechar a aba: o servidor põe a imagem na página (ou na capa) do mesmo jeito.
  const filaImg = { itens: [], filas: [], fonte: null, carregado: false };
  const acompanhados = new Set(); // ids que o editor viu na fila (só esses são aplicados quando terminam)
  let timerFila = null;
  const ativo = (i) => i.estado === 'pendente' || i.estado === 'rodando' || i.estado === 'aguardando';
  // Imagens esperando a decisão: as assinaturas falharam e a próxima fonte é a API paga.
  const avisoPago = el('div', { class: 'aviso-forte aviso-pago', hidden: '' });
  function atualizarAvisoPago() {
    const esperando = filaImg.itens.filter((i) => i.estado === 'aguardando');
    avisoPago.hidden = !esperando.length;
    if (!esperando.length) return;
    const motivo = (esperando[0].erro || '').split(' | ').pop().slice(0, 200);
    const decidir = async (acao, botao) => {
      botao.disabled = true;
      try {
        const r = await fetch('/imagens/decidir', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ historia: dados.id, acao }) });
        if (!r.ok) throw new Error('erro ' + r.status);
        aviso(acao === 'pagar' ? 'Seguindo pela API paga.' : 'Tiradas da fila: use o kit de cada página (prompt e referências).', 4000);
      } catch (e) { aviso('Não deu: ' + e.message); }
      acompanharImagens();
    };
    avisoPago.replaceChildren(
      el('div', { title: motivo }, '💳 ' + esperando.length + ' imagem(ns) esperando: as assinaturas falharam. Usar a API paga?'),
      motivo ? el('small', { class: 'suave motivo-pago' }, motivo) : null,
      el('div', { class: 'linha' },
        el('button', { type: 'button', onclick: (e) => decidir('pagar', e.currentTarget) }, '💳 Usar API paga'),
        el('button', { type: 'button', class: 'secundario', onclick: (e) => decidir('manual', e.currentTarget) }, '✍️ Fazer manual')));
  }
  // Botão da página com a imagem esperando a decisão: leva à escolha (fixa na barra de baixo).
  const esperandoDecisao = (it) => !!it && it.estado === 'aguardando';
  function mostrarEscolhaPaga() {
    avisoPago.classList.remove('piscar'); void avisoPago.offsetWidth; avisoPago.classList.add('piscar');
    const b = avisoPago.querySelector('button'); if (b) b.focus();
  }
  const itemDaPagina = (pag) => pag.chave ? filaImg.itens.find((i) => ativo(i) && i.alvo === 'pagina' && i.chave === pag.chave) : null;
  const itemDaCapa = () => filaImg.itens.find((i) => ativo(i) && i.alvo === 'capa');
  // Último lote ("gerar todas"): { total, feitas, falhas, ativos, pendentes }.
  function loteAtual() {
    const comLote = filaImg.itens.filter((i) => i.lote && i.alvo !== 'animacao');
    if (!comLote.length) return null;
    const lote = comLote[comLote.length - 1].lote;
    const its = comLote.filter((i) => i.lote === lote);
    return { total: its.filter((i) => i.estado !== 'cancelado').length, feitas: its.filter((i) => i.estado === 'feito').length,
      falhas: its.filter((i) => i.estado === 'erro'), ativos: its.filter(ativo).length,
      pendentes: its.filter((i) => i.estado === 'pendente').length,
      parando: its.some((i) => i.estado === 'cancelado') && !its.some((i) => i.estado === 'pendente' || i.estado === 'aguardando'), lote };
  }
  const novaChave = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
  async function pedirImagem(corpo) {
    const r = await fetch(location.pathname + '/imagem-ia', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(corpo) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.erro || 'erro ' + r.status);
    if (j.id) acompanhados.add(j.id);
    acompanharImagens();
  }
  async function gerarPelaApi(pag, botao) {
    botao.disabled = true; botao.textContent = '⏳ Pondo na fila…';
    try {
      if (!pag.chave) { pag.chave = novaChave(); mudou(); }
      botao.dataset.imgChave = pag.chave;
      if (E.sujo && !(await salvar())) throw new Error('a história não salvou');
      const pedido = pedidoDaPagina(pag);
      await pedirImagem({ ...pedido, chave: pag.chave });
      aviso(pedido.cenarios.length ? 'Na fila: primeiro o desenho do lugar no estilo da história, depois a página (pode fechar a página).'
        : 'Imagem na fila: ela aparece aqui quando ficar pronta (pode fechar a página).', 5000);
    } catch (e) {
      aviso('Não pediu: ' + e.message, 6000);
      botao.disabled = false; botao.textContent = '✨ Gerar imagem com IA';
    }
  }
  // "Gerar todas as imagens": uma por página, todas na fila. Cada página ganha uma "chave" que não muda.
  async function gerarTodas(botao) {
    const l = loteAtual();
    if (l && l.ativos) {
      botao.textContent = '⏳ Parando após a imagem atual…'; botao.disabled = true;
      const r = await fetch(location.pathname + '/imagens/parar', { method: 'POST' }).catch(() => null);
      if (!r || !r.ok) { aviso('Não consegui parar agora; tente de novo.', 5000); botao.disabled = false; }
      acompanharImagens();
      return;
    }
    let alvo = estado.paginas.filter((p) => !p.midia && !itemDaPagina(p));
    if (!alvo.length) {
      if (!confirm('Todas as páginas já têm imagem. Gerar de novo todas? (as atuais saem das páginas)')) return;
      alvo = estado.paginas.filter((p) => !itemDaPagina(p));
    } else if (!confirm('Gerar com IA as imagens de ' + alvo.length + ' página(s) sem imagem? Cada uma leva até 1 minuto. Roda no servidor: pode fechar a página e voltar depois.')) {
      return;
    }
    alvo.forEach((p) => { if (!p.chave) { p.chave = novaChave(); mudou(); } });
    try {
      if (E.sujo && !(await salvar())) throw new Error('a história não salvou');
      const pedidos = alvo.map((pag) => ({ chave: pag.chave, ...pedidoDaPagina(pag) }));
      // Um desenho por lugar, mesmo que várias páginas esperem por ele.
      const desenhos = [];
      for (const p of pedidos) for (const c of p.cenarios) if (!desenhos.some((d) => d.slug === c.slug)) desenhos.push(c);
      const r = await fetch(location.pathname + '/imagens', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cenarios: desenhos, paginas: pedidos.map(({ chave, prompt, refs, cenario }) => ({ chave, prompt, refs, cenario })) }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.erro || 'erro ' + r.status);
      botao.textContent = '⏳ Na fila…';
      acompanharImagens();
    } catch (e) { aviso('Não pediu as imagens: ' + e.message, 6000); }
  }
  async function trocarFonte(fonte) {
    try {
      const r = await fetch(location.pathname + '/fonte-imagem', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fonte }) });
      if (!r.ok) throw new Error('erro ' + r.status);
      filaImg.fonte = fonte;
      aviso('As próximas imagens desta história saem por ' + ((filaImg.filas.find((f) => f.id === fonte) || {}).nome || fonte) + '.', 3000);
    } catch (e) { aviso('Não trocou: ' + e.message); }
  }
  function fonteUI() {
    if (!dados.imagem_api || filaImg.filas.length < 2) return null;
    const atual = filaImg.fonte || filaImg.filas[0].id;
    return el('label', { class: 'fonte-imagem', title: 'Quem desenha as imagens desta história (a mesma para o livro ficar com um traço só)' },
      el('small', { class: 'suave' }, '🖼️ Desenha com '),
      el('select', { onchange: (e) => trocarFonte(e.target.value) },
        filaImg.filas.map((f) => el('option', { value: f.id, selected: f.id === atual }, f.nome))));
  }
  function rotuloTodas() {
    const l = loteAtual();
    if (!l || !l.ativos) return '🖼️ Gerar todas as imagens com IA';
    // Depois do "parar": só falta a que já começou (não dá para interromper no meio).
    if (l.parando) return '⏳ Parando: terminando a imagem que já começou (' + l.feitas + ' pronta' + (l.feitas === 1 ? '' : 's') + ')';
    return l.pendentes === l.ativos && !l.feitas ? '⏳ Na fila… (⏹ parar)' : '⏹ Parar (' + l.feitas + '/' + l.total + ' prontas)';
  }
  // Rótulos dos botões sem redesenhar a página (não tira a pessoa do lugar).
  function atualizarBotoesFila() {
    raiz.querySelectorAll('[data-img-chave]').forEach((b) => {
      const pag = estado.paginas.find((p) => p.chave && p.chave === b.dataset.imgChave);
      const it = pag && itemDaPagina(pag);
      b.disabled = !!it && !esperandoDecisao(it);
      b.textContent = it ? it.rotulo : '✨ Gerar imagem com IA';
    });
    const bc = raiz.querySelector('[data-img-capa]');
    if (bc) { const it = itemDaCapa(); bc.disabled = !!it; bc.textContent = it ? it.rotulo : '✨ Gerar capa com IA'; }
    raiz.querySelectorAll('[data-anim-chave]').forEach((b) => {
      const pag = estado.paginas.find((p) => p.chave && p.chave === b.dataset.animChave);
      const it = pag && itemAnimacao(pag);
      if (it) { b.disabled = true; b.textContent = it.rotulo; }
    });
    const ba = raiz.querySelector('[data-animar-todas]');
    if (ba) { ba.textContent = rotuloAnimarTodas(); ba.disabled = filaImg.itens.some((i) => ativo(i) && i.alvo === 'animacao') || !paraAnimar().length; }
    const bt = raiz.querySelector('[data-gerar-todas]');
    if (bt) { bt.textContent = rotuloTodas(); const l = loteAtual(); bt.disabled = !!(l && l.ativos && l.parando); }
    atualizarAvisoPago();
  }
  async function acompanharImagens() {
    clearTimeout(timerFila);
    let j;
    try { j = await (await fetch(location.pathname + '/imagens')).json(); } catch (_) { timerFila = setTimeout(acompanharImagens, 8000); return; }
    const antesLote = loteAtual();
    const primeiraVez = !filaImg.carregado;
    const desenhosNaFila = () => filaImg.itens.filter((i) => i.alvo === 'cenario').map((i) => i.id + i.estado).join();
    const antesDesenhos = desenhosNaFila();
    const filasMudaram = JSON.stringify(j.filas || []) !== JSON.stringify(filaImg.filas);
    Object.assign(filaImg, { itens: j.itens || [], filas: j.filas || [], fonte: j.fonte || null, carregado: true });
    let chegou = false;
    // Desenhos dos lugares: vale o que o servidor tem (inclusive os feitos com a página fechada).
    if (desenhosNaFila() !== antesDesenhos && !primeiraVez) chegou = true;
    if (j.cenarios && JSON.stringify(j.cenarios) !== JSON.stringify(cenarios)) {
      Object.keys(cenarios).forEach((k) => delete cenarios[k]);
      Object.assign(cenarios, j.cenarios);
      chegou = true;
    }
    const erros = [];
    for (const it of filaImg.itens) {
      if (ativo(it)) { acompanhados.add(it.id); continue; }
      if (!acompanhados.has(it.id)) continue;
      acompanhados.delete(it.id);
      if (it.estado === 'feito' && it.midia) {
        if (it.alvo === 'capa') { E.capa = it.midia.id; chegou = true; }
        const pag = it.alvo === 'pagina' && estado.paginas.find((p) => p.chave === it.chave);
        if (pag && (!pag.midia || pag.midia.id !== it.midia.id)) { pag.midia = it.midia; delete pag.imagem; chegou = true; }
        // Animação pronta: o vídeo vai para a página e a imagem parada fica guardada (o servidor fez o mesmo).
        const anim = it.alvo === 'animacao' && estado.paginas.find((p) => p.chave === it.chave);
        if (anim && (!anim.midia || anim.midia.id !== it.midia.id)) {
          if (anim.midia && anim.midia.tipo.startsWith('image/')) anim.imagem = anim.midia;
          anim.midia = it.midia; chegou = true;
          if (!it.lote) aviso('Animação pronta ✓', 3000);
          continue;
        }
        if (!it.lote) aviso(it.alvo === 'capa' ? 'Capa nova pronta ✓' : it.alvo === 'cenario' ? 'Desenho do lugar pronto ✓' : 'Imagem pronta ✓', 3000);
      } else if (it.estado === 'erro' && it.alvo === 'animacao') {
        erros.push('animação: ' + it.erro); chegou = true; // o botão volta a "Animar"
      } else if (it.estado === 'erro' && !it.lote) erros.push(it.erro);
    }
    if (erros.length) aviso('Não saiu: ' + erros.join('; '), 10000);
    const l = loteAtual();
    if (antesLote && antesLote.ativos && l && l.lote === antesLote.lote && !l.ativos) {
      const f = l.falhas.map((x) => x.erro).filter(Boolean);
      aviso(l.feitas + ' imagem(ns) gerada(s)' + (f.length ? '. Falharam ' + f.length + ': ' + f.join('; ') : ' ✓'), f.length ? 10000 : 3000);
    }
    if (chegou || (filasMudaram && primeiraVez) || (primeiraVez && filaImg.itens.some(ativo))) desenhar();
    else atualizarBotoesFila();
    atualizarAvisoPago();
    if (filaImg.itens.some(ativo)) timerFila = setTimeout(acompanharImagens, 3500);
  }
  function previaMidia(pag) {
    if (!pag.midia) return null;
    const src = '/midia/' + pag.midia.id;
    const midia = pag.midia.tipo.startsWith('video/')
      ? el('video', { src, autoplay: true, loop: true, muted: true, playsinline: true, preload: 'metadata', class: 'previa',
          poster: pag.imagem ? '/midia/' + pag.imagem.id : null })
      : el('img', { src, alt: '', class: 'previa' });
    if (midia.tagName === 'VIDEO') midia.muted = true;
    return el('div', { class: 'previa-box' }, midia,
      el('button', { type: 'button', class: 'link', onclick: () => {
        if (confirm('Tirar a mídia desta página?')) { delete pag.midia; mudou(); desenhar(); }
      } }, 'remover'));
  }
  // Imagem/GIF ou vídeo (mudo, em loop) da página. `imagem`: a imagem parada da página animada, que vira a capa do
  // vídeo (o celular nem sempre toca vários vídeos de uma vez). Na miniatura, só a imagem parada (sem vídeo).
  function midiaEl(m, imagem, miniatura) {
    if (!m) return null;
    const src = '/midia/' + m.id;
    if (!m.tipo.startsWith('video/')) return el('img', { src, alt: '' });
    const poster = imagem ? '/midia/' + imagem.id : null;
    if (miniatura) return poster ? el('img', { src: poster, alt: '' }) : el('video', { src: src + '#t=0.1', muted: true, playsinline: true, preload: 'metadata' });
    const v = el('video', { src, autoplay: true, loop: true, muted: true, playsinline: true, preload: 'metadata', poster });
    v.muted = true;
    return v;
  }
  // Área de envio: tocar só seleciona (para colar com Ctrl+V) — não abre a janela de arquivos.
  // Para procurar no computador, há o botão "Escolher arquivo" separado.
  function areaEnvio(pag) {
    const input = el('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm,video/quicktime', hidden: true,
      onchange: (e) => e.target.files[0] && enviarArquivo(pag, e.target.files[0]) });
    const zona = el('div', { class: 'zona-envio', tabindex: 0, title: 'Clique aqui e cole com Ctrl+V',
      onclick: () => zona.focus(),
      ondragover: (e) => { e.preventDefault(); zona.classList.add('arrastando'); },
      ondragleave: () => zona.classList.remove('arrastando'),
      ondrop: (e) => { e.preventDefault(); zona.classList.remove('arrastando'); const f = e.dataTransfer.files[0]; if (f) enviarArquivo(pag, f); },
      onpaste: (e) => { const f = [...(e.clipboardData || {}).files || []][0]; if (f) { e.preventDefault(); enviarArquivo(pag, f); } else aviso('Não há imagem copiada para colar.'); } },
      el('span', { class: 'zona-normal' }, pag.midia ? '📋 Trocar: clique aqui e cole (Ctrl+V) ou arraste' : '📋 Clique aqui e cole (Ctrl+V) ou arraste a imagem, GIF ou vídeo'),
      el('span', { class: 'zona-pronta' }, '✅ Pronto! Agora aperte Ctrl+V'));
    return el('div', { class: 'envio' }, zona,
      el('button', { type: 'button', class: 'pequeno secundario', onclick: () => input.click() }, '📁 Escolher arquivo'), input);
  }

  function ouvirSom(pag) {
    const nome = pag.animacao || 'nenhuma';
    if (!window.Efeitos.temSom(nome)) { aviso(nome === 'nenhuma' ? 'Escolha uma animação primeiro.' : 'Esta animação não tem som.'); return; }
    window.Efeitos.tocarSom(nome);
  }
  function verAnimacao(pag, palco) {
    const nome = pag.animacao || 'nenhuma';
    if (nome === 'nenhuma') { aviso('Escolha uma animação primeiro.'); return; }
    palco.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    window.Efeitos.aplicar(palco, nome);
  }

  // ───────────── Animar as páginas (vídeo pelo Seedance) ─────────────
  const itemAnimacao = (pag) => pag.chave ? filaImg.itens.find((i) => ativo(i) && i.alvo === 'animacao' && i.chave === pag.chave) : null;
  // Imagem parada da página: a guardada (já animada) ou a mídia, se for imagem.
  const imagemParada = (pag) => pag.imagem || (pag.midia && pag.midia.tipo.startsWith('image/') && pag.midia.tipo !== 'image/gif' ? pag.midia : null);
  // Motores de vídeo com chave (Gemini Omni, Seedance); o escolhido fica guardado neste aparelho.
  // Todos aparecem na escolha; os sem chave ficam desativados ("cadastre a chave").
  const motores = dados.animacao_motores || [];
  const usaveis = motores.filter((m) => m.disponivel);
  const motorAnim = () => usaveis.find((m) => m.id === localStorage.getItem('motor-animacao')) || usaveis[0];
  // Páginas que dá para animar: têm imagem parada, ainda não são vídeo e não estão na fila.
  const paraAnimar = () => estado.paginas.filter((p) => p.midia && p.midia.tipo.startsWith('image/') && p.midia.tipo !== 'image/gif' && !itemAnimacao(p));
  const custoAnimacao = (n) => {
    const a = motorAnim();
    return a.nome + ': ≈ US$ ' + (n * a.segundos * a.preco_segundo).toFixed(2).replace('.', ',') + ' (' + n + ' × ' + a.segundos + ' s em ' + a.resolucao + ')';
  };
  function escolhaMotor() {
    if (!usaveis.length) return null;
    const s = el('select', { class: 'escolha-motor', title: 'Qual IA anima (vale para todas as páginas e para "Animar todas")',
      onchange: () => { localStorage.setItem('motor-animacao', s.value); desenhar(); } },
      ...motores.map((m) => el('option', { value: m.id, disabled: !m.disponivel },
        '🎬 ' + m.nome + (m.disponivel ? ' (≈ US$ ' + (m.segundos * m.preco_segundo).toFixed(2).replace('.', ',') + ' por página)' : ' (cadastre a chave em Família → Chaves)'))));
    s.value = motorAnim().id;
    return s;
  }
  async function pedirAnimacao(paginas) {
    if (E.sujo && !(await salvar())) throw new Error('a história não salvou');
    const r = await fetch(location.pathname + '/animar', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ motor: motorAnim().id, paginas: paginas.map((p) => ({ chave: p.chave, prompt: promptAnimacao(p) })) }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.erro || 'erro ' + r.status);
    (j.ids || []).forEach((id) => acompanhados.add(id));
    aviso('Animação na fila: leva alguns minutos (pode fechar a página).', 5000);
    acompanharImagens();
  }
  async function animarPagina(pag, botao) {
    if (!confirm('Animar esta página? ' + custoAnimacao(1) + '. O vídeo fica no lugar da imagem (dá para voltar).')) return;
    botao.disabled = true; botao.textContent = '⏳ Pondo na fila…';
    try {
      if (!pag.chave) { pag.chave = novaChave(); mudou(); }
      botao.dataset.animChave = pag.chave;
      await pedirAnimacao([pag]);
    } catch (e) { aviso('Não pediu: ' + e.message, 6000); botao.disabled = false; botao.textContent = '🎬 Animar com IA'; }
  }
  // "Animar todas": as páginas com imagem parada que ainda não são vídeo.
  async function animarTodas(botao) {
    const alvo = paraAnimar();
    if (!alvo.length) { aviso('Nenhuma página com imagem para animar: faça as imagens antes.', 4000); return; }
    if (!confirm('Animar ' + alvo.length + ' página(s)? ' + custoAnimacao(alvo.length) + '. Roda no servidor: pode fechar a página.')) return;
    alvo.forEach((p) => { if (!p.chave) { p.chave = novaChave(); mudou(); } });
    botao.disabled = true;
    try { await pedirAnimacao(alvo); botao.textContent = '⏳ Animando…'; }
    catch (e) { aviso('Não pediu: ' + e.message, 6000); botao.disabled = false; }
  }
  function rotuloAnimarTodas() {
    const n = filaImg.itens.filter((i) => ativo(i) && i.alvo === 'animacao').length;
    if (n) return '⏳ Animando ' + n + ' página(s)…';
    const p = paraAnimar().length;
    return p ? '🎬 Animar todas (' + p + ')' : '🎬 Animar todas (faça as imagens antes)';
  }
  // "Animar todas" na barra: a escolha da IA e o botão (desativado sem página com imagem).
  function animarTodasUI() {
    if (!usaveis.length || !estado.paginas.length) return null;
    const rodando = filaImg.itens.some((i) => ativo(i) && i.alvo === 'animacao');
    return el('span', { class: 'animar-todas' }, escolhaMotor(),
      el('button', { type: 'button', class: 'secundario', 'data-animar-todas': true, disabled: rodando || !paraAnimar().length,
        title: 'Anima com IA cada página que tem imagem parada: vídeo curto sem som, na fila do servidor',
        onclick: (e) => animarTodas(e.currentTarget) }, rotuloAnimarTodas()));
  }
  function voltarParaImagem(pag) {
    if (!pag.imagem) return;
    pag.midia = pag.imagem; delete pag.imagem; mudou(); desenhar();
    aviso('A página voltou para a imagem (salve para valer).', 3000);
  }
  // Linha "🎬 Animar" da lateral da página: prompt para o Flow, Seedance (com chave) e voltar para a imagem.
  function animarUI(pag) {
    if (!imagemParada(pag)) return null;
    const it = itemAnimacao(pag);
    return el('div', { class: 'linha-kit' },
      el('span', {}, pag.imagem ? '🎬 Página animada' : '🎬 Animar esta imagem'),
      el('button', { type: 'button', class: 'pequeno secundario', onclick: () => copiarTexto(promptAnimacao(pag)) }, '📋 Prompt de animação'),
      usaveis.length && !it ? escolhaMotor() : null,
      usaveis.length ? el('button', { type: 'button', class: 'pequeno', 'data-anim-chave': pag.chave || '', disabled: !!it,
        onclick: (e) => animarPagina(pag, e.currentTarget) }, it ? it.rotulo : pag.imagem ? '🎬 Animar de novo' : '🎬 Animar com IA') : null,
      pag.imagem && !it ? el('button', { type: 'button', class: 'pequeno secundario', onclick: () => voltarParaImagem(pag) }, '↩ Voltar para a imagem') : null);
  }

  return { animarUI, animarTodasUI, filaImg, acompanhados, ativo, avisoPago, esperandoDecisao, mostrarEscolhaPaga, itemDaPagina, itemDaCapa, loteAtual, pedirImagem, gerarPelaApi, gerarTodas, fonteUI, rotuloTodas, acompanharImagens, previaMidia, midiaEl, areaEnvio, ouvirSom, verAnimacao };
};
