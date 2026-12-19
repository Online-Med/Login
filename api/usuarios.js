// api/usuarios.js
import {
  SUPABASE_URL,
  sbHeaders,
  validarSessao
} from './_seguranca.js';

// Campos permitidos nas consultas de usuários.
// Nunca retornar senha ou outros segredos.
const CAMPOS_USUARIO =
  'id_profissional,nome,email,perfil,especialidade,tem_agenda';

// Consulta usuário identificado pela sessão.
// A segurança desta identificação depende de validarSessao().
async function obterUsuarioAutorizado(sessao) {
  const id = sessao?.id_profissional;

  if (id === undefined || id === null || id === '') {
    return null;
  }

  const r = await fetch(
    `${SUPABASE_URL}/rest/v1/usuarios?select=id_profissional,email,perfil&id_profissional=eq.${encodeURIComponent(id)}&limit=1`,
    { headers: sbHeaders }
  );

  if (!r.ok) {
    throw new Error('Falha ao consultar usuário autenticado.');
  }

  const dados = await r.json();

  return Array.isArray(dados) ? dados[0] || null : null;
}

// Verifica permissão específica de módulo.
async function temPermissaoModulo(idProfissional, moduloChave) {
  if (!idProfissional) return false;

  const r = await fetch(
    `${SUPABASE_URL}/rest/v1/permissoes_usuarios?select=permitido&id_profissional=eq.${encodeURIComponent(idProfissional)}&modulo_chave=eq.${encodeURIComponent(moduloChave)}&limit=1`,
    { headers: sbHeaders }
  );

  if (!r.ok) {
    throw new Error('Falha ao consultar permissões.');
  }

  const rows = await r.json();

  return (
    Array.isArray(rows) &&
    rows.length > 0 &&
    rows[0].permitido === true
  );
}

// Valida um identificador numérico positivo.
function idValido(valor) {
  const numero = Number(valor);

  if (
    !Number.isSafeInteger(numero) ||
    numero <= 0
  ) {
    return null;
  }

  return numero;
}

