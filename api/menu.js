// api/menu.js
import { sb, validarSessao } from './_seguranca.js';

// Gera a chave do módulo. DEVE ser igual à usada na Central de Acessos
// (config_acessos.html) e no dashboard.html:
//   1) modulo_chave, se existir
//   2) nome da página sem .html
//   3) descrição sem acento (usado pelos grupos do menu, que não têm página)
function chaveModulo(item) {
  if (item.modulo_chave) return String(item.modulo_chave).toLowerCase().trim();

  const pagina = String(item.pagina || '')
    .replace(/\.html$/i, '')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .toLowerCase();

  if (pagina) return pagina;

  return String(item.descricao || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .toLowerCase();
}

const ehFilho = item => String(item.ordem).includes('.');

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
      ordem:        item.ordem     || item.Ordem     || item.ORDEM,
      descricao:    item.descricao || item.Descricao || item.Descrição,
      pagina:       item.pagina    || item.Pagina,
      icone:        item.icone     || 'bi-folder2',
      modulo_chave: item.modulo_chave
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

    const permitido = item =>
      String(item.pagina || '').toLowerCase() !== 'config_acessos.html' &&
      mapaPermissoes[chaveModulo(item)] === true;

    // Grupo (pai) aparece se tiver pelo menos um filho liberado.
    // Item sem filhos (ex.: Pacientes) aparece se ele próprio estiver liberado.
    const itensFiltrados = [];

    menuTratado
      .filter(item => !ehFilho(item))
      .forEach(pai => {
        const filhosDoPai = menuTratado.filter(i =>
          String(i.ordem).startsWith(pai.ordem + '.')
        );

        if (filhosDoPai.length === 0) {
          if (permitido(pai)) itensFiltrados.push(pai);
          return;
        }

        const filhosLiberados = filhosDoPai.filter(permitido);

        if (filhosLiberados.length) {
          itensFiltrados.push(pai, ...filhosLiberados);
        }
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
