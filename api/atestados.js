// api/atestados.js
//
// GET  ?action=profissionais                     → lista profissionais
// GET  ?action=config&id_profissional=X          → config do profissional (chave→valor)
// GET  ?action=get&id=X                          → atestado por ID
// GET  ?action=lista&paciente_id=X               → histórico de atestados do paciente
// GET  ?action=buscar_paciente&termo=X           → busca por nome/pcod/cpf
// POST ?action=salvar_config                     → upsert em configuracoes
// POST ?action=gerar                             → salva atestado gerado
// PATCH?id=X                                     → atualiza atestado
// DELETE?id=X                                    → exclui atestado
// POST ?action=anexar_assinado&id=X              → anexa o PDF assinado (gov.br) ao atestado
// GET  ?action=baixar_assinado&id=X              → devolve o PDF assinado (para imprimir)
// POST ?action=enviar_email&id=X                 → envia o PDF assinado por e-mail

import nodemailer from 'nodemailer';
import {
  SUPABASE_URL,
  SERVICE_KEY,
  buscarConfig,
  sb,
  validarSessao,
  exigirModulo,
  lerJson,
  idValido
} from './_seguranca.js';

// ⚠️ AJUSTE se a chave do módulo for outra (nome da página sem .html)
const MODULOS = ['atestados', 'atendimento'];

const RE_PACIENTE = /^[A-Za-z0-9_-]{1,40}$/;
const RE_DATA = /^\d{4}-\d{2}-\d{2}$/;
const RE_HORA = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;

// A tabela configuracoes também guarda credenciais (e-mail/senha de envio).
// Estas chaves NUNCA saem nem entram por esta API.
const CHAVE_SENSIVEL = /(senha|pass|secret|token|api|smtp|email|key)/i;

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const BUCKET = 'atestados-assinados';
const MAX_PDF_BYTES = 3 * 1024 * 1024; // limite do corpo na Vercel é ~4,5 MB (base64 incha 33%)

