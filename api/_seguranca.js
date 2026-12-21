// ════════════════════════════════════════════════════════════════════
//  api/_seguranca.js
//  ⚠️  ESTE ARQUIVO USA ES MODULES — NÃO ADICIONE module.exports AQUI
//  O underscore no nome impede que o Vercel exponha como rota pública.
//  Coloque este arquivo DENTRO da pasta api/ junto com os outros .js
// ════════════════════════════════════════════════════════════════════
// api/_seguranca.js
// ONLINE-MED - Autenticacao Supabase Auth

import { randomInt } from 'node:crypto';

export const SUPABASE_URL =
  process.env.SUPABASE_URL ||
  'https://pijymmyhtjvgfnpazjww.supabase.co';

export const SERVICE_KEY =
  process.env.SUPABASE_SERVICE_ROLE_KEY || '';

export const ANON_KEY =
  process.env.SUPABASE_ANON_KEY || '';

export const COOKIE_NAME = 'onlinemed_session';

export const sbHeaders = {
  apikey: SERVICE_KEY,
  Authorization: `Bearer ${SERVICE_KEY}`,
  'Content-Type': 'application/json'
};

// Consulta ao banco usando credenciais do servidor
export async function sb(
  path,
  method = 'GET',
  body = null,
  extraHeaders = {}
) {
  try {
    if (!SERVICE_KEY) {
      throw new Error('Chave do servidor nao configurada');
    }

    const response = await fetch(
      `${SUPABASE_URL}/rest/v1/${path}`,
      {
        method,
        headers: {
          ...sbHeaders,
          ...extraHeaders
        },
        ...(body !== null
          ? { body: JSON.stringify(body) }
          : {})
      }
    );

    const text = await response.text();

    let data = null;

    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }

    return {
      ok: response.ok,
      status: response.status,
      data
    };

  } catch (error) {
    console.error(
      '[seguranca.sb]',
      error.message
    );

    return {
      ok: false,
      status: 0,
      data: null,
      error: 'Falha na comunicacao com o banco'
    };
  }
}

// Extrai cookie da requisicao
export function obterCookie(req, nome = COOKIE_NAME) {
  const cookies = String(req.headers.cookie || '')
    .split(';');

  for (const item of cookies) {
    const separador = item.indexOf('=');

    if (separador === -1) continue;

    const chave = item.slice(0, separador).trim();

    if (chave === nome) {
      return item.slice(separador + 1).trim();
    }
  }

  return null;
}

// Consulta a identidade diretamente no Supabase Auth
export async function obterIdentidadeAuth(token) {
  if (!token || !ANON_KEY) {
    throw new Error('Sessao invalida');
  }

  const response = await fetch(
    `${SUPABASE_URL}/auth/v1/user`,
    {
      method: 'GET',
      headers: {
        apikey: ANON_KEY,
        Authorization: `Bearer ${token}`
      },
      cache: 'no-store'
    }
  );

  if (!response.ok) {
    throw new Error('Sessao invalida ou expirada');
  }

  const usuario = await response.json();

  if (!usuario?.id) {
    throw new Error('Identidade nao encontrada');
  }

  return usuario;
}

// Valida a sessao e identifica o profissional
export async function validarSessao(req) {
  const token = obterCookie(req);

  if (!token) {
    throw new Error('Nao autorizado: sessao ausente');
  }

  // Protecao adicional para requisicoes que alteram dados
  const metodo = String(req.method || 'GET').toUpperCase();

  if (!['GET', 'HEAD', 'OPTIONS'].includes(metodo)) {
    const origem = req.headers.origin;

    if (origem) {
      const host = req.headers['x-forwarded-host'] ||
                   req.headers.host;

      let origemHost;

      try {
        origemHost = new URL(origem).host;
      } catch {
        throw new Error('Origem invalida');
      }

      if (origemHost !== host) {
        throw new Error('Origem nao autorizada');
      }
    }
  }

  // O email enviado pelo navegador nao e usado
  const identidade = await obterIdentidadeAuth(token);

  const { ok, data } = await sb(
    `usuarios?auth_user_id=eq.${encodeURIComponent(identidade.id)}&select=id_profissional,nome,email,perfil,auth_user_id&limit=1`
  );

  if (!ok || !Array.isArray(data) || data.length !== 1) {
    throw new Error('Usuario sem cadastro autorizado');
  }

  const profissional = data[0];

  return {
    id_profissional: profissional.id_profissional,
    nome: profissional.nome,
    email: profissional.email,
    perfil: profissional.perfil,
    auth_user_id: identidade.id
  };
}

