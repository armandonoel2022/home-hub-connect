/**
 * Cobro y señal: cruza cada cliente facturado por monitoreo con sus cuentas Kronos (último reporte cargado).
 * El enlace cuenta → cliente es manual, o automático solo cuando el nombre es idéntico.
 */
import { useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronsUpDown, Link2, Search, X } from "lucide-react";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { isApiConfigured, monitoringFinanceApi } from "@/lib/api";
import { money, monthLabel } from "@/lib/billingAnalysisTypes";
import { ALERT_LABEL, SIGNAL_DAYS, SOURCES, clientSignalRows, fold, resolveLink, suggestClients, type LinkClient, type SignalAlert } from "@/lib/monitoringFinance";
import { useMonitoringFinance } from "@/hooks/useMonitoringFinance";

const ALERT_TONE: Record<SignalAlert, string> = {
  cobra_sin_senal: "bg-destructive/15 text-destructive border-destructive/30",
  senal_sin_factura: "bg-amber-500/15 text-amber-600 border-amber-500/30",
  sin_cuenta: "bg-muted text-muted-foreground border-border",
  ok: "bg-emerald-500/15 text-emerald-600 border-emerald-500/30",
};
const fmt = (iso?: string | null) => (iso ? new Date(iso).toLocaleString("es-DO", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—");

export default function BillingSignalTab({ onNavigate }: { onNavigate?: (tab: string) => void }) {
  const { meses, report, finance, kronos, settings, cxc } = useMonitoringFinance();
  const qc = useQueryClient();
  const [filter, setFilter] = useState<SignalAlert | "all">("all");
  const [q, setQ] = useState("");

  const clients: LinkClient[] = useMemo(() => (report.data?.porCliente ?? []).map((c) => ({ cliente: String(c.cliente), nombre: c.nombre, rnc: c.rnc })), [report.data]);
  const accounts = useMemo(() => {
    const manual = finance.data?.enlaces ?? {};
    const byCode = new Map((settings.data ?? []).map((s) => [s.accountCode, s]));
    const cxcById = new Map((cxc.data ?? []).map((b) => [b.id, b]));
    return (kronos.data?.report.rows ?? []).map((r) => {
      const st = byCode.get(r.accountCode);
      const cxcName = st?.clientId ? cxcById.get(st.clientId)?.name : undefined;
      const names = [r.accountName, cxcName].filter(Boolean) as string[];
      return { accountCode: r.accountCode, accountName: r.accountName, lastSignal: r.lastSignal, daysSince: r.daysSince, estado: r.estado, lxStatus: st?.lxStatus ?? null, names, link: resolveLink({ accountCode: r.accountCode, names }, clients, manual) };
    });
  }, [kronos.data, settings.data, cxc.data, finance.data, clients]);

  const rows = useMemo(() => clientSignalRows(report.data?.monitoreo?.detalle ?? [], accounts, meses), [report.data, accounts, meses]);
  const sueltas = accounts.filter((a) => !a.link);
  const count = (a: SignalAlert) => rows.filter((r) => r.alerta === a).length;
  const shown = rows.filter((r) => (filter === "all" || r.alerta === filter) && (!q || fold(r.nombre).includes(fold(q)) || r.cuentas.some((c) => fold(c.accountCode).includes(fold(q)))));

  const link = useMutation({
    mutationFn: ({ code, client }: { code: string; client: LinkClient | null }) => monitoringFinanceApi.link(code, client),
    onSuccess: (d, v) => { qc.setQueryData(["monitoring-finance"], d); toast.success(v.client ? `Cuenta ${v.code} enlazada a ${v.client.nombre}` : `Enlace de ${v.code} quitado`); },
    onError: (e: Error) => toast.error(e.message || "No se pudo guardar el enlace"),
  });

  if (report.isLoading || kronos.isLoading) return <p className="text-sm text-muted-foreground">Cruzando facturación y señales…</p>;
  if (report.isError) return (
    <Card className="bg-card border-border"><CardContent className="p-4 text-sm">
      {isApiConfigured()
        ? `No se pudo leer el análisis de facturación: ${(report.error as Error)?.message || "sin respuesta del servidor"}.`
        : "Esta pestaña usa datos del servidor de la intranet; en la vista previa no hay conexión con él."}
      <Button size="sm" variant="outline" className="ml-3" onClick={() => report.refetch()}>Reintentar</Button>
    </CardContent></Card>
  );

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-lg font-semibold">Cobro y señal</h2>
        <p className="text-xs text-muted-foreground">
          Facturación de monitoreo de los últimos 12 meses frente al último reporte Kronos cargado
          {kronos.data ? ` (${new Date(kronos.data.meta.reportDate).toLocaleDateString("es-DO", { day: "2-digit", month: "short", year: "numeric" })})` : ""}.
          «Sin señal» significa {SIGNAL_DAYS} días o más sin actividad.
        </p>
      </div>

      {!kronos.data && (
        <Card className="bg-card border-border"><CardContent className="p-4 text-sm">
          Todavía no hay un reporte Kronos cargado, así que no se puede saber qué cuentas dan señal.
          <Button size="sm" variant="outline" className="ml-3" onClick={() => onNavigate?.("kronos")}>Ir a Actividad Kronos</Button>
        </CardContent></Card>
      )}

      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        {(["cobra_sin_senal", "senal_sin_factura", "sin_cuenta", "ok"] as SignalAlert[]).map((a) => (
          <button key={a} type="button" onClick={() => setFilter(filter === a ? "all" : a)} aria-pressed={filter === a}
            className={`rounded-lg border p-3 text-left transition-colors ${filter === a ? "border-primary bg-primary/10" : "border-border bg-card hover:bg-muted/40"}`}>
            <p className="text-2xl font-bold text-foreground">{count(a)}</p>
            <p className="text-xs text-muted-foreground leading-tight">{ALERT_LABEL[a]}</p>
          </button>
        ))}
        <div className="rounded-lg border border-border bg-card p-3">
          <p className="text-2xl font-bold text-foreground">{sueltas.length}</p>
          <p className="text-xs text-muted-foreground leading-tight">Cuentas Kronos sin cliente</p>
        </div>
      </div>

      <Card className="bg-card border-border">
        <CardHeader className="pb-2 flex-row items-center justify-between space-y-0 gap-3">
          <CardTitle className="text-sm">Clientes de monitoreo ({shown.length})</CardTitle>
          <div className="relative w-full max-w-xs">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input aria-label="Buscar cliente o cuenta" placeholder="Buscar cliente o cuenta…" className="pl-9" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
        </CardHeader>
        <CardContent>
          <div className="max-h-[560px] overflow-auto">
            <Table>
              <TableHeader><TableRow>
                <TableHead>Cliente</TableHead><TableHead>Fuente</TableHead><TableHead className="text-right">Contratado</TableHead>
                <TableHead className="text-right">Facturado al mes</TableHead><TableHead>Último mes facturado</TableHead>
                <TableHead>Cuentas Kronos</TableHead><TableHead>Última señal</TableHead><TableHead className="text-right">Días sin señal</TableHead><TableHead>Situación</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {shown.map((r) => (
                  <TableRow key={r.cliente}>
                    <TableCell className="text-xs font-medium">{r.nombre}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{SOURCES.find((s) => s.id === r.fuente)?.label}</TableCell>
                    <TableCell className="text-right text-xs">{money(r.contratado)}</TableCell>
                    <TableCell className="text-right text-xs">{money(r.mensualFacturada)}</TableCell>
                    <TableCell className="text-xs">{r.ultimoMes ? monthLabel(r.ultimoMes) : "—"}</TableCell>
                    <TableCell className="text-xs">
                      <div className="flex flex-wrap gap-1">
                        {r.cuentas.map((c) => (
                          <Badge key={c.accountCode} variant="outline" className="gap-1 font-mono text-[11px]" title={c.origen === "nombre" ? "Enlazada sola por nombre idéntico" : "Enlazada a mano"}>
                            {c.accountCode}
                            {c.origen === "manual" && (
                              <button type="button" aria-label={`Quitar enlace de ${c.accountCode}`} onClick={() => link.mutate({ code: c.accountCode, client: null })}><X className="h-3 w-3" /></button>
                            )}
                          </Badge>
                        ))}
                        {!r.cuentas.length && <span className="text-muted-foreground">—</span>}
                      </div>
                    </TableCell>
                    <TableCell className="text-xs">{fmt(r.ultimaSenal)}</TableCell>
                    <TableCell className="text-right text-xs">{r.diasSinSenal ?? "—"}</TableCell>
                    <TableCell><Badge variant="outline" className={`whitespace-nowrap text-[11px] ${ALERT_TONE[r.alerta]}`}>{ALERT_LABEL[r.alerta]}</Badge></TableCell>
                  </TableRow>
                ))}
                {!shown.length && <TableRow><TableCell colSpan={9} className="text-sm text-muted-foreground">No hay clientes con ese filtro.</TableCell></TableRow>}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      <Card className="bg-card border-border">
        <CardHeader className="pb-2"><CardTitle className="text-sm flex items-center gap-2"><Link2 className="h-4 w-4" /> Cuentas Kronos sin cliente facturado ({sueltas.length})</CardTitle></CardHeader>
        <CardContent>
          {!sueltas.length ? <p className="text-sm text-muted-foreground">Todas las cuentas del último reporte Kronos están enlazadas a un cliente.</p> : (
            <div className="max-h-[480px] overflow-auto">
              <Table>
                <TableHeader><TableRow><TableHead>Cuenta</TableHead><TableHead>Nombre en Kronos</TableHead><TableHead>Última señal</TableHead><TableHead className="text-right">Días sin señal</TableHead><TableHead>Enlazar con</TableHead></TableRow></TableHeader>
                <TableBody>
                  {sueltas.slice(0, 200).map((a) => (
                    <TableRow key={a.accountCode}>
                      <TableCell className="font-mono text-xs">{a.accountCode}</TableCell>
                      <TableCell className="text-xs">{a.accountName || "—"}{a.lxStatus ? <span className="text-muted-foreground"> · {a.lxStatus}</span> : null}</TableCell>
                      <TableCell className="text-xs">{fmt(a.lastSignal)}</TableCell>
                      <TableCell className="text-right text-xs">{a.daysSince ?? "—"}</TableCell>
                      <TableCell>
                        <div className="flex flex-wrap items-center gap-1">
                          {suggestClients(a.names.join(" "), clients).map((c) => (
                            <Button key={c.cliente} size="sm" variant="outline" className="h-7 text-[11px]" title="Sugerencia por nombre parecido; confirme antes de enlazar"
                              onClick={() => link.mutate({ code: a.accountCode, client: c })}>{c.nombre}</Button>
                          ))}
                          <ClientPicker clients={clients} onPick={(c) => link.mutate({ code: a.accountCode, client: c })} />
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {sueltas.length > 200 && <p className="mt-2 text-xs text-muted-foreground">Se muestran 200 de {sueltas.length}; enlace algunas y aparecerán las siguientes.</p>}
            </div>
          )}
          <p className="mt-2 text-xs text-muted-foreground">Los botones con nombre son sugerencias por parecido: nada se enlaza hasta que usted lo confirma. Una cuenta con señal y sin cliente puede ser un servicio que no se está cobrando.</p>
        </CardContent>
      </Card>
    </div>
  );
}

function ClientPicker({ clients, onPick }: { clients: LinkClient[]; onPick: (c: LinkClient) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size="sm" variant="ghost" className="h-7 text-[11px] gap-1">Buscar cliente <ChevronsUpDown className="h-3 w-3" /></Button>
      </PopoverTrigger>
      <PopoverContent className="w-[340px] p-0" align="end">
        <Command>
          <CommandInput placeholder="Nombre del cliente facturado…" />
          <CommandList>
            <CommandEmpty>Sin coincidencias.</CommandEmpty>
            <CommandGroup>
              {clients.map((c) => (
                <CommandItem key={c.cliente} value={`${c.nombre} ${c.cliente}`} onSelect={() => { onPick(c); setOpen(false); }}>
                  <Check className="mr-2 h-3 w-3 opacity-0" />{c.nombre}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
