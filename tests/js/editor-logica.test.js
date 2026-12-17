// Testes das regras do editor: node --test tests/js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const L = require('../../static/editor-logica.js');

const personagens = [
  { slug: 'pedro', nome: 'Pedro', ficha: { aparencia: 'Menino de 4 anos' }, variante_atual: 'normal',
    variantes: [
      { slug: 'normal', nome: 'Normal', referencias: ['img-normal'], descricao: 'camiseta azul' },
      { slug: 'ranger', nome: 'Ranger', referencias: [], descricao: 'armadura vermelha', estilo: 'Power Rangers' },
    ] },
  { slug: 'noob', nome: 'Noob', ficha: { aparencia: 'shih tzu' }, variantes: [] },
];

test('chave da voz igual à do servidor', () => {
  assert.equal(L.chaveVoz({ quem: 'narrador' }), 'narrador');
  assert.equal(L.chaveVoz({ quem: 'pedro', voz: 'ingles' }), 'pedro+ingles');
  assert.equal(L.chaveVoz({ quem: 'narrador', voz: 'ingles' }), 'narrador');
  assert.equal(L.chaveVoz({ quem: 'voz:en-US-GuyNeural' }), 'voz:en-US-GuyNeural');
  assert.equal(L.chaveVoz({ quem: 'voz:en-US-GuyNeural', tom: -30 }), 'voz:en-US-GuyNeural|-30|0');
});

test('nome curto da voz do sistema', () => {
  const vozes = [{ id: 'en-US-GuyNeural', nome: 'Guy · homem, animado (só inglês)' }];
  assert.equal(L.nomeVoz(vozes, 'en-US-GuyNeural'), 'Guy');
  assert.equal(L.nomeVoz(vozes, 'desconhecida'), 'desconhecida');
});

test('miniatura cai para uma variante com imagem', () => {
  assert.equal(L.miniatura(personagens, 'pedro', 'normal'), '/midia/img-normal');
  assert.equal(L.miniatura(personagens, 'pedro', null), '/midia/img-normal');
  assert.equal(L.miniatura(personagens, 'noob'), null);
  assert.equal(L.miniatura(personagens, 'ninguem'), null);
});

test('variante sem imagem empresta o rosto de outra', () => {
  const [r] = L.referencias(personagens, { personagens: [{ slug: 'pedro', variante: 'ranger' }] });
  assert.equal(r.ref, 'img-normal');
  assert.equal(r.emprestada, 'Normal');
  assert.equal(r.num, 1);
  assert.equal(r.desc, 'armadura vermelha; Menino de 4 anos');
});

test('prompt de imagem: referências numeradas, descrições e secundários', () => {
  const pag = { cena: 'Na lua', personagens: [{ slug: 'noob' }, { slug: 'pedro', variante: 'ranger' }], secundarios: ['Pirata Caveira'] };
  const ctx = { personagens, secundarios: [{ nome: 'Pirata Caveira', descricao: 'esqueleto de chapéu' }], estilo: 'aquarela', faixa: '4-6' };
  const p = L.promptImagem(pag, ctx);
  assert.match(p, /Estilo: aquarela, Power Rangers, cores vivas/);
  assert.match(p, /livro para 4-6 anos\./);
  assert.doesNotMatch(p, /infantil|crianças/);
  assert.match(p, /Cena: Na lua/);
  assert.match(p, /- Noob — shih tzu \(sem imagem de referência\)/);
  assert.match(p, /- Imagem 1: Pedro \(Ranger\) — use a imagem só para o rosto/);
  assert.match(p, /- Pirata Caveira — esqueleto de chapéu/);
  assert.match(p, /siga fielmente as imagens de referência anexadas/);
  assert.match(p, /Não escreva nenhum texto/);
});

test('prompt sem personagens nem cena', () => {
  const p = L.promptImagem({}, { personagens, faixa: '2-3' });
  assert.match(p, /Cena: \(descreva a cena\)/);
  assert.doesNotMatch(p, /Personagens/);
});

