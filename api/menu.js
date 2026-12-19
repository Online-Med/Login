// api/menu.js
import { SUPABASE_URL, sbHeaders, validarSessao } from './_seguranca.js';

function gerarChavePagina(pagina = '') {
  return String(pagina || '')
    .replace(/\.html$/i, '')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .toLowerCase();
}

export default async function handler(req, res) {
  let sessao;
  try {
    sessao = await validarSessao(req);
  } catch (e) {
    return res.status(401).json({ erro: e.message });
  }

  try {
    // Se validarSessao já retornar { email, perfil, id_profissional }, usa direto;
    // caso contrário, busca na tabela usuarios pelo email do header
    const emailHeader = (
      sessao?.email ||
      req.headers['x-user-email'] ||
      ''
    ).trim().toLowerCase();

    if (!emailHeader) {
      return res.status(401).json({ erro: 'Usuário não identificado na sessão.' });
    }

    const rUser = await fetch(
      `${SUPABASE_URL}/rest/v1/usuarios?select=id_profissional,email,perfil&email=ilike.${encodeURIComponent(emailHeader)}&limit=1`,
      { headers: sbHeaders }
    );
    const users = await rUser.json();
    const usuarioBanco = Array.isArray(users) ? users[0] : null;

    if (!usuarioBanco) {
      return res.status(401).json({ erro: 'Usuário não encontrado.' });
    }

    const rMenu = await fetch(`${SUPABASE_URL}/rest/v1/menu?select=*`, {
      headers: { ...sbHeaders, 'Prefer': 'count=exact' }
    });
    const rawData = await rMenu.json();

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

    const perfilUpper = String(usuarioBanco.perfil || '').toUpperCase();

    if (perfilUpper === 'ADMIN') {
      return res.status(200).json({
        itens: menuTratado,
        perfil: perfilUpper,
        permissoes: null
      });
    }

    // Busca permissões do usuário na tabela permissoes_usuarios
    const rPerm = await fetch(
      `${SUPABASE_URL}/rest/v1/permissoes_usuarios?select=modulo_chave,permitido&id_profissional=eq.${encodeURIComponent(usuarioBanco.id_profissional)}`,
      { headers: sbHeaders }
    );
    const permsRows = await rPerm.json();

    const mapaPermissoes = {};
    if (Array.isArray(permsRows)) {
      permsRows.forEach(p => {
        if (p.modulo_chave) {
          mapaPermissoes[String(p.modulo_chave).toLowerCase()] = Boolean(p.permitido);
        }
      });
    }

    const itensFiltrados = menuTratado.filter(item => {
      const pagLower = String(item.pagina || '').toLowerCase();
      if (pagLower === 'config_acessos.html') return false;
      const chave = gerarChavePagina(item.pagina);
      return Boolean(mapaPermissoes[chave]);
    });

    return res.status(200).json({
      itens: itensFiltrados,
      perfil: perfilUpper,
      permissoes: mapaPermissoes
    });

  } catch (error) {
    return res.status(500).json({ erro: error.message });
  }
}
