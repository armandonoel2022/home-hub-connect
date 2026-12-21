/**
 * Análisis de facturación de clientes — SOLO LECTURA sobre SafeOne (Adonis).
 *
 *   GET /api/billing-analysis/status
 *   GET /api/billing-analysis/access     PUT /access (solo super administrador)
 *   GET /api/billing-analysis?desde=YYYY-MM-DD&hasta=YYYY-MM-DD[&refresh=1]
 *
 * Lee dbo.Factura + dbo.Cliente (y, si existe, la tabla de líneas que referencia a Factura)
 * y dbo.ClienteServicio (pestaña «Servicios» de la ficha del cliente ; puede estar en SafeOne o en gSafeOne) para separar el monitoreo.
 * Solo SELECT fijos; los nombres de columnas se validan contra el catálogo de la base.
 * Nunca escribe en SafeOne.
 */
const express = require('express');
const auth = require('../middleware/auth');
const sql = require('../config/sqlServerSafeOne');
const general = require('../config/sqlServer'); // gSafeOne: solo se usa query() (SELECT) para la ficha de servicios
const lib = require('../lib/billingAnalysis');
const { bracket } = require('../lib/safeoneExplorer');
const { readData, writeData } = require('../config/database');
const ACCESS_FILE = 'billing-analysis-access.json';
function readAccess() {
  const d = readData(ACCESS_FILE);
  return d && !Array.isArray(d) ? lib.cleanAccess(d) : { restringido: false, emails: [] };
}

const router = express.Router();
const cache = new Map(); // key → { at, data }
const TTL = 10 * 60 * 1000;
const MAX_LINES = 60000;

router.use(auth, (req, res, next) => {
  if (!lib.canViewBilling(req.user, readAccess())) return res.status(403).json({ message: 'No autorizado para ver el análisis de facturación.' });
  next();
});

async function columns(table, db = sql) {
  const rows = await db.query(
    `SELECT c.name, ty.name AS tipo FROM sys.columns c JOIN sys.types ty ON ty.user_type_id = c.user_type_id WHERE c.object_id = OBJECT_ID(@t)`,
    { t: `dbo.${table}` });
  return rows.map((r) => r.name);
}
async function tableExists(table, db = sql) {
  const rows = await db.query(`SELECT name FROM sys.tables WHERE name = @t AND SCHEMA_NAME(schema_id) = 'dbo'`, { t: table });
  return rows[0]?.name || null;
}
/** Tabla y columna a la que apunta una FK (si existe). */
async function fkTarget(table, column, db = sql) {
  const rows = await db.query(`
    SELECT OBJECT_NAME(f.referenced_object_id) AS tabla, COL_NAME(fc.referenced_object_id, fc.referenced_column_id) AS columna
    FROM sys.foreign_keys f JOIN sys.foreign_key_columns fc ON fc.constraint_object_id = f.object_id
    WHERE f.parent_object_id = OBJECT_ID(@t) AND COL_NAME(fc.parent_object_id, fc.parent_column_id) = @c`,
    { t: `dbo.${table}`, c: column });
  return rows[0] || null;
}
/** Tablas que referencian a dbo.Factura (posibles líneas de detalle). */
async function referencing(table) {
  return sql.query(`
    SELECT OBJECT_NAME(f.parent_object_id) AS tabla, COL_NAME(fc.parent_object_id, fc.parent_column_id) AS columna
    FROM sys.foreign_keys f JOIN sys.foreign_key_columns fc ON fc.constraint_object_id = f.object_id
    WHERE f.referenced_object_id = OBJECT_ID(@t)`, { t: `dbo.${table}` });
}

