/**
 * Finanzas de Monitoreo (solo datos de la intranet, archivo JSON):
 *   - costos de operación mensuales (software, operadores, gerencia) — visibles solo para
 *     el super administrador y los correos que él autorice, porque incluyen salarios;
 *   - enlaces cuenta Kronos → cliente facturado (para cruzar señal con facturación).
 * No lee ni escribe en SafeOne ni gSafeOne.
 */
const express = require('express');
const { readData, writeData } = require('../config/database');
const auth = require('../middleware/auth');
const lib = require('../lib/monitoringFinance');
const { BILLING_SUPER_EMAILS, isBillingSuper } = require('../lib/billingAnalysis');

const FILE = 'monitoring-finance.json';
const router = express.Router();

function read() {
  const d = readData(FILE);
  const o = d && !Array.isArray(d) ? d : {};
  return { costos: lib.cleanCosts(o.costos), acceso: lib.cleanEmails(o.acceso), enlaces: o.enlaces && typeof o.enlaces === 'object' ? o.enlaces : {}, historial: Array.isArray(o.historial) ? o.historial : [] };
}
function save(d, req, accion) {
  d.historial = [...d.historial, { accion, por: req.user?.email || 'desconocido', en: new Date().toISOString() }].slice(-300);
  writeData(FILE, d);
}
function view(d, user) {
  const ver = lib.canViewCosts(user, d.acceso, BILLING_SUPER_EMAILS);
  const sup = isBillingSuper(user);
  return { enlaces: d.enlaces, puedeVerCostos: ver, costos: ver ? d.costos : null, puedeEditarAcceso: sup, acceso: sup ? d.acceso : null };
}

router.use(auth);

router.get('/', (req, res) => res.json(view(read(), req.user)));

router.put('/costos', (req, res) => {
  const d = read();
  if (!lib.canViewCosts(req.user, d.acceso, BILLING_SUPER_EMAILS)) return res.status(403).json({ message: 'No tiene acceso a los costos de Monitoreo.' });
  d.costos = lib.cleanCosts(req.body && req.body.costos);
  save(d, req, 'costos');
  res.json(view(d, req.user));
});

router.put('/acceso', (req, res) => {
  if (!isBillingSuper(req.user)) return res.status(403).json({ message: 'Solo el administrador de la intranet puede cambiar quién ve los costos.' });
  const d = read();
  d.acceso = lib.cleanEmails(req.body && req.body.emails);
  save(d, req, 'acceso');
  res.json(view(d, req.user));
});

router.put('/enlaces/:accountCode', (req, res) => {
  const code = String(req.params.accountCode || '').trim();
  if (!code) return res.status(400).json({ message: 'Cuenta Kronos requerida.' });
  const d = read();
  const link = lib.cleanLink(req.body);
  if (link) d.enlaces[code] = { ...link, por: req.user?.email || 'desconocido', en: new Date().toISOString() };
  else delete d.enlaces[code];
  save(d, req, link ? `enlace ${code} → ${link.nombre}` : `enlace ${code} quitado`);
  res.json(view(d, req.user));
});

module.exports = router;
