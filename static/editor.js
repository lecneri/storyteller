// Editor de blocos: páginas → blocos (narrador / fala de personagem). Salva como JSON.
(function () {
  const { el, aviso, postJson } = window.St;
  const dados = JSON.parse(document.getElementById('dados').textContent);
  const raiz = document.getElementById('editor');
  const estado = {
    titulo: dados.titulo,
    narracao: dados.narracao,
    faixa: dados.faixa,
    paginas: (dados.conteudo && dados.conteudo.paginas) || [],
    // Personagens só desta história: [{nome, descricao}] (aparência fixa para os prompts de imagem).
    secundarios: (dados.conteudo && dados.conteudo.secundarios) || [],
    // Lugares só desta história: [{nome, descricao}]. Os da família vêm em dados.lugares.
    lugares: (dados.conteudo && dados.conteudo.lugares) || [],
  };
  const lugaresFamilia = dados.lugares || [];
  const secundario = (nome) => estado.secundarios.find((x) => x.nome === nome);
  const personagens = dados.personagens || [];
  let sujo = false;
  // Texto digitado nos painéis Referência e Memória que ainda não foi salvo (sobrevive ao redesenho da tela).
  const rascunho = { referencia: null, memoria: null, oque: '', refAberta: false, memAberta: false };
  // Visualização: "lista" (todas as páginas) ou "carrossel" (uma por vez). Lembrada no navegador.
  let modo = 'lista';
  try { modo = localStorage.getItem('editor-modo') || 'lista'; } catch (_) { /* sem storage */ }
  let atual = 0;
  const NCORES = 5;
  const cor = (n) => 'cor-' + (n % NCORES);

  const ajustar = (t) => { t.style.height = 'auto'; t.style.height = t.scrollHeight + 2 + 'px'; };
  document.addEventListener('input', (e) => { if (e.target.matches('#editor textarea:not(.prompt):not(.fixa):not(.recolhe):not(.sec-desc)')) ajustar(e.target); });
  // Conta as alterações: um salvar só marca "Salvo" se nada mudou enquanto ele estava no ar.
  let alteracoes = 0;
  const mudou = () => { sujo = true; alteracoes++; status.textContent = 'Alterações não salvas'; };

  const personagem = (slug) => personagens.find((p) => p.slug === slug);
  const vozesSistema = dados.vozes_sistema || [];
  // Regras sem tela (static/editor-logica.js), com o contexto desta história.
  const L = window.EditorLogica;
  const { chaveVoz, promptAnimacao } = L;
  const nomeVoz = (id) => L.nomeVoz(vozesSistema, id);
  const miniatura = (slug, variante) => L.miniatura(personagens, slug, variante);
  const referencias = (pag) => L.referencias(personagens, pag);
  // Desenhos dos lugares da família no estilo desta história: slug → { id } (o servidor atualiza pela fila).
  const cenarios = dados.cenarios || {};
  // Lugares que ganham o desenho sozinhos: os usados em 2 páginas ou mais e os que já estão na fila.
  const cenariosAuto = () => !dados.imagem_api ? [] : [...new Set([...L.cenariosAutomaticos(estado.paginas, lugaresFamilia),
    ...filaImg.itens.filter((i) => ativo(i) && i.alvo === 'cenario').map((i) => i.cenario)])];
  const ctxImagem = () => ({ personagens, secundarios: estado.secundarios, lugares: lugaresFamilia, lugaresHistoria: estado.lugares,
    estilo: dados.estilo, faixa: estado.faixa, cenarios, cenariosAuto: cenariosAuto() });
  const promptImagem = (pag) => L.promptImagem(pag, ctxImagem());
  // Imagens que vão no pedido: as dos personagens e a do lugar.
  const refsImagem = (pag) => L.refsDaPagina(pag, ctxImagem());
  // Pedido de uma página (ou da capa) para a fila: imagens, o desenho de lugar que ela espera e, se esse
  // desenho ainda não existe, o pedido dele para entrar junto.
  function pedidoDaPagina(pag) {
    const ctx = ctxImagem();
    const { refs, cenario } = L.refsDoPedido(pag, ctx);
    const c = cenario && L.pedidoCenario(cenario, ctx);
    return { prompt: L.promptImagem(pag, ctx), refs, cenario: c ? cenario : null,
      cenarios: c ? [{ slug: cenario, prompt: c.prompt, refs: c.refs }] : [] };
  }
  function avatar(quem, pag) {
    if (quem === 'narrador') return el('div', { class: 'avatar', title: 'Narrador' }, '🎙️');
    if (quem.startsWith('voz:')) return el('div', { class: 'avatar', title: 'Voz do sistema' }, '🎭');
    // Foto da variante que está na cena desta página (ex.: Ranger Vermelho), senão a atual.
    const naCena = ((pag && pag.personagens) || []).find((n) => n.slug === quem);
    const src = miniatura(quem, naCena && naCena.variante);
    const emoji = { animal: '🐶', robo: '🤖', vilao: '😈', adulto: '🧑', criatura: '🐉' }[(personagem(quem) || {}).tipo] || '🧒';
    return src ? el('img', { class: 'avatar', src, alt: '' }) : el('div', { class: 'avatar' }, emoji);
  }
  const nomeDe = (quem, b) => (quem === 'narrador' ? 'Narrador'
    : quem.startsWith('voz:') ? ((b && b.nome) || nomeVoz(quem.slice(4)))
    : (personagem(quem) || {}).nome || quem);

  // Prévia de uma voz na lista: personagem (com a voz dele) ou voz do sistema.
  async function previaVoz(op, botao) {
    botao.textContent = '⏳';
    try {
      const r = op.sistema
        ? await fetch('/tts/previa', { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ voz: { motor: 'edge', id: op.sistema, tom: 0, velocidade: 0 }, texto: 'Olá! Esta é a minha voz. Hello, this is my voice!' }) })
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
      ...personagens.flatMap((p) => {
        const vs = (p.variantes || []).filter((v) => !v.arquivada);
        // Com mais de uma variante, cada uma aparece abaixo do personagem: escolher põe essa variante na cena.
        return [{ valor: p.slug, nome: p.nome, rot: p.nome },
          ...(vs.length > 1 ? vs.map((v) => ({ valor: p.slug, variante: v.slug, nome: p.nome, rot: '↳ ' + v.nome })) : [])];
      }),
      { grupo: 'Outras vozes (sem personagem)' },
      ...vozesSistema.map((v) => ({ valor: 'voz:' + v.id, sistema: v.id, nome: v.nome.split(' · ')[0], rot: '🎭 ' + v.nome })),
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
            el('button', { type: 'button', class: 'pequeno secundario', title: 'Ouvir', onclick: (e) => { e.stopPropagation(); previaVoz(op, e.currentTarget); } }, '▶'),
            el('button', { type: 'button', class: 'link quem-escolher', onclick: () => {
              if (b.quem !== op.valor) delete b.voz;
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
  // ───────────── Estado da narração de cada fala ─────────────
  // Voz com que a fala é lida: no modo "Só narrador", tudo é o narrador (como no servidor).
  const vozDaFala = (b) => (estado.narracao === 'narrador' ? 'narrador' : chaveVoz(b));
  const chaveFala = (b) => vozDaFala(b) + '\u0000' + (b.texto || '').trim();
  let narradas = null; // Set das falas com voz da IA pronta (null = ainda não carregou)
  let linhasEstado = []; // [{ b, caixa }] da tela atual
  function preencherEstado(b, caixa) {
    const vazio = !(b.texto || '').trim();
    caixa.replaceChildren(...[
      b.gravacao ? [el('span', { class: 'estado-fala gravada' }, '🎤 Voz gravada (' + segundos(b.gravacao.duracao) + ')'),
        el('button', { type: 'button', class: 'link', onclick: async () => {
          if (!confirm('Tirar a voz gravada desta fala? Ela volta a usar a voz da IA.')) return;
          delete b.gravacao; mudou(); desenhar(); await salvar(); verNarracao();
        } }, '✕ usar a voz da IA')]
      : vazio || !narradas ? null
      : narradas.has(chaveFala(b)) ? el('span', { class: 'estado-fala ia' }, '🤖 Narrado por IA')
      : el('button', { type: 'button', class: 'pequeno secundario', title: 'Gera a voz da IA só desta fala',
          onclick: (e) => narrarFala(b, e.currentTarget) }, '🤖 Narrar com IA'),
    ].flat().filter(Boolean));
  }
  function atualizarEstados() { linhasEstado = linhasEstado.filter((x) => x.caixa.isConnected); linhasEstado.forEach((x) => preencherEstado(x.b, x.caixa)); }
  function estadoUI(b) {
    const caixa = el('div', { class: 'linha-estado' });
    linhasEstado.push({ b, caixa });
    preencherEstado(b, caixa);
    return caixa;
  }
  async function narrarFala(b, botao) {
    botao.disabled = true; botao.textContent = '⏳ Narrando…';
    try {
      const r = await fetch(location.pathname + '/bloco-audio', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ quem: vozDaFala(b), texto: b.texto }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.erro || 'erro ' + r.status);
      (narradas = narradas || new Set()).add(chaveFala(b));
      atualizarEstados();
      if (!sujo) verNarracao();
    } catch (e) {
      botao.disabled = false; botao.textContent = '🤖 Narrar com IA';
      aviso('Não narrou: ' + e.message);
    }
  }

  // Narração da história inteira (job no servidor) + progresso.
  const statusNarracao = el('span', { class: 'suave' }, '');
  async function verNarracao() {
    try {
      const j = await (await fetch(location.pathname + '/narracao')).json();
      narradas = new Set((j.blocos || []).filter((x) => x.audio && !x.gravada).map((x) => x.quem + '\u0000' + x.texto));
      atualizarEstados();
      const rodando = j.job === 'pendente' || j.job === 'rodando';
      statusNarracao.textContent = '🎙️ ' + j.prontos + '/' + j.total + ' trechos narrados' +
        (rodando ? ' · gerando…' : j.job === 'erro' ? ' · erro: ' + (j.erro || '').split(' — ')[0] + ' (toque para ver o motivo)' : '');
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
    if (sujo && !(await salvar())) { aviso('A história não salvou; a narração não foi pedida.', 6000); return; }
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

  function mover(lista, i, d) {
    const j = i + d;
    if (j < 0 || j >= lista.length) return;
    [lista[i], lista[j]] = [lista[j], lista[i]];
    if (lista === estado.paginas && atual === i) atual = j;
    mudou(); desenhar();
  }

  function blocoUI(pag, i) {
    const b = pag.blocos[i];
    const sel = seletorQuem(b, pag);
    // Voz do sistema: nome de quem fala (aparece no player).
    const sistema = b.quem.startsWith('voz:') && estado.narracao !== 'narrador';
    const rotulo = (v, sufixo) => (v > 0 ? '+' : '') + v + sufixo;
    const ajuste = (campo, min, max, sufixo, titulo) => {
      const r = el('span', { class: 'suave' }, rotulo(b[campo] || 0, sufixo));
      return el('label', { class: 'ajuste-voz', title: titulo }, titulo + ' ', r,
        el('input', { type: 'range', min, max, step: 5, value: b[campo] || 0, oninput: (e) => {
          const v = +e.target.value; if (v) b[campo] = v; else delete b[campo]; r.textContent = rotulo(v, sufixo); mudou(); } }));
    };
    const nomeFala = sistema ? el('span', { class: 'voz-sistema' },
      el('input', { class: 'nome-fala', placeholder: 'Quem fala? (ex.: Vilão)', value: b.nome || '',
        oninput: (e) => { b.nome = e.target.value; mudou(); } }),
      ajuste('tom', -60, 60, '', 'Tom'), ajuste('velocidade', -40, 40, '%', 'Velocidade')) : null;
    // Vozes extras do personagem (ex.: Inglês): escolhe qual voz este trecho usa.
    const extras = b.quem === 'narrador' || b.quem.startsWith('voz:') || estado.narracao === 'narrador' ? [] : ((personagem(b.quem) || {}).vozes_extras || []);
    const selVoz = extras.length ? el('select', { title: 'Voz deste trecho', onchange: (e) => {
      if (e.target.value) b.voz = e.target.value; else delete b.voz; mudou(); } },
      el('option', { value: '' }, '🗣️ voz normal'),
      extras.map((x) => el('option', { value: x.slug, selected: b.voz === x.slug }, '🌎 ' + x.nome))) : null;
    const txt = el('textarea', { rows: Math.max(2, Math.ceil((b.texto || '').length / 70)),
      placeholder: b.quem === 'narrador' ? 'Texto do narrador…' : 'Fala de ' + nomeDe(b.quem, b) + '…',
      oninput: (e) => { b.texto = e.target.value; mudou(); atualizarEstados(); } });
    txt.value = b.texto || '';
    return el('div', { class: 'bloco' },
      avatar(b.quem, pag),
      el('div', {},
        el('div', { class: 'cab' }, sel, selVoz, nomeFala,
          el('span', { class: 'acoes' },
            el('button', { type: 'button', title: b.gravacao ? 'Ouvir a voz gravada' : 'Ouvir este trecho', onclick: (e) => ouvirBloco(b, e.currentTarget) }, '▶'),
            gravando && gravando.b === b
              ? el('button', { type: 'button', class: 'gravando', title: 'Parar e usar esta gravação', 'data-gravando': true, onclick: () => gravarFala(b) },
                '⏹ ' + Math.floor((Date.now() - gravando.inicio) / 1000) + 's')
              : el('button', { type: 'button', title: b.gravacao ? 'Gravar de novo com a sua voz' : 'Gravar a sua voz nesta fala (dublar)', onclick: () => gravarFala(b) }, '🎤'),
            el('button', { type: 'button', title: 'Subir', onclick: () => mover(pag.blocos, i, -1) }, '↑'),
            el('button', { type: 'button', title: 'Descer', onclick: () => mover(pag.blocos, i, 1) }, '↓'),
            el('button', { type: 'button', title: 'Apagar fala', 'aria-label': 'Apagar fala', onclick: () => apagarFala(pag, i) }, '✕'))),
        txt, estadoUI(b)));
  }

  // ───────────── Kit da imagem ─────────────
  async function copiarTexto(texto) {
    try {
      await navigator.clipboard.writeText(texto);
    } catch (_) {
      // Sem HTTPS o navegador bloqueia a API nova: usa o jeito antigo.
      const t = el('textarea', { style: 'position:fixed;opacity:0' });
      t.value = texto; document.body.append(t); t.select();
      document.execCommand('copy'); t.remove();
    }
    aviso('Prompt copiado! Cole no ChatGPT ou no Gemini.');
  }
  async function enviarArquivo(pag, arquivo) {
    const fd = new FormData();
    fd.append('arquivo', arquivo);
    aviso('Enviando…');
    try {
      const r = await fetch(location.pathname + '/midia', { method: 'POST', body: fd });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.erro || 'erro ' + r.status);
      pag.midia = { id: j.id, tipo: j.tipo };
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
    const comLote = filaImg.itens.filter((i) => i.lote);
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
      if (sujo && !(await salvar())) throw new Error('a história não salvou');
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
      await fetch(location.pathname + '/imagens/parar', { method: 'POST' }).catch(() => {});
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
      if (sujo && !(await salvar())) throw new Error('a história não salvou');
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
        if (it.alvo === 'capa') { capa = it.midia.id; chegou = true; }
        const pag = it.alvo === 'pagina' && estado.paginas.find((p) => p.chave === it.chave);
        if (pag && (!pag.midia || pag.midia.id !== it.midia.id)) { pag.midia = it.midia; chegou = true; }
        if (!it.lote) aviso(it.alvo === 'capa' ? 'Capa nova pronta ✓' : it.alvo === 'cenario' ? 'Desenho do lugar pronto ✓' : 'Imagem pronta ✓', 3000);
      } else if (it.estado === 'erro' && !it.lote) erros.push(it.erro);
    }
    if (erros.length) aviso('A imagem não saiu: ' + erros.join('; '), 10000);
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
      ? el('video', { src, autoplay: true, loop: true, muted: true, playsinline: true, class: 'previa' })
      : el('img', { src, alt: '', class: 'previa' });
    if (midia.tagName === 'VIDEO') midia.muted = true;
    return el('div', { class: 'previa-box' }, midia,
      el('button', { type: 'button', class: 'link', onclick: () => {
        if (confirm('Tirar a mídia desta página?')) { delete pag.midia; mudou(); desenhar(); }
      } }, 'remover'));
  }
  // Imagem/GIF ou vídeo (mudo, em loop) da página.
  function midiaEl(m) {
    if (!m) return null;
    const src = '/midia/' + m.id;
    if (!m.tipo.startsWith('video/')) return el('img', { src, alt: '' });
    const v = el('video', { src, autoplay: true, loop: true, muted: true, playsinline: true });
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

  function lateralUI(pag, n) {
    const cena = el('textarea', { class: 'recolhe', title: 'Clique para ver e editar a cena inteira', placeholder: 'O que aparece na ilustração desta página…',
      oninput: (e) => { pag.cena = e.target.value; mudou(); } });
    cena.value = pag.cena || '';
    const anim = el('select', { onchange: (e) => { pag.animacao = e.target.value; mudou(); } },
      (dados.animacoes || []).map((a) => el('option', { value: a, selected: (pag.animacao || 'nenhuma') === a }, a)));

    // Personagens na cena: adicionar/remover
    const naCena = (pag.personagens || []).map((n, i) => {
      const p = personagem(n.slug);
      const src = miniatura(n.slug, n.variante);
      const vs = (p && p.variantes) || [];
      // Seletor de variante: mostra cada variante uma vez; sem escolha na página, vale a atual do personagem.
      const escolhida = n.variante || (p && p.variante_atual) || '';
      const selVar = vs.length ? el('select', { class: 'chip-var', title: 'Variante nesta cena',
          onchange: (e) => { n.variante = e.target.value || null; mudou(); desenhar(); } },
        escolhida ? null : el('option', { value: '', selected: true }, '—'),
        vs.filter((v) => !v.arquivada || v.slug === escolhida)
          .map((v) => el('option', { value: v.slug, selected: escolhida === v.slug }, v.nome + (v.arquivada ? ' (arquivada)' : '')))) : null;
      return el('span', { class: 'chip' }, src ? el('img', { src, alt: '', class: 'chip-img' }) : null,
        ' ', p ? p.nome : n.slug, selVar,
        el('button', { type: 'button', class: 'link', title: 'Tirar da cena', onclick: () => { pag.personagens.splice(i, 1); mudou(); desenhar(); } }, '✕'));
    });
    const faltam = personagens.filter((p) => !(pag.personagens || []).some((n) => n.slug === p.slug));
    const addSel = faltam.length ? el('select', { onchange: (e) => {
      if (!e.target.value) return;
      (pag.personagens = pag.personagens || []).push({ slug: e.target.value, variante: null }); mudou(); desenhar();
    } }, el('option', { value: '' }, '+ personagem'), faltam.map((p) => el('option', { value: p.slug }, p.nome))) : null;

    // Referências (miniaturas: clique copia a imagem)
    const refs = referencias(pag);
    const minis = refs.map((r) => r.ref
      ? el('figure', { class: 'mini' },
          el('img', { src: '/midia/' + r.ref, alt: r.nome, 'data-copiar': true, title: 'Clique para copiar a imagem' }),
          el('figcaption', {}, 'Imagem ' + r.num + ' · ' + r.nome,
            r.emprestada ? [el('br'), el('small', { class: 'suave', title: 'Esta variante ainda não tem imagem: a imagem de "' + r.emprestada + '" vai só como referência de rosto e traços.' }, 'rosto de ' + r.emprestada)] : null,
            el('br'),
            el('button', { type: 'button', class: 'link', 'data-copiar-de': '/midia/' + r.ref }, '📋 Copiar'), ' · ',
            el('a', { href: '/midia/' + r.ref, download: (r.num + '-' + r.nome).replace(/\s+/g, '-') }, '⬇')))
      : el('figure', { class: 'mini sem' }, el('div', { class: 'mini-desc' }, '📝'), el('figcaption', {}, r.nome, el('br'), el('small', { class: 'suave' }, 'só descrição'))));

    const palco = el('div', { class: 'palco' + (pag.midia ? '' : ' vazio') }, midiaEl(pag.midia) || el('span', {}, '🖼️'));

    const prompt = promptImagem(pag);
    const caixaPrompt = el('textarea', { readonly: true, class: 'prompt', title: 'Clique para ver o prompt inteiro' });
    caixaPrompt.value = prompt;

    const kit = el('div', { class: 'kit' },
      el('strong', {}, '🎨 Kit da imagem'),
      minis.length ? el('div', { class: 'minis' }, minis) : el('small', { class: 'suave' }, 'Nenhum personagem na cena.'),
      el('div', { class: 'linha-kit' },
        el('span', {}, 'Prompt'),
        el('button', { type: 'button', class: 'pequeno', onclick: () => copiarTexto(promptImagem(pag)) }, '📋 Copiar prompt')),
      caixaPrompt,
      el('div', { class: 'linha-kit' },
        el('a', { href: 'https://chatgpt.com/', target: '_blank', rel: 'noopener' }, 'Abrir ChatGPT ↗'),
        el('a', { href: 'https://gemini.google.com/app', target: '_blank', rel: 'noopener' }, 'Abrir Gemini ↗'),
        el('a', { href: 'https://labs.google/fx/tools/flow', target: '_blank', rel: 'noopener' }, 'Abrir Flow ↗')),
      previaMidia(pag),
      dados.imagem_api ? (() => { const it = itemDaPagina(pag);
        return el('button', { type: 'button', 'data-img-chave': pag.chave || '', disabled: !!it && !esperandoDecisao(it),
          onclick: (e) => esperandoDecisao(itemDaPagina(pag)) ? mostrarEscolhaPaga() : gerarPelaApi(pag, e.currentTarget) },
          it ? it.rotulo : '✨ Gerar imagem com IA'); })() : null,
      areaEnvio(pag),
      pag.midia && pag.midia.tipo.startsWith('image/') ? el('div', { class: 'linha-kit' },
        el('span', {}, '🎬 Animar esta imagem'),
        el('button', { type: 'button', class: 'pequeno secundario', onclick: () => copiarTexto(promptAnimacao(pag)) }, '📋 Prompt de animação')) : null);

    return el('aside', { class: 'lateral' },
      el('strong', {}, '🖼️ Ilustração da página ' + (n + 1)),
      palco,
      el('label', {}, 'Cena', cena),
      el('div', {}, el('small', { class: 'suave' }, 'Personagens na cena'), el('div', { class: 'chips' }, naCena, addSel)),
      lugarUI(pag),
      musicaPaginaUI(pag),
      estado.secundarios.length ? el('div', {}, el('small', { class: 'suave' }, 'Secundários na cena'),
        el('div', { class: 'chips' },
          (pag.secundarios || []).map((nome, i) => el('span', { class: 'chip', title: (secundario(nome) || {}).descricao || '' }, '🎭 ' + nome,
            el('button', { type: 'button', class: 'link', title: 'Tirar da cena', onclick: () => { pag.secundarios.splice(i, 1); mudou(); desenhar(); } }, '✕'))),
          (() => {
            const faltam = estado.secundarios.filter((x) => !(pag.secundarios || []).includes(x.nome));
            return faltam.length ? el('select', { onchange: (e) => {
              if (!e.target.value) return;
              (pag.secundarios = pag.secundarios || []).push(e.target.value); mudou(); desenhar();
            } }, el('option', { value: '' }, '+ secundário'), faltam.map((x) => el('option', { value: x.nome }, x.nome))) : null;
          })())) : null,
      el('label', {}, 'Animação', anim),
      el('div', { class: 'linha-kit' },
        el('label', { class: 'check' },
          el('input', { type: 'checkbox', checked: pag.som !== false,
            onchange: (e) => { pag.som = e.target.checked; mudou(); } }), 'Usar som'),
        el('span', { class: 'linha' },
          el('button', { type: 'button', class: 'pequeno secundario', onclick: () => ouvirSom(pag) }, '🔊 Ouvir som'),
          el('button', { type: 'button', class: 'pequeno secundario', onclick: () => verAnimacao(pag, palco) }, '▶ Ver animação'))),
      kit);
  }

  function paginaUI(pag, n) {
    const add = (quem) => { pag.blocos.push({ quem, texto: '' }); mudou(); desenhar(); };
    // Um botão só: o bloco nasce como narrador e o seletor do bloco troca para um personagem.
    const botoes = [el('button', { type: 'button', class: 'secundario pequeno', onclick: () => add('narrador') }, '+ Texto')];
    return el('section', { class: 'pagina ' + cor(n), id: 'pagina-' + (n + 1) },
      el('div', {},
        el('h3', {}, el('span', { class: 'num-pagina' }, '📄 Página ' + (n + 1)),
          el('span', { class: 'acoes' },
            el('button', { type: 'button', class: 'link', onclick: () => mover(estado.paginas, n, -1) }, '↑'),
            el('button', { type: 'button', class: 'link', onclick: () => mover(estado.paginas, n, 1) }, '↓'),
            el('button', { type: 'button', class: 'link', onclick: () => {
              if (confirm('Apagar a página ' + (n + 1) + '?')) {
                estado.paginas.splice(n, 1); atual = Math.max(0, Math.min(atual, estado.paginas.length - 1)); mudou(); desenhar();
              }
            } }, 'apagar'))),
        pag.blocos.map((_, i) => blocoUI(pag, i)),
        el('div', { class: 'linha' }, botoes)),
      lateralUI(pag, n));
  }

  // Carrossel: uma página por vez, com ◀ ▶ e miniaturas para pular.
  // Também é a barra de marcadores no modo lista: clicar rola até a página.
  function navCarrossel() {
    const total = estado.paginas.length;
    const ir = (i) => {
      atual = Math.max(0, Math.min(total - 1, i));
      if (modo === 'carrossel') { desenhar(); fixarPagina(atual); return; }
      if (soltarAncora) soltarAncora();
      const alvo = document.getElementById('pagina-' + (atual + 1));
      if (alvo) window.scrollTo({ top: alvo.getBoundingClientRect().top + window.scrollY - 80, behavior: 'smooth' });
      marcarAtiva();
    };
    const tiras = estado.paginas.map((p, i) => el('button', { type: 'button', title: 'Página ' + (i + 1),
      class: 'tira ' + cor(i) + (i === atual ? ' ativa' : ''), onclick: () => ir(i) },
      midiaEl(p.midia),
      el('span', {}, String(i + 1))));
    // Depois de desenhada, a barra rola sozinha até a miniatura da página atual.
    requestAnimationFrame(() => centrarTira(false));
    return el('div', { class: 'carrossel-nav' },
      el('button', { type: 'button', class: 'secundario', disabled: atual === 0, onclick: () => ir(atual - 1) }, '◀'),
      el('div', { class: 'tiras' }, tiras),
      el('button', { type: 'button', class: 'secundario', disabled: atual >= total - 1, onclick: () => ir(atual + 1) }, '▶'));
  }

  // Carrossel: deixa a página escolhida logo abaixo da barra de miniaturas (que fica presa no topo),
  // com a divisória "+ Página aqui" à vista, e a mantém ali enquanto as imagens carregam.
  function fixarPagina(i) {
    const p = document.getElementById('pagina-' + (i + 1));
    const nav = raiz.querySelector('.carrossel-nav');
    if (!p || !nav) return;
    const antes = p.previousElementSibling;
    const folga = antes ? p.getBoundingClientRect().top - antes.getBoundingClientRect().top : 0;
    manterAncora({ id: p.id, topo: nav.offsetHeight + 8 + folga }, window.scrollY);
  }

  // Divisória "+ Página" antes da primeira, entre as páginas e depois da última.
  function inserirPaginaUI(pos) {
    const rotulo = pos === 0 ? '+ Página no início' : pos === estado.paginas.length ? '+ Página no fim' : '+ Página aqui';
    return el('div', { class: 'inserir-pagina' },
      el('button', { type: 'button', class: 'secundario pequeno', onclick: () => {
        estado.paginas.splice(pos, 0, { cena: '', personagens: [], animacao: 'nenhuma', blocos: [{ quem: 'narrador', texto: '' }] });
        atual = pos; mudou(); desenhar();
      } }, rotulo));
  }

  // "Salvar como personagem": o secundário vira personagem da família (ficha, variante e a voz usada aqui),
  // e a história passa a usar o personagem novo nas falas e nas cenas.
  function salvarComoPersonagem(x) {
    const tipos = dados.tipos || [];
    const sugerido = L.adivinharTipo(x);
    const sel = el('select', { title: 'Tipo do personagem' }, tipos.map((t) => el('option', { value: t.id, selected: t.id === sugerido }, t.nome)));
    const botao = el('button', { type: 'button', class: 'pequeno', onclick: async () => {
      const voz = L.vozDoSecundario(estado.paginas, x.nome);
      botao.disabled = true; botao.textContent = '⏳ Salvando…';
      try {
        const r = await fetch('/personagens/de-secundario', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ nome: x.nome, tipo: sel.value, descricao: x.descricao || '', voz }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !j.personagem) throw new Error(j.erro || 'erro ' + r.status);
        const novo = j.personagem;
        personagens.push(novo);
        L.secundarioVirouPersonagem(estado.paginas, x.nome, novo.slug);
        estado.secundarios.splice(estado.secundarios.indexOf(x), 1);
        mudou(); desenhar(); await salvar();
        aviso(novo.nome + ' agora é personagem da família ✓');
      } catch (e) {
        aviso('Não salvou: ' + e.message);
        botao.disabled = false; botao.textContent = '💾 Salvar como personagem';
      }
    } }, '💾 Salvar como personagem');
    return el('div', { class: 'linha' }, sel, botao);
  }

  // "É o personagem…": o secundário passa a ser um personagem que a família já tem (ex.: "Papai" → Papai Dudu).
  // Falas usam a voz do personagem, as cenas passam a levar a imagem dele.
  function associarAPersonagem(x) {
    if (!personagens.length) return null;
    const norm = (s) => (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
    const parecido = personagens.find((p) => norm(p.nome) === norm(x.nome) || ((p.ficha || {}).apelidos || []).some((a) => norm(a) === norm(x.nome)));
    // Cada personagem com as variantes dele: a cena passa a usar a imagem da variante escolhida.
    const opcoes = (p) => {
      const vs = (p.variantes || []).filter((v) => !v.arquivada);
      const marca = parecido === p ? ' (parece ser)' : '';
      if (vs.length < 2) return el('option', { value: p.slug + ':' + ((vs[0] || {}).slug || '') }, p.nome + marca);
      return el('optgroup', { label: p.nome + marca }, vs.map((v) => el('option', { value: p.slug + ':' + v.slug }, p.nome + ' › ' + v.nome)));
    };
    const sel = el('select', { title: 'Personagem da família (e a variante dele)' },
      el('option', { value: '' }, '🔗 É o personagem…'),
      personagens.map(opcoes));
    sel.addEventListener('change', async () => {
      const [slug, vslug] = sel.value.split(':');
      const p = personagens.find((q) => q.slug === slug);
      if (!p) return;
      const v = vslug ? (p.variantes || []).find((q) => q.slug === vslug) : null;
      const quem = p.nome + (v && (p.variantes || []).filter((q) => !q.arquivada).length > 1 ? ' (' + v.nome + ')' : '');
      if (!confirm('“' + x.nome + '” desta história passa a ser ' + quem + '? As falas usam a voz de ' + p.nome + ' e as cenas levam a imagem dele.')) { sel.value = ''; return; }
      L.secundarioVirouPersonagem(estado.paginas, x.nome, p.slug, v ? v.slug : null);
      // Sem repetir o personagem na mesma cena.
      for (const pg of estado.paginas) {
        const vistos = new Set();
        pg.personagens = (pg.personagens || []).filter((n) => !vistos.has(n.slug) && vistos.add(n.slug));
      }
      estado.secundarios.splice(estado.secundarios.indexOf(x), 1);
      mudou(); desenhar(); await salvar();
      aviso(x.nome + ' agora é ' + quem + ' ✓');
    });
    return sel;
  }

  // Personagens só desta história (sem ficha): nome + aparência fixa, usada nos prompts de imagem.
  // 📍 Onde a cena acontece: um lugar da família (com imagem) ou um só desta história.
  // 🎵 Música desta página: continuar (padrão), trocar (a partir daqui), voltar à geral ou silêncio.
  const MODOS_MUSICA = [['', '▶️ Continuar a que está tocando'], ['trocar', '🔁 Trocar a partir daqui'], ['voltar', '↩️ Voltar para a música geral'], ['silencio', '🔇 Silêncio']];
  function musicaTocando(pag) {
    // O que toca nesta página, seguindo as anteriores (igual ao leitor).
    let atual = musica ? 'música geral' : null;
    for (const p of estado.paginas) {
      const m = p.musica;
      if (m && m.modo === 'trocar' && m.id) atual = m.nome || 'música da página';
      else if (m && m.modo === 'voltar') atual = musica ? 'música geral' : null;
      else if (m && m.modo === 'silencio') atual = null;
      if (p === pag) break;
    }
    return atual;
  }
  function musicaPaginaUI(pag) {
    const m = pag.musica || {};
    const modo = el('select', { onchange: (e) => {
      const v = e.target.value;
      if (!v) delete pag.musica;
      else if (v === 'trocar') pag.musica = { modo: 'trocar', id: m.id, nome: m.nome, credito: m.credito };
      else pag.musica = { modo: v };
      mudou(); desenhar();
    } }, MODOS_MUSICA.map(([v, n]) => el('option', { value: v, selected: (m.modo || '') === v }, n)));
    const tocando = musicaTocando(pag);
    const info = el('small', { class: 'suave' }, '🎧 Nesta página: ' + (tocando || 'sem música'));
    let escolha = null;
    if (m.modo === 'trocar') {
      const status = el('small', { class: 'suave' });
      const usar = async (url, opcoes) => {
        status.textContent = 'Preparando a música…';
        try {
          const r = await fetch(location.pathname + url, opcoes);
          const j = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(j.erro || 'erro ' + r.status);
          pag.musica = { modo: 'trocar', id: j.id, nome: j.nome, credito: j.credito || undefined };
          mudou(); desenhar();
        } catch (err) { status.textContent = 'Não deu: ' + err.message; }
      };
      const modelos = dados.musicas_modelo || [];
      const lista = modelos.length ? el('select', { onchange: (e) => {
        if (e.target.value) usar('/musica/pagina-modelo', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ modelo: e.target.value }) });
      } }, el('option', { value: '' }, '🎼 Música da plataforma…'),
        (dados.climas || []).map((c) => {
          const doClima = modelos.filter((x) => x.clima === c.id);
          return doClima.length ? el('optgroup', { label: c.nome }, doClima.map((x) => el('option', { value: x.id }, x.titulo))) : null;
        })) : null;
      const arquivo = el('input', { type: 'file', accept: 'audio/*', hidden: true, onchange: (e) => {
        const f = e.target.files[0]; if (!f) return;
        const fd = new FormData(); fd.append('arquivo', f);
        usar('/musica/pagina', { method: 'POST', body: fd });
      } });
      escolha = el('div', { class: 'musica-pagina' },
        m.id ? el('div', {}, el('strong', {}, '🎵 ' + (m.nome || 'Música')), m.credito ? el('small', { class: 'suave' }, ' · ' + m.credito) : null,
          el('audio', { src: '/midia/' + m.id, controls: true, preload: 'none' })) : el('small', {}, 'Escolha a música:'),
        el('div', { class: 'linha' }, lista,
          el('button', { type: 'button', class: 'pequeno secundario', onclick: () => arquivo.click() }, '📁 Enviar arquivo'), arquivo),
        status);
    }
    return el('div', { class: 'musica-pagina-ed' }, el('small', { class: 'suave' }, '🎵 Música'), modo, escolha, info);
  }

  function lugarUI(pag) {
    if (!lugaresFamilia.length && !estado.lugares.length && !pag.lugar) return null;
    const l = L.lugarDaPagina(pag, ctxImagem());
    const perdido = pag.lugar && !l;
    const sel = el('select', { onchange: (e) => { pag.lugar = e.target.value; mudou(); desenhar(); } },
      el('option', { value: '' }, '(nenhum: a cena descreve)'),
      lugaresFamilia.length ? el('optgroup', { label: 'Lugares da família' },
        // Em árvore: os pontos aparecem recuados embaixo do lugar em que ficam.
        L.arvoreLugares(lugaresFamilia).map(({ l: x, nivel }) =>
          el('option', { value: x.slug, selected: x.slug === pag.lugar }, '— '.repeat(nivel) + x.nome))) : null,
      estado.lugares.length ? el('optgroup', { label: 'Só desta história' },
        estado.lugares.map((x) => el('option', { value: x.nome, selected: x.nome === pag.lugar }, x.nome))) : null,
      perdido ? el('option', { value: pag.lugar, selected: true }, pag.lugar + ' (não encontrado)') : null);
    return el('div', { class: 'lugar-pagina' },
      el('small', { class: 'suave' }, '📍 Lugar'),
      el('div', { class: 'linha' },
        l && l.ref ? el('img', { src: '/midia/' + l.ref, alt: '', class: 'mini-lugar',
          title: (l.desenho ? 'Desenho do lugar nesta história. ' : l.emprestada ? 'Imagem de ' + l.emprestada + '. ' : '') + l.descricao }) : null,
        sel));
  }

  // Desenhos dos lugares da família nesta história: cada lugar com foto ganha um desenho no estilo do livro,
  // e as páginas usam esse desenho (não a foto) como referência.
  const itemDoCenario = (slug) => filaImg.itens.find((i) => ativo(i) && i.alvo === 'cenario' && i.cenario === slug);
  const cenariosUi = { aberto: false };
  function cenariosUI() {
    const usados = L.arvoreLugares(lugaresFamilia).map((x) => x.l).filter((l) => estado.paginas.some((p) => p.lugar === l.slug));
    if (!usados.length) return null;
    const ctx = ctxImagem();
    const acao = async (botao, fazer, ok) => {
      botao.disabled = true;
      try { await fazer(); if (ok) aviso(ok, 4000); } catch (e) { aviso('Não deu: ' + e.message, 6000); }
      botao.disabled = false;
      acompanharImagens();
    };
    const linha = (l) => {
      const pedido = L.pedidoCenario(l.slug, ctx);
      const desenho = (cenarios[l.slug] || {}).id;
      const item = itemDoCenario(l.slug);
      const paginas = estado.paginas.filter((p) => p.lugar === l.slug).length;
      const foto = pedido && pedido.refs[0];
      const arquivo = el('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', hidden: true, onchange: (e) => {
        const f = e.target.files[0]; if (!f) return;
        const fd = new FormData(); fd.append('arquivo', f);
        acao(e.target, async () => {
          const r = await fetch(location.pathname + '/cenario/' + encodeURIComponent(l.slug) + '/enviar', { method: 'POST', body: fd });
          const j = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(j.erro || 'erro ' + r.status);
        }, 'Imagem do lugar salva ✓');
      } });
      return el('div', { class: 'sec-item cenario-item' },
        el('div', { class: 'linha' },
          desenho || foto ? el('img', { src: '/midia/' + (desenho || foto), alt: '', class: 'mini-cenario' }) : null,
          el('div', {},
            el('strong', {}, l.nome),
            el('div', {}, el('small', { class: 'suave' }, paginas + ' página(s) · ' + (item ? item.rotulo
              : desenho ? 'desenho no estilo desta história ✓'
              : !pedido ? 'sem foto na ficha: vai só a descrição'
              : ctx.cenariosAuto.includes(l.slug) ? 'o desenho sai junto com as imagens das páginas'
              : 'as páginas usam a foto da ficha'))))),
        el('div', { class: 'linha' },
          dados.imagem_api && pedido ? el('button', { type: 'button', class: 'pequeno secundario', disabled: !!item, onclick: (e) => acao(e.currentTarget, async () => {
            const j = await postJson(location.pathname + '/cenario', { slug: l.slug, prompt: pedido.prompt, refs: pedido.refs });
            if (j.id) acompanhados.add(j.id);
          }, 'Desenho do lugar na fila (pode fechar a página).') }, desenho ? '✨ Desenhar de novo' : '✨ Desenhar no estilo da história') : null,
          arquivo,
          el('button', { type: 'button', class: 'pequeno secundario', onclick: () => arquivo.click() }, '📁 Usar imagem minha'),
          desenho ? el('button', { type: 'button', class: 'link perigo', onclick: (e) => {
            if (!confirm('Tirar o desenho de ' + l.nome + '? As próximas páginas voltam a usar a foto da ficha.')) return;
            acao(e.currentTarget, () => postJson(location.pathname + '/cenario/' + encodeURIComponent(l.slug) + '/remover'));
          } }, 'tirar') : null));
    };
    const det = el('details', { class: 'memoria', open: cenariosUi.aberto },
      el('summary', {}, '🏞️ Desenhos dos lugares (' + usados.filter((l) => cenarios[l.slug]).length + '/' + usados.length + ')'),
      el('p', { class: 'suave' }, 'Cada lugar com foto ganha um desenho no estilo desta história, e as páginas usam esse desenho ' +
        '(não a foto) para o lugar sair igual e no mesmo traço. Trocar o desenho não muda as páginas já feitas: gere de novo as que quiser.'),
      usados.map(linha));
    det.addEventListener('toggle', () => { cenariosUi.aberto = det.open; });
    return det;
  }

  // Lugares só desta história: descrição fixa (vai no prompt de toda página que se passa ali) e "Salvar como lugar".
  function lugaresUI() {
    const lista = estado.lugares;
    return el('details', { class: 'memoria' },
      el('summary', {}, '📍 Lugares só desta história (' + lista.length + ')'),
      el('p', { class: 'suave' }, 'A descrição vai igual no prompt de imagem de todas as páginas que se passam ali. ' +
        'Para usar em outras histórias, salve como lugar da família (aparece em Lugares, com imagem).'),
      // Duas colunas: à esquerda nome e ações, à direita a descrição na mesma altura.
      lista.map((x, i) => el('div', { class: 'sec-item' }, el('div', { class: 'sec-campos' },
        el('input', { value: x.nome, placeholder: 'Nome (ex.: Caverna do Zorgo)', onchange: (e) => {
          const antigo = x.nome; x.nome = e.target.value.trim() || antigo;
          estado.paginas.forEach((p) => { if (p.lugar === antigo) p.lugar = x.nome; });
          mudou(); desenhar();
        } }),
        el('div', { class: 'linha' },
          el('button', { type: 'button', class: 'pequeno', onclick: async (e) => {
            const b = e.currentTarget; b.disabled = true; b.textContent = '⏳ Salvando…';
            try {
              const r = await fetch('/lugares/da-historia', { method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ nome: x.nome, descricao: x.descricao || '' }) });
              const j = await r.json().catch(() => ({}));
              if (!r.ok || !j.slug) throw new Error(j.erro || 'erro ' + r.status);
              lugaresFamilia.push(j);
              estado.paginas.forEach((p) => { if (p.lugar === x.nome) p.lugar = j.slug; });
              lista.splice(lista.indexOf(x), 1);
              mudou(); desenhar(); await salvar();
              aviso(j.nome + ' agora é lugar da família ✓ (em Lugares dá para gerar a imagem dele)', 5000);
            } catch (err) { aviso('Não salvou: ' + err.message); b.disabled = false; b.textContent = '💾 Salvar como lugar'; }
          } }, '💾 Salvar como lugar'),
          el('button', { type: 'button', class: 'link perigo', onclick: () => {
            if (!confirm('Tirar ' + x.nome + ' desta história?')) return;
            lista.splice(i, 1);
            estado.paginas.forEach((p) => { if (p.lugar === x.nome) p.lugar = ''; });
            mudou(); desenhar();
          } }, 'remover'))),
        (() => { const t = el('textarea', { rows: 4, class: 'sec-desc', placeholder: 'Como é o lugar: formato, cores, objetos marcantes…',
          oninput: (e) => { x.descricao = e.target.value; mudou(); } }); t.value = x.descricao || ''; return t; })())),
      el('button', { type: 'button', class: 'pequeno secundario', onclick: () => {
        lista.push({ nome: 'Novo lugar ' + (lista.length + 1), descricao: '' }); mudou(); desenhar();
      } }, '＋ Adicionar'));
  }

  // Personagens conhecidos (da família) nesta história: trocar a variante troca em todas as páginas em que ele aparece.
  let conhecidosAberto = false;
  function conhecidosUI() {
    const usados = [];
    for (const pg of estado.paginas) for (const n of pg.personagens || []) {
      const p = personagem(n.slug);
      if (!p) continue;
      let u = usados.find((x) => x.p === p);
      if (!u) usados.push(u = { p, cenas: [] });
      u.cenas.push(n);
    }
    if (!usados.length) return null;
    const nomeVar = (p, slug) => ((p.variantes || []).find((v) => v.slug === slug) || {}).nome || slug;
    const det = el('details', { class: 'memoria', open: conhecidosAberto },
      el('summary', {}, '👥 Personagens conhecidos (' + usados.length + ')'),
      el('p', { class: 'suave' }, 'A variante escolhida aqui vale em todas as páginas em que o personagem aparece. Uma página específica dá para ajustar na lateral dela.'),
      usados.map(({ p, cenas }) => {
        const vs = (p.variantes || []).filter((v) => !v.arquivada);
        // Sem variante na página vale a atual do personagem.
        const conta = new Map();
        for (const n of cenas) { const v = n.variante || p.variante_atual || ''; conta.set(v, (conta.get(v) || 0) + 1); }
        const varias = conta.size > 1;
        const unica = varias ? '' : [...conta.keys()][0];
        const src = miniatura(p.slug, varias ? null : unica);
        const sel = vs.length ? el('select', { title: 'Variante em todas as páginas', onchange: (e) => {
            if (!e.target.value) return;
            cenas.forEach((n) => { n.variante = e.target.value; });
            mudou(); desenhar();
            aviso(p.nome + ': ' + nomeVar(p, e.target.value) + ' em ' + cenas.length + ' página(s) ✓', 3000);
          } },
          varias ? el('option', { value: '', selected: true }, 'várias (' + [...conta].map(([v, q]) => nomeVar(p, v) + ' ' + q).join(', ') + ')') : null,
          vs.concat(unica && !vs.some((v) => v.slug === unica) ? (p.variantes || []).filter((v) => v.slug === unica) : [])
            .map((v) => el('option', { value: v.slug, selected: !varias && v.slug === unica }, v.nome + (v.arquivada ? ' (arquivada)' : '')))) : null;
        return el('div', { class: 'linha conhecido' },
          src ? el('img', { src, alt: '', class: 'chip-img' }) : null,
          el('strong', {}, p.nome), el('small', { class: 'suave' }, cenas.length + ' página' + (cenas.length === 1 ? '' : 's')), sel);
      }));
    det.addEventListener('toggle', () => { conhecidosAberto = det.open; });
    return det;
  }

  function secundariosUI() {
    const lista = estado.secundarios;
    return el('details', { class: 'memoria', open: lista.some((x) => !x.descricao) },
      el('summary', {}, '🎭 Personagens só desta história (' + lista.length + ')'),
      el('p', { class: 'suave' }, 'A descrição vai igual no prompt de imagem de todas as páginas em que eles aparecem.'),
      // Duas colunas: à esquerda nome, tipo, "É o personagem…" e salvar; à direita a descrição na mesma altura.
      lista.map((x, i) => el('div', { class: 'sec-item' }, el('div', { class: 'sec-campos' },
        el('input', { value: x.nome, placeholder: 'Nome (ex.: Pirata Caveira)', onchange: (e) => {
          const antigo = x.nome; x.nome = e.target.value.trim() || antigo;
          L.renomearSecundario(estado.paginas, antigo, x.nome);
          mudou(); desenhar();
        } }),
        salvarComoPersonagem(x),
        associarAPersonagem(x),
        el('button', { type: 'button', class: 'link perigo', onclick: () => {
          if (!confirm('Tirar ' + x.nome + ' desta história? (as falas continuam)')) return;
          lista.splice(i, 1);
          estado.paginas.forEach((p) => { p.secundarios = (p.secundarios || []).filter((n) => n !== x.nome); });
          mudou(); desenhar();
        } }, 'remover')),
        (() => { const t = el('textarea', { rows: 4, class: 'sec-desc', placeholder: 'Aparência: corpo, rosto, roupa, cores, acessórios…',
          oninput: (e) => { x.descricao = e.target.value; mudou(); } }); t.value = x.descricao || ''; return t; })())),
      el('button', { type: 'button', class: 'pequeno secundario', onclick: () => {
        lista.push({ nome: 'Novo personagem ' + (lista.length + 1), descricao: '' }); mudou(); desenhar();
      } }, '＋ Adicionar'));
  }

  // Referência: resumo usado quando outra história cita esta com #.
  function referenciaUI() {
    const ta = el('textarea', { rows: 3, placeholder: 'Resumo com os fatos importantes (quem venceu, o que descobriram...). Usado quando outra história citar esta com #.' });
    // O que foi digitado e ainda não salvo fica em `rascunho` (o editor redesenha a tela quando chega uma imagem).
    ta.value = rascunho.referencia ?? (dados.referencia || '');
    ta.addEventListener('input', () => { rascunho.referencia = ta.value; });
    const st = el('small', { class: 'suave' });
    const det = el('details', { class: 'memoria' }, el('summary', {}, '📌 Referência' + (dados.referencia ? '' : ' (vazia)')),
      ta,
      el('div', { class: 'linha' },
        el('button', { type: 'button', class: 'pequeno secundario', onclick: async (e) => {
          e.target.disabled = true; st.textContent = 'Gerando com IA…';
          try {
            const j = await postJson(location.pathname + '/referencia');
            ta.value = dados.referencia = j.referencia; rascunho.referencia = null; st.textContent = 'Gerada ✓';
          } catch (err) { st.textContent = 'Erro: ' + err.message; }
          e.target.disabled = false;
        } }, '✨ Gerar com IA'),
        el('button', { type: 'button', class: 'pequeno', onclick: async () => {
          try {
            await postJson(location.pathname + '/referencia/salvar', { referencia: ta.value });
            dados.referencia = ta.value; rascunho.referencia = null; st.textContent = 'Salva ✓';
          } catch (err) { st.textContent = 'Não salvou: ' + err.message; }
        } }, '💾 Salvar referência'), st));
    det.open = !!rascunho.refAberta;
    det.addEventListener('toggle', () => { rascunho.refAberta = det.open; });
    return det;
  }

  // Memória: marcações (uma por linha) gravadas pela IA quando o briefing pede, ou à mão.
  // Outras histórias usam com #esta-historia:memoria, #memoria ou a caixa "usar a memória da estante".
  function memoriaUI() {
    const itens = () => (Array.isArray(dados.memoria) ? dados.memoria : []);
    const ta = el('textarea', { rows: 4, placeholder: 'Uma marcação por linha, ex.:\napple (maçã)\nred (vermelho)' });
    ta.value = rascunho.memoria ?? itens().join('\n');
    ta.addEventListener('input', () => { rascunho.memoria = ta.value; });
    const st = el('small', { class: 'suave' });
    const oque = el('input', { placeholder: 'O que gravar? ex.: as palavras em inglês ensinadas' });
    oque.value = rascunho.oque || '';
    oque.addEventListener('input', () => { rascunho.oque = oque.value; });
    // Soma itens ao que está no campo (inclusive o que foi digitado e ainda não salvo), sem repetir.
    function somar(novos) {
      const atuais = ta.value.split('\n').map((l) => l.trim()).filter(Boolean);
      const juntos = atuais.slice();
      novos.forEach((i) => { if (!juntos.some((x) => x.toLowerCase() === i.toLowerCase())) juntos.push(i); });
      ta.value = rascunho.memoria = juntos.join('\n');
      st.textContent = (juntos.length - atuais.length) + ' novo(s). Revise e clique em 💾 Salvar memória.';
    }
    // Resposta de outra IA (depois de 📋 Copiar prompt).
    const resposta = el('textarea', { rows: 3, placeholder: 'Cole aqui a resposta da outra IA (começa com { "itens": ...)' });
    const colar = el('div', { hidden: '' }, resposta,
      el('button', { type: 'button', class: 'pequeno', onclick: async () => {
        const r = await fetch(location.pathname + '/memoria/importar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ texto: resposta.value }) });
        const j = await r.json().catch(() => ({}));
        if (r.ok) { somar(j.itens); resposta.value = ''; } else st.textContent = 'Erro: ' + (j.erro || r.status);
      } }, '📥 Importar resposta'));
    const det = el('details', { class: 'memoria' }, el('summary', {}, '🧠 Memória' + (itens().length ? ' (' + itens().length + ')' : ' (vazia)')),
      ta,
      el('div', { class: 'linha' }, oque,
        el('button', { type: 'button', class: 'pequeno secundario', onclick: async (e) => {
          if (!oque.value.trim()) { st.textContent = 'Escreva o que gravar.'; oque.focus(); return; }
          e.target.disabled = true; st.textContent = 'A IA está lendo a história…';
          const r = await fetch(location.pathname + '/memoria/gerar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pedido: oque.value }) });
          const j = await r.json().catch(() => ({}));
          e.target.disabled = false;
          if (r.ok) somar(j.itens); else st.textContent = 'Erro: ' + (j.erro || r.status);
        } }, '✨ Gravar com IA'),
        el('button', { type: 'button', class: 'pequeno secundario', title: 'Para usar em outra IA (ChatGPT, Gemini, Claude): leva a história e o pedido', onclick: async () => {
          if (!oque.value.trim()) { st.textContent = 'Escreva o que gravar.'; oque.focus(); return; }
          const r = await fetch(location.pathname + '/memoria/prompt', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pedido: oque.value }) });
          const j = await r.json().catch(() => ({}));
          if (!r.ok) { st.textContent = 'Erro: ' + (j.erro || r.status); return; }
          try { await navigator.clipboard.writeText(j.prompt); st.textContent = '📋 Prompt copiado. Cole na outra IA e traga a resposta abaixo.'; }
          catch (_) { window.prompt('Copie o prompt:', j.prompt); }
          colar.hidden = false;
        } }, '📋 Copiar prompt')),
      colar,
      el('div', { class: 'linha' },
        el('button', { type: 'button', class: 'pequeno', onclick: async () => {
          const lista = ta.value.split('\n').map((l) => l.trim()).filter(Boolean);
          const r = await fetch(location.pathname + '/memoria/salvar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ itens: lista }) });
          const j = await r.json().catch(() => ({}));
          if (r.ok) { dados.memoria = j.itens; ta.value = j.itens.join('\n'); rascunho.memoria = null; st.textContent = 'Salva ✓'; } else st.textContent = 'Erro: ' + (j.erro || r.status);
        } }, '💾 Salvar memória'), st));
    det.open = !!rascunho.memAberta;
    det.addEventListener('toggle', () => { rascunho.memAberta = det.open; });
    return det;
  }

  // ───────────── Ajuda da IA para editar ─────────────
  // A IA devolve a história inteira ajustada; o editor mostra, e a família salva ou desfaz.
  let barraAberta = false;
  const ajuda = { aberto: false, pedido: '', msg: '', ocupado: false, externo: false, prompt: '', resposta: '', backup: null };
  function aplicarAjuda(r) {
    ajuda.backup = JSON.parse(JSON.stringify({ titulo: estado.titulo, paginas: estado.paginas, secundarios: estado.secundarios, lugares: estado.lugares }));
    if (r.titulo) estado.titulo = r.titulo;
    estado.paginas = (r.conteudo && r.conteudo.paginas) || [];
    estado.secundarios = (r.conteudo && r.conteudo.secundarios) || [];
    estado.lugares = (r.conteudo && r.conteudo.lugares) || [];
    ajuda.msg = 'Pronto! Confira as páginas e clique em 💾 Salvar. Não gostou? Use ↩ Desfazer.';
    ajuda.externo = false; ajuda.resposta = '';
    mudou(); desenhar();
    aviso('A IA ajustou a história. Confira e salve.', 4000);
  }
  async function antesDePedir() {
    if (!ajuda.pedido.trim()) { aviso('Escreva o que a IA deve mudar.'); return false; }
    if (sujo && !(await salvar())) { aviso('Salve a história antes de pedir ajuda.'); return false; }
    return true;
  }
  async function pedirAjuda() {
    if (ajuda.ocupado || !(await antesDePedir())) return;
    ajuda.ocupado = true; ajuda.msg = '⏳ A IA está ajustando a história (de 30 s a 2 min)…'; desenhar();
    try {
      const r = await fetch(location.pathname + '/ajuda-ia', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pedido: ajuda.pedido }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.erro || 'erro ' + r.status);
      const fim = Date.now() + 8 * 60 * 1000;
      for (;;) {
        await new Promise((ok) => setTimeout(ok, 3000));
        const v = await fetch(location.pathname + '/ajuda-ia/' + j.job).then((x) => x.json()).catch(() => ({}));
        if (v.estado === 'feito') { ajuda.ocupado = false; aplicarAjuda(v.resultado || {}); return; }
        if (v.estado === 'erro') throw new Error(v.erro || 'falhou');
        if (Date.now() > fim) throw new Error('demorou demais');
      }
    } catch (e) {
      ajuda.msg = 'Não deu: ' + e.message + '. Tente de novo ou use outra IA.';
    }
    ajuda.ocupado = false; desenhar();
  }
  async function promptAjuda() {
    if (ajuda.ocupado || !(await antesDePedir())) return;
    ajuda.ocupado = true; ajuda.msg = 'Montando o prompt…'; desenhar();
    try {
      const r = await fetch(location.pathname + '/ajuda-ia', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pedido: ajuda.pedido, modo: 'prompt' }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.erro || 'erro ' + r.status);
      ajuda.prompt = j.prompt; ajuda.externo = true;
      ajuda.msg = 'Copie o prompt, cole numa IA e traga a resposta.';
    } catch (e) {
      ajuda.msg = 'Não deu: ' + e.message;
    }
    ajuda.ocupado = false; desenhar();
  }
  async function importarAjuda(botao) {
    if (!ajuda.resposta.trim()) { aviso('Cole a resposta da IA ou escolha o arquivo.'); return; }
    botao.disabled = true; botao.textContent = '⏳ Importando…';
    try {
      const r = await fetch(location.pathname + '/ajuda-ia/importar', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ texto: ajuda.resposta, pedido: ajuda.pedido }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.erro || 'erro ' + r.status);
      aplicarAjuda(j);
    } catch (e) {
      aviso(e.message, 6000);
      botao.disabled = false; botao.textContent = '📥 Importar resposta';
    }
  }
  function ajudaUI() {
    const pedido = el('textarea', { rows: 3, maxlength: 2000, placeholder: 'Ex.: deixe a página 3 mais engraçada; troque "cachorro" por "dog" nas falas do Noob; acrescente uma página no final com @pedro dormindo. Use @ para citar personagem, variante (@noob:super) e grupo.' });
    pedido.value = ajuda.pedido;
    pedido.addEventListener('input', () => { ajuda.pedido = pedido.value; });
    let externo = null;
    if (ajuda.externo) {
      const caixa = el('textarea', { readonly: true, class: 'prompt', id: 'prompt-ajuda', title: 'Clique para ver o prompt inteiro' });
      caixa.value = ajuda.prompt;
      const resp = el('textarea', { class: 'fixa', placeholder: 'Cole aqui a resposta inteira da IA (começa com { "titulo": ...)' });
      resp.value = ajuda.resposta;
      resp.addEventListener('input', () => { ajuda.resposta = resp.value; });
      const arq = el('input', { type: 'file', accept: '.json,.txt,application/json,text/plain', 'data-sem-colar': true, onchange: async (e) => {
        const f = e.target.files[0];
        if (!f) return;
        if (f.size > 2000000) { aviso('Arquivo grande demais.'); return; }
        resp.value = ajuda.resposta = await f.text();
      } });
      externo = el('div', { class: 'kit' },
        el('div', { class: 'linha-kit' }, el('span', {}, '1. Copie o prompt'),
          el('button', { type: 'button', class: 'pequeno', onclick: () => copiarTexto(ajuda.prompt) }, '📋 Copiar prompt')),
        caixa,
        el('div', { class: 'linha-kit' }, el('span', {}, '2. Cole numa IA:'),
          el('a', { href: 'https://chatgpt.com/', target: '_blank', rel: 'noopener' }, 'ChatGPT ↗'),
          el('a', { href: 'https://gemini.google.com/app', target: '_blank', rel: 'noopener' }, 'Gemini ↗'),
          el('a', { href: 'https://claude.ai/new', target: '_blank', rel: 'noopener' }, 'Claude ↗')),
        el('span', {}, '3. Cole a resposta ou envie o arquivo (.json ou .txt):'),
        resp,
        el('div', { class: 'linha' }, arq,
          el('button', { type: 'button', onclick: (e) => importarAjuda(e.currentTarget) }, '📥 Importar resposta')));
    }
    const det = el('details', { class: 'memoria', open: ajuda.aberto }, el('summary', {}, '🤖 Pedir ajuda à IA para editar'),
      el('small', { class: 'suave' }, 'Diga o que mudar. A IA devolve a história ajustada aqui no editor; as imagens das páginas continuam. Nada é salvo até você clicar em 💾 Salvar.'),
      pedido,
      el('div', { class: 'linha' },
        el('button', { type: 'button', class: 'pequeno', disabled: ajuda.ocupado, onclick: pedirAjuda }, '✨ Pedir à IA'),
        el('button', { type: 'button', class: 'pequeno secundario', disabled: ajuda.ocupado, onclick: promptAjuda }, '📋 Usar outra IA'),
        ajuda.backup ? el('button', { type: 'button', class: 'pequeno secundario', onclick: () => {
          Object.assign(estado, ajuda.backup); ajuda.backup = null; ajuda.msg = 'Desfeito.'; mudou(); desenhar();
        } }, '↩ Desfazer') : null),
      ajuda.msg ? el('small', { class: 'suave' }, ajuda.msg) : null,
      externo);
    det.addEventListener('toggle', () => { ajuda.aberto = det.open; });
    // @personagem:variante, @grupo:, @lugar: e #historia com autocompletar (briefing.js).
    if (window.St.ligarMencoes) window.St.ligarMencoes(pedido);
    return det;
  }

  const status = el('span', { class: 'suave' }, '');
  // Um salvar de cada vez, na ordem pedida (o segundo espera o primeiro). Devolve true se salvou.
  let filaSalvar = Promise.resolve(true);
  function salvar() {
    filaSalvar = filaSalvar.then(() => salvarAgora(), () => salvarAgora());
    return filaSalvar;
  }
  // Versão da história que este editor tem (o servidor recusa salvar por cima de uma mais nova).
  let versao = dados.versao;
  async function salvarAgora(porCima = false) {
    status.textContent = 'Salvando…';
    const antes = alteracoes;
    try {
      const r = await fetch(location.pathname + '/conteudo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ titulo: estado.titulo, narracao: estado.narracao, faixa: estado.faixa, versao: porCima ? null : versao,
          conteudo: { paginas: estado.paginas, secundarios: estado.secundarios, lugares: estado.lugares } }),
      });
      const j = await r.json().catch(() => null);
      // Sem sessão o servidor manda para a tela de entrar: isso não é "salvo".
      if (r.status === 401 || r.redirected || (r.ok && !j)) throw new Error('sua sessão expirou. Entre de novo em outra aba e salve outra vez');
      if (r.status === 409 && j && j.conflito) {
        // Outra aba ou outra pessoa salvou depois que esta tela abriu: a pessoa decide qual versão fica.
        if (confirm('Esta história foi alterada em outra aba ou por outra pessoa depois que você abriu.\n\n' +
            'OK = salvar a SUA versão por cima (a outra alteração se perde).\n' +
            'Cancelar = não salvar agora (recarregue a página para ver a outra versão; o que você mudou aqui se perde).')) {
          return salvarAgora(true);
        }
        throw new Error(j.erro);
      }
      if (!r.ok) throw new Error((j && j.erro) || 'erro ' + r.status);
      if (j && typeof j.versao === 'number') versao = j.versao;
      // Mudou algo enquanto salvava? Continua "não salvo" (o que foi enviado já está guardado).
      if (alteracoes === antes) { sujo = false; status.textContent = 'Salvo ✓'; } else status.textContent = 'Alterações não salvas';
      return true;
    } catch (e) {
      status.textContent = 'Não salvou: ' + e.message;
      return false;
    }
  }

  // Modo lista: marca na barra a página que está na tela.
  function marcarAtiva() {
    document.querySelectorAll('.carrossel-nav .tira').forEach((t, i) => t.classList.toggle('ativa', i === atual));
    centrarTira(true);
  }
  // Rola a barra de miniaturas (só na horizontal) para a página atual ficar no meio.
  function centrarTira(suave) {
    const tiras = raiz.querySelector('.carrossel-nav .tiras');
    const ativa = tiras && tiras.querySelector('.tira.ativa');
    if (!ativa) return;
    const alvo = ativa.offsetLeft - tiras.offsetLeft - (tiras.clientWidth - ativa.offsetWidth) / 2;
    tiras.scrollTo({ left: Math.max(0, alvo), behavior: suave ? 'smooth' : 'auto' });
  }
  let observador = null;
  function observarPaginas() {
    if (observador) observador.disconnect();
    if (modo !== 'lista' || !('IntersectionObserver' in window)) return;
    observador = new IntersectionObserver((itens) => {
      for (const it of itens) if (it.isIntersecting) { atual = +it.target.id.replace('pagina-', '') - 1; marcarAtiva(); }
    }, { rootMargin: '-30% 0px -60% 0px' });
    raiz.querySelectorAll('.pagina').forEach((p) => observador.observe(p));
  }

  // Âncora da tela: a página visível e onde ela estava. Redesenhar (colar imagem, remover, + Texto)
  // não pode tirar a pessoa do lugar, nem quando as imagens de cima terminam de carregar e empurram tudo.
  function pegarAncora() {
    const paginas = [...raiz.querySelectorAll('.pagina')];
    const p = paginas.find((x) => x.getBoundingClientRect().bottom > 90);
    return p ? { id: p.id, topo: p.getBoundingClientRect().top } : null;
  }
  let soltarAncora = null;
  function manterAncora(a, rolagem) {
    if (soltarAncora) soltarAncora();
    const aplicar = () => {
      const p = a && document.getElementById(a.id);
      if (p) window.scrollBy(0, p.getBoundingClientRect().top - a.topo); else window.scrollTo(0, rolagem);
    };
    aplicar();
    // Reaplica conforme as mídias carregam, por 3 s ou até a pessoa rolar a tela.
    const midias = [...raiz.querySelectorAll('img, video')];
    midias.forEach((m) => { m.addEventListener('load', aplicar); m.addEventListener('loadedmetadata', aplicar); });
    const parar = () => soltarAncora && soltarAncora();
    const eventos = ['wheel', 'touchstart', 'keydown', 'mousedown'];
    eventos.forEach((e) => window.addEventListener(e, parar, { passive: true }));
    const t = setTimeout(parar, 3000);
    soltarAncora = () => {
      clearTimeout(t);
      midias.forEach((m) => { m.removeEventListener('load', aplicar); m.removeEventListener('loadedmetadata', aplicar); });
      eventos.forEach((e) => window.removeEventListener(e, parar));
      soltarAncora = null;
    };
  }

  // ───────────── Capa ─────────────
  // Sem capa escolhida, vale a primeira imagem do livro (como sempre foi).
  let capa = dados.capa || null;
  const capaUi = { aberto: false };
  async function definirCapa(midia, msg) {
    const r = await fetch(location.pathname + '/capa', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ midia }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.erro || 'erro ' + r.status);
    capa = midia; desenhar(); aviso(msg);
  }
  // Página "de mentira" para montar o prompt da capa: todos os personagens do livro, cada um com a 1ª variante usada.
  function paginaDaCapa() {
    const vistos = new Map();
    for (const pg of estado.paginas) for (const n of pg.personagens || []) if (!vistos.has(n.slug)) vistos.set(n.slug, n);
    return {
      cena: 'Capa do livro "' + estado.titulo + '". Os personagens principais juntos, em destaque, numa cena alegre que resume a história' +
        (estado.paginas[0] && estado.paginas[0].cena ? ' (começo: ' + estado.paginas[0].cena + ')' : '') +
        '. Deixe espaço livre no alto para o título, que entra depois.',
      personagens: [...vistos.values()].slice(0, 5),
    };
  }
  function capaUI() {
    const comImagem = estado.paginas.map((p, i) => ({ p, i })).filter(({ p }) => p.midia && (p.midia.tipo || '').startsWith('image/'));
    const padrao = comImagem[0];
    const src = capa ? '/midia/' + capa : padrao ? '/midia/' + padrao.p.midia.id : null;
    const pagCapa = paginaDaCapa();
    const prompt = promptImagem(pagCapa);
    const enviar = el('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', hidden: true, onchange: async (e) => {
      const f = e.target.files[0]; if (!f) return;
      const fd = new FormData(); fd.append('arquivo', f);
      aviso('Enviando…');
      try {
        const r = await fetch(location.pathname + '/midia', { method: 'POST', body: fd });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.erro || 'erro ' + r.status);
        await definirCapa(j.id, 'Capa nova salva ✓');
      } catch (err) { aviso('Não enviou: ' + err.message); }
    } });
    const gerar = async (botao) => {
      botao.disabled = true; botao.textContent = '⏳ Pondo na fila…';
      try {
        await pedirImagem({ ...pedidoDaPagina(pagCapa), capa: true });
        aviso('Capa na fila: ela aparece aqui quando ficar pronta (pode fechar a página).', 4000);
      } catch (err) {
        botao.disabled = false; botao.textContent = '✨ Gerar capa com IA';
        aviso('Não pediu: ' + err.message, 6000);
      }
    };
    const det = el('details', { class: 'memoria capa-ed', open: capaUi.aberto },
      el('summary', {}, '🖼️ Capa', el('small', { class: 'suave' }, capa ? ' · imagem própria' : padrao ? ' · usando a página ' + (padrao.i + 1) : ' · sem imagem ainda')),
      el('div', { class: 'capa-corpo' },
        src ? el('img', { src, alt: 'Capa', class: 'capa-previa' }) : el('div', { class: 'capa-previa capa-vazia' }, '📖'),
        el('div', { class: 'capa-acoes' },
          el('p', { class: 'suave' }, capa ? 'Esta é a capa do livro (lista, leitor, PDF e vídeo).'
            : 'Sem capa própria, a capa é a primeira imagem do livro. Escolha outra se quiser:'),
          el('div', { class: 'linha' },
            el('button', { type: 'button', class: 'pequeno secundario', onclick: () => enviar.click() }, '📤 Enviar imagem'), enviar,
            dados.imagem_api ? (() => { const it = itemDaCapa();
              return el('button', { type: 'button', class: 'pequeno', 'data-img-capa': true, disabled: !!it, onclick: (e) => gerar(e.currentTarget) },
                it ? it.rotulo : '✨ Gerar capa com IA'); })() : null),
          comImagem.length > 1 ? el('select', { onchange: (e) => {
            const i = +e.target.value; if (Number.isNaN(i) || e.target.value === '') return;
            definirCapa(estado.paginas[i].midia.id, 'Capa: imagem da página ' + (i + 1) + ' ✓').catch((err) => aviso('Não salvou: ' + err.message));
          } }, el('option', { value: '' }, 'Usar a imagem de uma página…'),
            comImagem.map(({ p, i }) => el('option', { value: i, selected: capa === p.midia.id }, 'Página ' + (i + 1)))) : null,
          capa ? el('button', { type: 'button', class: 'link', onclick: () =>
            definirCapa(null, 'Capa volta a ser a primeira imagem ✓').catch((err) => aviso('Não salvou: ' + err.message)) },
            '↩ Voltar a usar a primeira imagem') : null,
          el('details', {}, el('summary', { class: 'suave' }, '📋 Prompt da capa (para usar em outra IA)'),
            el('textarea', { class: 'prompt', readonly: true, 'data-sem-colar': true }, prompt)))));
    det.addEventListener('toggle', () => { capaUi.aberto = det.open; });
    return det;
  }

  // ───────────── Música de fundo (opcional) ─────────────
  let musica = dados.musica || null;
  const musicaUi = { aberto: false, ocupado: false };
  async function ajustarMusica(corpo) {
    const r = await fetch(location.pathname + '/musica/ajustar', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(corpo) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.erro || 'erro ' + r.status);
  }
  function musicaUI() {
    const enviar = el('input', { type: 'file', accept: 'audio/*', hidden: true, onchange: async (e) => {
      const f = e.target.files[0]; if (!f) return;
      const fd = new FormData(); fd.append('arquivo', f);
      musicaUi.ocupado = true; desenhar(); aviso('Preparando a música (corta silêncio, ajusta volume)…');
      try {
        const r = await fetch(location.pathname + '/musica', { method: 'POST', body: fd });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.erro || 'erro ' + r.status);
        musica = { id: j.id, volume: musica ? musica.volume : 0.35 };
        aviso('Música salva ✓');
      } catch (err) { aviso('Não enviou: ' + err.message); }
      musicaUi.ocupado = false; desenhar();
    } });
    // Modelos da plataforma, por clima; a idade indicada aparece no nome (quem escolhe é quem cria).
    const modelos = dados.musicas_modelo || [];
    const previaModelo = el('audio', { controls: true, preload: 'none', hidden: true });
    const usarModelo = el('button', { type: 'button', class: 'pequeno', hidden: true, disabled: musicaUi.ocupado, onclick: async () => {
      const id = escolhaModelo.value; if (!id) return;
      musicaUi.ocupado = true; previaModelo.pause();
      try {
        const r = await fetch(location.pathname + '/musica/modelo', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ modelo: id }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.erro || 'erro ' + r.status);
        const m = modelos.find((x) => x.id === id);
        musica = { id: j.id, volume: musica ? musica.volume : 0.35, credito: m && m.credito };
        aviso('Música "' + (m ? m.titulo : '') + '" na história ✓');
      } catch (err) { aviso('Não salvou: ' + err.message); }
      musicaUi.ocupado = false; desenhar();
    } }, '✓ Usar esta');
    const descModelo = el('small', { class: 'suave' });
    const escolhaModelo = el('select', { onchange: (e) => {
      const m = modelos.find((x) => x.id === e.target.value);
      previaModelo.hidden = usarModelo.hidden = !m;
      descModelo.textContent = m ? [m.descricao, m.credito ? 'Crédito: ' + m.credito : ''].filter(Boolean).join(' · ') : '';
      if (m) { previaModelo.src = '/musicas-modelo/' + m.id; previaModelo.play().catch(() => {}); } else previaModelo.pause();
    } }, el('option', { value: '' }, '🎼 Escolher uma música da plataforma…'),
      (dados.climas || []).map((c) => {
        const doClima = modelos.filter((m) => m.clima === c.id);
        return doClima.length ? el('optgroup', { label: c.nome }, doClima.map((m) => el('option', { value: m.id },
          m.titulo + ' (' + Math.floor(m.duracao / 60) + ':' + String(Math.round(m.duracao % 60)).padStart(2, '0') + ')' + (m.idade_min ? ' · ' + m.idade_min + '+ anos' : '')))) : null;
      }));
    const modelosUI = modelos.length ? el('div', { class: 'musica-modelos' },
      el('div', { class: 'linha' }, escolhaModelo, usarModelo), previaModelo, descModelo) : null;
    const previa = musica ? el('audio', { src: '/midia/' + musica.id, controls: true, loop: true, preload: 'none' }) : null;
    if (previa) previa.volume = musica.volume;
    const rotulo = el('span', {}, musica ? Math.round(musica.volume * 100) + '%' : '');
    const det = el('details', { class: 'memoria musica-ed', open: musicaUi.aberto },
      el('summary', {}, '🎵 Música de fundo', el('small', { class: 'suave' }, musica ? ' · ligada' : ' · sem música')),
      el('p', { class: 'suave' }, 'Opcional. Toca em loop no leitor, no link e no vídeo; abaixa sozinha quando a narração fala e sobe nas pausas e viradas de página. Quem lê pode desligar no 🎵 do leitor.'),
      musica ? [
        previa,
        el('label', { class: 'linha' }, 'Volume sem narração ',
          el('input', { type: 'range', min: 0.05, max: 1, step: 0.05, value: musica.volume,
            oninput: (e) => { musica.volume = +e.target.value; previa.volume = musica.volume; rotulo.textContent = Math.round(musica.volume * 100) + '%'; },
            onchange: () => ajustarMusica({ volume: musica.volume }).then(() => aviso('Volume salvo ✓')).catch((err) => aviso('Não salvou: ' + err.message)) }),
          rotulo),
        el('small', { class: 'suave' }, 'Com narração, a música fica em 30% desse volume.'),
        musica.credito ? el('small', { class: 'suave' }, ' 🎵 Crédito (aparece no fim do leitor e do vídeo): ' + musica.credito) : null,
      ] : null,
      modelosUI,
      el('p', { class: 'suave' }, 'Ou envie a sua: músicas grátis e sem direitos autorais em Pixabay Music, YouTube Audio Library. Até 5 minutos (o resto é cortado).'),
      el('div', { class: 'linha' },
        el('button', { type: 'button', class: 'pequeno secundario', disabled: musicaUi.ocupado, onclick: () => enviar.click() },
          musicaUi.ocupado ? '⏳ Preparando…' : musica ? '📤 Trocar música' : '📤 Enviar música'), enviar,
        musica ? el('button', { type: 'button', class: 'link perigo', onclick: () =>
          ajustarMusica({ remover: true }).then(() => { musica = null; desenhar(); aviso('Música tirada ✓'); }).catch((err) => aviso('Não salvou: ' + err.message)) },
          '✕ Tirar música') : null));
    det.addEventListener('toggle', () => { musicaUi.aberto = det.open; });
    return det;
  }

  function desenhar() {
    const rolagem = window.scrollY;
    const ancora = pegarAncora();
    const titulo = el('input', { class: 'ed-titulo', value: estado.titulo, oninput: (e) => { estado.titulo = e.target.value; mudou(); } });
    const narr = el('select', { onchange: (e) => { estado.narracao = e.target.value; mudou(); desenhar(); } },
      el('option', { value: 'por-personagem', selected: estado.narracao !== 'narrador' }, 'Por personagem'),
      el('option', { value: 'narrador', selected: estado.narracao === 'narrador' }, 'Só narrador'));
    raiz.replaceChildren(...[
      el('div', { class: 'ed-topo' },
        el('label', {}, 'Título', titulo),
        el('label', {}, 'Narração', narr),
        el('label', { title: 'Para quem é o livro (texto livre: 4-6, 11 e 13 anos, adulto): vale para as imagens e para a ajuda da IA (o texto já escrito não muda sozinho)' }, 'Faixa',
          el('input', { list: 'faixas-sugestao', maxlength: '40', value: estado.faixa || '', placeholder: 'ex.: 4-6, adulto',
            onchange: (e) => { estado.faixa = e.target.value.trim(); mudou(); desenhar(); } }),
          el('datalist', { id: 'faixas-sugestao' }, ['2-3', '4-6', '7-9', '10-12', '13-17', 'adulto'].map((f) => el('option', { value: f })))),
        el('div', { class: 'modo-vista' },
          ['lista', 'carrossel'].map((m) => el('button', { type: 'button', class: modo === m ? '' : 'secundario',
            onclick: () => { modo = m; try { localStorage.setItem('editor-modo', m); } catch (_) { /* */ } desenhar(); } },
            m === 'lista' ? '📜 Lista' : '🎠 Carrossel')))),
      dados.briefing ? el('p', { class: 'suave' }, el('em', {}, 'Briefing: '), dados.briefing) : null,
      (dados.continua || []).length ? el('p', { class: 'suave' }, '📚 Continua de: ',
        dados.continua.map((c, i) => [i ? ', ' : '', el('a', { href: '/historias/' + c.id }, c.titulo)])) : null,
      // Painéis lado a lado (fechados viram "botões"); o aberto ocupa a linha inteira.
      el('div', { class: 'paineis' }, [capaUI(), musicaUI(), referenciaUI(), memoriaUI(), ajudaUI(), conhecidosUI(), secundariosUI(), cenariosUI(), lugaresUI()].filter(Boolean)),
      modo === 'carrossel' && estado.paginas.length
        ? (atual = Math.min(atual, estado.paginas.length - 1),
           [navCarrossel(), inserirPaginaUI(atual), paginaUI(estado.paginas[atual], atual), inserirPaginaUI(atual + 1), navCarrossel()])
        : [estado.paginas.length > 1 ? navCarrossel() : null, inserirPaginaUI(0), estado.paginas.map((p, n) => [paginaUI(p, n), inserirPaginaUI(n + 1)])],
      el('div', { class: 'barra-salvar' + (barraAberta ? ' aberta' : '') },
        // Imagem esperando "usar a API paga?": a escolha fica fixa aqui, sempre à vista.
        avisoPago,
        // No celular, as ações menos usadas ficam em "⋯ Mais" (abre para cima); Salvar fica sempre à vista.
        el('div', { class: 'barra-mais' },
        el('a', { href: '/ler/' + dados.id, target: '_blank', rel: 'noopener' }, '📖 Abrir no player'),
        el('a', { href: '/compartilhar/historia/' + dados.id }, '🔗 Compartilhar'),
        el('form', { method: 'post', action: location.pathname + '/apagar', class: 'inline',
          onsubmit: (e) => { if (!confirm('Apagar esta história? As imagens e áudios dela também serão apagados (cópias em outras famílias continuam).')) e.preventDefault(); else sujo = false; } },
          el('button', { type: 'submit', class: 'link perigo' }, '🗑 Apagar')),
        statusNarracao,
        fonteUI(),
        dados.imagem_api && estado.paginas.length ? el('button', { type: 'button', class: 'secundario', 'data-gerar-todas': true,
          title: 'Gera com IA a imagem de cada página sem imagem, na fila do servidor (pode fechar a aba)',
          disabled: !!((loteAtual() || {}).ativos && loteAtual().parando),
          onclick: (e) => gerarTodas(e.currentTarget) }, rotuloTodas()) : null,
        el('button', { type: 'button', class: 'secundario', onclick: gerarNarracao }, '🎙️ Gerar narração')),
        el('button', { type: 'button', class: 'secundario so-celular', 'aria-expanded': String(barraAberta),
          onclick: (e) => { barraAberta = !barraAberta; const b = e.currentTarget.closest('.barra-salvar');
            b.classList.toggle('aberta', barraAberta); e.currentTarget.setAttribute('aria-expanded', String(barraAberta)); } }, '⋯ Mais'),
        status, el('button', { type: 'button', onclick: salvar }, '💾 Salvar')),
    ].flat(Infinity).filter(Boolean));
    raiz.querySelectorAll('textarea:not(.prompt):not(.fixa):not(.recolhe):not(.sec-desc)').forEach(ajustar);
    manterAncora(ancora, rolagem);
    observarPaginas();
  }

  window.addEventListener('beforeunload', (e) => { if (sujo || rascunho.referencia !== null || rascunho.memoria !== null) { e.preventDefault(); e.returnValue = ''; } });
  document.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); salvar(); } });
  desenhar();
  verNarracao();
  acompanharImagens();
})();
