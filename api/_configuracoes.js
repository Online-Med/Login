// api/_configuracoes.js (chamado pelo roteador api/configuracoes.js)
import {
  SUPABASE_URL,
  SERVICE_KEY,
  sb,
  validarSessao,
  exigirModulo,
  lerJson,
  idValido
} from './_seguranca.js';

// Valores padrão para a agenda, usados caso o profissional ainda não tenha configurado
const DEFAULTS = {
  horario_inicio_agenda: '08:00',
  horario_fim_agenda:    '18:00',
  dias_agenda:           'SEG:TER:QUA:QUI:SEX',
  tempo_agenda:          '30'
};

const DIA = '(SEG|TER|QUA|QUI|SEX|SAB|DOM)';
const VALIDADORES = {
  horario_inicio_agenda: v => /^([01]\d|2[0-3]):[0-5]\d$/.test(v),
  horario_fim_agenda:    v => /^([01]\d|2[0-3]):[0-5]\d$/.test(v),
  dias_agenda:           v => new RegExp(`^${DIA}(:${DIA})*$`).test(v),
  tempo_agenda:          v => /^\d{1,3}$/.test(v) && Number(v) >= 5 && Number(v) <= 240
};

// ⚠️ AJUSTE: chave do módulo que libera a tela de Hospitais na Central de Acessos
// (é o nome da página sem .html, ex.: hospitais.html -> 'hospitais')
const MODULO_HOSPITAIS = 'hospitais';

const TIPOS_PERMITIDOS = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
]);

const TAMANHO_MAX_BYTES = 3 * 1024 * 1024; // Vercel limita o corpo da requisição a ~4,5 MB

const erroJson = (res, status, erro) =>
  res.status(status).json({ sucesso: false, erro });

function nomeArquivoSeguro(nome) {
  const limpo = String(nome || 'arquivo')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^\.+/, '')
    .slice(-80);

  return limpo || 'arquivo';
}

