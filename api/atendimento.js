// api/atendimento.js   (PRONTUÁRIO — dados clínicos)
// GET  ?action=get&agenda_id=X   → busca por agenda
// GET  ?action=get&id=X          → busca por id
// GET  ?action=historico&paciente_id=X
// POST  body JSON                → cria
// PATCH ?id=X  body JSON         → atualiza
// DELETE ?id=X                   → exclui (somente atendimento ainda não encerrado)
// api/atendimento.js
import {
  sb,
  validarSessao,
  exigirModulo,
  lerJson,
  idValido
} from './_seguranca.js';

const MODULOS = ['atendimento', 'consultas', 'inserir_consultas', 'agenda'];
const RE_PACIENTE = /^[A-Za-z0-9_-]{1,40}$/;
const CAMPOS_PROIBIDOS = ['id', 'created_at'];

const limparTexto = (v, max = 80) =>
  String(v ?? '').replace(/[*,()%_\\]/g, ' ').trim().slice(0, max);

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

  const isAdmin = String(sessao.perfil || '').trim().toUpperCase() === 'ADMIN';
  if (!isAdmin && !(await exigirModulo(sessao, MODULOS))) {
    return res.status(403).json({ sucesso: false, erro: 'Sem permissão para acessar.' });
  }

  const { method } = req;
  const query = req.query || {};

  try {
    // ─────────────── GET ───────────────
    if (method === 'GET') {
      const action = String(query.action || '');


// --- Dentro de if (method === 'GET') ---
if (action === 'proxima_hora') {
  const dataDia = String(query.data || '').trim();
  const medId = idValido(query.medico);

  if (!/^\d{4}-\d{2}-\d{2}$/.test(dataDia) || !medId) {
    return res.status(200).json({ sucesso: true, hora: '11:00' });
  }

  const { ok, data } = await sb(
    `agenda?data_agenda=eq.${dataDia}&id_profissional=eq.${medId}&is_bloqueado=eq.false&select=hora_agenda`
  );

  if (!ok || !Array.isArray(data) || data.length === 0) {
    return res.status(200).json({ sucesso: true, hora: '11:00' });
  }

  // Converte "HH:MM" para minutos e acha o maior horário do dia
  let maxMin = null;
  for (const row of data) {
    const m = /^(\d{1,2}):(\d{2})/.exec(String(row.hora_agenda || '').trim());
    if (!m) continue;
    const totalMin = parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
    if (maxMin === null || totalMin > maxMin) maxMin = totalMin;
  }

  if (maxMin === null) {
    return res.status(200).json({ sucesso: true, hora: '11:00' });
  }

  const proxMin = Math.min(maxMin + 30, 23 * 60 + 59);
  const hh = String(Math.floor(proxMin / 60)).padStart(2, '0');
  const mm = String(proxMin % 60).padStart(2, '0');

  return res.status(200).json({ sucesso: true, hora: `${hh}:${mm}` });
}


      
      // --- LISTAR CONSULTAS (tabela agenda) ---
      if (action === 'consultas_lista') {
        const filtros = ['is_bloqueado=eq.false'];

        const paciente = limparTexto(query.paciente, 80);
        if (paciente) {
          if (/^\d+$/.test(paciente)) {
            const pid = idValido(paciente);
            if (pid) filtros.push(`paciente_id=eq.${pid}`);
          } else {
            filtros.push(`paciente_nome=ilike.*${encodeURIComponent(paciente)}*`);
          }
        }

        if (query.inicio && /^\d{4}-\d{2}-\d{2}$/.test(String(query.inicio))) {
          filtros.push(`data_agenda=gte.${query.inicio}`);
        }
        if (query.fim && /^\d{4}-\d{2}-\d{2}$/.test(String(query.fim))) {
          filtros.push(`data_agenda=lte.${query.fim}`);
        }
        if (query.medico) {
          const mid = idValido(query.medico);
          if (mid) filtros.push(`id_profissional=eq.${mid}`);
        }
        if (query.convenio) {
          const conv = limparTexto(query.convenio, 80);
          if (conv) filtros.push(`convenio=eq.${encodeURIComponent(conv)}`);
        }

        const path = `agenda?select=id,id_profissional,data_agenda,hora_agenda,paciente_id,paciente_nome,convenio,tipo,status,modalidade,observacao&${filtros.join('&')}&order=data_agenda.desc,hora_agenda.asc&limit=200`;
        const { ok, data } = await sb(path);

        if (!ok) return falha(res, 502, 'Erro ao buscar consultas.');
        return res.status(200).json({ sucesso: true, dados: Array.isArray(data) ? data : [] });
      }

      // --- ROTAS ORIGINAIS DE ATENDIMENTO ---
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

      // --- mostar o default para o horario
let agendaId = idValido(body.agenda_id);
if (!agendaId) {
  const rMax = await sb('atendimentos?select=agenda_id&order=agenda_id.desc&limit=1');
  const atualMax = rMax.ok && Array.isArray(rMax.data) && rMax.data[0]
    ? parseInt(rMax.data[0].agenda_id, 10) || 0
    : 0;
  agendaId = atualMax + 1;
}
body.agenda_id = agendaId;


      // --- CRIAR CONSULTA NA AGENDA ---
      if (String(query.action || body.action || '') === 'consultas_criar') {
        const idProfissional = idValido(body.id_profissional);
        const dataAgenda = String(body.data_agenda || '').trim();
        const horaAgenda = String(body.hora_agenda || '').trim();
        const pacienteNome = limparTexto(body.paciente_nome, 140);
        const convenio = limparTexto(body.convenio, 80);

        if (!idProfissional || !dataAgenda || !horaAgenda || !pacienteNome || !convenio) {
          return falha(res, 400, 'Preencha data, hora, médico, paciente e convênio.');
        }

        const registro = {
          id_profissional: idProfissional,
          data_agenda: dataAgenda,
          hora_agenda: horaAgenda,
          paciente_id: body.paciente_id ? idValido(body.paciente_id) : null,
          paciente_nome: pacienteNome,
          telefone_whatsapp: body.telefone_whatsapp ? limparTexto(body.telefone_whatsapp, 40) : null,
          convenio,
          tipo: limparTexto(body.tipo || 'CONSULTA', 30) || 'CONSULTA',
          modalidade: limparTexto(body.modalidade || 'PRESENCIAL', 30) || 'PRESENCIAL',
          status: limparTexto(body.status || 'ATENDIDO', 30) || 'ATENDIDO',
          primeira_consulta: Boolean(body.primeira_consulta),
          is_encaixe: Boolean(body.is_encaixe),
          is_bloqueado: false,
          observacao: body.observacao ? String(body.observacao).trim().slice(0, 1000) : null
        };

        const { ok, data } = await sb('agenda', 'POST', registro, { Prefer: 'return=representation' });
        if (!ok) return falha(res, 502, 'Erro ao salvar consulta na agenda.');

        const criado = Array.isArray(data) ? data[0] : data;
        return res.status(200).json({ sucesso: true, id: criado?.id, dados: criado });
      }

      // --- ROTA ORIGINAL DE ATENDIMENTO ---
      const agendaId = idValido(body.agenda_id);
      if (!agendaId) return falha(res, 400, 'agenda_id obrigatório.');

      CAMPOS_PROIBIDOS.forEach(c => delete body[c]);

      body.agenda_id = agendaId;
      body.created_at = new Date().toISOString();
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

      // --- ATUALIZAR CONSULTA NA AGENDA ---
      if (String(query.action || body.action || '') === 'consultas_atualizar') {
        const atualizacao = {};
        if (body.data_agenda) atualizacao.data_agenda = String(body.data_agenda).trim();
        if (body.hora_agenda) atualizacao.hora_agenda = String(body.hora_agenda).trim();
        if (body.id_profissional) {
          const mid = idValido(body.id_profissional);
          if (mid) atualizacao.id_profissional = mid;
        }
        if (body.paciente_nome !== undefined) atualizacao.paciente_nome = limparTexto(body.paciente_nome, 140);
        if (body.convenio !== undefined) atualizacao.convenio = limparTexto(body.convenio, 80);
        if (body.tipo !== undefined) atualizacao.tipo = limparTexto(body.tipo, 30);
        if (body.status !== undefined) atualizacao.status = limparTexto(body.status, 30);
        if (body.modalidade !== undefined) atualizacao.modalidade = limparTexto(body.modalidade, 30);
        if (body.observacao !== undefined) {
          atualizacao.observacao = body.observacao ? String(body.observacao).trim().slice(0, 1000) : null;
        }

        if (!Object.keys(atualizacao).length) return falha(res, 400, 'Nada para atualizar.');

        const { ok } = await sb(`agenda?id=eq.${id}`, 'PATCH', atualizacao, { Prefer: 'return=minimal' });
        return ok
          ? res.status(200).json({ sucesso: true })
          : falha(res, 502, 'Erro ao atualizar consulta.');
      }

      // --- ROTA ORIGINAL DE ATENDIMENTO ---
      CAMPOS_PROIBIDOS.forEach(c => delete body[c]);
      delete body.agenda_id;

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
    return falha(res, 500, 'Erro interno ao processar.');
  }
}
