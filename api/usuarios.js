// api/usuarios.js
// Criação de usuário agora passa pelo Supabase Auth (identidade) + tabela usuarios (cadastro profissional).
import {
  SUPABASE_URL,
  ANON_KEY,
  sb,
  authAdmin,
  validarSessao,
  exigirModulo,
  lerJson,
  idValido,
  gerarSenhaAleatoria
} from './_seguranca.js';

// Nunca retornar senha ou outros segredos.
const CAMPOS_USUARIO =
  'id_profissional,nome,email,perfil,especialidade,crm,cpf,tem_agenda';

const PERFIS = ['ADMIN', 'MEDICO', 'RECEPCAO', 'OUTROS'];
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Valida CPF (11 dígitos + dígitos verificadores)
function cpfValido(cpf) {
  if (!/^\d{11}$/.test(cpf) || /^(\d)\1{10}$/.test(cpf)) return false;

  for (const t of [9, 10]) {
    let soma = 0;
    for (let i = 0; i < t; i++) soma += Number(cpf[i]) * (t + 1 - i);
    const dv = ((soma * 10) % 11) % 10;
    if (dv !== Number(cpf[t])) return false;
  }

  return true;
}

function responder(res, status, corpo) {
  return res.status(status).json(corpo);
}

// Lista branca de campos. Qualquer outro campo enviado pelo navegador
// (auth_user_id, id_profissional, senha...) é simplesmente ignorado.
function normalizarCampos(body, parcial) {
  const dados = {};
  const tem = campo => Object.prototype.hasOwnProperty.call(body, campo);

  if (!parcial || tem('nome')) {
    const nome = String(body.nome ?? '').trim();
    if (nome.length < 3 || nome.length > 120) {
      return { erro: 'Informe o nome completo.' };
    }
    dados.nome = nome;
  }

  if (!parcial || tem('email')) {
    const email = String(body.email ?? '').trim().toLowerCase();
    if (!EMAIL_REGEX.test(email) || email.length > 160) {
      return { erro: 'E-mail inválido.' };
    }
    dados.email = email;
  }

  if (!parcial || tem('perfil')) {
    const perfil = String(body.perfil ?? '').trim().toUpperCase();
    if (!PERFIS.includes(perfil)) {
      return { erro: 'Perfil inválido.' };
    }
    dados.perfil = perfil;
  }

  if (tem('especialidade')) {
    dados.especialidade = String(body.especialidade ?? '').trim().slice(0, 80);
  }

  if (tem('crm')) {
    dados.crm = String(body.crm ?? '').trim().slice(0, 30);
  }

  if (tem('cpf')) {
    const cpf = String(body.cpf ?? '').replace(/\D/g, '');
    if (cpf && !cpfValido(cpf)) {
      return { erro: 'CPF inválido.' };
    }
    dados.cpf = cpf || null;
  }

  if (tem('tem_agenda')) {
    const valor = String(body.tem_agenda ?? '').trim().toUpperCase();
    dados.tem_agenda = valor === 'SIM' ? 'SIM' : 'NÃO';
  }

  return { dados };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  let sessao;

  try {
    sessao = await validarSessao(req);
  } catch {
    return responder(res, 401, {
      sucesso: false,
      erro: 'Sessão inválida ou ausente.'
    });
  }

  const isAdmin =
    String(sessao.perfil || '').trim().toUpperCase() === 'ADMIN';
  const meuId = Number(sessao.id_profissional);
  const { method } = req;
  const query = req.query || {};

  try {
    // =========================================
    // GET - CONSULTAR USUÁRIOS
    // =========================================
    if (method === 'GET') {
      const podeLer = isAdmin || await exigirModulo(sessao, 'usuarios');

      if (!podeLer) {
        return responder(res, 403, {
          sucesso: false,
          erro: 'Acesso negado ao módulo de usuários.'
        });
      }

      if (query.id !== undefined) {
        const id = idValido(query.id);

        if (!id) {
          return responder(res, 400, {
            sucesso: false,
            erro: 'ID de usuário inválido.'
          });
        }

        const { ok, data } = await sb(
          `usuarios?select=${CAMPOS_USUARIO}&id_profissional=eq.${id}&limit=1`
        );

        if (!ok) {
          return responder(res, 502, {
            sucesso: false,
            erro: 'Erro ao consultar usuário.'
          });
        }

        return responder(res, 200, {
          sucesso: true,
          usuario: Array.isArray(data) ? data[0] || null : null
        });
      }

      let path = `usuarios?select=${CAMPOS_USUARIO}&order=nome.asc`;

      if (query.nome) {
        // remove curingas/separadores do PostgREST digitados pelo usuário
        const termo = String(query.nome)
          .replace(/[*,()%_\\]/g, ' ')
          .trim()
          .slice(0, 60);

        if (termo) {
          path += `&nome=ilike.*${encodeURIComponent(termo)}*`;
        }
      }

      if (query.perfil) {
        path += `&perfil=eq.${encodeURIComponent(String(query.perfil).toUpperCase())}`;
      }

      const { ok, data } = await sb(path);

      if (!ok) {
        return responder(res, 502, {
          sucesso: false,
          erro: 'Erro ao carregar usuários.'
        });
      }

      return responder(res, 200, {
        sucesso: true,
        dados: Array.isArray(data) ? data : []
      });
    }

    // =========================================
    // ALTERAÇÕES: SOMENTE ADMIN
    // =========================================
    if (!isAdmin) {
      return responder(res, 403, {
        sucesso: false,
        erro: 'Acesso negado. Apenas ADMIN pode alterar usuários.'
      });
    }

    // =========================================
    // POST - CRIAR USUÁRIO (Auth + cadastro)
    // =========================================
    if (method === 'POST') {
      const body = lerJson(req);

      if (!body) {
        return responder(res, 400, { sucesso: false, erro: 'Dados inválidos.' });
      }

      const { dados, erro } = normalizarCampos(body, false);

      if (erro) {
        return responder(res, 400, { sucesso: false, erro });
      }

      if (!dados.tem_agenda) dados.tem_agenda = 'NÃO';

      // 1) Identidade no Supabase Auth (senha aleatória que ninguém conhece;
      //    o usuário define a própria senha pelo "Esqueci minha senha").
      const auth = await authAdmin('users', 'POST', {
        email: dados.email,
        password: gerarSenhaAleatoria(32),
        email_confirm: true
      });

      if (!auth.ok) {
        const jaExiste =
          auth.status === 422 ||
          /already|registered|exists/i.test(JSON.stringify(auth.data || ''));

        return responder(res, jaExiste ? 409 : 502, {
          sucesso: false,
          erro: jaExiste
            ? 'Já existe um usuário com este e-mail.'
            : 'Erro ao criar o acesso do usuário.'
        });
      }

      const authId = auth.data?.id;

      if (!authId) {
        return responder(res, 502, {
          sucesso: false,
          erro: 'Erro ao criar o acesso do usuário.'
        });
      }

      // 2) Cadastro profissional vinculado à identidade
      let novoId = null;

      for (let tentativa = 0; tentativa < 3 && !novoId; tentativa++) {
        const rMax = await sb(
          'usuarios?select=id_profissional&order=id_profissional.desc&limit=1'
        );

        if (!rMax.ok) break;

        const proximo =
          (Array.isArray(rMax.data) && rMax.data.length
            ? parseInt(rMax.data[0].id_profissional, 10)
            : 0) + 1;

        const ins = await sb(
          'usuarios',
          'POST',
          { id_profissional: proximo, ...dados, auth_user_id: authId },
          { Prefer: 'return=minimal' }
        );

        if (ins.ok) {
          novoId = proximo;
        } else if (ins.status !== 409) {
          break;
        }
      }

      if (!novoId) {
        // desfaz a identidade para não deixar usuário órfão no Auth
        await authAdmin(`users/${authId}`, 'DELETE');

        return responder(res, 502, {
          sucesso: false,
          erro: 'Erro ao gravar o cadastro do usuário.'
        });
      }

      // 3) Envia o código para o primeiro acesso (best effort)
      let conviteEnviado = false;

      if (ANON_KEY) {
        try {
          const r = await fetch(`${SUPABASE_URL}/auth/v1/recover`, {
            method: 'POST',
            headers: {
              apikey: ANON_KEY,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({ email: dados.email })
          });

          conviteEnviado = r.ok;
        } catch (e) {
          console.error('[api/usuarios] convite:', e.message);
        }
      }

      return responder(res, 200, {
        sucesso: true,
        id_profissional: novoId,
        convite_enviado: conviteEnviado
      });
    }

    // =========================================
    // PATCH - ATUALIZAR USUÁRIO
    // =========================================
    if (method === 'PATCH') {
      const id = idValido(query.id);

      if (!id) {
        return responder(res, 400, {
          sucesso: false,
          erro: 'ID de usuário inválido.'
        });
      }

      const body = lerJson(req);

      if (!body) {
        return responder(res, 400, { sucesso: false, erro: 'Dados inválidos.' });
      }

      const { dados, erro } = normalizarCampos(body, true);

      if (erro) {
        return responder(res, 400, { sucesso: false, erro });
      }

      if (!Object.keys(dados).length) {
        return responder(res, 400, {
          sucesso: false,
          erro: 'Nenhum campo para atualizar.'
        });
      }

      if (id === meuId && dados.perfil && dados.perfil !== 'ADMIN') {
        return responder(res, 400, {
          sucesso: false,
          erro: 'Você não pode remover seu próprio perfil de administrador.'
        });
      }

      const alvo = await sb(
        `usuarios?select=id_profissional,email,auth_user_id&id_profissional=eq.${id}&limit=1`
      );

      if (!alvo.ok) {
        return responder(res, 502, {
          sucesso: false,
          erro: 'Erro ao consultar usuário.'
        });
      }

      if (!Array.isArray(alvo.data) || !alvo.data.length) {
        return responder(res, 404, {
          sucesso: false,
          erro: 'Usuário não encontrado.'
        });
      }

      const atual = alvo.data[0];
      const emailAntigo = String(atual.email || '').toLowerCase();
      let emailAlteradoNoAuth = false;

      // O e-mail é o login: precisa mudar também no Supabase Auth
      if (dados.email && dados.email !== emailAntigo && atual.auth_user_id) {
        const rAuth = await authAdmin(`users/${atual.auth_user_id}`, 'PUT', {
          email: dados.email,
          email_confirm: true
        });

        if (!rAuth.ok) {
          return responder(res, rAuth.status === 422 ? 409 : 502, {
            sucesso: false,
            erro:
              rAuth.status === 422
                ? 'Já existe um usuário com este e-mail.'
                : 'Erro ao atualizar o e-mail de acesso.'
          });
        }

        emailAlteradoNoAuth = true;
      }

      const up = await sb(
        `usuarios?id_profissional=eq.${id}`,
        'PATCH',
        dados,
        { Prefer: 'return=minimal' }
      );

      if (!up.ok) {
        if (emailAlteradoNoAuth && emailAntigo) {
          await authAdmin(`users/${atual.auth_user_id}`, 'PUT', {
            email: emailAntigo,
            email_confirm: true
          });
        }

        return responder(res, 502, {
          sucesso: false,
          erro: 'Erro ao atualizar usuário.'
        });
      }

      return responder(res, 200, { sucesso: true });
    }

    // =========================================
    // DELETE - EXCLUIR USUÁRIO
    // =========================================
    if (method === 'DELETE') {
      const id = idValido(query.id);

      if (!id) {
        return responder(res, 400, {
          sucesso: false,
          erro: 'ID de usuário inválido.'
        });
      }

      if (id === meuId) {
        return responder(res, 400, {
          sucesso: false,
          erro: 'Você não pode excluir o próprio usuário.'
        });
      }

      const alvo = await sb(
        `usuarios?select=id_profissional,auth_user_id&id_profissional=eq.${id}&limit=1`
      );

      if (!alvo.ok) {
        return responder(res, 502, {
          sucesso: false,
          erro: 'Erro ao consultar usuário.'
        });
      }

      if (!Array.isArray(alvo.data) || !alvo.data.length) {
        return responder(res, 404, {
          sucesso: false,
          erro: 'Usuário não encontrado.'
        });
      }

      const authId = alvo.data[0].auth_user_id;

      // guarda as permissões para restaurar se a exclusão falhar
      const backup = await sb(
        `permissoes_usuarios?select=id_profissional,modulo_chave,permitido&id_profissional=eq.${id}`
      );

      await sb(`permissoes_usuarios?id_profissional=eq.${id}`, 'DELETE');

      const del = await sb(`usuarios?id_profissional=eq.${id}`, 'DELETE');

      if (!del.ok) {
        if (backup.ok && Array.isArray(backup.data) && backup.data.length) {
          await sb('permissoes_usuarios', 'POST', backup.data);
        }

        return responder(res, del.status === 409 ? 409 : 502, {
          sucesso: false,
          erro:
            del.status === 409
              ? 'Este usuário possui registros vinculados e não pode ser excluído.'
              : 'Erro ao excluir usuário.'
        });
      }

      if (authId) {
        const rAuth = await authAdmin(`users/${authId}`, 'DELETE');

        if (!rAuth.ok) {
          console.error('[api/usuarios] auth delete falhou:', rAuth.status);
        }
      }

      return responder(res, 200, { sucesso: true });
    }

    return responder(res, 405, {
      sucesso: false,
      erro: 'Método não permitido.'
    });

  } catch (error) {
    console.error('[api/usuarios] Erro interno:', error.message);

    return responder(res, 500, {
      sucesso: false,
      erro: 'Erro interno ao processar usuários.'
    });
  }
}
