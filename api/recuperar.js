// api/recuperar.js
// Recuperação de senha por código (OTP) usando o Supabase Auth + seu Gmail (nodemailer).
//
// Passo 1  POST { acao: 'solicitar', email }
//          -> gera o código no Supabase (sem enviar e-mail) e envia pelo seu Gmail
// Passo 2  POST { acao: 'redefinir', email, codigo, nova_senha }
//          -> valida o código, grava a nova senha e encerra todas as sessões antigas
import nodemailer from 'nodemailer';
import {
  SUPABASE_URL,
  ANON_KEY,
  sb,
  authAdmin,
  buscarConfig,
  lerJson
} from './_seguranca.js';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Intervalo mínimo entre códigos para o mesmo usuário.
// (Pedir código NÃO altera a senha, então não precisa mais ser 15 min.)
const INTERVALO_MINUTOS = 2;

// Mesma resposta exista o e-mail ou não (evita descobrir quem é cadastrado)
const MENSAGEM_GENERICA =
  'Se o e-mail estiver cadastrado, enviamos um código de verificação. ' +
  `Se você pediu há pouco, aguarde ${INTERVALO_MINUTOS} minutos antes de tentar de novo.`;

function senhaForte(senha) {
  return (
    typeof senha === 'string' &&
    senha.length >= 10 &&
    senha.length <= 72 &&
    /[A-Za-z]/.test(senha) &&
    /\d/.test(senha)
  );
}

async function authPublico(caminho, metodo, corpo = null, token = null) {
  const headers = {
    apikey: ANON_KEY,
    'Content-Type': 'application/json'
  };

  if (token) headers.Authorization = `Bearer ${token}`;

  const r = await fetch(`${SUPABASE_URL}/auth/v1/${caminho}`, {
    method: metodo,
    headers,
    ...(corpo ? { body: JSON.stringify(corpo) } : {})
  });

  let data = null;

  try {
    data = await r.json();
  } catch {
    data = null;
  }

  return { ok: r.ok, status: r.status, data };
}

