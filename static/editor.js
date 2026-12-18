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
    vozes: (dados.conteudo && dados.conteudo.vozes) || {},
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
  // Catálogo de vozes (src/vozes.rs): chega sem as da ElevenLabs, para a tela abrir logo; o inteiro vem de GET /vozes
  // (que consulta a conta da família) e a tela é redesenhada. `vozesSistema` é a lista corrida do mesmo catálogo.
  const catalogoVozes = dados.catalogo_vozes || [];
  const vozesSistema = window.St.vozes.plana(catalogoVozes);
  fetch('/vozes').then((r) => (r.ok ? r.json() : {})).then((j) => {
    if (!j.catalogo || JSON.stringify(j.catalogo) === JSON.stringify(catalogoVozes)) return;
    catalogoVozes.splice(0, catalogoVozes.length, ...j.catalogo);
    vozesSistema.splice(0, vozesSistema.length, ...window.St.vozes.plana(catalogoVozes));
    desenhar();
  }).catch(() => { /* sem resposta: as listas ficam com o que já veio */ });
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
  // Pedido de uma página (ou da capa) para a fila: imagens, o desenho de lugar que ela espera e, se esse
  // desenho ainda não existe, o pedido dele para entrar junto.
  function pedidoDaPagina(pag) {
    const ctx = ctxImagem();
    const { refs, cenario } = L.refsDoPedido(pag, ctx);
    const c = cenario && L.pedidoCenario(cenario, ctx);
    return { prompt: L.promptImagem(pag, ctx), refs, cenario: c ? cenario : null,
      cenarios: c ? [{ slug: cenario, prompt: c.prompt, refs: c.refs }] : [] };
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
            el('button', { type: 'button', title: b.gravacao ? (b.gravacao.enviado ? 'Ouvir o áudio enviado' : 'Ouvir a voz gravada') : 'Ouvir este trecho', onclick: (e) => ouvirBloco(b, e.currentTarget) }, '▶'),
            gravandoAgora() && gravandoAgora().b === b
              ? el('button', { type: 'button', class: 'gravando', title: 'Parar e usar esta gravação', 'data-gravando': true, onclick: () => gravarFala(b) },
                '⏹ ' + Math.floor((Date.now() - gravandoAgora().inicio) / 1000) + 's')
              : el('button', { type: 'button', title: b.gravacao ? 'Gravar de novo com a sua voz' : 'Gravar a sua voz nesta fala (dublar)', onclick: () => gravarFala(b) }, '🎤'),
            el('button', { type: 'button', title: 'Enviar um áudio pronto para esta fala (uma musiquinha, um efeito): toca no lugar da voz', onclick: () => enviarAudio(b) }, '📎'),
            el('button', { type: 'button', title: 'Subir', onclick: () => mover(pag.blocos, i, -1) }, '↑'),
            el('button', { type: 'button', title: 'Descer', onclick: () => mover(pag.blocos, i, 1) }, '↓'),
            el('button', { type: 'button', title: 'Apagar fala', 'aria-label': 'Apagar fala', onclick: () => apagarFala(pag, i) }, '✕'))),
        b.quem === 'coro' && estado.narracao !== 'narrador' ? coroUI(b, pag) : null,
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

    const palco = el('div', { class: 'palco' + (pag.midia ? '' : ' vazio') }, midiaEl(pag.midia, pag.imagem) || el('span', {}, '🖼️'));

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
      animarUI(pag));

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
      midiaEl(p.midia, p.imagem, true),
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


  // Barra de baixo no celular: "⋯ Mais" aberto ou fechado.
  let barraAberta = false;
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
          conteudo: { paginas: estado.paginas, secundarios: estado.secundarios, lugares: estado.lugares, vozes: estado.vozes } }),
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
      dados.escrita_por ? el('p', { class: 'suave' }, '✍️ Texto escrito por: ', dados.escrita_por) : null,
      (dados.continua || []).length ? el('p', { class: 'suave' }, '📚 Continua de: ',
        dados.continua.map((c, i) => [i ? ', ' : '', el('a', { href: '/historias/' + c.id }, c.titulo)])) : null,
      // Painéis lado a lado (fechados viram "botões"); o aberto ocupa a linha inteira.
      el('div', { class: 'paineis' }, [capaUI(), musicaUI(), referenciaUI(), memoriaUI(), materialUI(), ajudaUI(), conhecidosUI(), secundariosUI(), cenariosUI(), lugaresUI()].filter(Boolean)),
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
        el('a', { href: location.pathname + '/exportar', title: 'Baixar a história em PDF ou em vídeo' }, '⬇ Exportar'),
        el('form', { method: 'post', action: location.pathname + '/apagar', class: 'inline',
          onsubmit: (e) => { if (!confirm('Apagar esta história? As imagens e áudios dela também serão apagados (cópias em outras famílias continuam).')) e.preventDefault(); else sujo = false; } },
          el('button', { type: 'submit', class: 'link perigo' }, '🗑 Apagar')),
        fonteUI(),
        dados.imagem_api && estado.paginas.length ? el('button', { type: 'button', class: 'secundario', 'data-gerar-todas': true,
          title: 'Gera com IA a imagem de cada página sem imagem, na fila do servidor (pode fechar a aba)',
          disabled: !!((loteAtual() || {}).ativos && loteAtual().parando),
          onclick: (e) => gerarTodas(e.currentTarget) }, rotuloTodas()) : null,
        animarTodasUI(),
        // O contador das narrações fica colado no botão que as gera.
        el('span', { class: 'grupo-narracao' }, statusNarracao,
          el('button', { type: 'button', class: 'secundario', onclick: gerarNarracao }, '🎙️ Gerar narração'))),
        el('button', { type: 'button', class: 'secundario so-celular', 'aria-expanded': String(barraAberta),
          onclick: (e) => { barraAberta = !barraAberta; const b = e.currentTarget.closest('.barra-salvar');
            b.classList.toggle('aberta', barraAberta); e.currentTarget.setAttribute('aria-expanded', String(barraAberta));
            e.currentTarget.textContent = barraAberta ? '✕ Menos' : '⋯ Mais'; } }, barraAberta ? '✕ Menos' : '⋯ Mais'),
        status, el('button', { type: 'button', onclick: salvar }, '💾 Salvar')),
    ].flat(Infinity).filter(Boolean));
    raiz.querySelectorAll('textarea:not(.prompt):not(.fixa):not(.recolhe):not(.sec-desc)').forEach(ajustar);
    manterAncora(ancora, rolagem);
    observarPaginas();
  }

  // ───────────── Partes do editor (editor-falas.js, editor-imagens.js, editor-paineis.js) ─────────────
  // Elas recebem em E o estado e as funções comuns; o que muda de valor (sujo, capa) é lido por E.
  const E = { L, aviso, catalogoVozes, cenarios, chaveVoz, copiarTexto, ctxImagem, dados, desenhar, el, estado, lugaresFamilia, miniatura, mudou, nomeVoz, pedidoDaPagina, personagem, personagens, postJson, promptImagem, raiz, rascunho, salvar, vozesSistema, promptAnimacao,
    capa: dados.capa || null, get sujo() { return sujo; } };
  const { previaVoz, avatar, nomeDe, seletorQuem, coroUI, ouvirBloco, gravarFala, enviarAudio, atualizarEstados, estadoUI, statusNarracao, verNarracao, apagarFala, gerarNarracao, gravandoAgora } = window.EditorFalas(E);
  Object.assign(E, { previaVoz, avatar, nomeDe, seletorQuem, coroUI, ouvirBloco, gravarFala, enviarAudio, atualizarEstados, estadoUI, statusNarracao, verNarracao, apagarFala, gerarNarracao, gravandoAgora });
  const partesImagens = window.EditorImagens(E);
  Object.assign(E, partesImagens);
  const { animarUI, animarTodasUI, filaImg, ativo, avisoPago, esperandoDecisao, mostrarEscolhaPaga, itemDaPagina, loteAtual, gerarPelaApi, gerarTodas, fonteUI, rotuloTodas, acompanharImagens, previaMidia, midiaEl, areaEnvio, ouvirSom, verAnimacao } = partesImagens;
  const { musicaPaginaUI, lugarUI, cenariosUI, lugaresUI, conhecidosUI, secundariosUI, referenciaUI, memoriaUI, materialUI, ajudaUI, capaUI, musicaUI } = window.EditorPaineis(E);

  window.addEventListener('beforeunload', (e) => { if (sujo || rascunho.referencia !== null || rascunho.memoria !== null) { e.preventDefault(); e.returnValue = ''; } });
  document.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); salvar(); } });
  desenhar();
  verNarracao();
  acompanharImagens();
})();
