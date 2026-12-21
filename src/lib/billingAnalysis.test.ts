import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
// Reglas reales del servidor (CommonJS).
const b = require("../../backend/lib/billingAnalysis.js");

const fac = (numero: string, fecha: string, bruto: number, cliente: number, comentario = "Monitoreo de alarma") =>
  ({ oid: numero, numero, fecha, bruto, itbis: bruto * 0.18, neto: bruto * 1.18, cliente, comentario });

describe("frecuencia de facturación por meses, no por cantidad de facturas", () => {
  it("varias facturas en un solo mes es facturación aislada", () => {
    expect(b.frequencyOf(["2026-03", "2026-03", "2026-03"])).toBe("aislada");
  });
  it("facturas en enero, febrero y marzo es recurrente", () => {
    expect(b.frequencyOf(["2026-01", "2026-02", "2026-03"])).toBe("recurrente");
  });
  it("facturas en enero y octubre es ocasional", () => {
    expect(b.frequencyOf(["2026-01", "2026-10"])).toBe("ocasional");
  });
});

describe("tarifa recurrente estimada", () => {
  it("RD$1,500 repetido en 3 meses se sugiere como tarifa pendiente de validación", () => {
    const r = b.analyze({
      facturas: [fac("1", "2026-01-05", 1500, 7), fac("2", "2026-02-05", 1500, 7), fac("3", "2026-03-05", 1510, 7)],
      clientes: [{ oid: 7, nombre: "Cliente A" }],
    });
    const t = r.porCliente[0].tarifas[0];
    expect(t.importe).toBe(1500);
    expect(t.meses).toBe(3);
    expect(t.estado).toBe("Estimada – pendiente de validación");
  });
  it("un importe que aparece solo en 2 meses no se sugiere como tarifa", () => {
    const r = b.analyze({
      facturas: [fac("1", "2026-01-05", 1500, 7), fac("2", "2026-02-05", 1500, 7)],
      clientes: [{ oid: 7, nombre: "Cliente A" }],
    });
    expect(r.porCliente[0].tarifas).toHaveLength(0);
  });
});

describe("clasificación de servicios", () => {
  it("instalación de cámaras cuenta como instalación, no como ingreso recurrente", () => {
    expect(b.classifyConcept("Instalación de cámaras CCTV").categoria).toBe("instalacion");
  });
  it("una factura de mantenimiento no se cuenta como monitoreo", () => {
    expect(b.classifyConcept("Mantenimiento de panel de alarma").categoria).toBe("mantenimiento");
  });
  it("ANTARES DEL CARIBE nunca suma a monitoreo", () => {
    const r = b.analyze({
      facturas: [fac("1", "2026-01-05", 90000, 9, "Servicio de monitoreo y seguridad")],
      clientes: [{ oid: 9, nombre: "ANTARES DEL CARIBE SRL" }],
    });
    expect(r.resumen.monitoreoEstimado).toBe(0);
    expect(r.excluidos).toHaveLength(1);
  });
});

describe("línea de negocio desde la clasificación del cliente", () => {
  it("«Factura mes de abril 2026» de un cliente Monitoreo Alarma cuenta como monitoreo", () => {
    expect(b.invoiceCategory("FACTURA MES DE ABRIL 2026", "Monitoreo Alarma ").categoria).toBe("monitoreo");
  });
  it("«Factura servicios técnicos» es servicio técnico aunque el cliente sea de monitoreo", () => {
    expect(b.invoiceCategory("FACTURA SERVICIOS TECNICOS", "Monitoreo Alarma").categoria).toBe("mantenimiento");
  });
  it("«Factura sistema de alarma» es venta de equipos, no mensualidad de monitoreo", () => {
    expect(b.invoiceCategory("FACTURA SISTEMA DE ALARMA", "Seguridad Electronica y Monitoreo").categoria).toBe("equipos");
  });
  it("cliente Seguridad Vigilancia Fisica cuenta como vigilancia física", () => {
    expect(b.invoiceCategory("ENERO 2026", "Seguridad Vigilancia Fisica").categoria).toBe("vigilancia");
  });
  it("un cliente de monitoreo que paga RD$130,000 al mes queda por validar y no suma a monitoreo", () => {
    const facturas: any[] = [];
    const clientes: any[] = [];
    for (let k = 1; k <= 5; k++) {
      clientes.push({ oid: k, nombre: `Residencial ${k}`, clasificacion: "Monitoreo Alarma" });
      for (const m of ["01", "02", "03"]) facturas.push(fac(`${k}-${m}`, `2026-${m}-10`, 1653, k, `FACTURA MES ${m}`));
    }
    clientes.push({ oid: 99, nombre: "JOSE ARMENTEROS", clasificacion: "Monitoreo Alarma" });
    for (const m of ["01", "02", "03"]) facturas.push(fac(`99-${m}`, `2026-${m}-10`, 130000, 99, `FACTURA MES ${m}`));
    const r = b.analyze({ facturas, clientes });
    expect(r.resumen.clientesPorValidar).toBe(1);
    expect(r.resumen.monitoreoEstimado).toBe(1653 * 15);
  });
});