// Handler principal
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  let sessao;

  try {
    sessao = await validarSessao(req);
  } catch (error) {
    return res.status(401).json({
      sucesso: false,
      erro: 'Sessão inválida ou ausente.'
    });
  }

  try {
    const usuarioAtual = await obterUsuarioAutorizado(sessao);

    if (!usuarioAtual) {
      return res.status(401).json({
        sucesso: false,
        erro: 'Usuário não encontrado.'
      });
    }

    const perfilUpper = String(
      usuarioAtual.perfil || ''
    ).trim().toUpperCase();

    const isAdmin = perfilUpper === 'ADMIN';

    const { method, query = {} } = req;

    // =========================================
    // GET - CONSULTAR USUÁRIOS
    // =========================================
    if (method === 'GET') {
      const podeLerUsuarios =
        isAdmin ||
        await temPermissaoModulo(
          usuarioAtual.id_profissional,
          'usuarios'
        );

      if (!podeLerUsuarios) {
        return res.status(403).json({
          sucesso: false,
          erro: 'Acesso negado ao módulo de usuários.'
        });
      }

      const { id, nome, perfil } = query;

      // Consultar usuário específico
      if (id !== undefined) {
        const idUsuario = idValido(id);

        if (!idUsuario) {
          return res.status(400).json({
            sucesso: false,
            erro: 'ID de usuário inválido.'
          });
        }

        const r = await fetch(
          `${SUPABASE_URL}/rest/v1/usuarios?select=${CAMPOS_USUARIO}&id_profissional=eq.${idUsuario}&limit=1`,
          { headers: sbHeaders }
        );

        if (!r.ok) {
          return res.status(502).json({
            sucesso: false,
            erro: 'Erro ao consultar usuário.'
          });
        }

        const dados = await r.json();

        return res.status(200).json({
          sucesso: true,
          usuario: Array.isArray(dados)
            ? dados[0] || null
            : null
        });
      }

      // Listagem de usuários
      let url =
        `${SUPABASE_URL}/rest/v1/usuarios?select=${CAMPOS_USUARIO}&order=nome.asc`;

      if (nome) {
        url += `&nome=ilike.*${encodeURIComponent(String(nome))}*`;
      }

      if (perfil) {
        url += `&perfil=eq.${encodeURIComponent(String(perfil))}`;
      }

      const r = await fetch(url, {
        headers: sbHeaders
      });

      if (!r.ok) {
        return res.status(502).json({
          sucesso: false,
          erro: 'Erro ao carregar usuários.'
        });
      }

      const dados = await r.json();

      return res.status(200).json({
        sucesso: true,
        dados: Array.isArray(dados) ? dados : []
      });
    }

    // =========================================
    // ALTERAÇÕES: SOMENTE ADMIN
    // =========================================
    if (!isAdmin) {
      return res.status(403).json({
        sucesso: false,
        erro: 'Acesso negado. Apenas ADMIN pode alterar usuários.'
      });
    }

    // =========================================
    // POST - CRIAR USUÁRIO
    // =========================================
    if (method === 'POST') {
      const rMax = await fetch(
        `${SUPABASE_URL}/rest/v1/usuarios?select=id_profissional&order=id_profissional.desc&limit=1`,
        { headers: sbHeaders }
      );

      if (!rMax.ok) {
        return res.status(502).json({
          sucesso: false,
          erro: 'Erro ao consultar último usuário.'
        });
      }

      const ultimo = await rMax.json();

      const novoId =
        Array.isArray(ultimo) && ultimo.length > 0
          ? parseInt(ultimo[0].id_profissional, 10) + 1
          : 1;

      const reserva = {
        id_profissional: novoId,
        nome: 'NOVO USUÁRIO - AGUARDANDO DADOS',
        email: `temp_${novoId}@med.com`,
        perfil: 'RECEPCAO',
        tem_agenda: 'NÃO'
      };

      const r = await fetch(
        `${SUPABASE_URL}/rest/v1/usuarios`,
        {
          method: 'POST',
          headers: {
            ...sbHeaders,
            'Prefer': 'return=representation'
          },
          body: JSON.stringify(reserva)
        }
      );

      if (!r.ok) {
        return res.status(502).json({
          sucesso: false,
          erro: 'Erro ao criar usuário.'
        });
      }

      return res.status(200).json({
        sucesso: true,
        id_profissional: novoId
      });
    }

    // =========================================
    // PATCH - ATUALIZAR USUÁRIO
    // =========================================
    if (method === 'PATCH') {
      const id = idValido(query.id);

      if (!id) {
        return res.status(400).json({
          sucesso: false,
          erro: 'ID de usuário inválido.'
        });
      }

      const body =
        typeof req.body === 'string'
          ? JSON.parse(req.body)
          : req.body;

      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return res.status(400).json({
          sucesso: false,
          erro: 'Dados inválidos.'
        });
      }

      const r = await fetch(
        `${SUPABASE_URL}/rest/v1/usuarios?id_profissional=eq.${id}`,
        {
          method: 'PATCH',
          headers: {
            ...sbHeaders,
            'Prefer': 'return=minimal'
          },
          body: JSON.stringify(body)
        }
      );

      if (!r.ok) {
        return res.status(502).json({
          sucesso: false,
          erro: 'Erro ao atualizar usuário.'
        });
      }

      return res.status(200).json({
        sucesso: true
      });
    }

    // =========================================
    // DELETE - EXCLUIR USUÁRIO
    // =========================================
    if (method === 'DELETE') {
      const id = idValido(query.id);

      if (!id) {
        return res.status(400).json({
          sucesso: false,
          erro: 'ID de usuário inválido.'
        });
      }

      const r = await fetch(
        `${SUPABASE_URL}/rest/v1/usuarios?id_profissional=eq.${id}`,
        {
          method: 'DELETE',
          headers: sbHeaders
        }
      );

      if (!r.ok) {
        return res.status(502).json({
          sucesso: false,
          erro: 'Erro ao excluir usuário.'
        });
      }

      return res.status(200).json({
        sucesso: true
      });
    }

    return res.status(405).json({
      sucesso: false,
      erro: 'Método não permitido.'
    });

  } catch (error) {
    console.error(
      '[api/usuarios] Erro interno:',
      error.message
    );

    return res.status(500).json({
      sucesso: false,
      erro: 'Erro interno ao processar usuários.'
    });
  }
}