test('prompt de animação leva o efeito', () => {
  assert.match(L.promptAnimacao({ cena: 'x', animacao: 'chuva' }), /Efeito sugerido: chuva\./);
  assert.doesNotMatch(L.promptAnimacao({ cena: 'x', animacao: 'nenhuma' }), /Efeito/);
});

test('secundário vira personagem: voz, falas e cenas', () => {
  const paginas = [
    { secundarios: ['Pirata'], personagens: [], blocos: [
      { quem: 'narrador', texto: 'a' },
      { quem: 'voz:en-US-GuyNeural', nome: 'Pirata', tom: -25, texto: 'Arrr' },
      { quem: 'voz:en-US-RogerNeural', nome: 'Outro', texto: 'b' },
    ] },
  ];
  const catalogo = [{ id: 'en-US-GuyNeural', voz: { motor: 'edge', id: 'en-US-GuyNeural', tom: 0, velocidade: 0, nome: '', reserva: '' } }];
  assert.deepEqual(L.vozDoSecundario(paginas, 'Pirata', catalogo), { motor: 'edge', id: 'en-US-GuyNeural', tom: -25, velocidade: 0, nome: '', reserva: '' });
  assert.equal(L.vozDoSecundario(paginas, 'Fantasma', catalogo), null);
  assert.equal(L.vozDoSecundario(paginas, 'Outro', catalogo), null, 'voz fora do catálogo: fica a padrão');
  L.secundarioVirouPersonagem(paginas, 'Pirata', 'pirata');
  assert.deepEqual(paginas[0].blocos[1], { quem: 'pirata', texto: 'Arrr' });
  assert.equal(paginas[0].blocos[2].quem, 'voz:en-US-RogerNeural');
  assert.deepEqual(paginas[0].secundarios, []);
  assert.deepEqual(paginas[0].personagens, [{ slug: 'pirata', variante: null }]);
});

test('secundário vira personagem na variante escolhida', () => {
  const paginas = [{ secundarios: ['Ranger'], personagens: [], blocos: [] }];
  L.secundarioVirouPersonagem(paginas, 'Ranger', 'pedro', 'ranger');
  assert.deepEqual(paginas[0].personagens, [{ slug: 'pedro', variante: 'ranger' }]);
});

test('renomear secundário atualiza as páginas', () => {
  const paginas = [{ secundarios: ['Pirata', 'Coruja'] }, {}];
  L.renomearSecundario(paginas, 'Pirata', 'Pirata Caveira');
  assert.deepEqual(paginas[0].secundarios, ['Pirata Caveira', 'Coruja']);
  assert.deepEqual(paginas[1].secundarios, []);
});

test('tipo do secundário: o da IA, ou deduzido pela descrição', () => {
  assert.equal(L.adivinharTipo({ nome: 'X', tipo: 'vilao', descricao: 'menino' }), 'vilao');
  assert.equal(L.adivinharTipo({ nome: 'Papagaio Pipo', descricao: 'penas verdes' }), 'animal');
  assert.equal(L.adivinharTipo({ nome: 'Lelê', descricao: 'Menina de 6 anos, tranças' }), 'crianca');
  assert.equal(L.adivinharTipo({ nome: 'Coruja Sábia', descricao: 'olhos grandes' }), 'animal');
  assert.equal(L.adivinharTipo({ nome: 'Pirata Caveira', descricao: 'rosto de caveira, chapéu' }), 'criatura');
  assert.equal(L.adivinharTipo({ nome: 'Capitão Trapalhão', descricao: 'pirata atrapalhado de bigode' }), 'vilao');
  assert.equal(L.adivinharTipo({ nome: 'Robozinho', descricao: 'robô de lata' }), 'robo');
  assert.equal(L.adivinharTipo({ nome: 'Dona Zelinda', descricao: 'senhora de óculos' }), 'adulto');
});