describe("monitoreo separado con la ficha de servicios del cliente", () => {
  const clientes = [{ oid: 39, nombre: "JOSE ARMENTEROS & Co.", clasificacion: "Monitoreo Alarma" }];
  const servicios = [{ cliente: 39, articulo: "Servicios de Monitoreo Alarmas", descripcion: "Servicio de monitoreo de alarma", cantidad: 1, precio: 1440 }];
  it("de una factura de RD$134,244 solo los RD$1,440 contratados cuentan como monitoreo", () => {
    const r = b.analyze({
      facturas: ["10", "11", "12"].map((m) => fac(`F${m}`, `2026-${m}-18`, 134244, 39, `FACTURA MES ${m}`)),
      clientes, servicios, hasta: "2026-12-21",
    });
    expect(r.resumen.monitoreoEstimado).toBe(1440 * 3);
    expect(r.porCliente[0].categorias.monitoreo).toBe(1440 * 3);
    expect(r.porCliente[0].categorias.resto).toBe((134244 - 1440) * 3);
    expect(r.resumen.bruto).toBe(134244 * 3);
    const d = r.monitoreo.detalle[0];
    expect(d.contratado).toBe(1440);
    expect(d.mensualFacturada).toBe(1440);
    expect(r.monitoreo.contratadoMensual).toBe(1440);
  });
  it("en un cliente de vigilancia, el resto de la factura sigue siendo vigilancia", () => {
    const r = b.analyze({
      facturas: [fac("1", "2026-10-05", 100000, 39, "FACTURA MES DE OCTUBRE")],
      clientes: [{ oid: 39, nombre: "Cliente V", clasificacion: "Seguridad Vigilancia Fisica" }], servicios,
    });
    expect(r.porCliente[0].categorias).toEqual({ monitoreo: 1440, vigilancia: 98560 });
  });
  it("una factura de servicio técnico no se reparte", () => {
    expect(b.analyze({ facturas: [fac("1", "2026-10-05", 5000, 39, "FACTURA SERVICIOS TECNICOS")], clientes, servicios }).resumen.monitoreoEstimado).toBe(0);
  });
  it("si el cliente paga RD$1,653 y la ficha dice RD$1,440, toda la factura es monitoreo y se muestra la diferencia", () => {
    const r = b.analyze({ facturas: [fac("1", "2026-10-05", 1653, 39, "FACTURA MES DE OCTUBRE")], clientes, servicios, hasta: "2026-10-31" });
    expect(r.resumen.monitoreoEstimado).toBe(1653);
    expect(r.monitoreo.detalle[0].diferencia).toBe(213);
  });
  it("un servicio terminado antes del mes de la factura no se usa para repartir", () => {
    const r = b.analyze({
      facturas: [fac("1", "2026-10-05", 100000, 39, "FACTURA MES DE OCTUBRE")],
      clientes: [{ oid: 39, nombre: "Cliente V", clasificacion: "Seguridad Vigilancia Fisica" }],
      servicios: [{ ...servicios[0], fin: "2026-06-30" }],
    });
    expect(r.porCliente[0].categorias).toEqual({ vigilancia: 100000 });
  });
});

