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

async function proximoAgendaId() {
  const rMax = await sb('atendimentos?select=agenda_id&order=agenda_id.desc&limit=1');
  const atualMax = rMax.ok && Array.isArray(rMax.data) && rMax.data[0]
    ? parseInt(rMax.data[0].agenda_id, 10) || 0
    : 0;
  return atualMax + 1;
}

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

      if (action === 'get' && query.agenda_id !== undefined) {
        const agendaIdParam = idValido(query.agenda_id);
        if (!agendaIdParam) return res.status(400).json({ erro: 'agenda_id inválido.' });

        const { ok, data } = await sb(
          `atendimentos?agenda_id=eq.${agendaIdParam}&order=created_at.desc&limit=1&select=*`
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

      const acaoPost = String(query.action || body.action || '');

      if (acaoPost === 'consultas_criar') {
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

      CAMPOS_PROIBIDOS.forEach(c => delete body[c]);

      const agendaIdFinal = idValido(body.agenda_id) || (await proximoAgendaId());
      body.agenda_id = agendaIdFinal;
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

      if (String(query.action || '') === 'consultas_excluir') {
        const { ok } = await sb(`agenda?id=eq.${id}`, 'DELETE');
        return ok
          ? res.status(200).json({ sucesso: true })
          : falha(res, 502, 'Não foi possível excluir a consulta.');
      }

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
```[cite: 36]

---

### 2. Página completa (`consultas.html`)

```html
<style>
  @media print {
    @page {
      size: portrait;
      margin: 10mm;
    }
    body * {
      visibility: hidden;
    }
    #areaImpressao,
    #areaImpressao * {
      visibility: visible;
    }
    #areaImpressao {
      position: absolute !important;
      left: 0 !important;
      top: 0 !important;
      width: 100% !important;
      max-width: 100% !important;
      margin: 0 !important;
      padding: 0 !important;
    }
    #areaImpressao .card {
      border: none !important;
      box-shadow: none !important;
    }
    #areaImpressao .table-responsive {
      overflow: visible !important;
    }
    #areaImpressao table {
      width: 100% !important;
      table-layout: fixed !important;
      font-size: 9pt !important;
    }
    #areaImpressao th,
    #areaImpressao td {
      padding: 4px 5px !important;
      word-wrap: break-word !important;
      overflow-wrap: break-word !important;
    }
    #areaImpressao .text-truncate {
      white-space: normal !important;
      max-width: none !important;
    }
    .no-print {
      display: none !important;
    }
  }
</style>

