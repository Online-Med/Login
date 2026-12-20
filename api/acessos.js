// api/acessos.js
import { sb, validarSessao, lerJson, idValido } from './_seguranca.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  let sessao;

  try {
    sessao = await validarSessao(req);
  } catch {
    return res.status(401).json({ sucesso: false, mensagem: 'Sessão inválida ou ausente.' });
  }

  // Perfil vem da sessão validada no servidor (nunca de header do navegador).
  if (String(sessao.perfil || '').trim().toUpperCase() !== 'ADMIN') {
    return res.status(403).json({ sucesso: false, mensagem: 'Acesso restrito a administradores.' });
  }

  try {
    if (req.method === 'GET') {
      const idProfissional = idValido(req.query?.id_profissional);

      if (!idProfissional) {
        return res.status(400).json({ sucesso: false, mensagem: 'id_profissional é obrigatório.' });
      }

      const { ok, data } = await sb(
        `permissoes_usuarios?select=modulo_chave,permitido&id_profissional=eq.${idProfissional}`
      );

      if (!ok) {
        return res.status(502).json({ sucesso: false, mensagem: 'Erro ao consultar permissões.' });
      }

      const permissoes = {};

      if (Array.isArray(data)) {
        data.forEach(item => {
          if (item.modulo_chave) {
            permissoes[String(item.modulo_chave).toLowerCase()] = Boolean(item.permitido);
          }
        });
      }

      return res.status(200).json({ sucesso: true, permissoes });
    }

    if (req.method === 'POST') {
      const body = lerJson(req);
      const idProfissional = idValido(body?.id_profissional);
      const modulos = body?.modulos;

      if (!idProfissional || !modulos || typeof modulos !== 'object' || Array.isArray(modulos)) {
        return res.status(400).json({ sucesso: false, mensagem: 'Dados inválidos para salvar permissões.' });
      }

      const registros = [];

      for (const [chave, permitido] of Object.entries(modulos)) {
        const modulo_chave = String(chave).toLowerCase();

        if (!/^[a-z0-9_]{1,60}$/.test(modulo_chave)) {
          return res.status(400).json({ sucesso: false, mensagem: 'Módulo inválido: ' + modulo_chave });
        }

        registros.push({
          id_profissional: idProfissional,
          modulo_chave,
          permitido: Boolean(permitido)
        });
      }

      // Guarda o estado atual: se a gravação nova falhar, restaura (evita usuário ficar sem nenhuma permissão)
      const atual = await sb(
        `permissoes_usuarios?select=id_profissional,modulo_chave,permitido&id_profissional=eq.${idProfissional}`
      );

      if (!atual.ok) {
        return res.status(502).json({ sucesso: false, mensagem: 'Erro ao consultar permissões atuais.' });
      }

      const del = await sb(`permissoes_usuarios?id_profissional=eq.${idProfissional}`, 'DELETE');

      if (!del.ok) {
        return res.status(502).json({ sucesso: false, mensagem: 'Erro ao atualizar permissões.' });
      }

      if (registros.length > 0) {
        const ins = await sb('permissoes_usuarios', 'POST', registros, { Prefer: 'return=minimal' });

        if (!ins.ok) {
          if (Array.isArray(atual.data) && atual.data.length) {
            await sb('permissoes_usuarios', 'POST', atual.data, { Prefer: 'return=minimal' });
          }

          return res.status(400).json({ sucesso: false, mensagem: 'Erro ao gravar permissões.' });
        }
      }

      return res.status(200).json({ sucesso: true });
    }

    return res.status(405).json({ sucesso: false, mensagem: 'Método não permitido.' });
  } catch (err) {
    console.error('[api/acessos] Erro:', err.message);
    return res.status(500).json({ sucesso: false, mensagem: 'Erro interno ao processar permissões.' });
  }
}