describe("ficha de servicios leída de gSafeOne se enlaza con los clientes de SafeOne", () => {
  const clientes = [
    { oid: 10, nombre: "José Armenteros y Co.", rnc: "101-00123-4" },
    { oid: 11, nombre: "Ferretería Unión", rnc: null },
    { oid: 12, nombre: "Colmado Repetido", rnc: null },
    { oid: 13, nombre: "Colmado Repetido", rnc: null },
  ];
  const fila = (cliente: number, clienteNombre: string, clienteRnc: string | null) =>
    ({ cliente, clienteNombre, clienteRnc, articulo: "Servicios de Monitoreo Alarmas", descripcion: "Servicio Monitoreo Alarma", cantidad: 1, precio: 1440 });

  it("enlaza por RNC aunque el OID y el formato sean distintos", () => {
    const r = b.linkContractClients([fila(900, "JOSE ARMENTEROS & CO", "101001234")], clientes);
    expect(r.rows[0].cliente).toBe(10);
    expect(r.porRnc).toBe(1);
  });
  it("sin RNC enlaza por nombre exacto sin acentos ni mayúsculas", () => {
    const r = b.linkContractClients([fila(901, "FERRETERIA UNION", null)], clientes);
    expect(r.rows[0].cliente).toBe(11);
    expect(r.porNombre).toBe(1);
  });
  it("no adivina: nombre repetido o desconocido queda sin coincidencia", () => {
    const r = b.linkContractClients([fila(902, "Colmado Repetido", null), fila(903, "Cliente Nuevo", "999")], clientes);
    expect(r.rows).toHaveLength(0);
    expect(r.sinCoincidencia.map((x: { nombre: string }) => x.nombre)).toEqual(["Colmado Repetido", "Cliente Nuevo"]);
  });
  it("los nombres de servicio reales de gSafeOne se reconocen como monitoreo", () => {
    for (const d of ["Servicio Monitoreo y Alarma", "Plan Sistema De Alarma", "Contacto Magnetico Rolling Door   (Adicional al Plan)"]) {
      const m = b.normalizeContracts([{ cliente: 1, articulo: "Servicios de Monitoreo Alarmas", descripcion: d, cantidad: 1, precio: 100 }]);
      expect(m.get("1")[0].categoria).toBe("monitoreo");
    }
  });
});

describe("acceso al análisis de facturación", () => {
  it("por defecto lo ve cualquier usuario de la intranet", () => {
    expect(b.canViewBilling({ email: "agente@safeone.com.do" }, { restringido: false, emails: [] })).toBe(true);
  });
  it("si se restringe, solo lo ven los correos de la lista", () => {
    const acc = { restringido: true, emails: ["sperez@safeone.com.do"] };
    expect(b.canViewBilling({ email: "agente@safeone.com.do" }, acc)).toBe(false);
    expect(b.canViewBilling({ email: "SPerez@safeone.com.do" }, acc)).toBe(true);
  });
  it("el super administrador siempre lo ve, aunque esté restringido", () => {
    expect(b.canViewBilling({ email: "tecnologia@safeone.com.do" }, { restringido: true, emails: [] })).toBe(true);
  });
});

describe("Banco Caribe: toda su facturación es de monitoreo", () => {
  it("una factura de RD$300,000 con concepto de vigilancia cuenta completa como monitoreo y no queda por validar", () => {
    const r = b.analyze({
      facturas: [fac("1", "2026-10-05", 300000, 9, "Servicio de vigilancia"), fac("2", "2026-11-05", 300000, 9, "Servicio de vigilancia"),
        fac("3", "2026-10-05", 1500, 7), fac("4", "2026-11-05", 1500, 7)],
      clientes: [{ oid: 9, nombre: "Banco Múltiple Caribe Internacional, S.A." }, { oid: 7, nombre: "Cliente A" }],
      servicios: [{ cliente: 9, articulo: "Servicios de Monitoreo Alarmas", descripcion: "Monitoreo", cantidad: 1, precio: 5000 }],
    });
    const d = r.monitoreo.detalle.find((x: any) => String(x.cliente) === "9");
    expect(d.facturado).toBe(600000);
    expect(d.porValidar).toBe(false);
    expect(d.porMes).toEqual([{ mes: "2026-10", monitoreo: 300000, total: 300000 }, { mes: "2026-11", monitoreo: 300000, total: 300000 }]);
  });
});
