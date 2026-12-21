import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { billingAnalysisApi, billingClientsApi, monitoringAccountSettingsApi, monitoringFinanceApi, monitoringReportsApi } from "@/lib/api";
import type { KronosParsedReport } from "@/lib/kronosHtmParser";
import { periodMonths } from "@/lib/monitoringFinance";

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** Últimos 12 meses (el mes en curso incluido). */
export function last12Months(): [string, string] {
  const now = new Date();
  return [iso(new Date(now.getFullYear(), now.getMonth() - 11, 1)), iso(now)];
}

/** Datos compartidos por las pestañas «Rentabilidad» y «Cobro y señal». */
export function useMonitoringFinance() {
  const [desde, hasta] = useMemo(last12Months, []);
  const report = useQuery({ queryKey: ["billing-analysis", desde, hasta], queryFn: () => billingAnalysisApi.report(desde, hasta), staleTime: 10 * 60 * 1000, retry: false });
  const finance = useQuery({ queryKey: ["monitoring-finance"], queryFn: monitoringFinanceApi.get, retry: false });
  const kronos = useQuery({
    queryKey: ["monitoring-finance", "kronos-latest"], retry: false,
    queryFn: async () => {
      const list = await monitoringReportsApi.list("kronos");
      if (!list[0]) return null;
      const doc = await monitoringReportsApi.get<KronosParsedReport>(list[0].id);
      return { meta: list[0], report: doc.payload };
    },
  });
  const settings = useQuery({ queryKey: ["monitoring-account-settings"], queryFn: monitoringAccountSettingsApi.list, retry: false });
  const cxc = useQuery({ queryKey: ["billing-clients"], queryFn: billingClientsApi.list, retry: false });
  const meses = useMemo(() => periodMonths(desde, hasta), [desde, hasta]);
  return { desde, hasta, meses, report, finance, kronos, settings, cxc };
}
