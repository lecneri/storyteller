// Lista "IA" (qual IA escreve o texto): preenche os <select data-ia> com as IAs que a família tem
// (GET /ia/opcoes) e lembra a última escolha neste aparelho. "" = automático (a ordem da família).
(function () {
  const { el } = window.St;
  let opcoesP = null;
  const opcoes = () => (opcoesP = opcoesP || fetch('/ia/opcoes').then((r) => (r.ok ? r.json() : [])).catch(() => []));
  const lembrada = () => { try { return localStorage.getItem('ia-texto') || ''; } catch (_) { return ''; } };
  const lembrar = (v) => { try { localStorage.setItem('ia-texto', v); } catch (_) { /* */ } };
  // Preenche um <select>; sem nenhuma IA para escolher, a caixa em volta ([data-ia-caixa]) some.
  function ligar(sel) {
    return opcoes().then((ops) => {
      const caixa = sel.closest('[data-ia-caixa]');
      if (!ops.length) { if (caixa) caixa.hidden = true; return sel; }
      sel.replaceChildren(el('option', { value: '' }, '🤖 Automático'), ...ops.map((o) => el('option', { value: o.id }, o.nome)));
      const antes = lembrada();
      sel.value = ops.some((o) => o.id === antes) ? antes : '';
      sel.addEventListener('change', () => lembrar(sel.value));
      if (caixa) caixa.hidden = false;
      return sel;
    });
  }
  // Para telas montadas pelo JavaScript (editor): devolve o <select> já ligado.
  function seletor(attrs = {}) {
    const sel = el('select', { title: 'Qual IA escreve (Automático = a ordem da família)', ...attrs }, el('option', { value: '' }, '🤖 Automático'));
    ligar(sel);
    return sel;
  }
  window.St.ia = { ligar, seletor, lembrada };
  document.querySelectorAll('select[data-ia]').forEach(ligar);
})();
