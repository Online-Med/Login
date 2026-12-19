// api/usuarios.js
import { SUPABASE_URL, sbHeaders, validarSessao } from './_seguranca.js';

async function obterUsuarioAutorizado(req, sessao) {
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
  const dados = await r.json();
  return Array.isArray(dados) ? dados[0] : null;
}

async function temPermissaoModulo(idProfissional, moduloChave) {
  if (!idProfissional) return false;
  const r = await fetch(
    `${SUPABASE_URL}/rest/v1/permissoes_usuarios?select=permitido&id_profissional=eq.${encodeURIComponent(idProfissional)}&modulo_chave=eq.${encodeURIComponent(moduloChave)}&limit=1`,
    { headers: sbHeaders }
  );
  const rows = await r.json();
  return Array.isArray(rows) && rows.length > 0 && Boolean(rows[0].permitido);
}

export default async function handler(req, res) {
  let sessao;
  try {
    sessao = await validarSessao(req);
  } catch (e) {
    return res.status(401).json({ erro: e.message });
  }

  const usuarioAtual = await obterUsuarioAutorizado(req, sessao);
  if (!usuarioAtual) {
    return res.status(401).json({ sucesso: false, erro: 'Usuário não encontrado.' });
  }

  const perfilUpper = String(usuarioAtual.perfil || '').toUpperCase();
  const isAdmin = perfilUpper === 'ADMIN';
  const { method, query } = req;

  try {
    if (method === 'GET') {
      const podeLerUsuarios = isAdmin || await temPermissaoModulo(usuarioAtual.id_profissional, 'usuarios');
      if (!podeLerUsuarios) {
        return res.status(403).json({ sucesso: false, erro: 'Acesso negado ao módulo de usuários.' });
      }

      const { id, nome, perfil } = query;
      if (id) {
        const r = await fetch(
          `${SUPABASE_URL}/rest/v1/usuarios?select=*&id_profissional=eq.${encodeURIComponent(id)}`,
          { headers: sbHeaders }
        );
        const d = await r.json();
        return res.status(200).json({ sucesso: true, usuario: d[0] });
      }

      let url = `${SUPABASE_URL}/rest/v1/usuarios?select=*&order=nome.asc`;
      if (nome)   url += `&nome=ilike.*${encodeURIComponent(nome)}*`;
      if (perfil) url += `&perfil=eq.${encodeURIComponent(perfil)}`;

      const r = await fetch(url, { headers: sbHeaders });
      const d = await r.json();
      return res.status(200).json({ sucesso: true, dados: d });
    }

    if (!isAdmin) {
      return res.status(403).json({ sucesso: false, erro: 'Acesso negado: apenas ADMIN pode alterar usuários.' });
    }

    if (method === 'POST') {
      const rMax = await fetch(
        `${SUPABASE_URL}/rest/v1/usuarios?select=id_profissional&order=id_profissional.desc&limit=1`,
        { headers: sbHeaders }
      );
      const ultimo = await rMax.json();
      const novoId = (ultimo.length > 0) ? (parseInt(ultimo[0].id_profissional, 10) + 1) : 1;
      const reserva = {
        id_profissional: novoId,
        nome: 'NOVO USUÁRIO - AGUARDANDO DADOS',
        email: `temp_${novoId}@med.com`,
        perfil: 'RECEPCAO',
        tem_agenda: 'NÃO'
      };
      await fetch(`${SUPABASE_URL}/rest/v1/usuarios`, {
        method: 'POST',
        headers: { ...sbHeaders, 'Prefer': 'return=representation' },
        body: JSON.stringify(reserva)
      });
      return res.status(200).json({ sucesso: true, id_profissional: novoId });
    }

    if (method === 'PATCH') {
      const { id } = query;
      const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
      const r = await fetch(
        `${SUPABASE_URL}/rest/v1/usuarios?id_profissional=eq.${encodeURIComponent(id)}`,
        {
          method: 'PATCH',
          headers: { ...sbHeaders, 'Prefer': 'return=representation' },
          body: JSON.stringify(body)
        }
      );
      return r.ok
        ? res.status(200).json({ sucesso: true })
        : res.status(400).json({ sucesso: false, erro: 'Erro ao atualizar usuário.' });
    }

    if (method === 'DELETE') {
      const { id } = query;
      await fetch(
        `${SUPABASE_URL}/rest/v1/usuarios?id_profissional=eq.${encodeURIComponent(id)}`,
        { method: 'DELETE', headers: sbHeaders }
      );
      return res.status(200).json({ sucesso: true });
    }

    return res.status(405).json({ sucesso: false, erro: 'Método não permitido.' });
  } catch (error) {
    return res.status(500).json({ sucesso: false, erro: error.message });
  }
}
```[cite: 10]

Se quiser, pode me mandar outra rota da pasta `/api/` (como `pacientes.js`, `agenda.js` ou `prontuario.js`) para aplicarmos a mesma checagem de `modulo_chave` nela também.