test('variante sem imagem empresta a de outra variante; a foto real da ficha nunca entra', () => {
  const ps = [{ slug: 'pedro', nome: 'Pedro', ficha: { fotos: ['foto-real'] },
  variante_atual: 'ranger', variantes: [
    { slug: 'pokemon', nome: 'Pokémon', referencias: [], estilo: 'anime do Pokémon' },
    { slug: 'ranger', nome: 'Ranger', referencias: ['img-ranger'], estilo: 'live action' }] }];
  const ref = (v) => L.referencias(ps, { personagens: [{ slug: 'pedro', variante: v }] })[0];
  assert.equal(ref('pokemon').ref, 'img-ranger');
  assert.equal(ref('pokemon').emprestada, 'Ranger');
  assert.equal(ref('ranger').emprestada, null);
  assert.equal(L.miniatura(ps, 'pedro', 'pokemon'), '/midia/img-ranger');
  const sem = [{ slug: 'leo', nome: 'Léo', ficha: { fotos: ['foto-real'] }, variantes: [{ slug: 'normal', nome: 'Normal', referencias: [] }] }];
  assert.equal(L.miniatura(sem, 'leo'), null);
  assert.equal(L.referencias(sem, { personagens: [{ slug: 'leo' }] })[0].ref || null, null);
});

