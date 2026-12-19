// api/acessos.js
import { SUPABASE_URL, sbHeaders, validarSessao } from './_seguranca.js';

async function obterUsuarioBanco(req, sessao) {
  const email = String(
    sessao?.email ||
    req.headers['x-user-email'] ||
    ''
  ).trim().toLowerCase();

  if (!email) return null;

  const r = await fetch(
    `${SUPABASE_URL}/rest/v1/usuarios?select=id_profissional,email,perfil&email=ilike.${encodeURIComponent(email)}&limit=1`,
    { headers: sbHeaders }
  );
  const rows = await r.json();
  return Array.isArray(rows) ? rows[0] : null;
}

export default async function handler(req, res) {
  let sessao;
  try {
    sessao = await validarSessao(req);
  } catch (e) {
    return res.status(401).json({ sucesso: false, mensagem: e.message });
  }

  const usuarioAtual = await obterUsuarioBanco(req, sessao);
  if (!usuarioAtual) {
    return res.status(401).json({ sucesso: false, mensagem: 'Usuário não encontrado.' });
  }

  if (String(usuarioAtual.perfil || '').toUpperCase() !== 'ADMIN') {
    return res.status(403).json({ sucesso: false, mensagem: 'Acesso restrito a administradores.' });
  }

  try {
    if (req.method === 'GET') {
      const idProfissional = Number(req.query?.id_profissional);
      if (!idProfissional) {
        return res.status(400).json({ sucesso: false, mensagem: 'id_profissional é obrigatório.' });
      }

      const r = await fetch(
        `${SUPABASE_URL}/rest/v1/permissoes_usuarios?select=modulo_chave,permitido&id_profissional=eq.${idProfissional}`,
        { headers: sbHeaders }
      );
      const rows = await r.json();

      const permissoes = {};
      if (Array.isArray(rows)) {
        rows.forEach(item => {
          if (item.modulo_chave) {
            permissoes[String(item.modulo_chave).toLowerCase()] = Boolean(item.permitido);
          }
        });
      }

      return res.status(200).json({ sucesso: true, permissoes });
    }

    if (req.method === 'POST') {
      const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
      const idProfissional = Number(body?.id_profissional);
      const modulos = body?.modulos;

      if (!idProfissional || !modulos || typeof modulos !== 'object') {
        return res.status(400).json({ sucesso: false, mensagem: 'Dados inválidos para salvar permissões.' });
      }

      const registros = Object.entries(modulos).map(([modulo_chave, permitido]) => ({
        id_profissional: idProfissional,
        modulo_chave: String(modulo_chave).toLowerCase(),
        permitido: Boolean(permitido)
      }));

      // Remove registros anteriores do usuário e insere o estado atual
      await fetch(
        `${SUPABASE_URL}/rest/v1/permissoes_usuarios?id_profissional=eq.${idProfissional}`,
        { method: 'DELETE', headers: sbHeaders }
      );

      if (registros.length > 0) {
        const rIns = await fetch(`${SUPABASE_URL}/rest/v1/permissoes_usuarios`, {
          method: 'POST',
          headers: { ...sbHeaders, 'Prefer': 'return=representation' },
          body: JSON.stringify(registros)
        });

        if (!rIns.ok) {
          const detalhe = await rIns.text();
          return res.status(400).json({ sucesso: false, mensagem: 'Erro ao gravar permissões: ' + detalhe });
        }
      }

      return res.status(200).json({ sucesso: true });
    }

    return res.status(405).json({ sucesso: false, mensagem: 'Método não permitido.' });
  } catch (err) {
    return res.status(500).json({ sucesso: false, mensagem: err.message });
  }
}
