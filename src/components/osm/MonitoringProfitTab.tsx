/**
 * Rentabilidad de Monitoreo: ingresos reales por fuente (análisis de facturación) menos costos de operación.
 * Los costos los registra el usuario; nunca se estiman. Solo los ve quien tiene permiso (incluyen salarios).
 */
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Bar, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Plus, RefreshCw, Save, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { isApiConfigured, monitoringFinanceApi } from "@/lib/api";
import { money, monthLabel, pct } from "@/lib/billingAnalysisTypes";
import { COST_TYPES, SOURCES, monthlyResults, sourceLabel, type CostSource, type CostType, type MonitoringCost } from "@/lib/monitoringFinance";
import { useMonitoringFinance } from "@/hooks/useMonitoringFinance";

const SOURCE_COLOR = { centro: "hsl(var(--chart-1))", alnap: "hsl(var(--chart-2))", caribe: "hsl(var(--chart-4))" } as const;
const tip = { background: "hsl(var(--card))", border: "1px solid hsl(var(--border))", borderRadius: 8, color: "hsl(var(--foreground))", fontSize: 12 };

export default function MonitoringProfitTab() {
  const { meses, report, finance } = useMonitoringFinance();
  const qc = useQueryClient();
  const canCosts = !!finance.data?.puedeVerCostos;
  const [draft, setDraft] = useState<MonitoringCost[]>([]);
  const [dirty, setDirty] = useState(false);
  const [emails, setEmails] = useState("");
  const [mes, setMes] = useState<string | null>(null);

  useEffect(() => { if (finance.data && !dirty) setDraft(finance.data.costos ?? []); }, [finance.data, dirty]);
  useEffect(() => { if (finance.data?.acceso) setEmails(finance.data.acceso.join(", ")); }, [finance.data?.acceso]);

  const detalle = report.data?.monitoreo?.detalle ?? [];
  const results = useMemo(() => monthlyResults(detalle, canCosts ? draft : [], meses), [detalle, draft, meses, canCosts]);
  // Mes mostrado: el último mes completo con ingresos (el mes en curso suele estar a medias).
  const defaultMes = useMemo(() => {
    const con = results.filter((r) => r.ingresoTotal > 0).map((r) => r.mes);
    const actual = meses[meses.length - 1];
    return con.filter((m) => m !== actual).pop() ?? con.pop() ?? actual;
  }, [results, meses]);
  const sel = results.find((r) => r.mes === (mes ?? defaultMes));

  const saveCosts = useMutation({
    mutationFn: () => monitoringFinanceApi.saveCosts(draft),
    onSuccess: (d) => { qc.setQueryData(["monitoring-finance"], d); setDirty(false); toast.success("Costos guardados"); },
    onError: (e: Error) => toast.error(e.message || "No se pudieron guardar los costos"),
  });
  const saveAccess = useMutation({
    mutationFn: () => monitoringFinanceApi.saveAccess(emails.split(/[,;\s]+/).filter(Boolean)),
    onSuccess: (d) => { qc.setQueryData(["monitoring-finance"], d); toast.success("Acceso actualizado"); },
    onError: (e: Error) => toast.error(e.message || "No se pudo guardar el acceso"),
  });
  const edit = (id: string, patch: Partial<MonitoringCost>) => { setDirty(true); setDraft((l) => l.map((c) => (c.id === id ? { ...c, ...patch } : c))); };
  const add = () => { setDirty(true); setDraft((l) => [...l, { id: `C-${Date.now()}`, concepto: "", tipo: "software", fuente: "compartido", mensual: 0, desde: null, hasta: null }]); };

  if (report.isLoading || finance.isLoading) return <p className="text-sm text-muted-foreground">Leyendo la facturación de monitoreo…</p>;
  if (report.isError) return (
    <Card className="bg-card border-border"><CardContent className="p-4 text-sm">
      {isApiConfigured()
        ? `No se pudo leer el análisis de facturación: ${(report.error as Error)?.message || "sin respuesta del servidor"}.`
        : "Esta pestaña usa datos del servidor de la intranet; en la vista previa no hay conexión con él."}
      <Button size="sm" variant="outline" className="ml-3" onClick={() => report.refetch()}>Reintentar</Button>
    </CardContent></Card>
  );

  const chart = results.map((r) => ({ mes: monthLabel(r.mes), ...r.ingresos, costos: r.costoTotal }));
  const sinCostos = canCosts && draft.length === 0;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Rentabilidad de Monitoreo</h2>
          <p className="text-xs text-muted-foreground">
            Ingresos tomados del análisis de facturación (sin ITBIS), separados en las tres fuentes. Costos registrados por Tecnología y Monitoreo.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Select value={sel?.mes ?? ""} onValueChange={setMes}>
            <SelectTrigger className="w-[140px]" aria-label="Mes"><SelectValue placeholder="Mes" /></SelectTrigger>
            <SelectContent>{[...meses].reverse().map((m) => <SelectItem key={m} value={m}>{monthLabel(m)}</SelectItem>)}</SelectContent>
          </Select>
          <Button size="sm" variant="outline" onClick={() => { report.refetch(); finance.refetch(); }} disabled={report.isFetching}>
            <RefreshCw className={`h-4 w-4 mr-1 ${report.isFetching ? "animate-spin" : ""}`} /> Refrescar
          </Button>
        </div>
      </div>

      {sel && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <Kpi label={`Ingreso de monitoreo · ${monthLabel(sel.mes)}`} value={money(sel.ingresoTotal)} />
          <Kpi label="Costos de operación" value={canCosts ? (sinCostos ? "Sin registrar" : money(sel.costoTotal)) : "Sin acceso"} />
          <Kpi label="Resultado del mes" value={canCosts && !sinCostos ? money(sel.resultado) : "—"} tone={canCosts && !sinCostos ? (sel.resultado >= 0 ? "ok" : "bad") : undefined} />
          <Kpi label="Margen" value={canCosts && !sinCostos ? pct(sel.margen) : "—"} />
        </div>
      )}

      {sel && (
        <Card className="bg-card border-border">
          <CardHeader className="pb-2"><CardTitle className="text-sm">Fuentes de ingreso · {monthLabel(sel.mes)}</CardTitle></CardHeader>
          <CardContent>
            <Table>
              <TableHeader><TableRow>
                <TableHead>Fuente</TableHead><TableHead className="text-right">Clientes</TableHead><TableHead className="text-right">Ingreso</TableHead>
                <TableHead className="text-right">Por validar</TableHead>
                {canCosts && <><TableHead className="text-right">Costos propios</TableHead><TableHead className="text-right">Resultado antes de compartidos</TableHead></>}
              </TableRow></TableHeader>
              <TableBody>
                {SOURCES.map((s) => (
                  <TableRow key={s.id}>
                    <TableCell className="text-sm font-medium">{s.label}</TableCell>
                    <TableCell className="text-right text-sm">{sel.clientes[s.id]}</TableCell>
                    <TableCell className="text-right text-sm">{money(sel.ingresos[s.id])}</TableCell>
                    <TableCell className="text-right text-sm text-muted-foreground">{sel.porValidar[s.id] ? money(sel.porValidar[s.id]) : "—"}</TableCell>
                    {canCosts && <>
                      <TableCell className="text-right text-sm">{money(sel.costos[s.id])}</TableCell>
                      <TableCell className={`text-right text-sm font-semibold ${sel.resultadoDirecto[s.id] < 0 ? "text-destructive" : ""}`}>{money(sel.resultadoDirecto[s.id])}</TableCell>
                    </>}
                  </TableRow>
                ))}
                {canCosts && (
                  <>
                    <TableRow><TableCell className="text-sm text-muted-foreground" colSpan={4}>Costos compartidos entre las tres fuentes</TableCell><TableCell className="text-right text-sm">{money(sel.costos.compartido)}</TableCell><TableCell /></TableRow>
                    <TableRow><TableCell className="text-sm font-bold" colSpan={2}>Total</TableCell><TableCell className="text-right text-sm font-bold">{money(sel.ingresoTotal)}</TableCell><TableCell />
                      <TableCell className="text-right text-sm font-bold">{money(sel.costoTotal)}</TableCell>
                      <TableCell className={`text-right text-sm font-bold ${sel.resultado < 0 ? "text-destructive" : ""}`}>{money(sel.resultado)}</TableCell></TableRow>
                  </>
                )}
              </TableBody>
            </Table>
            <p className="mt-2 text-xs text-muted-foreground">
              «Por validar» son clientes sin servicio de monitoreo en su ficha y con una mensualidad muy superior al resto; no suman al ingreso hasta confirmarlos.
              Toda la facturación de Banco Caribe cuenta como monitoreo; de ALNAP solo lo que su ficha indica como monitoreo.
            </p>
          </CardContent>
        </Card>
      )}

      <Card className="bg-card border-border">
        <CardHeader className="pb-2"><CardTitle className="text-sm">Ingresos por fuente{canCosts ? " y costos" : ""}, mes a mes</CardTitle></CardHeader>
        <CardContent>
          <ResponsiveContainer width="100%" height={280}>
            <ComposedChart data={chart}>
              <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
              <XAxis dataKey="mes" tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} />
              <YAxis tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} tickFormatter={(v) => `${Math.round(v / 1000)}k`} />
              <Tooltip contentStyle={tip} formatter={(v: number, n: string) => [money(v), n]} />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              {SOURCES.map((s) => <Bar key={s.id} dataKey={s.id} name={s.label} stackId="i" fill={SOURCE_COLOR[s.id]} />)}
              {canCosts && !sinCostos && <Line dataKey="costos" name="Costos de operación" stroke="hsl(var(--destructive))" strokeWidth={2} dot={false} />}
            </ComposedChart>
          </ResponsiveContainer>
        </CardContent>
      </Card>

      {canCosts ? (
        <Card className="bg-card border-border">
          <CardHeader className="pb-2 flex-row items-center justify-between space-y-0">
            <CardTitle className="text-sm">Costos mensuales de operación</CardTitle>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" onClick={add}><Plus className="h-4 w-4 mr-1" /> Agregar costo</Button>
              <Button size="sm" onClick={() => saveCosts.mutate()} disabled={!dirty || saveCosts.isPending}><Save className="h-4 w-4 mr-1" /> Guardar</Button>
            </div>
          </CardHeader>
          <CardContent>
            {draft.length === 0 ? (
              <p className="text-sm text-muted-foreground">Aún no hay costos registrados. Agregue el software, los salarios de los operadores y el de la gerencia para ver el resultado real.</p>
            ) : (
              <Table>
                <TableHeader><TableRow>
                  <TableHead>Concepto</TableHead><TableHead>Tipo</TableHead><TableHead>Corresponde a</TableHead>
                  <TableHead className="text-right">Monto mensual (RD$)</TableHead><TableHead>Desde</TableHead><TableHead>Hasta</TableHead><TableHead />
                </TableRow></TableHeader>
                <TableBody>
                  {draft.map((c) => (
                    <TableRow key={c.id}>
                      <TableCell><Input aria-label="Concepto" className="min-w-[200px]" value={c.concepto} placeholder="Ej: Licencia Kronos" onChange={(e) => edit(c.id, { concepto: e.target.value })} /></TableCell>
                      <TableCell>
                        <Select value={c.tipo} onValueChange={(v) => edit(c.id, { tipo: v as CostType })}>
                          <SelectTrigger className="w-[210px]" aria-label="Tipo"><SelectValue /></SelectTrigger>
                          <SelectContent>{COST_TYPES.map((t) => <SelectItem key={t.id} value={t.id}>{t.label}</SelectItem>)}</SelectContent>
                        </Select>
                      </TableCell>
                      <TableCell>
                        <Select value={c.fuente} onValueChange={(v) => edit(c.id, { fuente: v as CostSource })}>
                          <SelectTrigger className="w-[180px]" aria-label="Corresponde a"><SelectValue /></SelectTrigger>
                          <SelectContent>{(["compartido", ...SOURCES.map((s) => s.id)] as CostSource[]).map((s) => <SelectItem key={s} value={s}>{sourceLabel(s)}</SelectItem>)}</SelectContent>
                        </Select>
                      </TableCell>
                      <TableCell><Input aria-label="Monto mensual" type="number" min={0} className="text-right w-[140px] ml-auto" value={c.mensual || ""} onChange={(e) => edit(c.id, { mensual: Number(e.target.value) || 0 })} /></TableCell>
                      <TableCell><Input aria-label="Desde" type="month" className="w-[150px]" value={c.desde ?? ""} onChange={(e) => edit(c.id, { desde: e.target.value || null })} /></TableCell>
                      <TableCell><Input aria-label="Hasta" type="month" className="w-[150px]" value={c.hasta ?? ""} onChange={(e) => edit(c.id, { hasta: e.target.value || null })} /></TableCell>
                      <TableCell><Button size="icon" variant="ghost" aria-label="Quitar costo" onClick={() => { setDirty(true); setDraft((l) => l.filter((x) => x.id !== c.id)); }}><Trash2 className="h-4 w-4" /></Button></TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
            <p className="mt-2 text-xs text-muted-foreground">
              «Desde» y «Hasta» son opcionales: sirven para un costo que empezó o terminó en un mes (por ejemplo, un aumento de salario se registra como una línea nueva).
              Estos costos solo los ve usted y los correos que autorice.
            </p>
            {finance.data?.puedeEditarAcceso && (
              <div className="mt-4 flex flex-wrap items-end gap-2 border-t border-border pt-3">
                <div className="flex-1 min-w-[260px]">
                  <label htmlFor="cost-access" className="text-xs text-muted-foreground">Correos que también pueden ver los costos (separados por coma)</label>
                  <Input id="cost-access" value={emails} onChange={(e) => setEmails(e.target.value)} placeholder="nombre@safeone.com.do" />
                </div>
                <Button size="sm" variant="outline" onClick={() => saveAccess.mutate()} disabled={saveAccess.isPending}>Guardar acceso</Button>
              </div>
            )}
          </CardContent>
        </Card>
      ) : (
        <p className="text-xs text-muted-foreground">Los costos de operación y el resultado solo los ve el administrador de la intranet y quienes él autorice.</p>
      )}
    </div>
  );
}

function Kpi({ label, value, tone }: { label: string; value: string; tone?: "ok" | "bad" }) {
  return (
    <Card className="bg-card border-border"><CardContent className="p-4">
      <p className="text-xs text-muted-foreground leading-tight">{label}</p>
      <p className={`text-xl font-bold mt-1 ${tone === "bad" ? "text-destructive" : tone === "ok" ? "text-emerald-500" : "text-foreground"}`}>{value}</p>
    </CardContent></Card>
  );
}
