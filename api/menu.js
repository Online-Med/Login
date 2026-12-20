// api/menu.js
import { sb, validarSessao } from './_seguranca.js';

function gerarChavePagina(pagina = '') {
  return String(pagina || '')
    .replace(/\.html$/i, '')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .toLowerCase();
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  let sessao;

  try {
    sessao = await validarSessao(req);
  } catch {
    return res.status(401).json({ erro: 'Sessão inválida ou ausente.' });
  }

  try {
    // Identidade e perfil vêm da sessão validada no servidor.
    // Nada vindo do navegador (header x-user-email etc.) é usado.
    const perfilUpper = String(sessao.perfil || '').trim().toUpperCase();

    const rMenu = await sb('menu?select=*');

    if (!rMenu.ok) {
      return res.status(502).json({ erro: 'Erro ao carregar o menu.' });
    }

    const rawData = rMenu.data;

    if (!Array.isArray(rawData) || !rawData.length) {
      return res.status(200).json({ itens: [], permissoes: {} });
    }

    const menuTratado = rawData.map(item => ({
      ordem:     item.ordem     || item.Ordem     || item.ORDEM,
      descricao: item.descricao || item.Descricao || item.Descrição,
      pagina:    item.pagina    || item.Pagina,
      icone:     item.icone     || 'bi-folder2'
    }));

    menuTratado.sort((a, b) =>
      String(a.ordem).localeCompare(String(b.ordem), undefined, { numeric: true })
    );

    if (perfilUpper === 'ADMIN') {
      return res.status(200).json({
        itens: menuTratado,
        perfil: perfilUpper,
        permissoes: null
      });
    }

    const rPerm = await sb(
      `permissoes_usuarios?select=modulo_chave,permitido&id_profissional=eq.${encodeURIComponent(sessao.id_profissional)}`
    );

    const mapaPermissoes = {};

    if (rPerm.ok && Array.isArray(rPerm.data)) {
      rPerm.data.forEach(p => {
        if (p.modulo_chave) {
          mapaPermissoes[String(p.modulo_chave).toLowerCase()] = Boolean(p.permitido);
        }
      });
    }

    const itensFiltrados = menuTratado.filter(item => {
      const pagLower = String(item.pagina || '').toLowerCase();
      if (pagLower === 'config_acessos.html') return false;
      return Boolean(mapaPermissoes[gerarChavePagina(item.pagina)]);
    });

    return res.status(200).json({
      itens: itensFiltrados,
      perfil: perfilUpper,
      permissoes: mapaPermissoes
    });

  } catch (error) {
    console.error('[api/menu] Erro:', error.message);
    return res.status(500).json({ erro: 'Erro interno ao carregar o menu.' });
  }
}