/** Descubre la estructura real (solo lectura) y arma los SELECT. */
async function discover() {
  const fTable = await tableExists('Factura');
  const cTable = await tableExists('Cliente');
  if (!fTable || !cTable) throw new Error('No se encontraron las tablas dbo.Factura y dbo.Cliente en SafeOne.');
  const fc = await columns(fTable);
  const cc = await columns(cTable);
  const F = {
    oid: lib.pickColumn(fc, ['OID']),
    numero: lib.pickColumn(fc, ['Numero', 'NumeroFactura', 'Referencia']),
    ncf: lib.pickColumn(fc, ['NCF']),
    fecha: lib.pickColumn(fc, ['Fecha', 'FechaFactura']),
    bruto: lib.pickColumn(fc, ['Bruto', 'SubTotal', 'Subtotal', 'Valor']),
    itbis: lib.pickColumn(fc, ['ITBIS', 'Itbis', 'Impuesto']),
    neto: lib.pickColumn(fc, ['Neto', 'Total']),
    cliente: lib.pickColumn(fc, ['Cliente']),
    comentario: lib.pickColumn(fc, ['Comentario', 'Concepto', 'Notas', 'Descripcion']),
    gc: lib.pickColumn(fc, ['GCRecord']),
    anulada: lib.pickColumn(fc, ['Anulada', 'Anulado', 'Nula']),
  };
  for (const k of ['fecha', 'bruto', 'cliente']) if (!F[k]) throw new Error(`dbo.Factura no tiene la columna esperada para «${k}».`);
  const C = {
    oid: lib.pickColumn(cc, ['OID']),
    nombre: lib.pickColumn(cc, ['Nombre', 'RazonSocial']),
    rnc: lib.pickColumn(cc, ['TaxId', 'RNC', 'Cedula']),
    codigo: lib.pickColumn(cc, ['Codigo']),
    clasificacion: lib.pickColumn(cc, ['ClasificacionCliente', 'Clasificacion']),
    inactivo: lib.pickColumn(cc, ['Inactivo']),
    gc: lib.pickColumn(cc, ['GCRecord']),
  };
  if (!C.oid || !C.nombre) throw new Error('dbo.Cliente no tiene OID/Nombre.');

  // Nombre de la clasificación, si es FK a otra tabla con descripción.
  let clasJoin = null;
  if (C.clasificacion) {
    const t = await fkTarget(cTable, C.clasificacion);
    if (t) {
      const tc = await columns(t.tabla);
      const d = lib.pickColumn(tc, ['Descripcion', 'Nombre', 'Codigo']);
      if (d) clasJoin = { tabla: t.tabla, columna: t.columna, desc: d };
    }
  }

  // Líneas de factura: tabla que referencia a Factura con precio y descripción/artículo.
  let L = null;
  if (F.oid) {
    for (const ref of await referencing(fTable)) {
      const lc = await columns(ref.tabla);
      const precio = lib.pickColumn(lc, ['Precio', 'PrecioUnitario', 'PrecioVenta']);
      const monto = lib.pickColumn(lc, ['Monto', 'Importe', 'Valor', 'Total', 'Bruto']);
      const cantidad = lib.pickColumn(lc, ['Cantidad']);
      const desc = lib.pickColumn(lc, ['Descripcion', 'Concepto', 'Detalle', 'Comentario']);
      const articulo = lib.pickColumn(lc, ['Articulo', 'Producto', 'Servicio']);
      if (!(precio || monto) || !(desc || articulo)) continue;
      let art = null;
      if (articulo) {
        const t = await fkTarget(ref.tabla, articulo);
        if (t) {
          const ac = await columns(t.tabla);
          const d = lib.pickColumn(ac, ['Descripcion', 'Nombre']);
          if (d) art = { tabla: t.tabla, columna: t.columna, desc: d };
        }
      }
      L = { tabla: ref.tabla, fk: ref.columna, precio, monto, cantidad, desc, articulo, art, gc: lib.pickColumn(lc, ['GCRecord']) };
      break;
    }
  }
  return { fTable, cTable, F, C, clasJoin, L };
}

/**
 * Servicios contratados por cliente (pestaña «Servicios» del cliente). Solo lectura.
 * La ficha puede estar en SafeOne o en gSafeOne (GENERAL); cuando está en gSafeOne los OID de
 * cliente son de esa base, por eso se traen RNC y nombre para enlazarlos con los clientes de SafeOne.
 */
