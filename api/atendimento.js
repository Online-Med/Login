// api/atendimento.js   (PRONTUÁRIO — dados clínicos)
// GET  ?action=get&agenda_id=X   → busca por agenda
// GET  ?action=get&id=X          → busca por id
// GET  ?action=historico&paciente_id=X
// POST  body JSON                → cria
// PATCH ?id=X  body JSON         → atualiza
// DELETE ?id=X                   → exclui (somente atendimento ainda não encerrado)

import {
  sb,
  validarSessao,
  exigirModulo,
  lerJson,
  idValido
} from './_seguranca.js';

// chave = nome da página sem .html
const MODULOS = ['atendimento'];

const RE_PACIENTE = /^[A-Za-z0-9_-]{1,40}$/;

// Campos controlados pelo servidor: o navegador não pode definir/alterar
const CAMPOS_PROIBIDOS = ['id', 'created_at'];

const falha = (res, status, erro) =>
  res.status(status).json({ sucesso: false, erro });

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  let sessao;

  try {
    sessao = await validarSessao(req);
  } catch {
    return res.status(401).json({ erro: 'Sessão inválida ou ausente.' });
  }

  if (!(await exigirModulo(sessao, MODULOS))) {
    return res.status(403).json({ sucesso: false, erro: 'Sem permissão para acessar atendimentos.' });
  }

  const { method } = req;
  const query = req.query || {};

  try {
    // ─────────────── GET ───────────────
    if (method === 'GET') {
      const action = String(query.action || '');

      if (action === 'get' && query.agenda_id !== undefined) {
        const agendaId = idValido(query.agenda_id);
        if (!agendaId) return res.status(400).json({ erro: 'agenda_id inválido.' });

        const { ok, data } = await sb(
          `atendimentos?agenda_id=eq.${agendaId}&order=created_at.desc&limit=1&select=*`
        );
        return res.status(200).json(ok ? (data && data[0]) || null : null);
      }

      if (action === 'get' && query.id !== undefined) {
        const id = idValido(query.id);
        if (!id) return res.status(400).json({ erro: 'id inválido.' });

        const { ok, data } = await sb(`atendimentos?id=eq.${id}&select=*`);
        return res.status(200).json(ok ? (data && data[0]) || null : null);
      }

      if (action === 'historico' && query.paciente_id !== undefined) {
        const pid = String(query.paciente_id);
        if (!RE_PACIENTE.test(pid)) return res.status(400).json({ erro: 'paciente_id inválido.' });

        const { ok, data } = await sb(
          `atendimentos?paciente_id=eq.${encodeURIComponent(pid)}&status=eq.ENCERRADO` +
          `&order=data_atendimento.desc,hora_inicio.desc&select=*`
        );
        return res.status(200).json(ok ? data || [] : []);
      }

      return res.status(400).json({ erro: 'Parâmetro action inválido.' });
    }

    // ─────────────── POST ───────────────
    if (method === 'POST') {
      const body = lerJson(req);
      if (!body) return falha(res, 400, 'Dados inválidos.');

      const agendaId = idValido(body.agenda_id);
      if (!agendaId) return falha(res, 400, 'agenda_id obrigatório.');

      CAMPOS_PROIBIDOS.forEach(c => delete body[c]);

      body.agenda_id = agendaId;
      body.created_at = new Date().toISOString(); // hora do servidor
      if (!body.hora_inicio) body.hora_inicio = new Date().toISOString();

      const { ok, data } = await sb('atendimentos', 'POST', body, { Prefer: 'return=representation' });

      if (!ok) return falha(res, 502, 'Não foi possível criar o atendimento.');

      const criado = Array.isArray(data) ? data[0] : data;
      return res.status(200).json({ sucesso: true, id: criado?.id, dados: criado });
    }

    // ─────────────── PATCH ───────────────
    if (method === 'PATCH') {
      const id = idValido(query.id);
      const body = lerJson(req);

      if (!id) return falha(res, 400, 'id obrigatório.');
      if (!body) return falha(res, 400, 'Dados inválidos.');

      CAMPOS_PROIBIDOS.forEach(c => delete body[c]);
      delete body.agenda_id; // o atendimento não muda de consulta

      if (!Object.keys(body).length) return falha(res, 400, 'Nada para atualizar.');

      if (body.status === 'ENCERRADO' && !body.hora_fim) {
        body.hora_fim = new Date().toISOString();
      }

      const { ok } = await sb(`atendimentos?id=eq.${id}`, 'PATCH', body, { Prefer: 'return=minimal' });

      return ok
        ? res.status(200).json({ sucesso: true })
        : falha(res, 502, 'Não foi possível atualizar o atendimento.');
    }

    // ─────────────── DELETE ───────────────
    if (method === 'DELETE') {
      const id = idValido(query.id);
      if (!id) return falha(res, 400, 'id obrigatório.');

      // Prontuário encerrado não pode ser apagado
      const atual = await sb(`atendimentos?id=eq.${id}&select=status&limit=1`);

      if (!atual.ok) return falha(res, 502, 'Erro ao consultar o atendimento.');

      if (Array.isArray(atual.data) && atual.data[0]?.status === 'ENCERRADO') {
        return falha(res, 409, 'Atendimento encerrado não pode ser excluído.');
      }

      const { ok } = await sb(`atendimentos?id=eq.${id}`, 'DELETE');

      return ok
        ? res.status(200).json({ sucesso: true })
        : falha(res, 502, 'Não foi possível excluir.');
    }

    return res.status(405).json({ erro: 'Método não permitido.' });

  } catch (error) {
    console.error('[api/atendimento] Erro:', error.message);
    return falha(res, 500, 'Erro interno ao processar o atendimento.');
  }
}
