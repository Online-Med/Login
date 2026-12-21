// api/login.js
// ONLINE-MED - Login com Supabase Auth + renovação automática da sessão
//
// POST   /api/login                → login (cria os cookies de sessão)
// POST   /api/login?acao=renovar   → renova a sessão (usado pelo dashboard)
// GET    /api/login                → quem sou eu (valida a sessão)
// DELETE /api/login                → logout

import {
  SUPABASE_URL,
  ANON_KEY,
  COOKIE_NAME,
  sb,
  validarSessao,
  obterCookie,
  conferirOrigem
} from './_seguranca.js';

const REFRESH_COOKIE = 'onlinemed_refresh';
const INICIO_COOKIE = 'onlinemed_inicio';

// Inatividade: sem uso por este tempo, a sessão cai (padrão 30 min).
// Pode ser ajustado na Vercel com SESSAO_IDLE_MINUTOS.
const IDLE_SEGUNDOS =
  Math.max(5, Number(process.env.SESSAO_IDLE_MINUTOS) || 30) * 60;

// Duração máxima absoluta: depois disso é preciso entrar de novo (padrão 12 h).
// Pode ser ajustado na Vercel com SESSAO_MAX_HORAS.
const MAX_SEGUNDOS =
  Math.max(1, Number(process.env.SESSAO_MAX_HORAS) || 12) * 3600;

function montarCookie(nome, valor, segundos) {
  return [
    `${nome}=${valor}`,
    'HttpOnly',
    'Secure',
    'SameSite=Strict',
    'Path=/',
    `Max-Age=${segundos}`
  ].join('; ');
}

function apagarCookies() {
  return [COOKIE_NAME, REFRESH_COOKIE, INICIO_COOKIE].map(nome =>
    montarCookie(nome, '', 0)
  );
}

// Cookies renovados a cada login/renovação (o INICIO_COOKIE só é criado no login)
function cookiesDeSessao(accessToken, refreshToken, expiresIn) {
  const acesso = Math.max(60, Math.min(IDLE_SEGUNDOS, Number(expiresIn) || 3600));

  return [
    montarCookie(COOKIE_NAME, accessToken, acesso),
    montarCookie(REFRESH_COOKIE, refreshToken, IDLE_SEGUNDOS)
  ];
}

async function trocarRefreshToken(refreshToken) {
  const resposta = await fetch(
    `${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`,
    {
      method: 'POST',
      headers: {
        apikey: ANON_KEY,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ refresh_token: refreshToken })
    }
  );

  if (!resposta.ok) return null;

  const dados = await resposta.json();

  if (!dados?.access_token || !dados?.refresh_token || !dados?.user?.id) {
    return null;
  }

  return dados;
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
    let token = obterCookie(req);
    const refresh = obterCookie(req, REFRESH_COOKIE);

    try {
      // Se o token de acesso já venceu, renova só para conseguir revogar a sessão
      if (!token && refresh && ANON_KEY) {
        const renovada = await trocarRefreshToken(refresh);
        token = renovada?.access_token || null;
      }

      if (token && ANON_KEY) {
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
      }
    } catch (error) {
      console.error('[login.logout]', error.message);
    }

    res.setHeader('Set-Cookie', apagarCookies());

    return res.status(200).json({ sucesso: true });
  }

  if (req.method !== 'POST') {
    return res.status(405).json({
      sucesso: false,
      mensagem: 'Metodo nao permitido'
    });
  }

  // ───────────── Renovar sessão ─────────────
  if (String(req.query?.acao || '') === 'renovar') {
    try {
      conferirOrigem(req);
    } catch {
      return res.status(403).json({ sucesso: false, mensagem: 'Origem nao autorizada' });
    }

    const refresh = obterCookie(req, REFRESH_COOKIE);
    const inicio = obterCookie(req, INICIO_COOKIE);

    // Sem refresh (inatividade) ou sem o marcador de início (passou do limite de 12 h)
    if (!ANON_KEY || !refresh || !inicio) {
      res.setHeader('Set-Cookie', apagarCookies());
      return res.status(401).json({ sucesso: false, mensagem: 'Sessao expirada' });
    }

    try {
      const renovada = await trocarRefreshToken(refresh);

      if (!renovada) {
        res.setHeader('Set-Cookie', apagarCookies());
        return res.status(401).json({ sucesso: false, mensagem: 'Sessao expirada' });
      }

      // O usuário pode ter sido removido/desvinculado desde o login
      const { ok, data } = await sb(
        `usuarios?auth_user_id=eq.${encodeURIComponent(renovada.user.id)}&select=id_profissional&limit=1`
      );

      if (!ok) {
        return res.status(502).json({ sucesso: false, mensagem: 'Falha ao validar cadastro' });
      }

      if (!Array.isArray(data) || data.length !== 1) {
        res.setHeader('Set-Cookie', apagarCookies());
        return res.status(403).json({ sucesso: false, mensagem: 'Usuario nao autorizado' });
      }

      res.setHeader(
        'Set-Cookie',
        cookiesDeSessao(renovada.access_token, renovada.refresh_token, renovada.expires_in)
      );

      return res.status(200).json({ sucesso: true });

    } catch (error) {
      console.error('[login.renovar] Erro:', error.message);
      return res.status(502).json({ sucesso: false, mensagem: 'Falha ao renovar sessao' });
    }
  }

  // ───────────── Login ─────────────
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

    if (!email || typeof senha !== 'string' || !senha) {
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
    const refreshToken = autenticacao.refresh_token;

    if (!authId || !token || !refreshToken) {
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

    // Cookies protegidos: acesso + renovação + marcador do início (limite absoluto)
    res.setHeader('Set-Cookie', [
      ...cookiesDeSessao(token, refreshToken, autenticacao.expires_in),
      montarCookie(INICIO_COOKIE, '1', MAX_SEGUNDOS)
    ]);

    return res.status(200).json({
      sucesso: true,
      usuario: profissional.nome,
      email: profissional.email,
      perfil: profissional.perfil,
      id_profissional: profissional.id_profissional
    });

  } catch (error) {
    console.error('[login] Erro:', error.message);

    return res.status(500).json({
      sucesso: false,
      mensagem: 'Erro interno na autenticacao'
    });
  }
}
