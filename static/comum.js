// Helpers compartilhados pelas páginas (carregado antes dos outros scripts): window.St.
(function (raiz) {
  // Cria um elemento: el('button', { class: 'x', onclick: fn, disabled: false }, 'texto', filho...).
  // Atributos null/undefined/false são ignorados; true vira atributo vazio; "on…" vira evento.
  function el(tag, attrs = {}, ...filhos) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') e.className = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (v !== undefined && v !== null && v !== false) e.setAttribute(k, v === true ? '' : v);
    }
    for (const f of filhos.flat(Infinity)) if (f !== null && f !== undefined && f !== false) e.append(f.nodeType ? f : document.createTextNode(f));
    return e;
  }

  // Mensagem rápida no #aviso da página (some sozinha).
  function aviso(msg, ms = 2500) {
    const a = document.getElementById('aviso');
    if (!a) { console.log(msg); return; }
    a.textContent = msg; a.hidden = false;
    clearTimeout(a._t); a._t = setTimeout(() => (a.hidden = true), ms);
  }

  // POST com JSON; devolve o JSON da resposta ou lança Error com a mensagem do servidor ({erro}).
  async function postJson(url, corpo) {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: corpo === undefined ? undefined : JSON.stringify(corpo) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.erro || 'erro ' + r.status);
    return j;
  }

  // Lista comprida (as de voz) com busca: no primeiro toque vira um Tom Select (a biblioteca só é baixada então).
  // O <select> continua valendo: a escolha muda o valor dele e dispara "change" como antes.
  let tomSelectP = null;
  const carregarTomSelect = () => (tomSelectP = tomSelectP || new Promise((ok, erro) => {
    // O estilo da biblioteca entra antes do app.css, para as cores do app (tema escuro) valerem.
    document.head.prepend(el('link', { rel: 'stylesheet', href: '/vendor/tom-select.min.css' }));
    const s = el('script', { src: '/vendor/tom-select.base.min.js' });
    s.onload = ok; s.onerror = () => { tomSelectP = null; erro(new Error('sem busca')); };
    document.head.append(s);
  }));
  function comBusca(sel) {
    const abrir = (e) => {
      if (sel.tomselect || sel.disabled) return;
      if (e.type === 'keydown' && !['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(e.key)) return;
      e.preventDefault();
      carregarTomSelect().then(() => {
        if (sel.tomselect || !sel.isConnected) return;
        const ts = new window.TomSelect(sel, {
          maxOptions: null, allowEmptyOption: true, dropdownParent: 'body', hidePlaceholder: false, placeholder: 'Digite para procurar…',
          render: { no_results: () => { const d = document.createElement('div'); d.className = 'no-results'; d.textContent = 'Nada com esse nome'; return d; } },
        });
        // A tela pode ser redesenhada depois da escolha: sem o <select>, a lista solta no fim da página sai junto.
        const limpar = () => setTimeout(() => { if (!sel.isConnected) ts.destroy(); }, 0);
        ts.on('change', limpar); ts.on('dropdown_close', limpar);
        // Em tela pequena a lista pode abrir abaixo da borda: sobe o campo para ela caber.
        ts.on('dropdown_open', (dd) => setTimeout(() => {
          if (dd.getBoundingClientRect().bottom > window.innerHeight) ts.control.scrollIntoView({ block: 'start', behavior: 'smooth' });
        }, 0));
        ts.focus(); ts.open();
      }).catch(() => { sel.removeEventListener('mousedown', abrir); sel.removeEventListener('keydown', abrir); sel.focus(); });
    };
    sel.addEventListener('mousedown', abrir);
    sel.addEventListener('keydown', abrir);
    return sel;
  }

  // Vozes: tudo vem do catálogo do servidor (src/vozes.rs; GET /vozes → catalogo, e no editor dados.catalogo_vozes):
  // [{ chave, rotulo, icone, vozes: [{ id, nome, voz }] }]. `id` é o id direto (o que vai depois de "voz:" numa fala)
  // e `voz` o objeto completo (ficha do personagem, prévia). As telas só desenham: voz nova entra no servidor.
  const vozes = {
    // Lista corrida: [{ id, nome, voz, grupo, icone }].
    plana: (cat) => (cat || []).flatMap((g) => g.vozes.map((v) => ({ ...v, grupo: g.chave, icone: g.icone }))),
    // A entrada de um id direto / de um objeto de voz.
    achar: (cat, id) => vozes.plana(cat).find((v) => v.id === id),
    acharVoz: (cat, voz) => vozes.plana(cat).find((v) => v.voz.motor === (voz.motor || 'edge') && v.voz.id === voz.id),
    // <optgroup>s de um <select> de voz (value = id direto).
    optgroups: (cat) => (cat || []).map((g) => el('optgroup', { label: g.rotulo }, g.vozes.map((v) => el('option', { value: v.id }, g.icone + ' ' + v.nome)))),
    // Deixa `valor` escolhido no <select>; voz que não está no catálogo (saiu da conta, ou a conta ainda não
    // respondeu) ganha uma opção só dela, em vez de a lista mostrar outra voz.
    escolher(sel, valor, rotulo) {
      if (valor && ![...sel.options].some((o) => o.value === valor)) sel.append(el('option', { value: valor }, rotulo || '🎙️ Voz fora da lista'));
      sel.value = valor || '';
    },
  };

  // <select> de voz da ficha (dados vem de GET /vozes). Muda `voz` (motor, id, nome, reserva) e chama depois() a cada troca.
  function seletorVoz(dados, voz, depois) {
    const cat = dados.catalogo;
    const sel = el('select', { onchange: () => {
      const e = vozes.achar(cat, sel.value);
      if (!e) return;
      // Tom e velocidade ficam os da ficha quando a voz aceita (grátis: os dois; ElevenLabs: só a velocidade).
      Object.assign(voz, { motor: e.voz.motor, id: e.voz.id, nome: e.voz.nome, reserva: e.voz.reserva },
        e.voz.motor === 'edge' ? {} : { tom: 0 }, e.voz.motor === 'gemini' ? { velocidade: 0 } : {});
      if (depois) depois();
    } }, vozes.optgroups(cat));
    const atual = vozes.acharVoz(cat, voz);
    vozes.escolher(sel, atual ? atual.id : 'fora-da-lista', '🎙️ ' + (voz.nome || voz.id) + ' (não está mais na conta)');
    return comBusca(sel);
  }

  // Área para colar (Ctrl+V), arrastar ou usar o botão "📋 Colar" junto de um <input type=file>.
  // Os arquivos colados entram no próprio input (respeitando accept e multiple) e disparam "change".
  function zonaColar(input, texto, compacto) {
    const aceita = (f) => {
      const tipos = (input.accept || '').split(',').map((t) => t.trim()).filter(Boolean);
      return !tipos.length || tipos.some((t) => (t.endsWith('/*') ? f.type.startsWith(t.slice(0, -1)) : f.type === t));
    };
    const lista = el('small', { class: 'suave' });
    // Prévia: miniatura de cada imagem escolhida/colada/arrastada, com ✕ para tirar.
    const previa = el('div', { class: 'previa-envio', hidden: '' });
    let urls = [];
    const mostrar = () => {
      const n = input.files.length;
      lista.textContent = n ? '✅ ' + (n === 1 ? input.files[0].name || '1 imagem' : n + ' imagens') + ' pronta(s)' : '';
      urls.forEach((u) => URL.revokeObjectURL(u));
      urls = [];
      const imagens = [...input.files].map((f, i) => ({ f, i })).filter(({ f }) => f.type.startsWith('image/'));
      previa.hidden = !imagens.length;
      previa.replaceChildren(...imagens.map(({ f, i }) => {
        const u = URL.createObjectURL(f);
        urls.push(u);
        return el('figure', { title: f.name }, el('img', { src: u, alt: f.name }),
          el('button', { type: 'button', class: 'tirar', title: 'Tirar esta imagem', onclick: () => tirar(i) }, '✕'));
      }));
    };
    function tirar(i) {
      const dt = new DataTransfer();
      [...input.files].forEach((f, j) => { if (j !== i) dt.items.add(f); });
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
    function receber(arquivos) {
      const novos = [...arquivos].filter(aceita);
      if (!novos.length) { aviso('Não há imagem copiada para colar.'); return; }
      const dt = new DataTransfer();
      if (input.multiple) for (const f of input.files) dt.items.add(f);
      for (const f of input.multiple ? novos : novos.slice(0, 1)) {
        // Imagem colada vem como "image.png": dá um nome único para não sobrescrever.
        const nome = f.name && f.name !== 'image.png' ? f.name : 'colada-' + Date.now() + '-' + dt.items.length + '.' + (f.type.split('/')[1] || 'png');
        dt.items.add(new File([f], nome, { type: f.type }));
      }
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      mostrar();
    }
    // Botão para celular (não há Ctrl+V): lê a área de transferência direto.
    async function colarDoBotao() {
      try {
        const itens = await navigator.clipboard.read();
        const arquivos = [];
        for (const item of itens) {
          const tipo = item.types.find((t) => t.startsWith('image/'));
          if (tipo) arquivos.push(new File([await item.getType(tipo)], '', { type: tipo }));
        }
        receber(arquivos);
      } catch (e) {
        aviso('O navegador não deixou ler a imagem copiada. Clique na área tracejada e aperte Ctrl+V.', 4000);
      }
    }
    // Compacto: só os botões 📤 e 📋; colar (Ctrl+V) e arrastar valem na caixa em volta (data-zona-colar).
    if (compacto) {
      input.hidden = true;
      const caixa = el('span', { class: 'linha envio-compacto' },
        el('button', { type: 'button', class: 'pequeno secundario', onclick: () => input.click() }, compacto),
        navigator.clipboard && navigator.clipboard.read ? el('button', { type: 'button', class: 'pequeno secundario', onclick: colarDoBotao }, '📋 Colar') : null);
      const area = input.closest('[data-zona-colar]') || caixa;
      area.addEventListener('dragover', (e) => e.preventDefault());
      area.addEventListener('drop', (e) => { e.preventDefault(); receber(e.dataTransfer.files); });
      area.addEventListener('paste', (e) => { const f = (e.clipboardData || {}).files || []; if (f.length) { e.preventDefault(); receber(f); } });
      input.after(caixa);
      return caixa;
    }
    const zona = el('div', { class: 'zona-envio', tabindex: 0, title: 'Clique aqui e cole com Ctrl+V',
      onclick: () => zona.focus(),
      ondragover: (e) => { e.preventDefault(); zona.classList.add('arrastando'); },
      ondragleave: () => zona.classList.remove('arrastando'),
      ondrop: (e) => { e.preventDefault(); zona.classList.remove('arrastando'); receber(e.dataTransfer.files); },
      onpaste: (e) => { e.preventDefault(); receber((e.clipboardData || {}).files || []); } },
      el('span', { class: 'zona-normal' }, texto || '📋 Clique aqui e cole (Ctrl+V) ou arraste a imagem'),
      el('span', { class: 'zona-pronta' }, '✅ Pronto! Agora aperte Ctrl+V'));
    input.addEventListener('change', mostrar);
    const caixa = el('div', { class: 'envio colar' }, zona, previa,
      el('span', { class: 'linha' }, lista,
        navigator.clipboard && navigator.clipboard.read ? el('button', { type: 'button', class: 'pequeno secundario', onclick: colarDoBotao }, '📋 Colar') : null));
    // Dentro de um <label>, clicar na área abriria a janela de arquivos: fica logo depois do label.
    const label = input.closest('label');
    if (label && label.classList.contains('inteiro')) caixa.classList.add('inteiro');
    (label || input).after(caixa);
    return caixa;
  }

  raiz.St = { el, aviso, postJson, vozes, seletorVoz, comBusca, zonaColar };
})(window);

// Menu superior: destaca a seção atual (Estantes só na página inicial e nas estantes).
(function () {
  const caminho = location.pathname;
  for (const a of document.querySelectorAll('.topo-grupo a')) {
    const h = a.getAttribute('href');
    const ativo = h === '/' ? caminho === '/' || caminho.startsWith('/estantes') : caminho === h || caminho.startsWith(h + '/');
    if (ativo) { a.classList.add('ativo'); a.setAttribute('aria-current', 'page'); }
  }
})();

// Abas na própria página (personagens): <nav class="abas" data-abas> com links #id e seções com data-aba="id".
// Mostra uma seção por vez; o endereço (#id ou âncora dentro da seção, ex. #v-normal) escolhe a aba.
(function () {
  const nav = document.querySelector('nav[data-abas]');
  if (!nav) return;
  const secoes = [...document.querySelectorAll('[data-aba]')];
  const links = [...nav.querySelectorAll('a[href^="#"]')];
  const existe = (id) => secoes.some((s) => s.dataset.aba === id);
  function abaDoEndereco() {
    const id = decodeURIComponent(location.hash.slice(1));
    if (!id) return null;
    if (existe(id)) return id;
    const alvo = document.getElementById(id);
    const sec = alvo && alvo.closest('[data-aba]');
    return sec ? sec.dataset.aba : null;
  }
  function mostrar(id, rolar) {
    if (!existe(id)) id = secoes[0].dataset.aba;
    for (const s of secoes) s.hidden = s.dataset.aba !== id;
    for (const a of links) a.classList.toggle('ativa', a.getAttribute('href') === '#' + id);
    // Âncora dentro da seção (ex.: uma variante): rola até ela depois de aparecer.
    const alvo = location.hash && document.getElementById(decodeURIComponent(location.hash.slice(1)));
    if (rolar && alvo && !existe(alvo.id)) alvo.scrollIntoView();
  }
  for (const a of links) a.addEventListener('click', (e) => {
    e.preventDefault();
    const id = a.getAttribute('href').slice(1);
    history.replaceState(null, '', '#' + id);
    mostrar(id, false);
  });
  window.addEventListener('hashchange', () => mostrar(abaDoEndereco() || nav.dataset.inicial, true));
  mostrar(abaDoEndereco() || nav.dataset.inicial, true);
})();
