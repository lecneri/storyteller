#!/usr/bin/env python3
"""Confere todas as consultas SQL do código contra o banco local (dev), sem executá-las.

Acha os textos SQL em src/ (SELECT/INSERT/UPDATE/DELETE/WITH), troca os pedaços montados com format!
pelas constantes do mesmo arquivo e faz PREPARE de cada um dentro de uma transação desfeita no fim.
O Postgres confere tabelas, colunas, funções e tipos. Uso: scripts/checar-sql.sh
"""
import glob, re, subprocess, sys

SQL = re.compile(r'^\s*(SELECT|INSERT|UPDATE|DELETE|WITH)\b', re.I)
LITERAL = re.compile(r'r#"(.*?)"#|"((?:[^"\\]|\\.)*)"', re.S)


def decodificar(s):
    # Escapes de string Rust: "\" + quebra de linha junta as linhas; \n, \", \\.
    s = re.sub(r'\\\n\s*', '', s)
    return s.replace('\\n', '\n').replace('\\"', '"').replace('\\\\', '\\').replace('\\t', '\t')


def consultas():
    for f in sorted(glob.glob('src/**/*.rs', recursive=True)):
        texto = open(f, encoding='utf-8').read()
        # Constantes de SQL do arquivo (ex.: SELECT_SITUACAO), para os format!("{SELECT_SITUACAO} WHERE ...").
        consts = {m.group(1): decodificar(m.group(2)) for m in re.finditer(r'const (\w+): &str =\s*"((?:[^"\\]|\\.)*)"', texto)}
        for m in LITERAL.finditer(texto):
            bruto = m.group(1) if m.group(1) is not None else decodificar(m.group(2))
            linha = texto.count('\n', 0, m.start()) + 1
            for nome, valor in consts.items():
                bruto = bruto.replace('{' + nome + '}', valor)
            if not SQL.match(bruto) and not any(SQL.match(v) and bruto.startswith(v[:20]) for v in consts.values()):
                continue
            # Só é "montada" se o texto está dentro de um format! (o '{}' do SQL, como '{}'::jsonb, é literal).
            montada = re.search(r'format!\(\s*&?$', texto[max(0, m.start() - 40):m.start()]) is not None
            yield f, linha, bruto, montada and re.search(r'\{\w*\}', bruto) is not None


def main():
    todas = list(consultas())
    montadas = [(f, l) for f, l, q, m in todas if m]
    itens = [(f, l, q) for f, l, q, m in todas if not m]
    roteiro = ['\\set ON_ERROR_STOP off', '\\set VERBOSITY terse', 'BEGIN;']
    for i, (f, l, q) in enumerate(itens):
        roteiro.append(f"\\echo @@{i}")
        roteiro.append('SAVEPOINT p;')
        roteiro.append(f'PREPARE q{i} AS {q.strip().rstrip(";")};')
        roteiro.append('ROLLBACK TO SAVEPOINT p;')
    roteiro.append('ROLLBACK;')
    psql = sys.argv[1:] or ['psql']
    atual, erros = None, []
    # Saída e erros juntos, na ordem: cada erro fica depois do @@n da sua consulta.
    r = subprocess.run(psql, input='\n'.join(roteiro), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    for linha in r.stdout.splitlines():
        if linha.startswith('@@'):
            atual = int(linha[2:])
        elif 'ERROR' in linha and atual is not None:
            # Parâmetro sem tipo deduzível ($1 IS NULL...) não é erro de nome: o resto da consulta já foi conferido.
            if 'could not determine data type of parameter' in linha:
                continue
            f, l, q = itens[atual]
            erros.append(f'{f}:{l}: {linha.split("ERROR:", 1)[-1].strip()}')
    print(f'{len(itens)} consultas conferidas; {len(montadas)} montadas em partes (não conferidas):')
    for f, l in montadas:
        print(f'   {f}:{l}')
    if erros:
        print(f'\n❌ {len(erros)} com erro:')
        for e in erros:
            print('   ' + e)
        sys.exit(1)
    print('✅ nenhuma consulta com erro')


if __name__ == '__main__':
    main()
