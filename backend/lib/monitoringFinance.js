/**
 * Costos de operación de Monitoreo y enlaces cuenta Kronos → cliente facturado.
 * Funciones puras: validan lo que el usuario escribe; nunca inventan importes.
 */
const TIPOS = ['software', 'operadores', 'gerencia', 'otro'];
const FUENTES = ['centro', 'alnap', 'caribe', 'compartido'];
const MES = /^\d{4}-(0[1-9]|1[0-2])$/;
const normEmail = (e) => String(e == null ? '' : e).trim().toLowerCase();

function cleanCosts(list) {
  return (Array.isArray(list) ? list : []).map((c, i) => {
    const mensual = Math.round(Number(c && c.mensual) * 100) / 100;
    const concepto = String((c && c.concepto) || '').trim().slice(0, 120);
    if (!concepto || !Number.isFinite(mensual) || mensual < 0) return null;
    return {
      id: String((c && c.id) || `C-${Date.now()}-${i}`).slice(0, 40),
      concepto,
      tipo: TIPOS.includes(c.tipo) ? c.tipo : 'otro',
      fuente: FUENTES.includes(c.fuente) ? c.fuente : 'compartido',
      mensual,
      desde: MES.test(c.desde || '') ? c.desde : null,
      hasta: MES.test(c.hasta || '') ? c.hasta : null,
    };
  }).filter(Boolean);
}

function cleanEmails(list) {
  return [...new Set((Array.isArray(list) ? list : []).map(normEmail)
    .filter((e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)))].sort();
}

/** Los costos incluyen salarios: solo el super administrador y los correos que él autorice. */
function canViewCosts(user, emails, superEmails) {
  const e = normEmail(user && user.email);
  if (!e) return false;
  return (superEmails || []).map(normEmail).includes(e) || (emails || []).map(normEmail).includes(e);
}

function cleanLink(body) {
  const cliente = String((body && body.cliente) || '').trim();
  const nombre = String((body && body.nombre) || '').trim().slice(0, 200);
  if (!cliente || !nombre) return null;
  return { cliente, nombre, rnc: body.rnc ? String(body.rnc).trim().slice(0, 30) : null };
}

module.exports = { cleanCosts, cleanEmails, canViewCosts, cleanLink, TIPOS, FUENTES };