const headersStorage = tipo => ({
  apikey: SERVICE_KEY,
  Authorization: `Bearer ${SERVICE_KEY}`,
  ...(tipo ? { 'Content-Type': tipo } : {})
});

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  // --- SEGURANÇA ---
  let sessao;

  try {
    sessao = await validarSessao(req);
  } catch {
    return erroJson(res, 401, 'Sessão inválida ou ausente.');
  }

  const { method } = req;
  const query = req.query || {};
  const action = String(query.action || '').toLowerCase();
  const isAdmin = String(sessao.perfil || '').trim().toUpperCase() === 'ADMIN';

  const podeEditarHospitais = () => exigirModulo(sessao, MODULO_HOSPITAIS);

  try {
    // ---------------------------------------------------------
    // SEÇÃO: HOSPITAIS (CRUD) - leitura para logados, escrita por permissão
    // ---------------------------------------------------------
    if (action === 'hospitais') {
      if (method === 'GET') {
        const colunas = 'select=*,contatos,telefones,endereco,created_at,updated_at';
        let path;

        if (query.id !== undefined) {
          const id = idValido(query.id);
          if (!id) return erroJson(res, 400, 'ID inválido.');
          path = `hospitais?id=eq.${id}&${colunas}`;
        } else {
          path = `hospitais?${colunas}&order=nome.asc`;
        }

        const { ok, status, data } = await sb(path);

        if (!ok) return erroJson(res, status || 500, 'Erro ao consultar hospitais');

        const hospitals = data || [];

        if (hospitals.length > 0) {
          const ids = hospitals
            .map(h => Number(h.id))
            .filter(Number.isSafeInteger);

          const { ok: ok2, data: attachments } = await sb(
            `hospitais_attachments?hospital_id=in.(${ids.join(',')})&select=id,hospital_id,titulo_item,nome,url,content_type,size,created_at&order=created_at.asc`
          );

          const atts = ok2 && attachments ? attachments : [];
          const map = {};

          atts.forEach(a => {
            if (!map[a.hospital_id]) map[a.hospital_id] = [];
            map[a.hospital_id].push(a);
          });

          hospitals.forEach(h => {
            h.anexos = map[h.id] || [];

            if (typeof h.contatos === 'string') {
              try { h.contatos = JSON.parse(h.contatos); } catch { h.contatos = []; }
            } else if (!h.contatos) {
              h.contatos = [];
            }
          });
        }

        return res.status(200).json({ sucesso: true, dados: hospitals });
      }

      if (!(await podeEditarHospitais())) {
        return erroJson(res, 403, 'Sem permissão para alterar hospitais.');
      }

      if (method === 'POST') {
        const body = lerJson(req);

        if (!body || !body.nome) return erroJson(res, 400, 'Campo nome obrigatório');

        const payload = {
          nome: String(body.nome).trim(),
          telefones: body.telefones || '',
          endereco: body.endereco || '',
          contatos: body.contatos || []
        };

        const { ok, data } = await sb('hospitais', 'POST', payload, { Prefer: 'return=representation' });

        return res.status(ok ? 200 : 502).json({
          sucesso: ok,
          id: data?.[0]?.id,
          dados: data,
          ...(ok ? {} : { erro: 'Erro ao gravar hospital' })
        });
      }

      if (method === 'PATCH') {
        const id = idValido(query.id);
        const body = lerJson(req);

        if (!id || !body) return erroJson(res, 400, 'Dados inválidos.');

        const allowed = {};
        if ('nome' in body) allowed.nome = String(body.nome || '').trim();
        if ('telefones' in body) allowed.telefones = body.telefones || '';
        if ('endereco' in body) allowed.endereco = body.endereco || '';
        if ('contatos' in body) allowed.contatos = body.contatos || [];

        if (!Object.keys(allowed).length) return erroJson(res, 400, 'Nada para atualizar.');

        const { ok } = await sb(`hospitais?id=eq.${id}`, 'PATCH', allowed);
        return res.status(ok ? 200 : 502).json({ sucesso: ok });
      }

      if (method === 'DELETE') {
        const id = idValido(query.id);
        if (!id) return erroJson(res, 400, 'ID inválido.');

        const { ok } = await sb(`hospitais?id=eq.${id}`, 'DELETE');
        return res.status(ok ? 200 : 502).json({ sucesso: ok });
      }
    }

    // ---------------------------------------------------------
    // SEÇÃO: ANEXOS (UPLOAD / EXCLUSÃO / EDIÇÃO)
    // ---------------------------------------------------------
    else if (action === 'upload_anexo') {
      if (!(await podeEditarHospitais())) {
        return erroJson(res, 403, 'Sem permissão para enviar anexos.');
      }

      const body = lerJson(req);
      const hospitalId = idValido(body?.hospital_id);
      const tipo = String(body?.tipo_arquivo || '').toLowerCase();

      if (!hospitalId || typeof body?.arquivo_base64 !== 'string' || !body.arquivo_base64) {
        return erroJson(res, 400, 'Dados do anexo inválidos.');
      }

      if (!TIPOS_PERMITIDOS.has(tipo)) {
        return erroJson(res, 400, 'Tipo de arquivo não permitido (use PDF, imagem ou Word).');
      }

      const buffer = Buffer.from(body.arquivo_base64, 'base64');

      if (!buffer.length || buffer.length > TAMANHO_MAX_BYTES) {
        return erroJson(res, 400, 'Arquivo vazio ou maior que 3 MB.');
      }

      const nomeOriginal = String(body.nome_arquivo || 'arquivo').slice(0, 120);
      const storagePath = `${hospitalId}/${Date.now()}_${nomeArquivoSeguro(nomeOriginal)}`;

      const up = await fetch(
        `${SUPABASE_URL}/storage/v1/object/hospitais/${storagePath}`,
        { method: 'POST', body: buffer, headers: headersStorage(tipo) }
      );

      if (!up.ok) {
        console.error('[configuracoes] storage upload', up.status);
        return erroJson(res, 502, 'Erro ao enviar o arquivo.');
      }

      const publicUrl = `${SUPABASE_URL}/storage/v1/object/public/hospitais/${storagePath}`;

      const { ok } = await sb('hospitais_attachments', 'POST', {
        hospital_id: hospitalId,
        titulo_item: String(body.titulo_item || nomeOriginal).slice(0, 160),
        nome: nomeOriginal,
        url: publicUrl,
        content_type: tipo,
        size: buffer.length
      });

      if (!ok) {
        await fetch(`${SUPABASE_URL}/storage/v1/object/hospitais/${storagePath}`, {
          method: 'DELETE',
          headers: headersStorage()
        });
        return erroJson(res, 502, 'Erro ao registrar o anexo.');
      }

      return res.status(200).json({ sucesso: true });
    }

    else if (action === 'excluir_anexo') {
      if (!(await podeEditarHospitais())) {
        return erroJson(res, 403, 'Sem permissão para excluir anexos.');
      }

      const id = idValido(query.id);
      if (!id) return erroJson(res, 400, 'ID inválido.');

      const { data: anexo } = await sb(`hospitais_attachments?id=eq.${id}&select=url`);

      if (anexo?.[0]?.url) {
        const path = String(anexo[0].url).split('/public/hospitais/')[1];

        if (path && !path.includes('..')) {
          await fetch(`${SUPABASE_URL}/storage/v1/object/hospitais/${path}`, {
            method: 'DELETE',
            headers: headersStorage()
          });
        }
      }

      const { ok } = await sb(`hospitais_attachments?id=eq.${id}`, 'DELETE');
      return res.status(ok ? 200 : 502).json({ sucesso: ok });
    }

    else if (action === 'editar_anexo') {
      if (!(await podeEditarHospitais())) {
        return erroJson(res, 403, 'Sem permissão para editar anexos.');
      }

      const id = idValido(query.id);
      const body = lerJson(req);

      if (!id || !body) return erroJson(res, 400, 'Dados inválidos.');

      const { ok } = await sb(`hospitais_attachments?id=eq.${id}`, 'PATCH', {
        titulo_item: String(body.titulo_item || '').slice(0, 160)
      });

      return res.status(ok ? 200 : 502).json({ sucesso: ok });
    }

    // ---------------------------------------------------------
    // SEÇÃO: CID E CONFIGURAÇÕES DE AGENDA
    // ---------------------------------------------------------
    else if (action === 'buscar_cid') {
      const termo = String(query.termo || '')
        .replace(/[*,()%_\\]/g, ' ')
        .trim()
        .slice(0, 60);

      if (!termo) return res.status(200).json([]);

      const t = encodeURIComponent(termo);
      const { ok, data } = await sb(
        `cid?or=(codigo.ilike.*${t}*,descricao.ilike.*${t}*)&limit=10&select=codigo,descricao`
      );

      return res.status(200).json(ok ? data || [] : []);
    }

    // Sem "action": configuração da Agenda do Profissional
    else {
      const idProf = idValido(query.id_profissional);

      if (method === 'GET' && idProf) {
        const { ok, data } = await sb(
          `configuracoes?id_profissional=eq.${idProf}&select=chave_config,valor`
        );

        const cfg = { ...DEFAULTS };

        if (ok && Array.isArray(data)) {
          data.forEach(r => {
            if (r.chave_config in DEFAULTS) cfg[r.chave_config] = r.valor;
          });
        }

        return res.status(200).json({ sucesso: true, config: cfg });
      }

      if (method === 'PUT' && idProf) {
        // Só o próprio profissional ou o ADMIN altera a agenda
        if (!isAdmin && idProf !== Number(sessao.id_profissional)) {
          return erroJson(res, 403, 'Você só pode alterar a sua própria agenda.');
        }

        const body = lerJson(req);
        if (!body) return erroJson(res, 400, 'Dados inválidos.');

        const novos = {};

        for (const chave of Object.keys(DEFAULTS)) {
          if (!(chave in body)) continue;

          let valor = String(body[chave] ?? '').trim();
          if (chave === 'dias_agenda') valor = valor.toUpperCase();

          if (!VALIDADORES[chave](valor)) {
            return erroJson(res, 400, `Valor inválido para ${chave}.`);
          }

          novos[chave] = valor;
        }

        const erros = [];

        for (const [chave, valor] of Object.entries(novos)) {
          const { data: exist } = await sb(
            `configuracoes?id_profissional=eq.${idProf}&chave_config=eq.${encodeURIComponent(chave)}&select=chave_config`
          );

          const r = exist && exist.length > 0
            ? await sb(
                `configuracoes?id_profissional=eq.${idProf}&chave_config=eq.${encodeURIComponent(chave)}`,
                'PATCH',
                { valor }
              )
            : await sb('configuracoes', 'POST', {
                id_profissional: idProf,
                chave_config: chave,
                valor
              });

          if (!r.ok) erros.push(chave);
        }

        return res.status(200).json({ sucesso: erros.length === 0 });
      }
    }

    return res.status(405).json({ sucesso: false, erro: 'Ação ou Método não permitido' });

  } catch (error) {
    console.error('configuracoes.js error:', error.message);
    return erroJson(res, 500, 'Erro interno ao processar configurações.');
  }
}
