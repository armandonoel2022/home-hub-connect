// Finanzas de Monitoreo: une el análisis de facturación con los costos de operación y con las cuentas Kronos.
// Reglas puras (sin red). Nunca inventa importes: los costos los escribe el usuario y los ingresos salen del análisis.
import type { BillingMonitoringClient } from "./billingAnalysisTypes";

export type SourceId = "centro" | "alnap" | "caribe";
export type CostSource = SourceId | "compartido";
export type CostType = "software" | "operadores" | "gerencia" | "otro";
export interface MonitoringCost { id: string; concepto: string; tipo: CostType; fuente: CostSource; mensual: number; desde: string | null; hasta: string | null }
export interface KronosLink { cliente: string; nombre: string; rnc?: string | null; por?: string; en?: string }
export interface MonitoringFinanceState {
  enlaces: Record<string, KronosLink>; puedeVerCostos: boolean; costos: MonitoringCost[] | null; puedeEditarAcceso: boolean; acceso: string[] | null;
}

export const SOURCES: { id: SourceId; label: string }[] = [
  { id: "centro", label: "Centro de monitoreo" },
  { id: "alnap", label: "ALNAP" },
  { id: "caribe", label: "Banco Caribe" },
];
export const COST_TYPES: { id: CostType; label: string }[] = [
  { id: "software", label: "Software" },
  { id: "operadores", label: "Salarios de operadores" },
  { id: "gerencia", label: "Gerencia de Tecnología y Monitoreo" },
  { id: "otro", label: "Otro" },
];
export const sourceLabel = (s: CostSource) => (s === "compartido" ? "Compartido" : SOURCES.find((x) => x.id === s)!.label);

export function fold(s: unknown): string {
  return String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9ñ\s]/g, " ").replace(/\s+/g, " ").trim();
}

/** Fuente de ingreso según el nombre del cliente facturado. Todo lo que no es ALNAP ni Banco Caribe es del centro de monitoreo. */
export function sourceOf(nombre: string): SourceId {
  const n = fold(nombre);
  if (/\balnap\b|asociacion la nacional/.test(n)) return "alnap";
  if (/\bbanco\b.*\bcaribe\b/.test(n)) return "caribe";
  return "centro";
}

export const costActiveIn = (c: MonitoringCost, mes: string) => (!c.desde || c.desde <= mes) && (!c.hasta || mes <= c.hasta);

export interface MonthResult {
  mes: string;
  ingresos: Record<SourceId, number>; porValidar: Record<SourceId, number>; clientes: Record<SourceId, number>;
  costos: Record<CostSource, number>; costosPorTipo: Record<CostType, number>;
  ingresoTotal: number; costoTotal: number; resultado: number; margen: number | null;
  /** Ingreso de la fuente menos sus costos directos (sin repartir los compartidos). */
  resultadoDirecto: Record<SourceId, number>;
}
const r2 = (n: number) => Math.round(n * 100) / 100;
const zeroS = (): Record<SourceId, number> => ({ centro: 0, alnap: 0, caribe: 0 });

/**
 * Resultado mensual de Monitoreo. Los clientes «por validar» (mensualidad muy superior al resto y sin ficha)
 * no suman al ingreso: se muestran aparte hasta confirmarlos.
 */
export function monthlyResults(detalle: BillingMonitoringClient[], costos: MonitoringCost[], meses: string[]): MonthResult[] {
  return meses.map((mes) => {
    const ingresos = zeroS(), porValidar = zeroS(), clientes = zeroS();
    for (const d of detalle) {
      const m = (d.porMes || []).find((x) => x.mes === mes);
      if (!m || !m.monitoreo) continue;
      const f = sourceOf(d.nombre);
      if (d.porValidar) porValidar[f] = r2(porValidar[f] + m.monitoreo);
      else { ingresos[f] = r2(ingresos[f] + m.monitoreo); clientes[f] += 1; }
    }
    const c: Record<CostSource, number> = { centro: 0, alnap: 0, caribe: 0, compartido: 0 };
    const t: Record<CostType, number> = { software: 0, operadores: 0, gerencia: 0, otro: 0 };
    for (const k of costos) if (costActiveIn(k, mes)) { c[k.fuente] = r2(c[k.fuente] + k.mensual); t[k.tipo] = r2(t[k.tipo] + k.mensual); }
    const ingresoTotal = r2(ingresos.centro + ingresos.alnap + ingresos.caribe);
    const costoTotal = r2(c.centro + c.alnap + c.caribe + c.compartido);
    const resultado = r2(ingresoTotal - costoTotal);
    return {
      mes, ingresos, porValidar, clientes, costos: c, costosPorTipo: t, ingresoTotal, costoTotal, resultado,
      margen: ingresoTotal ? r2((resultado / ingresoTotal) * 100) : null,
      resultadoDirecto: { centro: r2(ingresos.centro - c.centro), alnap: r2(ingresos.alnap - c.alnap), caribe: r2(ingresos.caribe - c.caribe) },
    };
  });
}

// ── Cuentas Kronos ↔ clientes facturados ──
export interface LinkClient { cliente: string; nombre: string; rnc?: string | null }
export interface KronosAccountLite { accountCode: string; accountName: string; lastSignal: string | null; daysSince: number | null; estado?: string }
export interface ResolvedLink { cliente: string; nombre: string; origen: "manual" | "nombre" }

const STOP = new Set(["srl", "sas", "sa", "eirl", "inc", "ltd", "corp", "cia", "compania", "the", "los", "las", "del", "de", "la", "el", "y", "e"]);
const tokens = (s: string) => fold(s).split(" ").filter((t) => t.length > 1 && !STOP.has(t));
export const nameKey = (s: string) => tokens(s).join(" ");

