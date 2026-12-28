// api/atestados.js
//
// GET  ?action=profissionais                     → lista profissionais
// GET  ?action=config&id_profissional=X          → config do profissional (chave→valor)
// GET  ?action=get&id=X                          → atestado por ID
// GET  ?action=lista&paciente_id=X               → histórico de atestados do paciente
// GET  ?action=buscar_paciente&termo=X           → busca por nome/pcod/cpf
// GET  ?action=listar_cid&termo=&ordem=&dir=&pagina=&id_profissional=&so_fav= → lista CID-10 + favoritos do profissional
// POST ?action=favorito_cid                      → body {id_profissional, codigo, favorito:true|false}
// POST ?action=salvar_config                     → upsert em configuracoes
// POST ?action=gerar                             → salva atestado gerado
// PATCH?id=X                                     → atualiza atestado
// DELETE?id=X                                    → exclui atestado
// POST ?action=enviar_email                      → envia por e-mail o PDF escolhido (body: email, arquivo_base64)

import nodemailer from 'nodemailer';
import {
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

const RE_CID = /^[A-Za-z0-9.\-]{1,12}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_PDF_BYTES = 3 * 1024 * 1024; // corpo da Vercel ~4,5 MB (base64 incha 33%)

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

      // Lista/pesquisa de CID-10 (tabela cid: codigo, descricao), com ordenação, paginação e favoritos do profissional
      if (action === 'listar_cid') {
        const termo = String(query.termo || '').replace(/[*,()%_\\]/g, ' ').trim().slice(0, 60);
        const ordem = query.ordem === 'descricao' ? 'descricao' : 'codigo';
        const dir = query.dir === 'desc' ? 'desc' : 'asc';
        const tam = Math.min(Math.max(parseInt(query.tam, 10) || 50, 1), 100);
        const pagina = Math.max(parseInt(query.pagina, 10) || 1, 1);
        const soFav = query.so_fav === '1';

        // favoritos do profissional (só o próprio; ADMIN pode ver de qualquer um)
        let favoritos = [];
        const idp = idValido(query.id_profissional);
        if (idp && (isAdmin || idp === meuId)) {
          const rf = await sb(`cid_favoritos?id_profissional=eq.${idp}&select=codigo&limit=500`);
          const codigos = (rf.ok && Array.isArray(rf.data) ? rf.data : [])
            .map(r => String(r.codigo))
            .filter(c => RE_CID.test(c));

          if (codigos.length) {
            const lista = codigos.map(c => `"${c}"`).join(',');
            const rc = await sb(`cid?codigo=in.(${encodeURIComponent(lista)})&select=codigo,descricao`);
            favoritos = (rc.ok && Array.isArray(rc.data) ? rc.data : []);
          }
        }

        const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
        const t = norm(termo);
        const favFiltrados = favoritos
          .filter(c => !t || norm(c.codigo).includes(t) || norm(c.descricao).includes(t))
          .sort((x, y) => {
            const r = String(x[ordem]).localeCompare(String(y[ordem]), 'pt-BR');
            return dir === 'desc' ? -r : r;
          });
        const setFav = new Set(favoritos.map(c => c.codigo));

        if (soFav) {
          return res.status(200).json({
            favoritos: favFiltrados.map(c => ({ ...c, favorito: true })),
            itens: [],
            tem_mais: false,
            pagina: 1
          });
        }

        let path = 'cid?select=codigo,descricao';
        if (termo) {
          const te = encodeURIComponent(termo);
          path += `&or=(codigo.ilike.*${te}*,descricao.ilike.*${te}*)`;
        }
        // pede 1 a mais só para saber se existe próxima página
        path += `&order=${ordem}.${dir}&limit=${tam + 1}&offset=${(pagina - 1) * tam}`;

        const { ok, data } = await sb(path);
        const lista = ok && Array.isArray(data) ? data : [];

        return res.status(200).json({
          favoritos: pagina === 1 ? favFiltrados.map(c => ({ ...c, favorito: true })) : [],
          itens: lista.slice(0, tam).map(c => ({ ...c, favorito: setFav.has(c.codigo) })),
          tem_mais: lista.length > tam,
          pagina
        });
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

      if (action === 'favorito_cid') {
        const idp = idValido(corpoBruto?.id_profissional);
        const codigo = String(corpoBruto?.codigo || '').trim();

        if (!idp || !RE_CID.test(codigo)) return falha(res, 400, 'Dados inválidos.');
        if (!isAdmin && idp !== meuId) return falha(res, 403, 'Você só pode alterar os seus próprios favoritos.');

        if (corpoBruto?.favorito === false) {
          const { ok } = await sb(
            `cid_favoritos?id_profissional=eq.${idp}&codigo=eq.${encodeURIComponent(codigo)}`,
            'DELETE'
          );
          return ok ? res.status(200).json({ sucesso: true }) : falha(res, 502, 'Não foi possível remover o favorito.');
        }

        // confirma que o CID existe antes de favoritar
        const ex = await sb(`cid?codigo=eq.${encodeURIComponent(codigo)}&select=codigo&limit=1`);
        if (!ex.ok || !Array.isArray(ex.data) || !ex.data.length) return falha(res, 404, 'CID não encontrado.');

        const { ok } = await sb(
          'cid_favoritos',
          'POST',
          { id_profissional: idp, codigo },
          { Prefer: 'resolution=ignore-duplicates,return=minimal' }
        );
        return ok ? res.status(200).json({ sucesso: true }) : falha(res, 502, 'Não foi possível salvar o favorito.');
      }

      if (action === 'enviar_email') {
        const email = String(corpoBruto?.email || '').trim().toLowerCase();
        if (!EMAIL_REGEX.test(email) || email.length > 160) return falha(res, 400, 'E-mail inválido.');

        const b64 = String(corpoBruto?.arquivo_base64 || '');
        if (!b64) return falha(res, 400, 'Escolha o arquivo PDF.');

        const pdf = Buffer.from(b64, 'base64');

        if (!pdf.length || pdf.length > MAX_PDF_BYTES) {
          return falha(res, 400, 'PDF vazio ou maior que 3 MB.');
        }
        if (pdf.subarray(0, 5).toString('latin1') !== '%PDF-') {
          return falha(res, 400, 'O arquivo não é um PDF.');
        }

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
            text: 'Olá! Segue em anexo o seu atestado médico.',
            attachments: [{ filename: 'atestado.pdf', content: pdf, contentType: 'application/pdf' }]
          });
        } catch (e) {
          console.error('[api/atestados] envio:', e.message);
          return falha(res, 502, 'Não foi possível enviar o e-mail.');
        }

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
        const { ok } = await sb(`atestados?id=eq.${id}`, 'DELETE');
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