async function enviarCodigo(destino, codigo) {
  // Prefira variáveis de ambiente da Vercel (GMAIL_USER / GMAIL_APP_PASSWORD).
  // Se não existirem, usa a tabela configuracoes como antes.
  const gmailUser = process.env.GMAIL_USER || await buscarConfig('email_cadastrado');
  const gmailPass = process.env.GMAIL_APP_PASSWORD || await buscarConfig('email_senha_api');

  if (!gmailUser || !gmailPass) {
    throw new Error('Configuracoes de e-mail ausentes');
  }

  const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: { user: gmailUser, pass: gmailPass }
  });

  await transporter.sendMail({
    from: `"Suporte Online-Med" <${gmailUser}>`,
    to: destino,
    subject: 'Código de recuperação de acesso - Online-Med',
    html: `
      <div style="font-family:sans-serif;max-width:500px;padding:20px;border:1px solid #eee;border-radius:10px;">
        <h2 style="color:#0089a5;">Recuperação de acesso</h2>
        <p>Use o código abaixo na tela de login do <strong>Online-Med</strong> para criar uma nova senha:</p>
        <div style="background:#f8f9fa;padding:20px;text-align:center;font-size:30px;letter-spacing:6px;
                    font-weight:bold;color:#0089a5;border-radius:5px;border:1px dashed #0089a5;">
          ${codigo}
        </div>
        <p style="margin-top:20px;font-size:13px;color:#666;">
          O código expira em pouco tempo. Se você não pediu a recuperação, ignore este e-mail:
          sua senha continua a mesma.
        </p>
      </div>`
  });
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST') {
    return res.status(405).json({ sucesso: false, mensagem: 'Metodo nao permitido' });
  }

  if (!ANON_KEY) {
    console.error('[recuperar] SUPABASE_ANON_KEY nao configurada');
    return res.status(500).json({ sucesso: false, mensagem: 'Servico indisponivel' });
  }

  const body = lerJson(req);

  if (!body) {
    return res.status(400).json({ sucesso: false, mensagem: 'Dados invalidos' });
  }

  const acao = String(body.acao || '').toLowerCase();
  const email = String(body.email || '').trim().toLowerCase();

  if (!EMAIL_REGEX.test(email) || email.length > 160) {
    return res.status(400).json({ sucesso: false, mensagem: 'Informe um e-mail válido.' });
  }

  try {
    // ---------- PASSO 1: gerar e enviar o código ----------
    if (acao === 'solicitar') {
      const resposta = () =>
        res.status(200).json({ sucesso: true, mensagem: MENSAGEM_GENERICA });

      const { ok, data } = await sb(
        `usuarios?select=id_profissional,auth_user_id,ultimo_reset_at&email=eq.${encodeURIComponent(email)}&limit=1`
      );

      const usuario = ok && Array.isArray(data) ? data[0] : null;

      // Não cadastrado ou ainda sem acesso no Auth: responde igual, não envia nada
      if (!usuario || !usuario.auth_user_id) return resposta();

      if (usuario.ultimo_reset_at) {
        const minutos = (Date.now() - new Date(usuario.ultimo_reset_at).getTime()) / 60000;
        if (minutos < INTERVALO_MINUTOS) return resposta();
      }

      // O Supabase gera o código mas NÃO envia e-mail (quem envia é o Gmail abaixo)
      const link = await authAdmin('generate_link', 'POST', { type: 'recovery', email });
      const codigo = link.data?.email_otp;

      if (!link.ok || !codigo) {
        console.error('[recuperar.solicitar] generate_link status', link.status);
        return resposta();
      }

      try {
        await enviarCodigo(email, codigo);
      } catch (e) {
        console.error('[recuperar.solicitar] e-mail:', e.message);
        return resposta();
      }

      await sb(
        `usuarios?id_profissional=eq.${usuario.id_profissional}`,
        'PATCH',
        { ultimo_reset_at: new Date().toISOString() },
        { Prefer: 'return=minimal' }
      );

      return resposta();
    }

    // ---------- PASSO 2: validar código e trocar senha ----------
    if (acao === 'redefinir') {
      const codigo = String(body.codigo || '').replace(/\s+/g, '');

      if (!/^\d{6,10}$/.test(codigo)) {
        return res.status(400).json({ sucesso: false, mensagem: 'Código inválido.' });
      }

      if (!senhaForte(body.nova_senha)) {
        return res.status(400).json({
          sucesso: false,
          mensagem: 'A senha deve ter de 10 a 72 caracteres, com letras e números.'
        });
      }

      const v = await authPublico('verify', 'POST', {
        type: 'recovery',
        email,
        token: codigo
      });

      const token = v.data?.access_token;

      if (!v.ok || !token) {
        return res.status(400).json({
          sucesso: false,
          mensagem: 'Código inválido ou expirado.'
        });
      }

      const up = await authPublico('user', 'PUT', { password: body.nova_senha }, token);

      // Encerra TODAS as sessões (inclusive a criada pelo código)
      await authPublico('logout?scope=global', 'POST', null, token);

      if (!up.ok) {
        const codigoErro = up.data?.error_code || up.data?.code;

        const mensagem =
          codigoErro === 'same_password'
            ? 'A nova senha deve ser diferente da atual.'
            : codigoErro === 'weak_password'
              ? 'Senha muito fraca. Use uma senha mais difícil de adivinhar.'
              : 'Não foi possível definir a senha. Solicite um novo código.';

        return res.status(400).json({ sucesso: false, mensagem });
      }

      return res.status(200).json({
        sucesso: true,
        mensagem: 'Senha alterada. Entre com a nova senha.'
      });
    }

    return res.status(400).json({ sucesso: false, mensagem: 'Ação inválida.' });

  } catch (error) {
    console.error('[recuperar] Erro:', error.message);

    return res.status(500).json({
      sucesso: false,
      mensagem: 'Erro interno. Tente novamente.'
    });
  }
}
