import { describe, expect, it } from "vitest";
import { employeeWorkedInPeriod, tssPeriodBounds } from "./tssPeriod";

describe("período histórico TSS", () => {
  it("interpreta Oct-26 como octubre de 2026", () => {
    expect(tssPeriodBounds("Oct-26")).toEqual({ year: 2026, month: 10, desde: "2026-10-01", hasta: "2026-11-01" });
  });

  it("incluye a Karlo Abreu Morel porque su salida fue el 26 de octubre", () => {
    expect(employeeWorkedInPeriod({ fechaIngreso: "2026-07-27", fechaSalida: "2026-10-26", estatus: "Inactivo" }, "Oct-26")).toBe(true);
  });

  it("excluye a quien salió antes de octubre", () => {
    expect(employeeWorkedInPeriod({ fechaIngreso: "2026-01-10", fechaSalida: "2026-09-30", estatus: "Inactivo" }, "Oct-26")).toBe(false);
  });

  it("excluye ingresos posteriores a octubre aunque hoy estén activos", () => {
    expect(employeeWorkedInPeriod({ fechaIngreso: "2026-11-03", fechaSalida: null, estatus: "Activo" }, "Oct-26")).toBe(false);
  });

  it("incluye activos que ingresaron durante octubre", () => {
    expect(employeeWorkedInPeriod({ fechaIngreso: "2026-10-15", fechaSalida: null, estatus: "Activo" }, "Oct-26")).toBe(true);
  });
});
