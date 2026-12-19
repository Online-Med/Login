// api/configuracoes.js

import atendimentoHandler from './_config_atendimento.js';
import configuracoesHandler from './_configuracoes.js';

export default async function handler(req, res) {
  const rota = req.query?.__rota;

  if (rota === 'config_atendimento') {
    return atendimentoHandler(req, res);
  }

  if (rota === undefined) {
    return configuracoesHandler(req, res);
  }

  return res.status(404).json({
    sucesso: false,
    erro: 'Rota não encontrada.'
  });
}
