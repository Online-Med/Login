// api/_importar_pacientes.js
// Carga de cadastro de pacientes (complementa/cria por PCOD).
// Chamado por api/pacientes.js (POST ?action=importar_cadastro).
// O prefixo "_" mantém este arquivo fora da contagem de 12 funções da Vercel.

import { sb, lerJson, idValido } from './_seguranca.js';

export const MODULO_CARGA_PACIENTES = 'carga_pacientes';

const NOME_RESERVA = 'RESERVADO - AGUARDANDO DADOS';
const MAX_POR_BLOCO = 100;
const PARALELO = 10;

// campo => tamanho máximo
const CAMPOS = {
  Nome: 120,
  Documento: 20,
  Data_Cadastro: 40,
  Email: 160,
  Responsavel: 120,
  Convenio: 60,
  Sexo: 20,
  Cidade: 80,
  Telefone: 30,
  Celular: 30,
  UF: 2,
  CEP: 12,
  Data_Nascimento: 10,
  Endereco: 150,
  Numero: 15,
  Complemento: 80,
  Bairro: 80
};

const falha = (res, status, erro) => res.status(status).json({ sucesso: false, erro });

const limpar = (v, max) =>
  String(v ?? '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

function dataValida(iso) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const [a, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(a, m - 1, d));
  return (
    dt.getUTCFullYear() === a &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d &&
    a >= 1900 &&
    dt <= new Date()
  );
}

// Normaliza e valida um registro vindo do navegador (nunca confiamos no cliente)
function normalizar(reg) {
  const pcod = idValido(reg?.pcod);
  if (!pcod) return { erro: 'PCOD inválido' };

  const dados = {};

  for (const [campo, max] of Object.entries(CAMPOS)) {
    const valor = limpar(reg?.[campo], max);
    if (valor) dados[campo] = valor;
  }

  if (dados.UF) {
    dados.UF = dados.UF.toUpperCase();
    if (!/^[A-Z]{2}$/.test(dados.UF)) delete dados.UF;
  }

  if (dados.Data_Nascimento && !dataValida(dados.Data_Nascimento)) {
    delete dados.Data_Nascimento;
  }

  if (dados.Data_Cadastro) {
    const t = Date.parse(dados.Data_Cadastro);
    if (Number.isNaN(t) || t > Date.now() + 86400000 || t < Date.parse('1990-01-01')) {
      delete dados.Data_Cadastro;
    } else {
      dados.Data_Cadastro = new Date(t).toISOString();
    }
  }

  if (dados.Email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(dados.Email)) {
    delete dados.Email;
  }

  if (dados.Nome === NOME_RESERVA) delete dados.Nome;

  return { pcod, dados };
}

const vazio = v => v === null || v === undefined || String(v).trim() === '';

