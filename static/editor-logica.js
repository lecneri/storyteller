// Regras do editor sem tela (testadas com `node --test tests/js`): chave da voz de cada fala,
// referências e prompts de imagem, e secundário → personagem. No navegador: window.EditorLogica.
(function (raiz) {
  // Mesma regra do servidor (Conteudo::chave_voz): "pedro", "pedro+ingles" ou "voz:<id>|tom|velocidade".
  // `vozes`: voz de personagem da ficha trocada só nesta história (slug → id da voz do sistema).
  function chaveVoz(b, vozes) {
    const trocada = (q) => (vozes && vozes[q] && q !== 'coro' && !q.startsWith('voz:') ? 'voz:' + vozes[q] : null);
    if (b.quem === 'coro') {
      return 'coro:' + (b.coro || []).map((m) => trocada(m.quem) || m.quem).filter((q) => q && q !== 'coro' && !q.includes(';')).join(';');
    }
    if (!b.voz && trocada(b.quem)) return trocada(b.quem);
    if (b.quem.startsWith('voz:')) {
      const t = b.tom || 0, v = b.velocidade || 0;
      return t || v ? b.quem + '|' + t + '|' + v : b.quem;
    }
    return b.voz && b.quem !== 'narrador' ? b.quem + '+' + b.voz : b.quem;
  }

  // "Guy · homem, animado" → "Guy".
  // De que grupo é uma voz direta: 'gemini' ("gemini:Kore"), 'eleven' ("eleven:<id>") ou 'gratis'.
  function grupoDaVoz(id) {
    return (id || '').startsWith('gemini:') ? 'gemini' : (id || '').startsWith('eleven:') ? 'eleven' : 'gratis';
  }

  function nomeVoz(vozesSistema, id) {
    return ((vozesSistema.find((v) => v.id === id) || {}).nome || id).split(' · ')[0];
  }

  const personagem = (personagens, slug) => personagens.find((p) => p.slug === slug);

  // Primeira imagem da variante indicada (ou da atual); senão a de qualquer variante com imagem.
  function miniatura(personagens, slug, variante) {
    const p = personagem(personagens, slug);
    if (!p) return null;
    const vs = p.variantes || [];
    const v = vs.find((x) => x.slug === (variante || p.variante_atual));
    const outra = vs.find((x) => (x.referencias || []).length);
    const ref = (v && (v.referencias || [])[0]) || (outra && outra.referencias[0]);
    return ref ? '/midia/' + ref : null;
  }

  function varianteDe(personagens, n) {
    const p = personagem(personagens, n.slug);
    if (!p) return null;
    return (p.variantes || []).find((v) => v.slug === (n.variante || p.variante_atual)) || null;
  }

  // Referências da cena: quem tem imagem vira "Imagem N"; quem não tem vai pela descrição. Variante sem
  // imagem (ex.: transformação) empresta a imagem de outra variante só para rosto e traços.
  function referencias(personagens, pag) {
    let num = 0;
    return (pag.personagens || []).map((n) => {
      const p = personagem(personagens, n.slug) || { nome: n.slug, ficha: {} };
      const v = varianteDe(personagens, n);
      let ref = v && (v.referencias || [])[0];
      let emprestada = null;
      if (!ref) {
        const comImagem = (x) => x !== v && (x.referencias || []).length;
        const outra = (p.variantes || []).find((x) => comImagem(x) && x.slug === p.variante_atual) || (p.variantes || []).find(comImagem);
        if (outra) { ref = outra.referencias[0]; emprestada = outra.nome; }
      }
      const desc = [v && v.descricao, (p.ficha || {}).aparencia].filter(Boolean).join('; ');
      return { nome: p.nome, variante: v ? v.nome : null, estilo: v && v.estilo, ref, emprestada, num: ref ? ++num : null, desc };
    });
  }

  // Lugares acima de um lugar da família (o pai, o avô...), do mais perto ao mais longe.
  function ancestrais(lugares, l) {
    const v = [];
    let pai = l.pai_id;
    while (pai && v.length < 8) {
      const p = (lugares || []).find((x) => x.id === pai);
      if (!p || p === l || v.includes(p)) break;
      v.push(p);
      pai = p.pai_id;
    }
    return v;
  }

  // Lista em ordem de árvore, com o nível de cada um (0 = topo): [{ l, nivel }].
  function arvoreLugares(lugares) {
    const v = [];
    const descer = (pai, nivel) => {
      for (const l of lugares) {
        if ((l.pai_id || null) !== pai || v.some((x) => x.l === l) || nivel > 8) continue;
        v.push({ l, nivel });
        if (l.id) descer(l.id, nivel + 1);
      }
    };
    descer(null, 0);
    // Pai que não está na lista: o lugar aparece no topo.
    for (const l of lugares) if (!v.some((x) => x.l === l)) v.push({ l, nivel: 0 });
    return v;
  }

  // Fotos de um lugar da família para as histórias: até 2 dele; sem nenhuma, a primeira do lugar de cima
  // mais próximo que tenha (`emprestada` = nome desse lugar).
  function fotosDoLugar(lugares, f) {
    const proprias = (f.referencias || []).slice(0, 2);
    if (proprias.length) return { fotos: proprias, emprestada: null };
    const a = ancestrais(lugares, f).find((x) => (x.referencias || []).length);
    return a ? { fotos: [a.referencias[0]], emprestada: a.nome } : { fotos: [], emprestada: null };
  }

  // Lugares da família que ganham sozinhos um desenho no estilo da história: os que têm foto (própria ou do
  // lugar de cima) e aparecem em 2 páginas ou mais. Devolve os slugs.
  function cenariosAutomaticos(paginas, lugares) {
    const conta = {};
    for (const p of paginas || []) if (p.lugar) conta[p.lugar] = (conta[p.lugar] || 0) + 1;
    return (lugares || []).filter((l) => conta[l.slug] >= 2 && fotosDoLugar(lugares, l).fotos.length).map((l) => l.slug);
  }

  // Lugar da página: um da família (pag.lugar = slug) ou um só desta história (pag.lugar = nome).
  // Num lugar da família, `refs` são as imagens que vão junto:
  // - o desenho do lugar nesta história (ctx.cenarios[slug]), se já existe;
  // - senão as fotos da ficha (até 2; só 1 se o desenho está para ser feito: `pendente` = slug, e o servidor
  //   troca a foto pelo desenho quando ele ficar pronto).
  function lugarDaPagina(pag, ctx) {
    if (!pag.lugar) return null;
    const f = (ctx.lugares || []).find((l) => l.slug === pag.lugar);
    if (f) {
      const acima = ancestrais(ctx.lugares, f);
      const { fotos, emprestada } = fotosDoLugar(ctx.lugares, f);
      const desenho = ((ctx.cenarios || {})[f.slug] || {}).id || null;
      const auto = !desenho && fotos.length && (ctx.cenariosAuto || []).includes(f.slug);
      const refs = desenho ? [desenho] : auto ? fotos.slice(0, 1) : fotos;
      return { slug: f.slug, nome: f.nome, descricao: f.descricao || (acima[0] && acima[0].descricao) || '',
        onde: acima.map((x) => x.nome).join(', '), refs, ref: refs[0] || null, desenho,
        emprestada: desenho ? null : emprestada, pendente: auto ? f.slug : null };
    }
    const h = (ctx.lugaresHistoria || []).find((l) => l.nome === pag.lugar);
    return h ? { nome: h.nome, descricao: h.descricao || '', onde: '', refs: [], ref: null } : null;
  }

  // Imagens que vão junto no pedido, na ordem do prompt: personagens e depois o lugar.
  function refsDaPagina(pag, ctx) {
    const v = referencias(ctx.personagens, pag).filter((r) => r.ref).map((r) => r.ref);
    const l = lugarDaPagina(pag, ctx);
    return l ? v.concat(l.refs) : v;
  }

  // O que vai para a fila do servidor: as imagens e, se o desenho do lugar ainda vai ser feito, o slug dele em
  // `cenario` (a imagem do lugar não vai: o servidor põe o desenho, ou a foto se ele falhar, no fim da lista).
  function refsDoPedido(pag, ctx) {
    const l = lugarDaPagina(pag, ctx);
    if (!l || !l.pendente) return { refs: refsDaPagina(pag, ctx), cenario: null };
    return { refs: referencias(ctx.personagens, pag).filter((r) => r.ref).map((r) => r.ref), cenario: l.pendente };
  }

  // Desenho de um lugar da família no estilo desta história (sem personagens), feito a partir das fotos dele.
  // Devolve { prompt, refs } ou null se o lugar não tem nenhuma foto.
  function pedidoCenario(slug, ctx) {
    const f = (ctx.lugares || []).find((l) => l.slug === slug);
    if (!f) return null;
    const { fotos, emprestada } = fotosDoLugar(ctx.lugares, f);
    if (!fotos.length) return null;
    const acima = ancestrais(ctx.lugares, f);
    const onde = acima.map((x) => x.nome).join(', ');
    const desc = (f.descricao || '').trim();
    return { refs: fotos, prompt: [
      'Ilustração de livro, formato retrato 3:4: o cenário "' + f.nome + '"' + (onde ? ' (' + onde + ')' : '') + ', SEM nenhum personagem, pessoa ou animal.',
      'Estilo: ' + (ctx.estilo ? ctx.estilo + ', ' : '') + 'cores vivas, traço limpo, adequado a um livro para ' + faixaTexto(ctx.faixa) + '.',
      desc ? 'Como é o lugar: ' + desc : null,
      emprestada
        ? 'A imagem anexada é de ' + emprestada + ', o lugar maior em que este ponto fica: use-a para o ambiente e as cores, e desenhe o ponto pela descrição.'
        : (fotos.length > 1 ? 'As imagens anexadas são' : 'A imagem anexada é') + ' deste lugar (pode ser foto real): redesenhe o lugar neste estilo de ilustração, ' +
          'mantendo o formato, os objetos marcantes e as cores.',
      'Sem textura de fotografia. Não desenhe as pessoas, os carros, as placas nem os textos que apareçam nas imagens.',
      'Luz de dia neutra, enquadramento amplo mostrando o lugar inteiro. Não escreva nenhum texto, letra ou número na imagem.',
    ].filter(Boolean).join('\n') };
  }

  // ctx: { personagens, secundarios, lugares, lugaresHistoria, estilo, faixa }
  function promptImagem(pag, ctx) {
    const refs = referencias(ctx.personagens, pag);
    const estilo = [...new Set([ctx.estilo, ...refs.map((r) => r.estilo)].filter(Boolean))].join(', ');
    const linhas = refs.map((r) =>
      '- ' + (r.num ? 'Imagem ' + r.num + ': ' : '') + r.nome + (r.variante ? ' (' + r.variante + ')' : '') +
      (r.emprestada ? ' — use a imagem só para o rosto, cabelo e traços; a roupa e a aparência são as desta variante' : '') +
      (r.desc ? ' — ' + r.desc : '') + (r.num ? '' : ' (sem imagem de referência)'));
    // Secundários (sem ficha): sempre a mesma descrição, para saírem iguais em todas as páginas.
    for (const nome of pag.secundarios || []) {
      const x = (ctx.secundarios || []).find((s) => s.nome === nome);
      if (x) linhas.push('- ' + x.nome + (x.descricao ? ' — ' + x.descricao : ''));
    }
    const comImagem = refs.some((r) => r.num);
    const lugar = lugarDaPagina(pag, ctx);
    const numLugar = lugar && lugar.refs.length ? refs.filter((r) => r.num).length + 1 : null;
    const duas = numLugar && lugar.refs.length > 1;
    // A imagem do lugar pode ser uma foto real ou o desenho dele: nos dois casos o traço é o da história.
    const comoUsar = !numLugar ? '' : lugar.emprestada
      ? ' (a imagem mostra ' + lugar.emprestada + ', o lugar maior em que este ponto fica: use-a para o ambiente e as cores, no estilo desta ilustração, ' +
        'e desenhe o ponto pela descrição; a luz, a hora do dia e o clima seguem a cena)'
      : ' (use ' + (duas ? 'as imagens' : 'a imagem') + ' só para o formato, os objetos e as cores do lugar, desenhando no estilo desta ilustração, ' +
        'sem textura de fotografia e sem as pessoas, carros ou textos que apareçam ' + (duas ? 'nelas' : 'nela') + '; a luz, a hora do dia e o clima seguem a cena)';
    const cenario = lugar ? 'Cenário: ' + (numLugar ? (duas ? 'Imagens ' + numLugar + ' e ' + (numLugar + 1) : 'Imagem ' + numLugar) + ': ' : '') + lugar.nome +
      (lugar.onde ? ' (' + lugar.onde + ')' : '') +
      (lugar.descricao ? ' — ' + lugar.descricao.trim().replace(/[.\s]+$/, '') : '') + comoUsar +
      '. O lugar deve ser reconhecível e igual em todas as páginas.' : null;
    return [
      'Ilustração de livro, página inteira, formato retrato 3:4.',
      'Estilo: ' + (estilo ? estilo + ', ' : '') + 'cores vivas, traço limpo, adequado a um livro para ' + faixaTexto(ctx.faixa) + '.',
      '',
      'Cena: ' + (pag.cena || '(descreva a cena)'),
      cenario,
      '',
      linhas.length ? 'Personagens' + (comImagem ? ' (siga fielmente as imagens de referência anexadas, na ordem; os sem imagem, pela descrição):' : ' (siga a descrição de cada um):') : null,
      ...linhas,
      '',
      'Não escreva nenhum texto, letra, número ou balão de fala na imagem.',
    ].filter((l) => l !== null).join('\n');
  }

  function promptAnimacao(pag) {
    const efeito = pag.animacao && pag.animacao !== 'nenhuma' ? ' Efeito sugerido: ' + pag.animacao + '.' : '';
    return 'Anime esta ilustração (use a imagem anexada como quadro inicial), 5 a 8 segundos, em loop suave. ' +
      'Movimentos leves e naturais dos personagens e do cenário, câmera quase parada, sem cortes, sem texto.' + efeito +
      '\nCena: ' + (pag.cena || '');
  }

  // Voz das falas de um secundário (a da primeira fala com voz do sistema), para virar a voz do personagem.
  function vozDoSecundario(paginas, nome) {
    for (const p of paginas) for (const b of p.blocos || []) {
      if (b.quem.startsWith('voz:') && b.nome === nome) {
        const id = b.quem.slice(4);
        if (id.startsWith('gemini:')) return { motor: 'gemini', id: id.slice(7), tom: 0, velocidade: 0 };
        if (id.startsWith('eleven:')) return { motor: 'eleven', id: id.split(':')[1], nome: nome, reserva: id.endsWith(':f') ? 'pt-BR-ThalitaMultilingualNeural' : 'pt-BR-AntonioNeural', tom: 0, velocidade: b.velocidade || 0 };
        return { motor: 'edge', id, tom: b.tom || 0, velocidade: b.velocidade || 0 };
      }
    }
    return null;
  }

  // Voz de um secundário para a história toda (aba "Personagens só desta história"): troca as falas dele que
  // estão com a voz `antiga` (sem `antiga`: todas as falas dele com voz do sistema). Falas mudadas à mão para outra
  // voz ficam como estão. Devolve quantas falas mudaram.
  function trocarVozDoSecundario(paginas, nome, antiga, nova) {
    let n = 0;
    for (const p of paginas) for (const b of p.blocos || []) {
      // No coro ele fala junto com a voz nova (mantendo tom/velocidade).
      for (const m of b.coro || []) {
        if (m.nome !== nome || !m.quem.startsWith('voz:')) continue;
        const [id, ...resto] = m.quem.slice(4).split('|');
        if (antiga && id !== antiga) continue;
        if (id !== nova) { m.quem = ['voz:' + nova, ...resto].join('|'); n++; }
      }
      if (b.nome !== nome || !b.quem.startsWith('voz:')) continue;
      if (antiga && b.quem !== 'voz:' + antiga) continue;
      if (b.quem !== 'voz:' + nova) { b.quem = 'voz:' + nova; n++; }
    }
    return n;
  }

  // Secundário salvo como personagem: falas e cenas passam a apontar para o slug novo.
  function secundarioVirouPersonagem(paginas, nome, slug, variante) {
    for (const p of paginas) {
      for (const b of p.blocos || []) {
        if (b.quem.startsWith('voz:') && b.nome === nome) { b.quem = slug; delete b.nome; delete b.tom; delete b.velocidade; }
        for (const m of b.coro || []) if (m.quem.startsWith('voz:') && m.nome === nome) { m.quem = slug; delete m.nome; }
      }
      if ((p.secundarios || []).includes(nome)) {
        p.secundarios = p.secundarios.filter((n) => n !== nome);
        (p.personagens = p.personagens || []).push({ slug, variante: variante || null });
      }
    }
  }

  // Secundário renomeado: as páginas acompanham o nome novo.
  function renomearSecundario(paginas, antigo, novo) {
    for (const p of paginas) p.secundarios = (p.secundarios || []).map((n) => (n === antigo ? novo : n));
  }

  // Tipo de personagem pelo nome/descrição, para histórias geradas antes de a IA informar o tipo.
  // Compara sem acentos (o \b do JavaScript não entende "robô").
  const PALAVRAS_TIPO = [
    ['robo', /\b(robos?|androide|maquina|carro|foguete|caminhao|trem|nave)\b/],
    ['animal', /\b(cachorr\w*|cao|gat\w*|papagaio|coruja|passar\w*|bode|vaca|cavalo|coelh\w*|urso|leao|tigre|macac\w*|elefante|girafa|peixe|tartaruga|sapo|pato|galinha|porc\w*|rato|ratinho|raposa|lobo|esquilo|abelha|borboleta|baleia|golfinho|tubarao|dinossauro|filhote|bicho|animal|penas|pelos?|focinho|patas?)\b/],
    ['criatura', /\b(dragao|monstr\w*|fantasma|caveira|esqueleto|alien\w*|fada|duende|gigante|unicornio|sereia|ogro|troll|zumbi|criatura|bruxa|mago)\b/],
    ['crianca', /\b(menin[oa]s?|garot[oa]s?|crianca|bebe|\d+ anos)\b/],
    ['vilao', /\b(vilao|vila|malvad\w*|bandid\w*|ladrao|pirata)\b/],
  ];
  const semAcento = (t) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  function adivinharTipo(sec) {
    if (sec.tipo) return sec.tipo;
    const texto = semAcento((sec.nome || '') + ' ' + (sec.descricao || ''));
    const achado = PALAVRAS_TIPO.find(([, re]) => re.test(texto));
    return achado ? achado[0] : 'adulto';
  }

  // Faixa para mostrar: "4-6" → "4-6 anos"; "adulto" fica; vazia → "todas as idades" (igual ao servidor).
  function faixaTexto(f) {
    f = (f || '').trim();
    if (!f) return 'todas as idades';
    return /^[0-9 -]+$/.test(f) ? f + ' anos' : f;
  }

  const api = { faixaTexto, adivinharTipo, chaveVoz, nomeVoz, grupoDaVoz, miniatura, varianteDe, referencias, promptImagem, promptAnimacao, lugarDaPagina, refsDaPagina, refsDoPedido, pedidoCenario,
    cenariosAutomaticos, arvoreLugares, ancestrais, fotosDoLugar,
    vozDoSecundario, trocarVozDoSecundario, secundarioVirouPersonagem, renomearSecundario };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else raiz.EditorLogica = api;
})(typeof window !== 'undefined' ? window : globalThis);