/**
 * Enlace de una cuenta Kronos: el manual manda; si no hay, solo se enlaza sola cuando el nombre es idéntico
 * (sin acentos, mayúsculas ni «SRL/SA») al de un único cliente. Nunca se adivina por parecido.
 */
export function resolveLink(account: { accountCode: string; names: string[] }, clients: LinkClient[], manual: Record<string, KronosLink>): ResolvedLink | null {
  const m = manual[account.accountCode];
  if (m) return { cliente: String(m.cliente), nombre: m.nombre, origen: "manual" };
  for (const n of account.names) {
    const k = nameKey(n);
    if (!k) continue;
    const hits = clients.filter((c) => nameKey(c.nombre) === k);
    if (hits.length === 1) return { cliente: String(hits[0].cliente), nombre: hits[0].nombre, origen: "nombre" };
  }
  return null;
}

/** Clientes parecidos para proponer al usuario (él decide); ordenados por palabras en común. */
export function suggestClients(name: string, clients: LinkClient[], max = 3): LinkClient[] {
  const a = new Set(tokens(name).filter((t) => t.length > 2 && !/^\d+$/.test(t)));
  if (!a.size) return [];
  return clients.map((c) => {
    const b = tokens(c.nombre).filter((t) => t.length > 2);
    const common = b.filter((t) => a.has(t)).length;
    return { c, score: b.length ? common / Math.max(1, Math.min(a.size, b.length)) : 0, common };
  }).filter((x) => x.common >= 1 && x.score >= 0.5).sort((x, y) => y.score - x.score || y.common - x.common).slice(0, max).map((x) => x.c);
}

export type SignalAlert = "cobra_sin_senal" | "sin_cuenta" | "senal_sin_factura" | "ok";
export const ALERT_LABEL: Record<SignalAlert, string> = {
  cobra_sin_senal: "Se factura y no hay señal",
  sin_cuenta: "Sin cuenta Kronos enlazada",
  senal_sin_factura: "Con señal y sin facturar monitoreo",
  ok: "Al día",
};
export interface ClientSignalRow {
  cliente: string; nombre: string; fuente: SourceId; contratado: number | null; mensualFacturada: number | null; ultimoMes: string | null;
  facturaReciente: boolean; cuentas: (KronosAccountLite & { origen: "manual" | "nombre" })[];
  ultimaSenal: string | null; diasSinSenal: number | null; alerta: SignalAlert;
}
export const SIGNAL_DAYS = 3;

/**
 * Cruza cada cliente con sus cuentas Kronos.
 * - facturaReciente: tuvo monitoreo facturado en el último mes del período o en el anterior.
 * - Se factura y no hay señal: factura reciente y ninguna de sus cuentas dio señal en los últimos 3 días.
 * - Con señal y sin facturar: alguna cuenta con señal reciente y sin monitoreo facturado reciente.
 */
export function clientSignalRows(
  detalle: BillingMonitoringClient[], accounts: (KronosAccountLite & { link: ResolvedLink | null })[], mesesPeriodo: string[],
): ClientSignalRow[] {
  const recientes = new Set(mesesPeriodo.slice(-2));
  const byClient = new Map<string, ClientSignalRow>();
  const row = (cliente: string, nombre: string): ClientSignalRow => {
    let r = byClient.get(cliente);
    if (!r) { r = { cliente, nombre, fuente: sourceOf(nombre), contratado: null, mensualFacturada: null, ultimoMes: null, facturaReciente: false, cuentas: [], ultimaSenal: null, diasSinSenal: null, alerta: "ok" }; byClient.set(cliente, r); }
    return r;
  };
  for (const d of detalle) {
    if (d.inactivo && !d.meses) continue;
    const r = row(String(d.cliente), d.nombre);
    r.contratado = d.contratado; r.mensualFacturada = d.mensualFacturada; r.ultimoMes = d.ultimoMes;
    r.facturaReciente = !!d.ultimoMes && recientes.has(d.ultimoMes);
  }
  for (const a of accounts) {
    if (!a.link) continue;
    const { link, ...acc } = a;
    row(link.cliente, link.nombre).cuentas.push({ ...acc, origen: link.origen });
  }
  for (const r of byClient.values()) {
    const con = r.cuentas.filter((c) => c.lastSignal);
    con.sort((x, y) => String(y.lastSignal).localeCompare(String(x.lastSignal)));
    r.ultimaSenal = con[0]?.lastSignal ?? null;
    const dias = r.cuentas.map((c) => c.daysSince).filter((n): n is number => n != null);
    r.diasSinSenal = dias.length ? Math.min(...dias) : null;
    const senalReciente = r.diasSinSenal != null && r.diasSinSenal < SIGNAL_DAYS;
    r.alerta = !r.cuentas.length ? "sin_cuenta"
      : r.facturaReciente && !senalReciente ? "cobra_sin_senal"
      : !r.facturaReciente && senalReciente ? "senal_sin_factura" : "ok";
  }
  const order: SignalAlert[] = ["cobra_sin_senal", "senal_sin_factura", "sin_cuenta", "ok"];
  return [...byClient.values()].sort((a, b) => order.indexOf(a.alerta) - order.indexOf(b.alerta) || a.nombre.localeCompare(b.nombre));
}

export function periodMonths(desde: string, hasta: string): string[] {
  const out: string[] = [];
  let [y, m] = desde.slice(0, 7).split("-").map(Number);
  const end = hasta.slice(0, 7);
  for (let i = 0; i < 120; i++) {
    const k = `${y}-${String(m).padStart(2, "0")}`;
    if (k > end) break;
    out.push(k);
    if (++m > 12) { m = 1; y++; }
  }
  return out;
}
