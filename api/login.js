// api/login.js
// ONLINE-MED - Login com Supabase Auth

import {
  SUPABASE_URL,
  ANON_KEY,
  COOKIE_NAME,
  sb,
  validarSessao,
  obterCookie
} from './_seguranca.js';

function criarCookie(token, duracao) {
  const segundos = Math.max(
    1,
    Math.min(3600, Math.floor(Number(duracao) || 3600))
  );

  return [
    `${COOKIE_NAME}=${token}`,
    'HttpOnly',
    'Secure',
    'SameSite=Strict',
    'Path=/',
    `Max-Age=${segundos}`
  ].join('; ');
}

function apagarCookie() {
  return [
    `${COOKIE_NAME}=`,
    'HttpOnly',
    'Secure',
    'SameSite=Strict',
    'Path=/',
    'Max-Age=0'
  ].join('; ');
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json');

  // Consultar sessao atual
  if (req.method === 'GET') {
    try {
      const usuario = await validarSessao(req);

      return res.status(200).json({
        sucesso: true,
        usuario: usuario.nome,
        email: usuario.email,
        perfil: usuario.perfil,
        id_profissional: usuario.id_profissional
      });

    } catch {
      return res.status(401).json({
        sucesso: false,
        mensagem: 'Sessao nao autenticada'
      });
    }
  }

  // Encerrar sessao
  if (req.method === 'DELETE') {
    const token = obterCookie(req);

    if (token && ANON_KEY) {
      try {
        await fetch(
          `${SUPABASE_URL}/auth/v1/logout?scope=local`,
          {
            method: 'POST',
            headers: {
              apikey: ANON_KEY,
              Authorization: `Bearer ${token}`
            }
          }
        );
      } catch (error) {
        console.error(
          '[login.logout]',
          error.message
        );
      }
    }

    res.setHeader('Set-Cookie', apagarCookie());

    return res.status(200).json({
      sucesso: true
    });
  }

  if (req.method !== 'POST') {
    return res.status(405).json({
      sucesso: false,
      mensagem: 'Metodo nao permitido'
    });
  }

  try {
    if (!ANON_KEY) {
      throw new Error('SUPABASE_ANON_KEY nao configurada');
    }

    const body =
      typeof req.body === 'string'
        ? JSON.parse(req.body)
        : req.body;

    const email = String(body?.email || '')
      .trim()
      .toLowerCase();

    const senha = body?.senha;

    if (
      !email ||
      typeof senha !== 'string' ||
      !senha
    ) {
      return res.status(400).json({
        sucesso: false,
        mensagem: 'Informe email e senha'
      });
    }

    // Autenticacao oficial do Supabase
    const resposta = await fetch(
      `${SUPABASE_URL}/auth/v1/token?grant_type=password`,
      {
        method: 'POST',
        headers: {
          apikey: ANON_KEY,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          email,
          password: senha
        })
      }
    );

    if (!resposta.ok) {
      return res.status(401).json({
        sucesso: false,
        mensagem: 'Email ou senha invalidos'
      });
    }

    const autenticacao = await resposta.json();

    const authId = autenticacao.user?.id;
    const token = autenticacao.access_token;

    if (!authId || !token) {
      return res.status(401).json({
        sucesso: false,
        mensagem: 'Nao foi possivel autenticar'
      });
    }

    // Confere vinculacao com o cadastro profissional
    const { ok, data } = await sb(
      `usuarios?auth_user_id=eq.${encodeURIComponent(authId)}&select=id_profissional,nome,email,perfil&limit=1`
    );

    if (!ok) {
      return res.status(502).json({
        sucesso: false,
        mensagem: 'Falha ao consultar cadastro profissional'
      });
    }

    if (!Array.isArray(data) || data.length !== 1) {
      return res.status(403).json({
        sucesso: false,
        mensagem: 'Usuario ainda nao autorizado no Online-Med'
      });
    }

    const profissional = data[0];

    // Cookie protegido
    res.setHeader(
      'Set-Cookie',
      criarCookie(token, autenticacao.expires_in)
    );

    return res.status(200).json({
      sucesso: true,
      usuario: profissional.nome,
      email: profissional.email,
      perfil: profissional.perfil,
      id_profissional: profissional.id_profissional
    });

  } catch (error) {
    console.error(
      '[login] Erro:',
      error.message
    );

    return res.status(500).json({
      sucesso: false,
      mensagem: 'Erro interno na autenticacao'
    });
  }
}
