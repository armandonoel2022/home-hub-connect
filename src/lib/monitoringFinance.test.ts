import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import { sourceOf, monthlyResults, resolveLink, suggestClients, clientSignalRows, periodMonths, type MonitoringCost } from "./monitoringFinance";
import type { BillingMonitoringClient } from "./billingAnalysisTypes";

const require = createRequire(import.meta.url);
const srv = require("../../backend/lib/monitoringFinance.js");

const cli = (cliente: string, nombre: string, porMes: Record<string, number>, extra: Partial<BillingMonitoringClient> = {}): BillingMonitoringClient => ({
  cliente, nombre, codigo: null, clasificacion: null, inactivo: false, servicios: [], contratado: null, mensualFacturada: null,
  facturado: 0, meses: Object.keys(porMes).length, ultimoMes: Object.keys(porMes).sort().pop() ?? null, otrosFacturado: 0, diferencia: null,
  origen: "Ficha del cliente", porValidar: false, porMes: Object.entries(porMes).map(([mes, monitoreo]) => ({ mes, monitoreo, total: monitoreo })), ...extra,
});
const cost = (c: Partial<MonitoringCost>): MonitoringCost => ({ id: "x", concepto: "c", tipo: "otro", fuente: "compartido", mensual: 0, desde: null, hasta: null, ...c });

describe("las tres fuentes de ingreso de Monitoreo", () => {
  it("ALNAP y Banco Caribe son fuentes propias; el resto es del centro de monitoreo", () => {
    expect(sourceOf("Asociación La Nacional de Ahorros y Préstamos")).toBe("alnap");
    expect(sourceOf("ALNAP")).toBe("alnap");
    expect(sourceOf("Banco Múltiple Caribe Internacional, S.A.")).toBe("caribe");
    expect(sourceOf("José Armenteros y Co.")).toBe("centro");
  });
});

describe("resultado mensual: ingresos menos software, operadores y gerencia", () => {
  const detalle = [
    cli("1", "José Armenteros y Co.", { "2026-10": 1440, "2026-11": 1440 }),
    cli("2", "ALNAP", { "2026-11": 50000 }),
    cli("3", "Banco Caribe", { "2026-11": 30000 }),
    cli("4", "Cliente dudoso", { "2026-11": 130000 }, { porValidar: true }),
  ];
  const costos = [
    cost({ tipo: "software", mensual: 20000 }),
    cost({ tipo: "operadores", mensual: 40000, fuente: "centro" }),
    cost({ tipo: "gerencia", mensual: 15000, desde: "2026-11" }),
  ];
  const [oct, nov] = monthlyResults(detalle, costos, ["2026-10", "2026-11"]);
  it("noviembre: 81,440 de ingreso menos 75,000 de costos deja 6,440", () => {
    expect(nov.ingresos).toEqual({ centro: 1440, alnap: 50000, caribe: 30000 });
    expect(nov.costoTotal).toBe(75000);
    expect(nov.resultado).toBe(6440);
  });
  it("un cliente por validar no suma al ingreso y se muestra aparte", () => {
    expect(nov.ingresoTotal).toBe(81440);
    expect(nov.porValidar.centro).toBe(130000);
  });
  it("un costo que empieza en noviembre no se resta en octubre", () => {
    expect(oct.costoTotal).toBe(60000);
    expect(oct.resultado).toBe(1440 - 60000);
  });
  it("el resultado directo de una fuente resta solo sus costos propios", () => {
    expect(nov.resultadoDirecto).toEqual({ centro: 1440 - 40000, alnap: 50000, caribe: 30000 });
  });
});

describe("enlace de cuentas Kronos con clientes facturados", () => {
  const clients = [{ cliente: "10", nombre: "FARMACIA CAROL, S.R.L." }, { cliente: "11", nombre: "Farmacia Carol Naco" }];
  it("el enlace manual manda sobre el nombre", () => {
    expect(resolveLink({ accountCode: "LX1", names: ["Farmacia Carol SRL"] }, clients, { LX1: { cliente: "11", nombre: "Farmacia Carol Naco" } })?.cliente).toBe("11");
  });
  it("un nombre idéntico (sin acentos ni SRL) se enlaza solo", () => {
    expect(resolveLink({ accountCode: "LX1", names: ["Farmacia Carol SRL"] }, clients, {})).toEqual({ cliente: "10", nombre: "FARMACIA CAROL, S.R.L.", origen: "nombre" });
  });
  it("un nombre parecido no se enlaza solo, solo se sugiere", () => {
    expect(resolveLink({ accountCode: "LX2", names: ["Carol Naco sucursal 2"] }, clients, {})).toBeNull();
    expect(suggestClients("Carol Naco sucursal 2", clients).map((c) => c.cliente)).toContain("11");
  });
});

describe("cobro frente a señal", () => {
  const meses = periodMonths("2026-01-01", "2026-12-21");
  const acc = (code: string, cliente: string, daysSince: number | null) =>
    ({ accountCode: code, accountName: code, lastSignal: daysSince == null ? null : "2026-12-20T10:00:00", daysSince, link: { cliente, nombre: "x", origen: "manual" as const } });
  const rows = clientSignalRows(
    [cli("1", "Paga y sin señal", { "2026-12": 1440 }), cli("2", "Paga y con señal", { "2026-11": 1440 }), cli("3", "Señal sin factura", { "2026-06": 1440 }), cli("4", "Sin cuenta", { "2026-12": 1440 })],
    [acc("A", "1", 12), acc("B", "2", 0), acc("C", "3", 1)], meses,
  );
  const alerta = (c: string) => rows.find((r) => r.cliente === c)!.alerta;
  it("factura este mes y lleva 12 días sin señal: se factura y no hay señal", () => expect(alerta("1")).toBe("cobra_sin_senal"));
  it("facturó el mes pasado y dio señal hoy: al día", () => expect(alerta("2")).toBe("ok"));
  it("da señal y no se le factura monitoreo desde junio: gestión de cobro", () => expect(alerta("3")).toBe("senal_sin_factura"));
  it("factura y no tiene cuenta Kronos enlazada", () => expect(alerta("4")).toBe("sin_cuenta"));
});

describe("costos en el servidor", () => {
  it("solo el administrador y los correos autorizados ven los costos (incluyen salarios)", () => {
    const sup = ["tecnologia@safeone.com.do"];
    expect(srv.canViewCosts({ email: "Tecnologia@safeone.com.do" }, [], sup)).toBe(true);
    expect(srv.canViewCosts({ email: "otro@safeone.com.do" }, [], sup)).toBe(false);
    expect(srv.canViewCosts({ email: "otro@safeone.com.do" }, ["otro@safeone.com.do"], sup)).toBe(true);
  });
  it("un costo sin concepto o con importe inválido no se guarda", () => {
    expect(srv.cleanCosts([{ concepto: "", mensual: 10 }, { concepto: "Kronos", mensual: "abc" }, { concepto: "Kronos", mensual: 25000, tipo: "software" }]))
      .toMatchObject([{ concepto: "Kronos", mensual: 25000, tipo: "software", fuente: "compartido" }]);
  });
});