<div class="container-fluid px-0" id="areaImpressao">
  <div class="card shadow-sm border-0 mb-3 no-print">
    <div class="card-header bg-primary text-white d-flex justify-content-between align-items-center flex-wrap gap-2">
      <h5 class="mb-0"><i class="bi bi-calendar3 me-2"></i>Consultas</h5>
      <div class="d-flex gap-2">
        <button type="button" class="btn btn-sm btn-light" id="btnImprimir">
          <i class="bi bi-printer me-1"></i>Imprimir
        </button>
        <button type="button" class="btn btn-sm btn-success" id="btnNovaConsulta">
          <i class="bi bi-plus-lg me-1"></i>Nova Consulta
        </button>
      </div>
    </div>

    <div class="card-body">
      <form id="formFiltroCons" class="row g-2 align-items-end">
        <div class="col-md-3 position-relative">
          <label class="form-label mb-1">Paciente (Nome ou pcod)</label>
          <input type="text" id="f_paciente" class="form-control form-control-sm" placeholder="Nome ou pcod..." autocomplete="off">
          <div id="sug_paciente_filtro" class="list-group position-absolute w-100 shadow-sm" style="z-index: 1050; max-height: 200px; overflow-y: auto;"></div>
        </div>
        <div class="col-md-2">
          <label class="form-label mb-1">Data Início</label>
          <input type="date" id="f_inicio" class="form-control form-control-sm">
        </div>
        <div class="col-md-2">
          <label class="form-label mb-1">Data Fim</label>
          <input type="date" id="f_fim" class="form-control form-control-sm">
        </div>
        <div class="col-md-2">
          <label class="form-label mb-1">Médico</label>
          <select id="f_medico" class="form-select form-select-sm">
            <option value="">Todos</option>
          </select>
        </div>
        <div class="col-md-2">
          <label class="form-label mb-1">Convênio</label>
          <select id="f_convenio" class="form-select form-select-sm">
            <option value="">Todos</option>
          </select>
        </div>
        <div class="col-md-1 d-grid">
          <button type="submit" class="btn btn-sm btn-primary" title="Buscar">
            <i class="bi bi-search"></i>
          </button>
        </div>
      </form>
    </div>
  </div>

  <div class="card shadow-sm border-0">
    <div class="card-header bg-white d-none d-print-block border-bottom pb-2 mb-1">
      <div class="d-flex justify-content-between align-items-baseline">
        <span class="fw-bold fs-5">Online-Med</span>
        <span class="fw-semibold fs-6">Controle de consultas</span>
      </div>
      <div class="small text-muted mt-1" id="resumoImpressao"></div>
    </div>
    <div class="card-body p-0">
      <div class="table-responsive">
        <table class="table table-hover table-striped mb-0 align-middle">
          <thead class="table-light">
            <tr>
              <th style="width: 5%;">#</th>
              <th style="width: 11%;">Data</th>
              <th style="width: 7%;">Hora</th>
              <th style="width: 22%;">Paciente</th>
              <th style="width: 16%;">Médico</th>
              <th style="width: 12%;">Convênio</th>
              <th style="width: 9%;">Tipo</th>
              <th style="width: 11%;">Status</th>
              <th style="width: 8%;">Obs.</th>
              <th class="text-end no-print" style="width: 9%;">Ações</th>
            </tr>
          </thead>
          <tbody id="tbodyConsultas">
            <tr><td colspan="10" class="text-center py-4 text-muted">Carregando...</td></tr>
          </tbody>
        </table>
      </div>
    </div>
    <div class="card-footer bg-white text-muted small d-flex justify-content-between">
      <span id="totalConsultas">0 registros</span>
      <span class="no-print">Dica: busque por nome ou pcod para ver todo o histórico da paciente.</span>
    </div>
  </div>
</div>

<!-- Modal Edição -->
<div class="modal fade" id="modalEditarCons" tabindex="-1">
  <div class="modal-dialog modal-lg">
    <div class="modal-content">
      <form id="formEditarCons">
        <div class="modal-header">
          <h5 class="modal-title">Editar Consulta</h5>
          <button type="button" class="btn-close" data-bs-dismiss="modal"></button>
        </div>
        <div class="modal-body row g-3">
          <input type="hidden" id="ed_id">
          <div class="col-md-4">
            <label class="form-label">Data</label>
            <input type="date" id="ed_data" class="form-control" required>
          </div>
          <div class="col-md-3">
            <label class="form-label">Hora</label>
            <input type="time" id="ed_hora" class="form-control" required>
          </div>
          <div class="col-md-5">
            <label class="form-label">Médico</label>
            <select id="ed_medico" class="form-select" required></select>
          </div>
          <div class="col-md-6">
            <label class="form-label">Paciente</label>
            <input type="text" id="ed_paciente" class="form-control" required>
          </div>
          <div class="col-md-6">
            <label class="form-label">Convênio</label>
            <select id="ed_convenio" class="form-select"></select>
          </div>
          <div class="col-md-4">
            <label class="form-label">Tipo</label>
            <select id="ed_tipo" class="form-select">
              <option value="CONSULTA">CONSULTA</option>
              <option value="RETORNO">RETORNO</option>
              <option value="EXAME">EXAME</option>
              <option value="PROCEDIMENTO">PROCEDIMENTO</option>
            </select>
          </div>
          <div class="col-md-4">
            <label class="form-label">Status</label>
            <select id="ed_status" class="form-select">
              <option value="ATENDIDO">ATENDIDO</option>
              <option value="AGUARDANDO">AGUARDANDO</option>
              <option value="CONFIRMADO">CONFIRMADO</option>
              <option value="FALTOU">FALTOU</option>
              <option value="CANCELADO">CANCELADO</option>
            </select>
          </div>
          <div class="col-md-4">
            <label class="form-label">Modalidade</label>
            <select id="ed_modalidade" class="form-select">
              <option value="PRESENCIAL">PRESENCIAL</option>
              <option value="ONLINE">ONLINE</option>
            </select>
          </div>
          <div class="col-12">
            <label class="form-label">Observação</label>
            <textarea id="ed_obs" class="form-control" rows="2"></textarea>
          </div>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-secondary" data-bs-dismiss="modal">Cancelar</button>
          <button type="submit" class="btn btn-primary">Salvar Alterações</button>
        </div>
      </form>
    </div>
  </div>
