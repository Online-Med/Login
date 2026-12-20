// api/agenda.js
import {
  sb,
  validarSessao,
  exigirModulo,
  lerJson,
  idValido
} from './_seguranca.js';

// chave = nome da página sem .html
const MODULOS_AGENDA = ['agenda', 'atendimento'];
const MODULOS_LISTAS = ['agenda', 'config_agenda', 'atendimento'];

const CAMPOS_AGENDA = [
  'id_profissional', 'data_agenda', 'hora_agenda', 'paciente_nome', 'paciente_id',
  'tipo', 'modalidade', 'status', 'primeira_consulta', 'telefone_whatsapp',
  'convenio', 'observacao', 'is_encaixe', 'is_bloqueado', 'hora_chegada', 'hora_atendido'
];

const STATUS = ['AGENDADO', 'AGUARDANDO', 'EM_ATENDIMENTO', 'ATENDIDO', 'FALTA', 'CANCELADO', 'BLOQUEADO'];
const TIPOS = ['PRIMEIRA_CONSULTA', 'CONSULTA', 'RETORNO', 'PROCEDIMENTO', 'BLOQUEIO'];
const MODALIDADES = ['PRESENCIAL', 'ONLINE'];

// A agenda só precisa destas chaves (as demais configurações NÃO devem sair daqui)
const CHAVES_CONFIG = ['horario_inicio_agenda', 'horario_fim_agenda', 'dias_agenda', 'tempo_agenda'];

const RE_DATA = /^\d{4}-\d{2}-\d{2}$/;
const RE_HORA = /^([01]\d|2[0-3]):[0-5]\d$/;

const falha = (res, status, erro) =>
  res.status(status).json({ sucesso: false, erro });