test('lugar da página: cenário no prompt e a imagem depois das dos personagens', () => {
  const ctx = { personagens, faixa: '4-6',
    lugares: [{ slug: 'castelo', nome: 'Castelo de Areia', descricao: '3 torres e bandeira azul', referencias: ['img-castelo'] }],
    lugaresHistoria: [{ nome: 'Caverna do Zorgo', descricao: 'pedras roxas' }] };
  const pag = { cena: 'À noite, com chuva', lugar: 'castelo', personagens: [{ slug: 'pedro', variante: 'normal' }] };
  const p = L.promptImagem(pag, ctx);
  assert.match(p, /Cenário: Imagem 2: Castelo de Areia — 3 torres e bandeira azul \(use a imagem só para o formato/);
  assert.deepEqual(L.refsDaPagina(pag, ctx), ['img-normal', 'img-castelo']);
  const cav = L.promptImagem({ cena: 'x', lugar: 'Caverna do Zorgo' }, ctx);
  assert.match(cav, /Cenário: Caverna do Zorgo — pedras roxas\. O lugar deve/);
  assert.doesNotMatch(L.promptImagem({ cena: 'x' }, ctx), /Cenário/);
  assert.equal(L.lugarDaPagina({ lugar: 'sumiu' }, ctx), null);
});

test('faixa livre: números ganham "anos", texto fica como está', () => {
  assert.equal(L.faixaTexto('4-6'), '4-6 anos');
  assert.equal(L.faixaTexto('adulto'), 'adulto');
  assert.equal(L.faixaTexto('11 e 13 anos'), '11 e 13 anos');
  assert.equal(L.faixaTexto(''), 'todas as idades');
});

// Orla › Passarela › Caranguejo: o Caranguejo sem foto, a Passarela com 3 e a Orla com 1.
const ORLA = [
  { id: 'o', slug: 'orla', nome: 'Orla de Aracaju', descricao: 'calçadão à beira-mar', referencias: ['f-orla'], pai_id: null },
  { id: 'p', slug: 'passarela', nome: 'Passarela do Caranguejo', descricao: 'bares coloridos', referencias: ['f-p1', 'f-p2', 'f-p3'], pai_id: 'o' },
  { id: 'c', slug: 'caranguejo', nome: 'Caranguejo gigante', descricao: '', referencias: [], pai_id: 'p' },
];

test('lugar dentro de lugar: até 2 fotos do ponto, onde ele fica e a foto do lugar de cima quando falta', () => {
  const ctx = { personagens, lugares: ORLA };
  const pas = L.lugarDaPagina({ lugar: 'passarela' }, ctx);
  assert.deepEqual(pas.refs, ['f-p1', 'f-p2']);
  assert.equal(pas.onde, 'Orla de Aracaju');
  const prompt = L.promptImagem({ cena: 'x', lugar: 'passarela', personagens: [{ slug: 'pedro', variante: 'normal' }] }, ctx);
  assert.match(prompt, /Cenário: Imagens 2 e 3: Passarela do Caranguejo \(Orla de Aracaju\) — bares coloridos \(use as imagens só/);
  assert.match(prompt, /sem textura de fotografia/);
  // Ponto sem foto nem descrição: empresta a foto e a descrição do lugar de cima.
  const car = L.lugarDaPagina({ lugar: 'caranguejo' }, ctx);
  assert.deepEqual(car.refs, ['f-p1']);
  assert.equal(car.emprestada, 'Passarela do Caranguejo');
  assert.equal(car.descricao, 'bares coloridos');
  assert.equal(car.onde, 'Passarela do Caranguejo, Orla de Aracaju');
  assert.match(L.promptImagem({ cena: 'x', lugar: 'caranguejo' }, ctx), /a imagem mostra Passarela do Caranguejo, o lugar maior/);
  assert.deepEqual(L.arvoreLugares(ORLA).map((x) => x.l.slug + x.nivel), ['orla0', 'passarela1', 'caranguejo2']);
});

test('desenho do lugar na história: automático com 2 páginas, e a página usa o desenho quando existe', () => {
  const paginas = [{ lugar: 'passarela' }, { lugar: 'passarela' }, { lugar: 'orla' }, { lugar: 'Caverna' }];
  assert.deepEqual(L.cenariosAutomaticos(paginas, ORLA), ['passarela']);
  const pag = { cena: 'x', lugar: 'passarela', personagens: [{ slug: 'pedro', variante: 'normal' }] };
  // Desenho ainda por fazer: vai o slug em `cenario` e a foto não entra no pedido (o servidor põe no fim).
  const esperando = { personagens, lugares: ORLA, cenariosAuto: ['passarela'] };
  assert.deepEqual(L.refsDoPedido(pag, esperando), { refs: ['img-normal'], cenario: 'passarela' });
  assert.match(L.promptImagem(pag, esperando), /Cenário: Imagem 2: Passarela do Caranguejo/);
  assert.deepEqual(L.refsDaPagina(pag, esperando), ['img-normal', 'f-p1']);
  // Desenho pronto: é ele que vai, no lugar das fotos.
  const pronto = { ...esperando, cenarios: { passarela: { id: 'desenho-1' } } };
  assert.deepEqual(L.refsDoPedido(pag, pronto), { refs: ['img-normal', 'desenho-1'], cenario: null });
  // Lugar de uma página só: vão as fotos direto.
  assert.deepEqual(L.refsDoPedido({ lugar: 'orla' }, esperando), { refs: ['f-orla'], cenario: null });
  const pedido = L.pedidoCenario('passarela', { lugares: ORLA, estilo: 'aquarela', faixa: '4-6' });
  assert.deepEqual(pedido.refs, ['f-p1', 'f-p2']);
  assert.match(pedido.prompt, /"Passarela do Caranguejo" \(Orla de Aracaju\), SEM nenhum personagem/);
  assert.match(pedido.prompt, /Estilo: aquarela/);
  assert.match(L.pedidoCenario('caranguejo', { lugares: ORLA }).prompt, /é de Passarela do Caranguejo, o lugar maior/);
  assert.equal(L.pedidoCenario('nada', { lugares: ORLA }), null);
});

test('voz do secundário na aba muda a história toda, menos as falas mudadas à mão', () => {
  const paginas = [
    { blocos: [{ quem: 'voz:a', nome: 'Pirata', texto: '1' }, { quem: 'narrador', texto: 'x' }] },
    { blocos: [{ quem: 'voz:b', nome: 'Pirata', texto: '2' }, { quem: 'voz:a', nome: 'Bruxa', texto: '3' }] },
    { blocos: [{ quem: 'voz:a', nome: 'Pirata', texto: '4' }] },
  ];
  assert.equal(L.trocarVozDoSecundario(paginas, 'Pirata', 'a', 'c'), 2);
  assert.deepEqual(paginas.map((p) => p.blocos.map((b) => b.quem)), [['voz:c', 'narrador'], ['voz:b', 'voz:a'], ['voz:c']]);
  // Sem voz anterior conhecida: todas as falas dele.
  assert.equal(L.trocarVozDoSecundario(paginas, 'Pirata', null, 'd'), 3);
  assert.equal(paginas[1].blocos[1].quem, 'voz:a');
});

test('coro: chave igual à do servidor e acompanha a troca de voz do secundário', () => {
  const b = { quem: 'coro', coro: [{ quem: 'pedro' }, { quem: 'voz:a|-30|0', nome: 'Vampiro' }, { quem: '' }] };
  assert.equal(L.chaveVoz(b), 'coro:pedro;voz:a|-30|0');
  const paginas = [{ blocos: [b] }];
  assert.equal(L.trocarVozDoSecundario(paginas, 'Vampiro', 'a', 'z'), 1);
  assert.equal(b.coro[1].quem, 'voz:z|-30|0');
  L.secundarioVirouPersonagem(paginas, 'Vampiro', 'vampiro');
  assert.deepEqual(b.coro[1], { quem: 'vampiro' });
});

test('voz trocada só nesta história: mesma chave do servidor', () => {
  const vozes = { pedro: 'gemini:Kore' };
  assert.equal(L.chaveVoz({ quem: 'pedro' }, vozes), 'voz:gemini:Kore');
  assert.equal(L.chaveVoz({ quem: 'pedro', voz: 'ingles' }, vozes), 'pedro+ingles');
  assert.equal(L.chaveVoz({ quem: 'ana' }, vozes), 'ana');
  assert.equal(L.chaveVoz({ quem: 'coro', coro: [{ quem: 'pedro' }, { quem: 'ana' }] }, vozes), 'coro:voz:gemini:Kore;ana');
});

test('voz do narrador trocada só nesta história', () => {
  assert.equal(L.chaveVoz({ quem: 'narrador' }, { narrador: 'pt-BR-AntonioNeural' }), 'voz:pt-BR-AntonioNeural');
  assert.equal(L.chaveVoz({ quem: 'narrador' }, {}), 'narrador');
});

test('secundário com voz paga vira personagem com a voz do catálogo', () => {
  const eleven = { motor: 'eleven', id: '21m00Tcm4TlvDq8ikWAM', nome: 'Bella', reserva: 'pt-BR-ThalitaMultilingualNeural', tom: 0, velocidade: 0 };
  const gemini = { motor: 'gemini', id: 'Kore', nome: 'Kore', reserva: 'pt-BR-ThalitaMultilingualNeural', tom: 0, velocidade: 0 };
  const catalogo = [{ id: 'eleven:21m00Tcm4TlvDq8ikWAM:f', voz: eleven }, { id: 'gemini:Kore', voz: gemini }];
  const paginas = [{ blocos: [
    { quem: 'voz:eleven:21m00Tcm4TlvDq8ikWAM:f', nome: 'Fada', tom: 30, velocidade: 10, texto: 'Oi' },
    { quem: 'voz:gemini:Kore|20|10', nome: 'Bruxa', tom: 20, velocidade: 10, texto: 'Ha' },
  ] }];
  // ElevenLabs: sem tom, com a velocidade da fala. Gemini: nenhum dos dois.
  assert.deepEqual(L.vozDoSecundario(paginas, 'Fada', catalogo), { ...eleven, velocidade: 10 });
  assert.deepEqual(L.vozDoSecundario(paginas, 'Bruxa', catalogo), gemini);
});