</div>

<script>
(() => {
  let mapaMedicos = {};
  let consultasCache = [];
  let modalEd;

  const hojeLocal = () => {
    const d = new Date();
    const off = d.getTimezoneOffset();
    return new Date(d.getTime() - off * 60000).toISOString().split('T')[0];
  };

  const fmtData = (iso) => {
    if (!iso) return '';
    const [a, m, d] = String(iso).split('-');
    return `${d}/${m}/${a}`;
  };

  const normalizarHora = (h) => {
    const m = /^(\d{1,2}):(\d{2})/.exec(String(h || '').trim());
    if (!m) return '00:00';
    return `${m[1].padStart(2, '0')}:${m[2]}`;
  };

  const ordenarCronologico = (lista) => {
    return [...lista].sort((a, b) => {
      const da = String(a.data_agenda || '');
      const db = String(b.data_agenda || '');
      if (da !== db) return da.localeCompare(db);

      const ha = normalizarHora(a.hora_agenda);
      const hb = normalizarHora(b.hora_agenda);
      if (ha !== hb) return ha.localeCompare(hb);

      return (Number(a.id) || 0) - (Number(b.id) || 0);
    });
  };

  async function apiFetch(url, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (options.body && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
    const resp = await fetch(url, { credentials: 'include', ...options, headers });
    const json = await resp.json().catch(() => ({}));
    if (!resp.ok || json.sucesso === false) {
      throw new Error(json.erro || `Erro HTTP ${resp.status}`);
    }
    return json;
  }

  document.getElementById('btnNovaConsulta').addEventListener('click', () => {
    if (typeof window.carregarPagina === 'function') {
      window.carregarPagina('inserir_consultas.html');
    } else if (typeof window.carregarConteudo === 'function') {
      window.carregarConteudo('inserir_consultas.html');
    } else {
      window.location.href = 'inserir_consultas.html';
    }
  });

  document.getElementById('btnImprimir').addEventListener('click', () => {
    const pac = document.getElementById('f_paciente').value.trim();
    const inicio = document.getElementById('f_inicio').value;
    const fim = document.getElementById('f_fim').value;
    const partes = [];
    if (pac) partes.push(`Paciente: ${pac}`);
    if (inicio || fim) partes.push(`Período: ${inicio ? fmtData(inicio) : '...'} a ${fim ? fmtData(fim) : '...'}`);
    document.getElementById('resumoImpressao').textContent =
      partes.length ? partes.join(' | ') : 'Todos os registros exibidos';
    window.print();
  });

  let timerSug;
  const inpPac = document.getElementById('f_paciente');
  const boxSug = document.getElementById('sug_paciente_filtro');

  inpPac.addEventListener('input', () => {
    clearTimeout(timerSug);
    const termo = inpPac.value.trim();
    if (!termo || (!/^\d+$/.test(termo) && termo.length < 3)) {
      boxSug.innerHTML = '';
      return;
    }
    timerSug = setTimeout(async () => {
      try {
        const res = await apiFetch(`/api/pacientes?nome=${encodeURIComponent(termo)}`);
        const items = res.dados || [];
        boxSug.innerHTML = items.map(p => `
          <button type="button" class="list-group-item list-group-item-action py-1 small" data-pcod="${p.pcod}" data-nome="${(p.Nome || '').replace(/"/g, '&quot;')}">
            <strong>${p.Nome}</strong> <span class="text-muted">(pcod: ${p.pcod})</span>
          </button>
        `).join('');
        boxSug.querySelectorAll('button').forEach(btn => {
          btn.addEventListener('click', () => {
            inpPac.value = String(btn.dataset.pcod);
            document.getElementById('f_inicio').value = '';
            document.getElementById('f_fim').value = '';
            boxSug.innerHTML = '';
            carregarConsultas();
          });
        });
      } catch (_) {
        boxSug.innerHTML = '';
      }
    }, 350);
  });

  document.addEventListener('click', (e) => {
    if (!inpPac.contains(e.target) && !boxSug.contains(e.target)) {
      boxSug.innerHTML = '';
    }
  });

  async function carregarFiltros() {
    try {
      const resMed = await apiFetch('/api/usuarios?perfil=MEDICO');
      const medicos = resMed.dados || [];
      const optsMed = medicos.map(m => {
        mapaMedicos[m.id_profissional] = m.nome;
        return `<option value="${m.id_profissional}">${m.nome}</option>`;
      }).join('');
      document.getElementById('f_medico').innerHTML = '<option value="">Todos</option>' + optsMed;
      document.getElementById('ed_medico').innerHTML = optsMed;
    } catch (_) {}

    try {
      const resConv = await apiFetch('/api/convenios');
      const convenios = resConv.dados || [];
      const optsConv = convenios.map(c => `<option value="${c.CONVENIO}">${c.CONVENIO}</option>`).join('');
      document.getElementById('f_convenio').innerHTML = '<option value="">Todos</option>' + optsConv;
      document.getElementById('ed_convenio').innerHTML = '<option value="">Selecione...</option>' + optsConv;
    } catch (_) {}
  }

  async function carregarConsultas() {
    const tbody = document.getElementById('tbodyConsultas');
    tbody.innerHTML = '<tr><td colspan="10" class="text-center py-4 text-muted">Carregando...</td></tr>';

    const params = new URLSearchParams();
    params.set('action', 'consultas_lista');

    const pac = inpPac.value.trim();
    const inicio = document.getElementById('f_inicio').value;
    const fim = document.getElementById('f_fim').value;
    const med = document.getElementById('f_medico').value;
    const conv = document.getElementById('f_convenio').value;

    if (pac) params.set('paciente', pac);
    if (inicio) params.set('inicio', inicio);
    if (fim) params.set('fim', fim);
    if (med) params.set('medico', med);
    if (conv) params.set('convenio', conv);

    try {
      const res = await apiFetch(`/api/atendimento?${params.toString()}`);
      const bruta = Array.isArray(res.dados) ? res.dados : [];

      const cronologica = ordenarCronologico(bruta).map((item, idx) => ({
        ...item,
        numeroOrdem: idx + 1
      }));

      consultasCache = [...cronologica].reverse();
      document.getElementById('totalConsultas').textContent = `${consultasCache.length} registro(s)`;

      if (!consultasCache.length) {
        tbody.innerHTML = '<tr><td colspan="10" class="text-center py-4 text-muted">Nenhuma consulta encontrada.</td></tr>';
        return;
      }

      tbody.innerHTML = consultasCache.map(c => `
        <tr>
          <td class="fw-semibold text-muted">${c.numeroOrdem}</td>
          <td>${fmtData(c.data_agenda)}</td>
          <td>${c.hora_agenda || ''}</td>
          <td>${c.paciente_nome || ''} ${c.paciente_id ? `<small class="text-muted">(#${c.paciente_id})</small>` : ''}</td>
          <td>${mapaMedicos[c.id_profissional] || c.id_profissional || ''}</td>
          <td>${c.convenio || ''}</td>
          <td>${c.tipo || ''}</td>
          <td><span class="badge bg-secondary">${c.status || ''}</span></td>
          <td class="text-truncate" style="max-width: 150px;" title="${(c.observacao || '').replace(/"/g, '&quot;')}">${c.observacao || ''}</td>
          <td class="text-end no-print text-nowrap">
            <button type="button" class="btn btn-sm btn-outline-primary btn-editar-cons me-1" data-id="${c.id}" title="Editar">
              <i class="bi bi-pencil"></i>
            </button>
            <button type="button" class="btn btn-sm btn-outline-danger btn-excluir-cons" data-id="${c.id}" title="Excluir">
              <i class="bi bi-trash"></i>
            </button>
          </td>
        </tr>
      `).join('');

      tbody.querySelectorAll('.btn-editar-cons').forEach(btn => {
        btn.addEventListener('click', () => abrirEdicao(Number(btn.dataset.id)));
      });

      tbody.querySelectorAll('.btn-excluir-cons').forEach(btn => {
        btn.addEventListener('click', () => excluirConsulta(Number(btn.dataset.id)));
      });
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="10" class="text-danger text-center py-3">Erro ao carregar: ${err.message}</td></tr>`;
    }
  }

  function abrirEdicao(id) {
    const c = consultasCache.find(item => item.id === id);
    if (!c) return;
    document.getElementById('ed_id').value = c.id;
    document.getElementById('ed_data').value = c.data_agenda || '';
    document.getElementById('ed_hora').value = c.hora_agenda || '';
    document.getElementById('ed_medico').value = c.id_profissional || '';
    document.getElementById('ed_paciente').value = c.paciente_nome || '';
    document.getElementById('ed_convenio').value = c.convenio || '';
    document.getElementById('ed_tipo').value = c.tipo || 'CONSULTA';
    document.getElementById('ed_status').value = c.status || 'ATENDIDO';
    document.getElementById('ed_modalidade').value = c.modalidade || 'PRESENCIAL';
    document.getElementById('ed_obs').value = c.observacao || '';

    if (window.bootstrap && window.bootstrap.Modal) {
      modalEd = new window.bootstrap.Modal(document.getElementById('modalEditarCons'));
      modalEd.show();
    }
  }

  async function excluirConsulta(id) {
    const c = consultasCache.find(item => item.id === id);
    const desc = c ? `${c.paciente_nome || 'Consulta'} (${fmtData(c.data_agenda)} ${c.hora_agenda || ''})` : `#${id}`;

    const confirmou = window.Swal
      ? (await Swal.fire({
          icon: 'warning',
          title: 'Excluir consulta?',
          text: `Deseja excluir ${desc}?`,
          showCancelButton: true,
          confirmButtonText: 'Sim, excluir',
          cancelButtonText: 'Cancelar'
        })).isConfirmed
      : window.confirm(`Deseja realmente excluir ${desc}?`);

    if (!confirmou) return;

    try {
      await apiFetch(`/api/atendimento?action=consultas_excluir&id=${id}`, {
        method: 'DELETE'
      });
      await carregarConsultas();
    } catch (err) {
      alert('Erro ao excluir consulta: ' + err.message);
    }
  }

  document.getElementById('formFiltroCons').addEventListener('submit', (e) => {
    e.preventDefault();
    carregarConsultas();
  });

  document.getElementById('formEditarCons').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = Number(document.getElementById('ed_id').value);
    try {
      await apiFetch(`/api/atendimento?action=consultas_atualizar&id=${id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          action: 'consultas_atualizar',
          data_agenda: document.getElementById('ed_data').value,
          hora_agenda: document.getElementById('ed_hora').value,
          id_profissional: Number(document.getElementById('ed_medico').value),
          paciente_nome: document.getElementById('ed_paciente').value.trim(),
          convenio: document.getElementById('ed_convenio').value,
          tipo: document.getElementById('ed_tipo').value,
          status: document.getElementById('ed_status').value,
          modalidade: document.getElementById('ed_modalidade').value,
          observacao: document.getElementById('ed_obs').value.trim() || null
        })
      });
      if (modalEd) modalEd.hide();
      carregarConsultas();
    } catch (err) {
      alert('Erro ao salvar alterações: ' + err.message);
    }
  });

  const hoje = hojeLocal();
  document.getElementById('f_inicio').value = hoje;
  document.getElementById('f_fim').value = hoje;

  (async () => {
    await carregarFiltros();
    await carregarConsultas();
  })();
})();
</script>