async function readServicios(db, base) {
  const t = await tableExists('ClienteServicio', db);
  if (!t) return { rows: null, tablas: [], motivo: `la tabla dbo.ClienteServicio no existe en ${base}` };
  const sc = await columns(t, db);
  const S = {
    cliente: lib.pickColumn(sc, ['Cliente']), articulo: lib.pickColumn(sc, ['Articulo', 'Servicio']),
    desc: lib.pickColumn(sc, ['Descripcion']), cantidad: lib.pickColumn(sc, ['Cantidad']), precio: lib.pickColumn(sc, ['Precio']),
    inicio: lib.pickColumn(sc, ['FechaInicio']), fin: lib.pickColumn(sc, ['FechaFin']), gc: lib.pickColumn(sc, ['GCRecord']),
  };
  if (!S.cliente || !S.precio) return { rows: null, tablas: [t], motivo: `dbo.ClienteServicio (${base}) no tiene las columnas Cliente y Precio (tiene: ${sc.join(', ')})` };
  let art = null;
  if (S.articulo) {
    const fk = await fkTarget(t, S.articulo, db);
    const target = fk || ((await tableExists('Articulo', db)) ? { tabla: 'Articulo', columna: 'OID' } : null);
    if (target) {
      const ac = await columns(target.tabla, db);
      const d = lib.pickColumn(ac, ['Descripcion', 'Nombre']);
      const key = lib.pickColumn(ac, [target.columna]);
      if (d && key) art = { tabla: target.tabla, columna: key, desc: d };
    }
  }
  // Datos del cliente en la misma base, para enlazar por RNC o nombre.
  let cli = null;
  const cTable = await tableExists('Cliente', db);
  if (cTable) {
    const cc = await columns(cTable, db);
    const oid = lib.pickColumn(cc, ['OID']);
    if (oid) cli = { tabla: cTable, oid, nombre: lib.pickColumn(cc, ['Nombre', 'RazonSocial']), rnc: lib.pickColumn(cc, ['TaxId', 'RNC', 'Cedula']), codigo: lib.pickColumn(cc, ['Codigo']) };
  }
  const col = (expr, as) => (expr ? `${expr} AS ${bracket(as)}` : `NULL AS ${bracket(as)}`);
  const sx = (k) => (S[k] ? `s.${bracket(S[k])}` : null);
  const kx = (k) => (cli && cli[k] ? `k.${bracket(cli[k])}` : null);
  const rows = await db.query(`
    SELECT ${[col(sx('cliente'), 'cliente'), col(art ? `a.${bracket(art.desc)}` : null, 'articulo'), col(sx('desc'), 'descripcion'),
      col(sx('cantidad'), 'cantidad'), col(sx('precio'), 'precio'), col(sx('inicio'), 'inicio'), col(sx('fin'), 'fin'),
      col(kx('nombre'), 'clienteNombre'), col(kx('rnc'), 'clienteRnc'), col(kx('codigo'), 'clienteCodigo')].join(', ')}
    FROM dbo.${bracket(t)} s
    ${art ? `LEFT JOIN dbo.${bracket(art.tabla)} a ON a.${bracket(art.columna)} = s.${bracket(S.articulo)}` : ''}
    ${cli ? `LEFT JOIN dbo.${bracket(cli.tabla)} k ON k.${bracket(cli.oid)} = s.${bracket(S.cliente)}` : ''}
    ${S.gc ? `WHERE s.${bracket(S.gc)} IS NULL` : ''}`);
  return { rows, tablas: [`${t} (${base})`, ...(art ? [art.tabla] : [])], motivo: rows.length ? null : `dbo.ClienteServicio (${base}) no tiene registros activos` };
}

async function loadServicios() {
  const propia = await readServicios(sql, 'SafeOne');
  if (propia.rows && propia.rows.length) return { ...propia, base: 'SafeOne' };
  if (!general.isConfigured()) return { ...propia, motivo: `${propia.motivo}, y la conexión a gSafeOne no está configurada` };
  try {
    const otra = await readServicios(general, 'gSafeOne');
    if (otra.rows && otra.rows.length) return { ...otra, base: 'gSafeOne', enlazar: true };
    return { ...otra, motivo: `${propia.motivo}; ${otra.motivo}` };
  } catch (e) {
    return { ...propia, motivo: `${propia.motivo}; error al leerla en gSafeOne: ${e.message}` };
  }
}