// Valida e filtra o corpo: só campos conhecidos, com tipo/valor conferidos
function limparAgenda(body) {
  const d = {};

  for (const campo of CAMPOS_AGENDA) {
    if (!Object.prototype.hasOwnProperty.call(body, campo)) continue;

    const v = body[campo];

    switch (campo) {
      case 'id_profissional': {
        const n = idValido(v);
        if (!n) return { erro: 'id_profissional inválido.' };
        d[campo] = n;
        break;
      }
      case 'data_agenda':
        if (!RE_DATA.test(String(v))) return { erro: 'Data inválida.' };
        d[campo] = String(v);
        break;
      case 'hora_agenda':
        if (!RE_HORA.test(String(v))) return { erro: 'Hora inválida.' };
        d[campo] = String(v);
        break;
      case 'status':
        if (!STATUS.includes(v)) return { erro: 'Status inválido.' };
        d[campo] = v;
        break;
      case 'tipo':
        if (!TIPOS.includes(v)) return { erro: 'Tipo inválido.' };
        d[campo] = v;
        break;
      case 'modalidade':
        if (!MODALIDADES.includes(v)) return { erro: 'Modalidade inválida.' };
        d[campo] = v;
        break;
      case 'primeira_consulta':
      case 'is_encaixe':
      case 'is_bloqueado':
        d[campo] = Boolean(v);
        break;
      case 'paciente_id':
        if (v === null || v === '' || v === undefined) d[campo] = null;
        else if (/^\d{1,15}$/.test(String(v))) d[campo] = v;
        else return { erro: 'paciente_id inválido.' };
        break;
      case 'hora_chegada':
      case 'hora_atendido':
        if (v === null) d[campo] = null;
        else if (!Number.isNaN(Date.parse(String(v)))) d[campo] = String(v);
        else return { erro: 'Data/hora inválida.' };
        break;
      case 'paciente_nome':
        d[campo] = String(v ?? '').slice(0, 120);
        break;
      case 'telefone_whatsapp':
        d[campo] = String(v ?? '').slice(0, 30);
        break;
      case 'convenio':
        d[campo] = String(v ?? '').slice(0, 80);
        break;
      case 'observacao':
        d[campo] = String(v ?? '').slice(0, 1000);
        break;
    }
  }

  return { dados: d };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  let sessao;

  try {
    sessao = await validarSessao(req);
  } catch {
    return res.status(401).json({ erro: 'Sessão inválida ou ausente.' });
  }

  const { method } = req;
  const query = req.query || {};

  try {
    // ─────────────── GET ───────────────
    if (method === 'GET') {
      const action = String(query.action || '');

      if (action === 'profissionais' || action === 'config') {
        if (!(await exigirModulo(sessao, MODULOS_LISTAS))) {
          return res.status(403).json({ erro: 'Sem permissão.' });
        }
      } else if (!(await exigirModulo(sessao, MODULOS_AGENDA))) {
        return res.status(403).json({ erro: 'Sem permissão.' });
      }

      if (action === 'profissionais') {
        const { ok, data } = await sb('usuarios?tem_agenda=eq.SIM&select=id_profissional,nome&order=nome');
        return res.status(200).json(ok ? data : []);
      }

      if (action === 'config') {
        const idp = idValido(query.id_profissional);
        if (!idp) return res.status(400).json({ erro: 'id_profissional inválido.' });

        const { ok, data } = await sb(
          `configuracoes?id_profissional=eq.${idp}&chave_config=in.(${CHAVES_CONFIG.join(',')})&select=chave_config,valor`
        );

        if (!ok) return res.status(200).json({});

        const cfg = {};
        (data || []).forEach(r => { cfg[r.chave_config] = r.valor; });
        return res.status(200).json(cfg);
      }

      if (action === 'dia') {
        const idp = idValido(query.id_profissional);
        const dia = String(query.data || '');

        if (!idp || !RE_DATA.test(dia)) {
          return res.status(400).json({ erro: 'Parâmetros inválidos.' });
        }

        const { ok, data } = await sb(
          `agenda?id_profissional=eq.${idp}&data_agenda=eq.${dia}&order=hora_agenda,is_encaixe&select=*`
        );
        return res.status(200).json(ok ? (data || []) : []);
      }

      if (action === 'buscar_pacientes') {
        const termo = String(query.termo || '').replace(/[*,()%\\]/g, ' ').trim().slice(0, 60);

        if (termo.length < 3) return res.status(200).json([]);

        const t = encodeURIComponent(termo);
        const { ok, data } = await sb(
          `pacientes?or=(Nome.ilike.*${t}*,Documento.ilike.*${t}*)&select=pcod,Nome,Documento,Celular,Telefone,Convenio&order=Nome&limit=10`
        );
        return res.status(200).json(ok ? (data || []) : []);
      }

      return res.status(400).json({ erro: 'Parâmetro action inválido.' });
    }

    // Demais métodos: precisam do módulo da agenda
    if (!(await exigirModulo(sessao, MODULOS_AGENDA))) {
      return falha(res, 403, 'Sem permissão para alterar a agenda.');
    }

    // ─────────────── POST ───────────────
    if (method === 'POST') {
      const body = lerJson(req);
      if (!body) return falha(res, 400, 'Dados inválidos.');

      if (body.action === 'bloquear_faixa') {
        const idp = idValido(body.id_profissional);
        const dataAg = String(body.data_agenda || '');
        const ini = String(body.hora_inicio || '');
        const fim = String(body.hora_fim || '');

        if (!idp || !RE_DATA.test(dataAg) || !RE_HORA.test(ini) || !RE_HORA.test(fim)) {
          return falha(res, 400, 'Dados do bloqueio inválidos.');
        }

        const parseMin = h => { const [hh, mm] = h.split(':'); return +hh * 60 + +mm; };
        const fmtH = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
        const inv = Math.min(120, Math.max(5, parseInt(body.intervalo, 10) || 15));
        const motivo = String(body.motivo || 'Horário bloqueado').slice(0, 200);

        const bloqueios = [];

        for (let m = parseMin(ini); m < parseMin(fim) && bloqueios.length < 200; m += inv) {
          bloqueios.push({
            id_profissional: idp,
            data_agenda: dataAg,
            hora_agenda: fmtH(m),
            paciente_nome: 'BLOQUEADO',
            tipo: 'BLOQUEIO',
            modalidade: 'PRESENCIAL',
            status: 'BLOQUEADO',
            primeira_consulta: false,
            is_encaixe: false,
            is_bloqueado: true,
            observacao: motivo
          });
        }

        if (!bloqueios.length) return falha(res, 400, 'Nenhum slot na faixa.');

        const { ok } = await sb('agenda', 'POST', bloqueios, { Prefer: 'return=minimal' });

        return ok
          ? res.status(200).json({ sucesso: true, quantidade: bloqueios.length })
          : falha(res, 502, 'Erro ao bloquear horários.');
      }

      const { dados, erro } = limparAgenda(body);
      if (erro) return falha(res, 400, erro);

      if (!dados.id_profissional || !dados.data_agenda || !dados.hora_agenda) {
        return falha(res, 400, 'Profissional, data e hora são obrigatórios.');
      }

      if (!dados.status) dados.status = 'AGENDADO';

      if (!dados.is_encaixe && !dados.is_bloqueado) {
        const { data: exist } = await sb(
          `agenda?id_profissional=eq.${dados.id_profissional}&data_agenda=eq.${dados.data_agenda}&hora_agenda=eq.${dados.hora_agenda}&is_encaixe=eq.false&is_bloqueado=eq.false&select=id`
        );

        if (exist && exist.length > 0) {
          return falha(res, 409, 'Horário já ocupado. Use Encaixe.');
        }
      }

      const { ok, data } = await sb('agenda', 'POST', dados, { Prefer: 'return=representation' });

      return ok
        ? res.status(200).json({ sucesso: true, dados: data })
        : falha(res, 502, 'Não foi possível criar o agendamento.');
    }

    // ─────────────── PATCH ───────────────
    if (method === 'PATCH') {
      const id = idValido(query.id);
      const body = lerJson(req);

      if (!id || !body) return falha(res, 400, 'Dados inválidos.');

      const { dados, erro } = limparAgenda(body);
      if (erro) return falha(res, 400, erro);

      if (!Object.keys(dados).length) return falha(res, 400, 'Nada para atualizar.');

      // id_profissional não muda por PATCH
      delete dados.id_profissional;

      if ((dados.hora_agenda || dados.data_agenda) && !dados.is_encaixe && !dados.is_bloqueado) {
        const { data: ag } = await sb(
          `agenda?id=eq.${id}&select=id_profissional,data_agenda,hora_agenda,is_encaixe,is_bloqueado`
        );

        if (ag && ag[0] && !ag[0].is_encaixe && !ag[0].is_bloqueado) {
          const novaHora = dados.hora_agenda || ag[0].hora_agenda;
          const novaData = dados.data_agenda || ag[0].data_agenda;

          const { data: conf } = await sb(
            `agenda?id_profissional=eq.${ag[0].id_profissional}&data_agenda=eq.${encodeURIComponent(novaData)}&hora_agenda=eq.${encodeURIComponent(novaHora)}&is_encaixe=eq.false&is_bloqueado=eq.false&id=neq.${id}&select=id`
          );

          if (conf && conf.length > 0) {
            return falha(res, 409, `Horário ${novaHora} já está ocupado.`);
          }
        }
      }

      const { ok } = await sb(`agenda?id=eq.${id}`, 'PATCH', dados, { Prefer: 'return=minimal' });

      return ok
        ? res.status(200).json({ sucesso: true })
        : falha(res, 502, 'Não foi possível atualizar.');
    }

    // ─────────────── DELETE ───────────────
    if (method === 'DELETE') {
      const id = idValido(query.id);
      if (!id) return falha(res, 400, 'ID inválido.');

      const { ok } = await sb(`agenda?id=eq.${id}`, 'DELETE');

      return ok
        ? res.status(200).json({ sucesso: true })
        : falha(res, 502, 'Não foi possível excluir.');
    }

    return res.status(405).json({ erro: 'Método não permitido.' });

  } catch (error) {
    console.error('[api/agenda] Erro:', error.message);
    return falha(res, 500, 'Erro interno ao processar a agenda.');
  }
}
