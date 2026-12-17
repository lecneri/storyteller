// Editor: painéis de cima (capa, música, referência, memória, ajuda da IA, personagens e lugares) e
// os seletores de música e lugar de cada página.
// Recebe do editor (editor.js) o estado e as funções comuns em E.
window.EditorPaineis = function (E) {
  const { el, aviso, postJson, dados, estado, lugaresFamilia, personagens, rascunho, mudou, personagem, L, miniatura, cenarios, ctxImagem, promptImagem, copiarTexto, pedidoDaPagina, salvar, desenhar, filaImg, acompanhados, ativo, itemDaCapa, pedirImagem, acompanharImagens, vozesSistema, previaVoz } = E;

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

  // Põe `valor` na lista; se a voz escolhida não está nela (as da ElevenLabs chegam depois, ou a conta saiu do ar),
  // entra uma opção só para ela, em vez de a lista mostrar outra voz.
  function manterEscolhida(sel, valor) {
    if (valor && ![...sel.options].some((o) => o.value === valor)) {
      sel.append(el('option', { value: valor }, L.grupoDaVoz(valor) === 'eleven' ? '🎙️ Voz da ElevenLabs' : valor));
    }
    sel.value = valor;
  }

  // Grupo das vozes da conta ElevenLabs da família nas listas de voz (nada, se ela não tem).
  function vozesElevenUI() {
    const vs = vozesSistema.filter((v) => L.grupoDaVoz(v.id) === 'eleven');
    return vs.length ? el('optgroup', { label: 'ElevenLabs (usa créditos)' }, vs.map((v) => el('option', { value: v.id }, '🎙️ ' + v.nome))) : null;
  }

  // Voz do personagem da ficha (ou do narrador) só nesta história ("" = a da ficha/da família). As falas dele (e os
  // coros) usam essa voz.
  function vozNaHistoriaUI(p) {
    const opcoes = (gemini) => vozesSistema.filter((v) => L.grupoDaVoz(v.id) === (gemini ? 'gemini' : 'gratis'))
      .map((v) => el('option', { value: v.id }, (gemini ? '✨ ' : '🗣️ ') + v.nome));
    const sel = el('select', { title: 'Voz de ' + p.nome + ' só nesta história', onchange: () => {
      if (sel.value) estado.vozes[p.slug] = sel.value; else delete estado.vozes[p.slug];
      mudou(); desenhar();
      aviso(p.nome + (sel.value ? ' com voz própria nesta história. Gere a narração para ouvir.'
        : p.slug === 'narrador' ? ' volta a usar a voz da família.' : ' volta a usar a voz da ficha.'), 4000);
    } },
      el('option', { value: '' }, p.slug === 'narrador' ? '🎙️ Voz da família' : '🗣️ Voz da ficha'),
      vozesElevenUI(),
      el('optgroup', { label: 'Vozes grátis' }, opcoes(false)),
      vozesSistema.some((v) => v.id.startsWith('gemini:')) ? el('optgroup', { label: 'Gemini (pagas, mais expressivas)' }, opcoes(true)) : null);
    manterEscolhida(sel, estado.vozes[p.slug] || '');
    window.St.comBusca(sel);
    return el('span', { class: 'linha-voz' }, sel,
      el('button', { type: 'button', class: 'pequeno secundario', title: 'Ouvir esta voz', onclick: (e) => sel.value
        ? previaVoz({ sistema: sel.value }, e.currentTarget)
        : previaVoz({ valor: p.slug, nome: p.nome }, e.currentTarget) }, '▶'));
  }

  // Personagens conhecidos (da família) nesta história: trocar a variante troca em todas as páginas em que ele aparece.
  let conhecidosAberto = false;
  function conhecidosUI() {
    const usados = [];
    const usar = (slug) => {
      const p = personagem(slug);
      if (!p) return null;
      let u = usados.find((x) => x.p === p);
      if (!u) usados.push(u = { p, cenas: [] });
      return u;
    };
    for (const pg of estado.paginas) {
      for (const n of pg.personagens || []) { const u = usar(n.slug); if (u) u.cenas.push(n); }
      // Quem só fala (sem estar na cena) também aparece, para a voz.
      for (const b of pg.blocos || []) [b.quem, ...(b.coro || []).map((m) => m.quem)].forEach(usar);
    }
    const nomeVar = (p, slug) => ((p.variantes || []).find((v) => v.slug === slug) || {}).nome || slug;
    const det = el('details', { class: 'memoria', open: conhecidosAberto },
      el('summary', {}, '👥 Narrador e personagens conhecidos (' + usados.length + ')'),
      el('p', { class: 'suave' }, 'A variante escolhida aqui vale em todas as páginas em que o personagem aparece. Uma página específica dá para ajustar na lateral dela. A voz escolhida aqui vale só nesta história; a ficha não muda.'),
      // Narrador: sempre aparece (a voz dele nesta história).
      el('div', { class: 'linha conhecido' }, el('div', { class: 'chip-img avatar-narrador' }, '🎙️'), el('strong', {}, 'Narrador'),
        vozNaHistoriaUI({ slug: 'narrador', nome: 'Narrador' })),
      usados.map(({ p, cenas }) => {
        const vs = (p.variantes || []).filter((v) => !v.arquivada);
        // Sem variante na página vale a atual do personagem.
        const conta = new Map();
        for (const n of cenas) { const v = n.variante || p.variante_atual || ''; conta.set(v, (conta.get(v) || 0) + 1); }
        const varias = conta.size > 1;
        const unica = varias ? '' : [...conta.keys()][0];
        const src = miniatura(p.slug, varias ? null : unica);
        const sel = vs.length && cenas.length ? el('select', { title: 'Variante em todas as páginas', onchange: (e) => {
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
          el('strong', {}, p.nome), el('small', { class: 'suave' }, cenas.length + ' página' + (cenas.length === 1 ? '' : 's')), sel,
          estado.narracao === 'narrador' ? null : vozNaHistoriaUI(p));
      }));
    det.addEventListener('toggle', () => { conhecidosAberto = det.open; });
    return det;
  }

  // 🗣️ Voz do secundário: vale para todas as falas dele na história (as mudadas à mão numa fala ficam).
  function vozDoSecundarioUI(x) {
    // A voz da aba, senão a da primeira fala dele ("voz:<id>" → id; as do Gemini ficam "gemini:<nome>").
    const primeira = estado.paginas.flatMap((p) => p.blocos || []).find((b) => b.nome === x.nome && b.quem.startsWith('voz:'));
    const atual = x.voz || (primeira ? primeira.quem.slice(4) : '');
    const sel = el('select', { title: 'Voz de ' + x.nome + ' em toda a história', onchange: () => {
      const n = L.trocarVozDoSecundario(estado.paginas, x.nome, atual || null, sel.value);
      x.voz = sel.value; mudou(); desenhar();
      aviso(n ? n + ' fala(s) de ' + x.nome + ' com a voz nova. Gere a narração para ouvir.' : 'Voz de ' + x.nome + ' guardada.', 4000);
    } },
      atual ? null : el('option', { value: '' }, '🗣️ Voz…'),
      vozesElevenUI(),
      el('optgroup', { label: 'Vozes grátis' }, vozesSistema.filter((v) => L.grupoDaVoz(v.id) === 'gratis').map((v) => el('option', { value: v.id }, '🗣️ ' + v.nome))),
      vozesSistema.some((v) => v.id.startsWith('gemini:')) ? el('optgroup', { label: 'Gemini (pagas, mais expressivas)' },
        vozesSistema.filter((v) => v.id.startsWith('gemini:')).map((v) => el('option', { value: v.id }, '✨ ' + v.nome))) : null);
    manterEscolhida(sel, atual);
    window.St.comBusca(sel);
    return el('span', { class: 'linha-voz' }, sel,
      el('button', { type: 'button', class: 'pequeno secundario', title: 'Ouvir esta voz',
        onclick: (e) => sel.value && previaVoz({ sistema: sel.value }, e.currentTarget) }, '▶'));
  }

  let secAberto = null; // aberto/fechado pela família (sobrevive ao redesenho)
  function secundariosUI() {
    const lista = estado.secundarios;
    return el('details', { class: 'memoria', open: secAberto ?? lista.some((x) => !x.descricao),
      ontoggle: (e) => { secAberto = e.currentTarget.open; } },
      el('summary', {}, '🎭 Personagens só desta história (' + lista.length + ')'),
      el('p', { class: 'suave' }, 'A descrição vai igual no prompt de imagem de todas as páginas em que eles aparecem.'),
      // Duas colunas: à esquerda nome, tipo, "É o personagem…" e salvar; à direita a descrição na mesma altura.
      lista.map((x, i) => el('div', { class: 'sec-item' }, el('div', { class: 'sec-campos' },
        el('input', { value: x.nome, placeholder: 'Nome (ex.: Pirata Caveira)', onchange: (e) => {
          const antigo = x.nome; x.nome = e.target.value.trim() || antigo;
          L.renomearSecundario(estado.paginas, antigo, x.nome);
          mudou(); desenhar();
        } }),
        vozDoSecundarioUI(x),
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

  // Material de apoio: o texto do PDF enviado com o briefing. A IA (geração e "pedir ajuda") tira dele os fatos.
  function materialUI() {
    const ta = el('textarea', { rows: 8, placeholder: 'Envie um PDF (ou .txt) ou cole aqui o texto da aula. A IA usa as datas, os nomes e os fatos daqui ao gerar a história e ao ajudar a editar.' });
    ta.value = rascunho.material ?? (dados.material || '');
    let nome = rascunho.materialNome ?? (dados.material_nome || '');
    ta.addEventListener('input', () => { rascunho.material = ta.value; });
    const st = el('small', { class: 'suave' }, nome ? '📄 ' + nome : '');
    const arq = el('input', { type: 'file', accept: '.pdf,.txt,.md,application/pdf,text/plain', onchange: async () => {
      const f = arq.files[0];
      if (!f) return;
      st.textContent = 'Lendo ' + f.name + '…';
      try {
        const j = await window.St.material.extrair(f);
        ta.value = rascunho.material = j.texto; nome = rascunho.materialNome = j.nome;
        st.textContent = '📄 ' + j.nome + ' (' + window.St.material.resumo(j) + ') — falta salvar';
      } catch (err) { st.textContent = '⚠️ ' + err.message; }
      arq.value = '';
    } });
    const gravar = async (texto) => {
      try {
        const j = await postJson(location.pathname + '/material', { material: texto, nome: texto.trim() ? nome : '' });
        dados.material = ta.value = j.material; dados.material_nome = j.material ? nome : ''; rascunho.material = rascunho.materialNome = null;
        aviso(j.material ? 'Material salvo ✓' + (j.cortado ? ' (é grande: ficou só o começo)' : '') : 'Material removido ✓');
        desenhar();
      } catch (err) { st.textContent = 'Não salvou: ' + err.message; }
    };
    const det = el('details', { class: 'memoria' }, el('summary', {}, '📎 Material de apoio' + (dados.material ? '' : ' (vazio)')),
      el('label', {}, dados.material ? 'Trocar por outro arquivo (PDF ou .txt) ' : 'Enviar arquivo (PDF ou .txt) ', arq),
      ta,
      el('div', { class: 'linha' },
        el('button', { type: 'button', class: 'pequeno', onclick: () => gravar(ta.value) }, '💾 Salvar material'),
        dados.material ? el('button', { type: 'button', class: 'pequeno secundario', onclick: () => { if (confirm('Tirar o material de apoio desta história?')) gravar(''); } }, '🗑 Tirar') : null,
        st));
    det.open = !!rascunho.matAberto;
    det.addEventListener('toggle', () => { rascunho.matAberto = det.open; });
    return det;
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
    if (E.sujo && !(await salvar())) { aviso('Salve a história antes de pedir ajuda.'); return false; }
    return true;
  }
  async function pedirAjuda() {
    if (ajuda.ocupado || !(await antesDePedir())) return;
    ajuda.ocupado = true; ajuda.msg = '⏳ A IA está ajustando a história (de 30 s a 2 min)…'; desenhar();
    try {
      const r = await fetch(location.pathname + '/ajuda-ia', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pedido: ajuda.pedido, ia: window.St.ia ? window.St.ia.lembrada() : '' }) });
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
        window.St.ia ? el('label', { class: 'check', 'data-ia-caixa': '', hidden: true }, 'IA ', window.St.ia.seletor()) : null,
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

  // ───────────── Capa ─────────────
  // Sem capa escolhida, vale a primeira imagem do livro (como sempre foi).
  const capaUi = { aberto: false };
  async function definirCapa(midia, msg) {
    const r = await fetch(location.pathname + '/capa', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ midia }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.erro || 'erro ' + r.status);
    E.capa = midia; desenhar(); aviso(msg);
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
    const src = E.capa ? '/midia/' + E.capa : padrao ? '/midia/' + padrao.p.midia.id : null;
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
      el('summary', {}, '🖼️ Capa', el('small', { class: 'suave' }, E.capa ? ' · imagem própria' : padrao ? ' · usando a página ' + (padrao.i + 1) : ' · sem imagem ainda')),
      el('div', { class: 'capa-corpo' },
        src ? el('img', { src, alt: 'Capa', class: 'capa-previa' }) : el('div', { class: 'capa-previa capa-vazia' }, '📖'),
        el('div', { class: 'capa-acoes' },
          el('p', { class: 'suave' }, E.capa ? 'Esta é a capa do livro (lista, leitor, PDF e vídeo).'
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
            comImagem.map(({ p, i }) => el('option', { value: i, selected: E.capa === p.midia.id }, 'Página ' + (i + 1)))) : null,
          E.capa ? el('button', { type: 'button', class: 'link', onclick: () =>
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

  return { musicaPaginaUI, lugarUI, cenariosUI, lugaresUI, conhecidosUI, secundariosUI, referenciaUI, memoriaUI, materialUI, ajudaUI, capaUI, musicaUI };
};
