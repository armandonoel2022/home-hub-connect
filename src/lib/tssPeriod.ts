export interface TssPeriodBounds {
  year: number;
  month: number;
  desde: string;
  hasta: string; // primer día del mes siguiente (límite exclusivo)
}

const MONTHS: Record<string, number> = {
  ene: 1, enero: 1, feb: 2, febrero: 2, mar: 3, marzo: 3,
  abr: 4, abril: 4, may: 5, mayo: 5, jun: 6, junio: 6,
  jul: 7, julio: 7, ago: 8, agosto: 8, sep: 9, sept: 9, septiembre: 9, set: 9,
  oct: 10, octubre: 10, nov: 11, noviembre: 11, dic: 12, diciembre: 12,
};

const iso = (d: Date) => d.toISOString().slice(0, 10);

/** Convierte los formatos del archivo TSS (Oct-26, 10/1/2026, 2026-10-01) a un mes calendario. */
export function tssPeriodBounds(value?: string | null): TssPeriodBounds {
  const raw = String(value || "").trim();
  let year = 0;
  let month = 0;
  let match = raw.match(/^(\d{4})-(\d{1,2})(?:-\d{1,2})?/);
  if (match) {
    year = Number(match[1]);
    month = Number(match[2]);
  } else if ((match = raw.match(/^(\d{1,2})[-/](\d{4})$/))) {
    month = Number(match[1]);
    year = Number(match[2]);
  } else if ((match = raw.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2}|\d{4})$/))) {
    month = Number(match[1]);
    year = Number(match[3]);
  } else if ((match = raw.match(/^([A-Za-zÁÉÍÓÚáéíóúÑñ]+)[-/\s]+(\d{2}|\d{4})$/))) {
    const key = match[1].normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    month = MONTHS[key] || 0;
    year = Number(match[2]);
  }
  if (year < 100) year += 2000;
  if (year < 2000 || month < 1 || month > 12) {
    throw new Error(`No se pudo determinar el mes del archivo TSS: "${raw || "Sin período"}".`);
  }
  return {
    year,
    month,
    desde: iso(new Date(Date.UTC(year, month - 1, 1))),
    hasta: iso(new Date(Date.UTC(year, month, 1))),
  };
}

function day(value?: string | null): number | null {
  if (!value) return null;
  const text = String(value).slice(0, 10);
  const time = new Date(`${text}T00:00:00Z`).getTime();
  return Number.isFinite(time) ? time : null;
}

/** Regla histórica: trabajó al menos un día del mes, aunque hoy esté inactivo. */
export function employeeWorkedInPeriod(
  employee: { fechaIngreso?: string | null; fechaSalida?: string | null; estatus?: string | number | null },
  period: string,
): boolean {
  const bounds = tssPeriodBounds(period);
  const start = day(bounds.desde)!;
  const end = day(bounds.hasta)!;
  const joined = day(employee.fechaIngreso);
  const left = day(employee.fechaSalida);
  if (joined !== null && joined >= end) return false;
  if (left !== null) return left >= start;
  return employee.estatus === 0 || employee.estatus === "0" || employee.estatus === "Activo";
}