export default async function importarCadastro(req, res) {
  const body = lerJson(req);

  if (!body || !Array.isArray(body.registros)) {
    return falha(res, 400, 'Dados inválidos.');
  }

  if (body.registros.length === 0 || body.registros.length > MAX_POR_BLOCO) {
    return falha(res, 400, `Envie de 1 a ${MAX_POR_BLOCO} registros por vez.`);
  }

  const simular = body.simular === true;
  const sobrescrever = body.sobrescrever === true;
  const criarNovos = body.criarNovos !== false;

  const resumo = { atualizados: 0, criados: 0, semAlteracao: 0, erros: 0 };
  const detalhes = [];

  // 1) normaliza e remove duplicados dentro do bloco
  const fila = new Map();

  for (const reg of body.registros) {
    const n = normalizar(reg);

    if (n.erro) {
      resumo.erros++;
      detalhes.push({ pcod: String(reg?.pcod ?? '?').slice(0, 15), status: 'erro', msg: n.erro });
      continue;
    }

    if (fila.has(n.pcod)) {
      resumo.erros++;
      detalhes.push({ pcod: n.pcod, status: 'erro', msg: 'PCOD repetido na planilha' });
      continue;
    }

    fila.set(n.pcod, n.dados);
  }

  if (fila.size === 0) {
    return res.status(200).json({ sucesso: true, simulado: simular, resumo, detalhes });
  }

  // 2) busca quem já existe (uma consulta só)
  const lista = [...fila.keys()];
  const existentes = await sb(`pacientes?select=*&pcod=in.(${lista.join(',')})`);

  if (!existentes.ok || !Array.isArray(existentes.data)) {
    return falha(res, 502, 'Erro ao consultar pacientes.');
  }

  const porPcod = new Map(existentes.data.map(p => [Number(p.pcod), p]));

  const atualizacoes = [];
  const insercoes = [];

  for (const [pcod, dados] of fila) {
    const atual = porPcod.get(pcod);

    if (!atual) {
      if (!criarNovos) {
        resumo.semAlteracao++;
        detalhes.push({ pcod, status: 'ignorado', msg: 'Não existe no sistema (criação desligada)' });
        continue;
      }

      if (!dados.Nome) {
        resumo.erros++;
        detalhes.push({ pcod, status: 'erro', msg: 'Sem nome — não é possível criar' });
        continue;
      }

      insercoes.push({ pcod, ...dados, Data_Cadastro: dados.Data_Cadastro || new Date().toISOString() });
      continue;
    }

    // existente: só preenche o que está vazio (ou tudo, se "sobrescrever")
    const patch = {};

    const linhaReservada = String(atual.Nome || '').trim() === NOME_RESERVA;

    for (const [campo, valor] of Object.entries(dados)) {
      // a data de cadastro original nunca é sobrescrita (só completa vazio ou cadastro reservado)
      const podeTrocar =
        campo === 'Data_Cadastro'
          ? linhaReservada || vazio(atual[campo])
          : sobrescrever || linhaReservada || vazio(atual[campo]);

      if (podeTrocar && String(atual[campo] ?? '') !== valor) patch[campo] = valor;
    }

    if (!Object.keys(patch).length) {
      resumo.semAlteracao++;
      continue;
    }

    atualizacoes.push({ pcod, patch });
  }

  // 3) grava (ou só conta, se for simulação)
  if (simular) {
    resumo.atualizados = atualizacoes.length;
    resumo.criados = insercoes.length;

    atualizacoes.forEach(a =>
      detalhes.push({ pcod: a.pcod, status: 'atualizar', msg: Object.keys(a.patch).join(', ') })
    );
    insercoes.forEach(i => detalhes.push({ pcod: i.pcod, status: 'criar', msg: 'Novo paciente' }));

    return res.status(200).json({ sucesso: true, simulado: true, resumo, detalhes });
  }

  for (let i = 0; i < atualizacoes.length; i += PARALELO) {
    const grupo = atualizacoes.slice(i, i + PARALELO);

    const resultados = await Promise.all(
      grupo.map(a =>
        sb(`pacientes?pcod=eq.${a.pcod}`, 'PATCH', a.patch, { Prefer: 'return=minimal' })
      )
    );

    resultados.forEach((r, idx) => {
      const a = grupo[idx];

      if (r.ok) {
        resumo.atualizados++;
        detalhes.push({ pcod: a.pcod, status: 'atualizado', msg: Object.keys(a.patch).join(', ') });
      } else {
        resumo.erros++;
        detalhes.push({ pcod: a.pcod, status: 'erro', msg: 'Falha ao gravar' });
      }
    });
  }

  if (insercoes.length) {
    // chaves iguais em todas as linhas (exigência do insert em lote)
    const chaves = ['pcod', ...Object.keys(CAMPOS)];
    const linhas = insercoes.map(r => Object.fromEntries(chaves.map(k => [k, r[k] ?? null])));

    const ins = await sb('pacientes', 'POST', linhas, { Prefer: 'return=minimal' });

    if (ins.ok) {
      resumo.criados += insercoes.length;
      insercoes.forEach(r => detalhes.push({ pcod: r.pcod, status: 'criado', msg: 'Novo paciente' }));
    } else {
      // tenta um a um para saber quais falharam
      for (const r of insercoes) {
        const um = await sb(
          'pacientes',
          'POST',
          Object.fromEntries(chaves.map(k => [k, r[k] ?? null])),
          { Prefer: 'return=minimal' }
        );

        if (um.ok) {
          resumo.criados++;
          detalhes.push({ pcod: r.pcod, status: 'criado', msg: 'Novo paciente' });
        } else {
          resumo.erros++;
          detalhes.push({ pcod: r.pcod, status: 'erro', msg: 'Falha ao criar' });
        }
      }
    }
  }

  return res.status(200).json({ sucesso: true, simulado: false, resumo, detalhes });
}