// ── Storage privado do Supabase (só o servidor acessa, com a service key) ──
async function storageEnviar(caminho, buffer) {
  const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${caminho}`, {
    method: 'POST',
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      'Content-Type': 'application/pdf',
      'x-upsert': 'true'
    },
    body: buffer
  });
  return r.ok;
}

async function storageBaixar(caminho) {
  const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${caminho}`, {
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` }
  });
  if (!r.ok) return null;
  return Buffer.from(await r.arrayBuffer());
}

async function storageApagar(caminho) {
  try {
    await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${caminho}`, {
      method: 'DELETE',
      headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` }
    });
  } catch { /* melhor esforço */ }
}

const falha = (res, status, erro) =>
  res.status(status).json({ sucesso: false, erro });

const limparTermo = v =>
  String(v ?? '').replace(/[*,()%\\]/g, ' ').trim().slice(0, 60);

function limparAtestado(body) {
  const d = {};
  const tem = c => Object.prototype.hasOwnProperty.call(body, c);

  if (tem('id_profissional')) {
    const n = idValido(body.id_profissional);
    if (!n) return { erro: 'id_profissional inválido.' };
    d.id_profissional = n;
  }

  if (tem('paciente_id')) {
    const v = String(body.paciente_id ?? '');
    if (v && !RE_PACIENTE.test(v)) return { erro: 'paciente_id inválido.' };
    d.paciente_id = v || null;
  }

  if (tem('paciente_nome'))     d.paciente_nome     = String(body.paciente_nome ?? '').slice(0, 160);
  if (tem('tipo_atestado'))     d.tipo_atestado     = String(body.tipo_atestado ?? '').slice(0, 80);
  if (tem('corpo_renderizado')) d.corpo_renderizado = String(body.corpo_renderizado ?? '').slice(0, 20000);
  if (tem('cid'))               d.cid               = String(body.cid ?? '').slice(0, 200);

  if (tem('variaveis')) {
    const v = body.variaveis;
    if (v !== null && typeof v !== 'object') return { erro: 'variaveis inválidas.' };
    d.variaveis = v;
  }

  if (tem('data_emissao')) {
    if (!RE_DATA.test(String(body.data_emissao))) return { erro: 'data_emissao inválida.' };
    d.data_emissao = String(body.data_emissao);
  }

  if (tem('hora_emissao')) {
    if (!RE_HORA.test(String(body.hora_emissao))) return { erro: 'hora_emissao inválida.' };
    d.hora_emissao = String(body.hora_emissao);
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

  if (!(await exigirModulo(sessao, MODULOS))) {
    return res.status(403).json({ sucesso: false, erro: 'Sem permissão para acessar atestados.' });
  }

  const isAdmin = String(sessao.perfil || '').trim().toUpperCase() === 'ADMIN';
  const meuId = Number(sessao.id_profissional);

  // Carrega o atestado e confere se é do profissional logado (ADMIN vê todos)
  async function carregarAtestadoDono(id) {
    const r = await sb(
      `atestados?id=eq.${id}&select=id,id_profissional,paciente_nome,tipo_atestado,pdf_assinado_path,pdf_assinado_cpf_confere&limit=1`
    );
    if (!r.ok) return { erro: 'Erro ao consultar o atestado.', status: 502 };
    if (!Array.isArray(r.data) || !r.data.length) return { erro: 'Atestado não encontrado.', status: 404 };
    if (!isAdmin && Number(r.data[0].id_profissional) !== meuId) {
      return { erro: 'Este atestado pertence a outro profissional.', status: 403 };
    }
    return { row: r.data[0] };
  }

  const { method } = req;
  const query = req.query || {};
  const action = String(query.action || '');

  try {
    // ─── GET ─────────────────────────────────────────────────────
    if (method === 'GET') {

      if (action === 'profissionais') {
        const { ok, data } = await sb(
          `usuarios?or=(tem_agenda.eq.SIM,perfil.eq.MEDICO)&order=nome.asc&select=id_profissional,nome,especialidade,crm,cpf`
        );

        // o CPF completo não sai da API: só uma versão mascarada para o profissional conferir
        const lista = (ok ? data || [] : []).map(({ cpf, ...resto }) => {
          const d = String(cpf || '').replace(/\D/g, '');
          return {
            ...resto,
            tem_cpf: d.length === 11,
            cpf_mascarado: d.length === 11 ? `***.${d.slice(3, 6)}.${d.slice(6, 9)}-**` : ''
          };
        });

        return res.status(200).json(lista);
      }

      if (action === 'config') {
        const idp = idValido(query.id_profissional);
        if (!idp) return res.status(400).json({ erro: 'id_profissional inválido.' });

        const { ok, data } = await sb(
          `configuracoes?id_profissional=eq.${idp}&select=mascara,chave_config,valor`
        );

        if (!ok) return res.status(200).json({});

        const mapa = {};
        (data || []).forEach(r => {
          if (!CHAVE_SENSIVEL.test(String(r.chave_config))) {
            mapa[r.chave_config] = r.valor;
          }
        });
        return res.status(200).json(mapa);
      }

      if (action === 'get') {
        const id = idValido(query.id);
        if (!id) return res.status(400).json({ erro: 'id inválido.' });

        const { ok, data } = await sb(`atestados?id=eq.${id}&select=*`);
        return res.status(200).json(ok ? (data && data[0]) || null : null);
      }

      if (action === 'lista') {
        const pid = String(query.paciente_id || '');
        if (!RE_PACIENTE.test(pid)) return res.status(400).json({ erro: 'paciente_id inválido.' });

        const { ok, data } = await sb(
          `atestados?paciente_id=eq.${encodeURIComponent(pid)}&order=created_at.desc&select=*`
        );
        return res.status(200).json(ok ? data || [] : []);
      }

      if (action === 'buscar_paciente') {
        const t = limparTermo(query.termo);

        if (t.length < 2) return res.status(200).json([]);

        const tLimpo = t.replace(/[.\-\/\s]/g, '');
        const tSemPonto = t.replace(/\./g, '');
        const sel = 'select=pcod,Nome,Documento,Data_Nascimento,Celular,Email';
        const enc = encodeURIComponent;

        const promises = [
          sb(`pacientes?Nome=ilike.*${enc(t)}*&limit=10&${sel}`),
          sb(`pacientes?Documento=ilike.*${enc(t)}*&limit=10&${sel}`)
        ];

        if (tLimpo && tLimpo !== t) {
          promises.push(sb(`pacientes?Documento=ilike.*${enc(tLimpo)}*&limit=10&${sel}`));
        }
        if (tSemPonto !== t && tSemPonto !== tLimpo) {
          promises.push(sb(`pacientes?Documento=ilike.*${enc(tSemPonto)}*&limit=10&${sel}`));
        }
        if (/^\d+$/.test(t)) {
          const p = idValido(t);
          if (p) promises.push(sb(`pacientes?pcod=eq.${p}&limit=5&${sel}`));
        }

        const results = await Promise.all(promises);

        const mapa = new Map();
        results.forEach(({ ok, data }) => {
          if (ok && Array.isArray(data)) {
            data.forEach(p => { if (p.pcod) mapa.set(String(p.pcod), p); });
          }
        });

        return res.status(200).json(Array.from(mapa.values()).slice(0, 15));
      }

      if (action === 'baixar_assinado') {
        const id = idValido(query.id);
        if (!id) return res.status(400).json({ erro: 'id inválido.' });

        const at = await carregarAtestadoDono(id);
        if (at.erro) return falha(res, at.status, at.erro);
        if (!at.row.pdf_assinado_path) return falha(res, 404, 'Este atestado ainda não tem PDF assinado.');

        const pdf = await storageBaixar(at.row.pdf_assinado_path);
        if (!pdf) return falha(res, 502, 'Não foi possível ler o PDF assinado.');

        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `inline; filename="atestado-${id}.pdf"`);
        return res.status(200).send(pdf);
      }

      return res.status(400).json({ erro: 'Parâmetro action inválido.' });
    }

    // ─── POST ────────────────────────────────────────────────────
    if (method === 'POST') {
      const corpoBruto = typeof req.body === 'string' ? (() => { try { return JSON.parse(req.body); } catch { return null; } })() : req.body;

      if (action === 'salvar_config') {
        const lista = Array.isArray(corpoBruto) ? corpoBruto : (corpoBruto ? [corpoBruto] : []);

        if (!lista.length || lista.length > 200) {
          return falha(res, 400, 'Dados inválidos.');
        }

        const registros = [];

        for (const r of lista) {
          if (!r || typeof r !== 'object') return falha(res, 400, 'Registro inválido.');

          const idp = idValido(r.id_profissional);
          const chave = String(r.chave_config ?? '');

          if (!idp || !/^[A-Za-z0-9_.-]{1,80}$/.test(chave)) {
            return falha(res, 400, 'Registro inválido.');
          }

          if (CHAVE_SENSIVEL.test(chave)) {
            return falha(res, 403, 'Chave de configuração não permitida.');
          }

          // cada profissional configura só o próprio modelo (ADMIN pode todos)
          if (!isAdmin && idp !== meuId) {
            return falha(res, 403, 'Você só pode alterar as suas próprias configurações.');
          }

          registros.push({
            mascara: String(r.mascara ?? '').slice(0, 60),
            chave_config: chave,
            id_profissional: idp,
            valor: String(r.valor ?? '').slice(0, 20000)
          });
        }

        const { ok } = await sb(
          'configuracoes',
          'POST',
          registros,
          { Prefer: 'resolution=merge-duplicates,return=minimal' }
        );

        return ok
          ? res.status(200).json({ sucesso: true })
          : falha(res, 502, 'Erro ao salvar configurações.');
      }

      if (action === 'gerar') {
        if (!corpoBruto || typeof corpoBruto !== 'object' || Array.isArray(corpoBruto)) {
          return falha(res, 400, 'Dados inválidos.');
        }

        const { dados, erro } = limparAtestado(corpoBruto);
        if (erro) return falha(res, 400, erro);

        if (!dados.id_profissional) return falha(res, 400, 'id_profissional obrigatório.');

        // atestado é emitido em nome do próprio profissional (ADMIN pode todos)
        if (!isAdmin && dados.id_profissional !== meuId) {
          return falha(res, 403, 'Você só pode emitir atestados em seu próprio nome.');
        }

        dados.created_at = new Date().toISOString(); // hora do servidor

        const { ok, data } = await sb('atestados', 'POST', dados, { Prefer: 'return=representation' });

        if (!ok) return falha(res, 502, 'Não foi possível salvar o atestado.');

        const criado = Array.isArray(data) ? data[0] : data;
        return res.status(200).json({ sucesso: true, id: criado?.id, dados: criado });
      }

      if (action === 'anexar_assinado') {
        const id = idValido(query.id);
        if (!id) return falha(res, 400, 'id inválido.');

        const at = await carregarAtestadoDono(id);
        if (at.erro) return falha(res, at.status, at.erro);

        const b64 = String(corpoBruto?.arquivo_base64 || '');
        if (!b64) return falha(res, 400, 'Arquivo não enviado.');

        const pdf = Buffer.from(b64, 'base64');

        if (!pdf.length || pdf.length > MAX_PDF_BYTES) {
          return falha(res, 400, 'PDF vazio ou maior que 3 MB.');
        }
        if (pdf.subarray(0, 5).toString('latin1') !== '%PDF-') {
          return falha(res, 400, 'O arquivo não é um PDF.');
        }

        // Um PDF com assinatura digital sempre contém /ByteRange e /Sig
        const texto = pdf.toString('latin1');
        if (!texto.includes('/ByteRange') || !texto.includes('/Sig')) {
          return falha(res, 400, 'Este PDF não parece estar assinado. Assine em assinador.iti.br e anexe o arquivo baixado de lá.');
        }

        // Confere (aviso, não bloqueia) se o CPF do profissional aparece no certificado
        const prof = await sb(`usuarios?id_profissional=eq.${at.row.id_profissional}&select=cpf&limit=1`);
        const cpf = String(prof.ok && prof.data?.[0]?.cpf || '').replace(/\D/g, '');
        const cpfConfere = cpf.length === 11 ? texto.includes(cpf) : null;

        const caminho = `${id}.pdf`;
        if (!(await storageEnviar(caminho, pdf))) {
          return falha(res, 502, 'Não foi possível guardar o PDF assinado.');
        }

        const up = await sb(`atestados?id=eq.${id}`, 'PATCH', {
          pdf_assinado_path: caminho,
          pdf_assinado_em: new Date().toISOString(),
          pdf_assinado_cpf_confere: cpfConfere
        }, { Prefer: 'return=minimal' });

        if (!up.ok) return falha(res, 502, 'PDF guardado, mas não foi possível atualizar o atestado.');

        return res.status(200).json({ sucesso: true, cpf_confere: cpfConfere });
      }

      if (action === 'enviar_email') {
        const id = idValido(query.id);
        if (!id) return falha(res, 400, 'id inválido.');

        const at = await carregarAtestadoDono(id);
        if (at.erro) return falha(res, at.status, at.erro);
        if (!at.row.pdf_assinado_path) return falha(res, 400, 'Anexe o PDF assinado antes de enviar.');

        const email = String(corpoBruto?.email || '').trim().toLowerCase();
        if (!EMAIL_REGEX.test(email) || email.length > 160) return falha(res, 400, 'E-mail inválido.');

        const pdf = await storageBaixar(at.row.pdf_assinado_path);
        if (!pdf) return falha(res, 502, 'Não foi possível ler o PDF assinado.');

        const gmailUser = process.env.GMAIL_USER || await buscarConfig('email_cadastrado');
        const gmailPass = process.env.GMAIL_APP_PASSWORD || await buscarConfig('email_senha_api');
        if (!gmailUser || !gmailPass) return falha(res, 500, 'E-mail de envio não configurado.');

        const transporter = nodemailer.createTransport({
          service: 'gmail',
          auth: { user: gmailUser, pass: gmailPass }
        });

        try {
          await transporter.sendMail({
            from: `"Online-Med" <${gmailUser}>`,
            to: email,
            subject: 'Seu atestado médico',
            text: 'Olá! Segue em anexo o seu atestado médico, assinado digitalmente.\n\nPara conferir a assinatura, envie o PDF em https://validar.iti.gov.br',
            attachments: [{ filename: 'atestado.pdf', content: pdf, contentType: 'application/pdf' }]
          });
        } catch (e) {
          console.error('[api/atestados] envio:', e.message);
          return falha(res, 502, 'Não foi possível enviar o e-mail.');
        }

        await sb(`atestados?id=eq.${id}`, 'PATCH', {
          enviado_para: email,
          enviado_em: new Date().toISOString()
        }, { Prefer: 'return=minimal' });

        return res.status(200).json({ sucesso: true });
      }

      return res.status(400).json({ erro: 'action inválido.' });
    }

    // ─── PATCH / DELETE: só o dono do atestado (ou ADMIN) ───────
    if (method === 'PATCH' || method === 'DELETE') {
      const id = idValido(query.id);
      if (!id) return res.status(400).json({ erro: 'id obrigatório.' });

      const atual = await sb(`atestados?id=eq.${id}&select=id_profissional&limit=1`);

      if (!atual.ok) return falha(res, 502, 'Erro ao consultar o atestado.');
      if (!Array.isArray(atual.data) || !atual.data.length) return falha(res, 404, 'Atestado não encontrado.');

      if (!isAdmin && Number(atual.data[0].id_profissional) !== meuId) {
        return falha(res, 403, 'Este atestado pertence a outro profissional.');
      }

      if (method === 'DELETE') {
        const ant = await sb(`atestados?id=eq.${id}&select=pdf_assinado_path&limit=1`);
        const { ok } = await sb(`atestados?id=eq.${id}`, 'DELETE');
        if (ok && ant.ok && ant.data?.[0]?.pdf_assinado_path) await storageApagar(ant.data[0].pdf_assinado_path);
        return ok ? res.status(200).json({ sucesso: true }) : falha(res, 502, 'Não foi possível excluir.');
      }

      const body = lerJson(req);
      if (!body) return falha(res, 400, 'Dados inválidos.');

      const { dados, erro } = limparAtestado(body);
      if (erro) return falha(res, 400, erro);

      delete dados.id_profissional; // o autor do atestado não muda

      if (!Object.keys(dados).length) return falha(res, 400, 'Nada para atualizar.');

      const { ok } = await sb(`atestados?id=eq.${id}`, 'PATCH', dados, { Prefer: 'return=minimal' });
      return ok ? res.status(200).json({ sucesso: true }) : falha(res, 502, 'Não foi possível atualizar.');
    }

    return res.status(405).json({ erro: 'Método não permitido.' });

  } catch (error) {
    console.error('[api/atestados] Erro:', error.message);
    return falha(res, 500, 'Erro interno ao processar atestados.');
  }
}
