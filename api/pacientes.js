// api/pacientes.js
import {
  SUPABASE_URL,
  sbHeaders,
  sb,
  validarSessao,
  exigirModulo,
  lerJson,
  idValido
} from './_seguranca.js';
import importarCadastro, { MODULO_CARGA_PACIENTES } from './_importar_pacientes.js';

// Quem pode usar a API de pacientes (chave = nome da página sem .html).
// A agenda e o atendimento também precisam buscar/cadastrar paciente.
const MODULOS = ['pacientes', 'agenda', 'atendimento'];

const NOME_RESERVA = 'RESERVADO - AGUARDANDO DADOS';

// Campos que o navegador nunca pode alterar
const CAMPOS_PROIBIDOS = ['pcod'];

const falha = (res, status, erro) =>
  res.status(status).json({ sucesso: false, erro });

// Remove curingas/separadores do PostgREST digitados pelo usuário
const limparTexto = (v, max = 80) =>
  String(v ?? '').replace(/[*,()%\\]/g, ' ').trim().slice(0, max);

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  let sessao;

  try {
    sessao = await validarSessao(req);
  } catch {
    return falha(res, 401, 'Sessão inválida ou ausente.');
  }

  const { method } = req;
  const query = req.query || {};

  // Carga de cadastro (CSV): módulo próprio, separado do uso normal de pacientes
  if (method === 'POST' && query.action === 'importar_cadastro') {
    if (!(await exigirModulo(sessao, MODULO_CARGA_PACIENTES))) {
      return falha(res, 403, 'Sem permissão para importar pacientes.');
    }

    try {
      return await importarCadastro(req, res);
    } catch (error) {
      console.error('[api/pacientes.importar]', error.message);
      return falha(res, 500, 'Erro interno ao importar pacientes.');
    }
  }

  // A tela de etiqueta só precisa CONSULTAR um paciente por PCod (nunca alterar)
  const soConsultaPorPcod =
    method === 'GET' && (query.pcod !== undefined || query.busca !== undefined);
  const modulosPermitidos = soConsultaPorPcod ? [...MODULOS, 'etiqueta'] : MODULOS;

  if (!(await exigirModulo(sessao, modulosPermitidos))) {
    return falha(res, 403, 'Sem permissão para acessar pacientes.');
  }

  try {
    // ─────────────── GET ───────────────
    if (method === 'GET') {
      // Busca rápida (nome, PCod ou CPF) para autocompletar — campos resumidos
      if (query.busca !== undefined) {
        const termo = limparTexto(query.busca, 60);
        if (termo.length < 1) return res.status(200).json({ sucesso: true, dados: [] });

        const sel = 'select=pcod,Nome,Documento,Data_Nascimento,Celular&order=Nome.asc&limit=10';
        const enc = encodeURIComponent;
        const buscas = [];

        if (/^\d+$/.test(termo)) {
          const p = idValido(termo);
          if (p) buscas.push(sb(`pacientes?pcod=eq.${p}&${sel}`));
        }

        if (termo.length >= 2) {
          buscas.push(sb(`pacientes?Nome=ilike.*${enc(termo)}*&${sel}`));

          const soDigitos = termo.replace(/\D/g, '');
          if (soDigitos.length >= 3) {
            buscas.push(sb(`pacientes?Documento=ilike.*${enc(soDigitos)}*&${sel}`));
          }
          if (/[.\-]/.test(termo)) {
            buscas.push(sb(`pacientes?Documento=ilike.*${enc(termo)}*&${sel}`));
          }
        }

        const resultados = await Promise.all(buscas);
        const unicos = new Map();

        resultados.forEach(({ ok, data }) => {
          if (ok && Array.isArray(data)) {
            data.forEach(pac => { if (pac.pcod) unicos.set(String(pac.pcod), pac); });
          }
        });

        return res.status(200).json({ sucesso: true, dados: [...unicos.values()].slice(0, 15) });
      }

      const url = new URL(`${SUPABASE_URL}/rest/v1/pacientes`);

      if (query.pcod !== undefined) {
        const pcod = idValido(query.pcod);
        if (!pcod) return falha(res, 400, 'pcod inválido.');

        url.searchParams.set('select', '*');
        url.searchParams.set('pcod', `eq.${pcod}`);

        const r = await fetch(url.toString(), { headers: sbHeaders });
        if (!r.ok) return falha(res, 502, 'Erro ao consultar paciente.');

        const d = await r.json();
        return res.status(200).json({ sucesso: true, paciente: d[0] || null });
      }

      const itensPorPagina = 10;
      const pagina = Math.max(0, Math.min(100000, parseInt(query.pagina, 10) || 0));
      const de = pagina * itensPorPagina;
      const ate = de + itensPorPagina - 1;

      url.searchParams.set('select', '*');
      url.searchParams.set('order', 'pcod.desc');

      const nome = limparTexto(query.nome);

       if (query.autocomplete === '1' && nome) {
        const cols = 'pcod,Nome,Celular,Telefone,Convenio';
        if (/^\d+$/.test(nome)) {
          const p = idValido(nome);
          if (!p) return res.status(200).json({ sucesso: true, dados: [] });
          const r = await sb(`pacientes?select=${cols}&pcod=eq.${p}&limit=10`);
          return res.status(200).json({ sucesso: true, dados: r.ok && Array.isArray(r.data) ? r.data : [] });
        }

        const r = await sb(
          `pacientes?select=${cols}&Nome=ilike.*${encodeURIComponent(nome)}*&order=Nome.asc&limit=15`
        );
        return res.status(200).json({ sucesso: true, dados: r.ok && Array.isArray(r.data) ? r.data : [] });
      }

      if (nome) {
        if (/^\d+$/.test(nome)) {
          const p = idValido(nome);
          if (p) url.searchParams.set('pcod', `eq.${p}`);
        } else {
          url.searchParams.set('Nome', `ilike.*${nome}*`);
        }
      }

      const condicoes = [];

      const semPonto = String(query.documento ?? '').replace(/\D/g, '').slice(0, 14);

      if (semPonto) {
        let parcial = semPonto;
        if (semPonto.length > 9)      parcial = semPonto.slice(0,3)+'.'+semPonto.slice(3,6)+'.'+semPonto.slice(6,9)+'-'+semPonto.slice(9);
        else if (semPonto.length > 6) parcial = semPonto.slice(0,3)+'.'+semPonto.slice(3,6)+'.'+semPonto.slice(6);
        else if (semPonto.length > 3) parcial = semPonto.slice(0,3)+'.'+semPonto.slice(3);

        condicoes.push(`or(Documento.ilike.*${semPonto}*,Documento.ilike.*${parcial}*)`);
      }

      const celular = String(query.celular ?? '').replace(/\D/g, '').slice(0, 15);

      if (celular) {
        condicoes.push(`or(Celular.ilike.*${celular}*,Telefone.ilike.*${celular}*)`);
      }

      // (o original sobrescrevia o filtro de CPF quando havia celular também)
      if (condicoes.length === 1) {
        url.searchParams.set('or', condicoes[0].slice(2));
      } else if (condicoes.length === 2) {
        url.searchParams.set('and', `(${condicoes.join(',')})`);
      }

      const r = await fetch(url.toString(), {
        headers: { ...sbHeaders, Range: `${de}-${ate}`, Prefer: 'count=exact' }
      });

      const contentRange = r.headers.get('content-range');
      const total = contentRange ? parseInt(contentRange.split('/')[1], 10) || 0 : 0;

      // 416 = página além do fim da lista
      if (!r.ok && r.status !== 416) {
        return falha(res, 502, 'Erro ao consultar pacientes.');
      }

      const d = r.ok ? await r.json() : [];

      return res.status(200).json({
        sucesso: true,
        dados: d,
        total,
        paginas: Math.ceil(total / itensPorPagina)
      });
    }

    // ─────────────── POST: reserva um PCOD ───────────────
    if (method === 'POST') {
      let novoPcod = null;

      for (let t = 0; t < 3 && !novoPcod; t++) {
        const rMax = await sb('pacientes?select=pcod&order=pcod.desc&limit=1');
        if (!rMax.ok) break;

        const proximo =
          (Array.isArray(rMax.data) && rMax.data.length
            ? parseInt(rMax.data[0].pcod, 10)
            : 0) + 1;

        const ins = await sb(
          'pacientes',
          'POST',
          { pcod: proximo, Nome: NOME_RESERVA, Data_Cadastro: new Date().toISOString() },
          { Prefer: 'return=minimal' }
        );

        if (ins.ok) novoPcod = proximo;
        else if (ins.status !== 409) break;
      }

      if (!novoPcod) return falha(res, 502, 'Erro ao reservar o código do paciente.');

      return res.status(200).json({ sucesso: true, pcod: novoPcod });
    }

    // ─────────────── PATCH ───────────────
    if (method === 'PATCH') {
      const pcod = idValido(query.pcod);
      const body = lerJson(req);

      if (!pcod || !body) return falha(res, 400, 'Dados inválidos.');

      CAMPOS_PROIBIDOS.forEach(c => delete body[c]);

      if (!Object.keys(body).length) return falha(res, 400, 'Nada para atualizar.');

      const { ok, data } = await sb(
        `pacientes?pcod=eq.${pcod}`,
        'PATCH',
        body,
        { Prefer: 'return=representation' }
      );

      return ok && Array.isArray(data) && data.length > 0
        ? res.status(200).json({ sucesso: true })
        : falha(res, 400, 'Erro ao gravar.');
    }

    // ─────────────── DELETE ───────────────
    // Só remove cadastros ainda "reservados" (usado pelo Cancelar de um novo cadastro).
    // Paciente já preenchido NÃO pode ser apagado por esta rota.
    if (method === 'DELETE') {
      const pcod = idValido(query.pcod);
      if (!pcod) return falha(res, 400, 'pcod inválido.');

      const { ok, data } = await sb(
        `pacientes?pcod=eq.${pcod}&Nome=eq.${encodeURIComponent(NOME_RESERVA)}`,
        'DELETE',
        null,
        { Prefer: 'return=representation' }
      );

      if (!ok) return falha(res, 502, 'Erro ao excluir.');

      if (!Array.isArray(data) || !data.length) {
        return falha(res, 409, 'Só é possível cancelar cadastros ainda não preenchidos.');
      }

      return res.status(200).json({ sucesso: true });
    }

    return falha(res, 405, 'Método não permitido.');

  } catch (error) {
    console.error('[api/pacientes] Erro:', error.message);
    return falha(res, 500, 'Erro interno ao processar pacientes.');
  }
}