// Gerador criptograficamente seguro
export function gerarSenhaAleatoria(tamanho = 12) {
  const maiusculas = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const minusculas = 'abcdefghjkmnpqrstuvwxyz';
  const numeros = '23456789';
  const especiais = '@#$%&*!';

  const tamanhoSeguro = Math.max(
    8,
    Math.min(128, Number.isInteger(tamanho) ? tamanho : 12)
  );

  const grupos = [
    maiusculas,
    minusculas,
    numeros,
    especiais
  ];

  const todos = grupos.join('');

  const caracteres = grupos.map(
    grupo => grupo[randomInt(grupo.length)]
  );

  while (caracteres.length < tamanhoSeguro) {
    caracteres.push(todos[randomInt(todos.length)]);
  }

  for (let i = caracteres.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);

    [caracteres[i], caracteres[j]] =
      [caracteres[j], caracteres[i]];
  }

  return caracteres.join('');
}

// Mantem compatibilidade com configuracoes antigas
export async function buscarConfig(idOuChave) {
  if (typeof idOuChave === 'string') {
    const { ok, data } = await sb(
      `configuracoes?chave_config=eq.${encodeURIComponent(idOuChave)}&select=valor&limit=1`
    );

    if (!ok || !Array.isArray(data) || !data.length) {
      return null;
    }

    return data[0].valor;
  }

  const { ok, data } = await sb(
    `configuracoes?id_profissional=eq.${encodeURIComponent(idOuChave)}&select=chave_config,valor`
  );

  if (!ok || !Array.isArray(data)) {
    return {};
  }

  const config = {};

  data.forEach(row => {
    config[row.chave_config] = row.valor;
  });

  return config;
}

// ════════════════════════════════════════════════════════════════════
//  ADICIONADO: utilitários compartilhados pelas rotas
// ════════════════════════════════════════════════════════════════════

// Le o corpo JSON com seguranca (retorna null se invalido)
export function lerJson(req) {
  try {
    const corpo =
      typeof req.body === 'string' ? JSON.parse(req.body) : req.body;

    return corpo && typeof corpo === 'object' && !Array.isArray(corpo)
      ? corpo
      : null;
  } catch {
    return null;
  }
}

// Valida identificador numerico positivo (aceita so digitos)
export function idValido(valor) {
  if (!/^\d{1,15}$/.test(String(valor ?? ''))) return null;

  const numero = Number(valor);

  return Number.isSafeInteger(numero) && numero > 0 ? numero : null;
}

// Chamadas a API administrativa do Supabase Auth (criar/alterar/excluir usuarios)
export async function authAdmin(path, method = 'GET', body = null) {
  if (!SERVICE_KEY) {
    return { ok: false, status: 0, data: null, error: 'Chave do servidor nao configurada' };
  }

  try {
    const response = await fetch(
      `${SUPABASE_URL}/auth/v1/admin/${path}`,
      {
        method,
        headers: {
          apikey: SERVICE_KEY,
          Authorization: `Bearer ${SERVICE_KEY}`,
          'Content-Type': 'application/json'
        },
        ...(body !== null ? { body: JSON.stringify(body) } : {})
      }
    );

    const text = await response.text();
    let data = null;

    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }

    return { ok: response.ok, status: response.status, data };
  } catch (error) {
    console.error('[seguranca.authAdmin]', error.message);
    return { ok: false, status: 0, data: null, error: 'Falha na comunicacao com o Auth' };
  }
}

// Autorizacao por modulo: ADMIN sempre pode; os demais dependem de permissoes_usuarios.
// Use em TODA rota de dados (pacientes, agenda, prontuario...):
//   if (!(await exigirModulo(sessao, 'pacientes'))) return res.status(403)...
// Aceita um módulo ('pacientes') ou uma lista (['agenda','atendimento']):
// basta ter permissão em UM deles.
export async function exigirModulo(sessao, modulos) {
  if (String(sessao?.perfil || '').trim().toUpperCase() === 'ADMIN') {
    return true;
  }

  if (!sessao?.id_profissional) return false;

  const lista = (Array.isArray(modulos) ? modulos : [modulos])
    .map(m => String(m).toLowerCase())
    .filter(m => /^[a-z0-9_]{1,60}$/.test(m));

  if (!lista.length) return false;

  const { ok, data } = await sb(
    `permissoes_usuarios?select=permitido&id_profissional=eq.${encodeURIComponent(sessao.id_profissional)}&modulo_chave=in.(${lista.join(',')})&permitido=eq.true&limit=1`
  );

  return ok && Array.isArray(data) && data.length > 0;
}

// Confere se a requisicao veio do proprio site (protecao extra contra CSRF).
// Lanca erro se a origem for diferente; sem header Origin nao bloqueia.
export function conferirOrigem(req) {
  const origem = req.headers.origin;

  if (!origem) return;

  const host = req.headers['x-forwarded-host'] || req.headers.host;

  let origemHost;

  try {
    origemHost = new URL(origem).host;
  } catch {
    throw new Error('Origem invalida');
  }

  if (origemHost !== host) {
    throw new Error('Origem nao autorizada');
  }
}