function facturaWhere(F, alias = 'f') {
  const w = [`${alias}.${bracket(F.fecha)} >= @desde`, `${alias}.${bracket(F.fecha)} < DATEADD(day, 1, @hasta)`];
  if (F.gc) w.push(`${alias}.${bracket(F.gc)} IS NULL`);
  if (F.anulada) w.push(`ISNULL(${alias}.${bracket(F.anulada)}, 0) = 0`);
  return w.join(' AND ');
}

async function load(desde, hasta) {
  const s = await discover();
  const { F, C, clasJoin, L } = s;
  const col = (expr, as) => (expr ? `${expr} AS ${bracket(as)}` : `NULL AS ${bracket(as)}`);
  const fx = (k) => (F[k] ? `f.${bracket(F[k])}` : null);
  const facturas = await sql.query(`
    SELECT ${[col(fx('oid'), 'oid'), col(fx('numero'), 'numero'), col(fx('ncf'), 'ncf'), col(fx('fecha'), 'fecha'),
      col(fx('bruto'), 'bruto'), col(fx('itbis'), 'itbis'), col(fx('neto'), 'neto'), col(fx('cliente'), 'cliente'),
      col(fx('comentario'), 'comentario')].join(', ')}
    FROM dbo.${bracket(s.fTable)} f
    WHERE ${facturaWhere(F)}`, { desde, hasta });

  const cx = (k) => (C[k] ? `c.${bracket(C[k])}` : null);
  const clas = clasJoin ? `k.${bracket(clasJoin.desc)}` : cx('clasificacion');
  const clientes = await sql.query(`
    SELECT ${[col(cx('oid'), 'oid'), col(cx('nombre'), 'nombre'), col(cx('rnc'), 'rnc'), col(cx('codigo'), 'codigo'),
      col(clas, 'clasificacion'), col(cx('inactivo'), 'inactivo')].join(', ')}
    FROM dbo.${bracket(s.cTable)} c
    ${clasJoin ? `LEFT JOIN dbo.${bracket(clasJoin.tabla)} k ON k.${bracket(clasJoin.columna)} = c.${bracket(C.clasificacion)}` : ''}
    ${C.gc ? `WHERE c.${bracket(C.gc)} IS NULL` : ''}`);

  let lineas = null;
  let lineasInfo = null;
  if (L) {
    const lx = (k) => (L[k] ? `l.${bracket(L[k])}` : null);
    const descExpr = L.art && L.desc ? `COALESCE(NULLIF(LTRIM(RTRIM(CAST(l.${bracket(L.desc)} AS nvarchar(300)))), ''), a.${bracket(L.art.desc)})`
      : L.art ? `a.${bracket(L.art.desc)}` : lx('desc');
    lineas = await sql.query(`
      SELECT TOP (${MAX_LINES}) ${[col(`l.${bracket(L.fk)}`, 'factura'), col(descExpr, 'descripcion'), col(lx('cantidad'), 'cantidad'),
        col(lx('precio'), 'precio'), col(lx('monto'), 'monto')].join(', ')}
      FROM dbo.${bracket(L.tabla)} l
      JOIN dbo.${bracket(s.fTable)} f ON f.${bracket(F.oid)} = l.${bracket(L.fk)}
      ${L.art ? `LEFT JOIN dbo.${bracket(L.art.tabla)} a ON a.${bracket(L.art.columna)} = l.${bracket(L.articulo)}` : ''}
      WHERE ${facturaWhere(F)} ${L.gc ? `AND l.${bracket(L.gc)} IS NULL` : ''}`, { desde, hasta });
    lineasInfo = { tabla: L.tabla, filas: lineas.length, recortado: lineas.length >= MAX_LINES };
  }

  // La ficha de servicios es opcional: si no se puede leer, el análisis sigue con la clasificación del cliente.
  let servicios = null;
  let serviciosError = null;
  try { servicios = await loadServicios(); } catch (e) { serviciosError = e.message; console.error('[billing-analysis] ClienteServicio:', e.message); }

  // Ficha leída de gSafeOne: sus OID de cliente no son los de SafeOne, se enlazan por RNC o nombre.
  let enlace = null;
  if (servicios && servicios.rows && servicios.enlazar) {
    enlace = lib.linkContractClients(servicios.rows, clientes);
    servicios.rows = enlace.rows;
  }

  const data = lib.analyze({ facturas, clientes, lineas, servicios: servicios ? servicios.rows : null, desde, hasta });
  const conMonitoreo = data.monitoreo ? data.monitoreo.conFicha : false;
  data.fuente = {
    base: servicios && servicios.enlazar ? 'SafeOne + ficha de servicios de gSafeOne (solo lectura)' : 'SafeOne (solo lectura)',
    tablas: [s.fTable, s.cTable, ...(clasJoin ? [clasJoin.tabla] : []), ...(L ? [L.tabla] : []), ...(L?.art ? [L.art.tabla] : []), ...(servicios ? servicios.tablas : [])],
    servicios: servicios && servicios.rows ? { filas: servicios.rows.length } : null, serviciosError,
    serviciosEstado: serviciosError ? `error al leer dbo.ClienteServicio: ${serviciosError}`
      : servicios && servicios.motivo ? servicios.motivo
      : enlace && !enlace.rows.length ? `se leyeron ${enlace.total} servicios en gSafeOne, pero ningún cliente coincide por RNC o nombre con los clientes de SafeOne`
      : !conMonitoreo ? `se leyeron ${servicios.rows.length} servicios de dbo.ClienteServicio (${servicios.base}), pero ninguno se reconoce como monitoreo`
      : `ficha leída de ${servicios.base}: ${servicios.rows.length} servicios`,
    serviciosEnlace: enlace ? { base: servicios.base, total: enlace.total, enlazados: enlace.rows.length, porRnc: enlace.porRnc, porNombre: enlace.porNombre, sinCoincidencia: enlace.sinCoincidencia } : null,
    columnasFactura: F, columnasCliente: C, lineas: lineasInfo,
    leidoEn: new Date().toISOString(),
  };
  return data;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

router.get('/access', (req, res) => {
  res.json({ ...readAccess(), puedeEditar: lib.isBillingSuper(req.user) });
});
router.put('/access', (req, res) => {
  if (!lib.isBillingSuper(req.user)) return res.status(403).json({ message: 'Solo el super administrador puede cambiar el acceso.' });
  const next = { ...lib.cleanAccess(req.body), actualizado: new Date().toISOString(), por: req.user.email };
  writeData(ACCESS_FILE, next);
  res.json({ ...lib.cleanAccess(next), puedeEditar: true });
});

router.get('/status', async (req, res) => {
  res.json(await sql.status());
});

router.get('/', async (req, res) => {
  try {
    const today = new Date().toISOString().slice(0, 10);
    const desde = DAY.test(String(req.query.desde || '')) ? String(req.query.desde) : `${today.slice(0, 4)}-01-01`;
    const hasta = DAY.test(String(req.query.hasta || '')) ? String(req.query.hasta) : today;
    if (desde > hasta) return res.status(400).json({ message: 'La fecha inicial es posterior a la final.' });
    const days = (new Date(hasta) - new Date(desde)) / 86400000;
    if (days > 366 * 3 + 1) return res.status(400).json({ message: 'El período máximo es de 3 años.' });
    const key = `${desde}|${hasta}`;
    const hit = cache.get(key);
    if (hit && !req.query.refresh && Date.now() - hit.at < TTL) return res.json({ ...hit.data, cache: true });
    const data = await load(desde, hasta);
    cache.set(key, { at: Date.now(), data });
    res.json(data);
  } catch (e) {
    console.error('[billing-analysis]', e.message);
    res.status(500).json({ message: e.message || 'No se pudo leer la facturación de SafeOne.' });
  }
});

module.exports = router;
