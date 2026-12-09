import { useState, useEffect, useRef } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { formatHoursMinutes, formatCurrency, formatDate, formatDateRange } from "@/lib/utils";
import { queryClient, apiRequest, isApiError } from "@/lib/queryClient";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter, DialogDescription,
} from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { DollarSign, Plus, Download, Lock, AlertTriangle, Loader2, FileText, CheckCircle, XCircle, Unlock, Eye, Info, RefreshCw, ArrowRight, Send, ChevronLeft, ChevronRight, CalendarClock, Users, ChevronDown, Mail } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuCheckboxItem, DropdownMenuLabel, DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { MapPin } from "lucide-react";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { usePermissions } from "@/hooks/use-permissions";
import { currentPayrollPeriod, shiftBiweekly, formatRangeLabel, type DateRange } from "@/lib/payroll-week";
import type { PayrollExport, PayrollBatchRecord } from "@shared/schema";

type EnrichedPayrollExport = PayrollExport & {
  totalHours: number;
  totalOvertimeHours: number;
  totalEstimatedPay: number;
  totalBonusAmount: number;
  totalBonusHours: number;
  employeeCount: number;
  // Human-readable Payroll IDs assigned when this batch was sent (one per
  // report file: paying company × location slice). Empty until sent.
  payrollIds: { payrollId: string; companyLabel: string; locationLabel: string | null }[];
};

type EnrichedBatchRecord = PayrollBatchRecord & { employeeName: string };

type ReportFormat = "detailed" | "summary";
type SplitDimension = "location" | "taxClass" | "payrollCompany" | "processor";

// Options for sending a batch to its payroll company (download vs. email).
type SendOpts = { deliver?: "download" | "email"; markSent?: boolean; companyIds?: string[]; acknowledgeAdjustments?: boolean };
// A payroll company represented in a batch, with its on-file email + headcount.
type PayingCompany = { companyId: string | null; name: string; email: string | null; employeeCount: number };
const SPLIT_OPTIONS: { key: SplitDimension; label: string }[] = [
  { key: "location", label: "Location" },
  { key: "taxClass", label: "Tax classification (W-2 / 1099)" },
  { key: "payrollCompany", label: "Payroll company" },
  { key: "processor", label: "Payroll processor" },
];

// One employee's rolled-up totals (the summary "report" = one line per employee).
type SummaryEmployee = {
  employeeId: string;
  employeeName: string;
  taxClassification: string;
  payrollCompany: string;
  payee: string;
  payeeMemo: string;
  department: string;
  payType: string;
  payRate: number;
  totalAmount: number;
  totalPaidHours: number;
  totalBonusAmount: number;
};
type SummaryReport = { startDate: string; endDate: string; employees: SummaryEmployee[] };

type DriftFieldChange = {
  field: string;
  label: string;
  snapshot: number;
  current: number | null;
};

type DriftRecord = {
  recordId: string;
  employeeId: string;
  employeeName: string;
  recordType: string;
  workDate: string;
  punchLogId: string | null;
  timeOffRequestId: string | null;
  issue: string | null;
  changes: DriftFieldChange[];
};

type PayrollDriftResult = {
  exportId: string;
  driftStatus: "matches" | "changed";
  recordsChecked: number;
  changedCount: number;
  changedRecords: DriftRecord[];
};

export default function PayrollPrepPage() {
  const { toast } = useToast();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [reExportWarning, setReExportWarning] = useState<{ id: string; format: ReportFormat } | null>(null);
  const [exportingId, setExportingId] = useState<string | null>(null);
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [sendAdjWarn, setSendAdjWarn] = useState<{ id: string; count: number; opts: SendOpts } | null>(null);
  // Email-to-payroll dialog: which batch, the paying companies in it, and the
  // current company selection (ids). null = closed.
  const [sendDialog, setSendDialog] = useState<{ batchId: string } | null>(null);
  const [payingCompanies, setPayingCompanies] = useState<PayingCompany[] | null>(null);
  const [payingBusy, setPayingBusy] = useState(false);
  const [selectedCompanyIds, setSelectedCompanyIds] = useState<Set<string>>(new Set());
  const [detailBatchId, setDetailBatchId] = useState<string | null>(null);
  const [summaryBatchId, setSummaryBatchId] = useState<string | null>(null);
  const [driftResults, setDriftResults] = useState<Record<string, PayrollDriftResult>>({});
  const [checkingDriftId, setCheckingDriftId] = useState<string | null>(null);
  const [autoCheckingIds, setAutoCheckingIds] = useState<Set<string>>(new Set());
  const [driftReviewId, setDriftReviewId] = useState<string | null>(null);
  // Custom / split export dialog state.
  const [customBatchId, setCustomBatchId] = useState<string | null>(null);
  const [customFormat, setCustomFormat] = useState<ReportFormat>("summary");
  const [customSplits, setCustomSplits] = useState<Set<SplitDimension>>(new Set());
  const [customPreview, setCustomPreview] = useState(true);
  const [customBusy, setCustomBusy] = useState(false);
  // Round-trip reimport state.
  type ReimportChange = { clockNumber: string; name: string; date?: string; oldHours: number; newHours: number; oldAmount: number; newAmount: number; adjustHours?: number; adjustAmount?: number; status: "changed" | "unchanged" | "unknown" | "error"; note?: string };
  const [reimport, setReimport] = useState<{ batchId: string; format: ReportFormat; csv: string; openForEdit: boolean; changes: ReimportChange[] } | null>(null);
  const [reimportBusy, setReimportBusy] = useState(false);
  const importTargetRef = useRef<{ id: string; format: ReportFormat } | null>(null);
  const importFileRef = useRef<HTMLInputElement | null>(null);
  const [form, setForm] = useState({
    periodStart: "",
    periodEnd: "",
    notes: "",
  });

  const { data: batches = [], isLoading } = useQuery<EnrichedPayrollExport[]>({
    queryKey: ["/api/payroll/exports"],
  });

  const { data: detailRecords = [], isLoading: isDetailLoading } = useQuery<EnrichedBatchRecord[]>({
    queryKey: ["/api/payroll/exports", detailBatchId, "records"],
    enabled: !!detailBatchId,
  });

  const { data: summaryReport, isLoading: isSummaryLoading } = useQuery<SummaryReport>({
    queryKey: ["/api/payroll/exports", summaryBatchId, "report"],
    enabled: !!summaryBatchId,
  });

  const detailBatch = detailBatchId ? batches.find((b) => b.id === detailBatchId) : null;
  const summaryBatch = summaryBatchId ? batches.find((b) => b.id === summaryBatchId) : null;

  const sortedDetailRecords = [...detailRecords].sort((a, b) => {
    const nameCmp = a.employeeName.localeCompare(b.employeeName);
    if (nameCmp !== 0) return nameCmp;
    return a.workDate.localeCompare(b.workDate);
  });

  const detailTotals = detailRecords.reduce(
    (acc, r) => {
      acc.regular += r.regularHours || 0;
      acc.overtime += r.overtimeHours || 0;
      acc.pto += r.ptoHours || 0;
      acc.bonusHours += r.bonusHours || 0;
      acc.bonusAmount += r.bonusAmount || 0;
      return acc;
    },
    { regular: 0, overtime: 0, pto: 0, bonusHours: 0, bonusAmount: 0 },
  );

  const formatRecordType = (t: string) => {
    if (t === "pto") return "PTO";
    if (t === "pto_cashout") return "PTO Cash-Out";
    return "Work";
  };

  const createMutation = useMutation({
    mutationFn: async (data: { startDate: string; endDate: string; notes?: string }) => {
      const res = await apiRequest("POST", "/api/payroll/exports", data);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/payroll/exports"] });
      setDialogOpen(false);
      setForm({ periodStart: "", periodEnd: "", notes: "" });
      toast({ title: "Batch created" });
    },
    onError: (err: Error) => {
      toast({ title: "Failed to create batch", description: err.message, variant: "destructive" });
    },
  });

  const driftMutation = useMutation({
    mutationFn: async (id: string) => {
      const res = await apiRequest("GET", `/api/payroll/exports/${id}/drift`);
      return (await res.json()) as PayrollDriftResult;
    },
    onSuccess: (data) => {
      setDriftResults((prev) => ({ ...prev, [data.exportId]: data }));
    },
    onError: (err: Error) => {
      toast({ title: "Failed to check for changes", description: err.message, variant: "destructive" });
    },
    onSettled: (_data, _err, id) => {
      setAutoCheckingIds((prev) => {
        if (!prev.has(id)) return prev;
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    },
  });

  const checkDrift = async (id: string): Promise<PayrollDriftResult | null> => {
    setCheckingDriftId(id);
    try {
      return await driftMutation.mutateAsync(id);
    } catch {
      return null;
    } finally {
      setCheckingDriftId(null);
    }
  };

  // Auto-check drift once per session for any exported/locked batch so its
  // source-data status ("Matches source" / "N changed") is always visible
  // without requiring a manual click. Tracked in a ref to avoid re-firing.
  const autoCheckedDriftRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    for (const batch of batches) {
      if (batch.status !== "exported" && batch.status !== "locked") continue;
      if (autoCheckedDriftRef.current.has(batch.id)) continue;
      if (driftResults[batch.id]) continue;
      autoCheckedDriftRef.current.add(batch.id);
      setAutoCheckingIds((prev) => new Set(prev).add(batch.id));
      driftMutation.mutate(batch.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batches]);

  const reopenMutation = useMutation({
    mutationFn: async (id: string) => {
      const res = await apiRequest("POST", `/api/payroll/exports/${id}/reopen`);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/payroll/exports"] });
      toast({ title: "Batch reopened" });
    },
    onError: (err: Error) => {
      toast({ title: "Failed to reopen batch", description: err.message, variant: "destructive" });
    },
  });

  // Delete a DRAFT batch (the "Rebuild" flow: delete the stale draft, then
  // regenerate it to pick up the latest corrections). Back-pay the draft carried
  // is reverted server-side, so nothing owed is lost.
  const [deleteBatch, setDeleteBatch] = useState<EnrichedPayrollExport | null>(null);
  const deleteMutation = useMutation({
    mutationFn: async (batch: EnrichedPayrollExport) => {
      const res = await apiRequest("DELETE", `/api/payroll/exports/${batch.id}`);
      return res.json();
    },
    onSuccess: (_data, batch) => {
      queryClient.invalidateQueries({ queryKey: ["/api/payroll/exports"] });
      queryClient.invalidateQueries({ queryKey: ["/api/payroll/ready-for-payroll"] });
      // Pre-fill the generate form with the deleted draft's range so the admin
      // can immediately rebuild it.
      setForm((f) => ({ ...f, periodStart: batch.startDate, periodEnd: batch.endDate }));
      setDeleteBatch(null);
      toast({ title: "Batch cleared for rebuild", description: "Open Create Batch (dates are pre-filled) and generate it again to pick up the latest settings." });
    },
    onError: (err: Error) => {
      toast({ title: "Couldn't rebuild batch", description: err.message, variant: "destructive" });
    },
  });

  const createBatch = () => {
    if (!form.periodStart || !form.periodEnd) return;
    createMutation.mutate({
      startDate: form.periodStart,
      endDate: form.periodEnd,
      notes: form.notes || undefined,
    });
  };

  const exportBatch = (id: string, format: ReportFormat) => {
    const batch = batches.find((b) => b.id === id);
    if (batch?.status === "exported") {
      setReExportWarning({ id, format });
      return;
    }
    doExport(id, format);
  };

  // `preview` downloads the CSV WITHOUT marking the batch exported (a draft the
  // admin can review or round-trip edit). The finalizing export marks it exported.
  const doExport = async (id: string, format: ReportFormat, preview = false) => {
    setReExportWarning(null);
    setExportingId(id);
    const batch = batches.find((b) => b.id === id);
    const endpoint = format === "summary" ? "export-csv-summary" : "export-csv";
    const fileTag = `${preview ? "draft_" : ""}${format === "summary" ? "summary_" : ""}`;

    try {
      const response = await apiRequest("POST", `/api/payroll/exports/${id}/${endpoint}${preview ? "?preview=1" : ""}`);
      const csvText = await response.text();
      const blob = new Blob([csvText], { type: "text/csv" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `payroll_${fileTag}${batch?.startDate}_to_${batch?.endDate}.csv`;
      a.click();
      URL.revokeObjectURL(url);

      if (!preview) queryClient.invalidateQueries({ queryKey: ["/api/payroll/exports"] });
      toast({
        title: preview
          ? "Draft downloaded (not marked exported)"
          : format === "summary" ? "Summary report exported" : "Detailed report exported",
      });
    } catch (err) {
      // Surface the server's real reason instead of a generic message.
      const detail = isApiError(err) ? (err.payload as { message?: string })?.message || err.message : undefined;
      toast({
        title: "Export failed",
        description: detail || "Unable to generate payroll CSV. Please try again.",
        variant: "destructive",
      });
    } finally {
      setExportingId(null);
    }
  };

  // Round-trip: download an editable CSV (Clock # + editable columns), no status change.
  const downloadForEditing = async (id: string, format: ReportFormat) => {
    const batch = batches.find((b) => b.id === id);
    try {
      const res = await apiRequest("GET", `/api/payroll/exports/${id}/roundtrip-csv?format=${format}`);
      const text = await res.text();
      const blob = new Blob([text], { type: "text/csv" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `payroll_edit_${format}_${batch?.startDate}_to_${batch?.endDate}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      toast({ title: `Editable ${format} file downloaded`, description: "Edit it, then use Import edited CSV." });
    } catch (err) {
      const detail = isApiError(err) ? (err.payload as { message?: string })?.message || err.message : undefined;
      toast({ title: "Download failed", description: detail, variant: "destructive" });
    }
  };

  // Open the file picker for an import; the chosen format/batch is held in a ref.
  const pickImportFile = (id: string, format: ReportFormat) => {
    importTargetRef.current = { id, format };
    importFileRef.current?.click();
  };

  // Read the chosen CSV, POST for a preview diff (no writes), open the review dialog.
  const onImportFileChosen = async (file: File) => {
    const target = importTargetRef.current;
    if (!target) return;
    setReimportBusy(true);
    try {
      const csv = await file.text();
      const res = await apiRequest("POST", `/api/payroll/exports/${target.id}/reimport-preview`, { format: target.format, csv });
      const data = (await res.json()) as { format: ReportFormat; openForEdit: boolean; changes: ReimportChange[] };
      setReimport({ batchId: target.id, format: data.format, csv, openForEdit: data.openForEdit, changes: data.changes });
    } catch (err) {
      const detail = isApiError(err) ? (err.payload as { message?: string })?.message || err.message : undefined;
      toast({ title: "Couldn't read that file", description: detail, variant: "destructive" });
    } finally {
      setReimportBusy(false);
      if (importFileRef.current) importFileRef.current.value = "";
    }
  };

  const applyReimport = async () => {
    if (!reimport) return;
    setReimportBusy(true);
    try {
      const res = await apiRequest("POST", `/api/payroll/exports/${reimport.batchId}/reimport-apply`, { format: reimport.format, csv: reimport.csv });
      const data = (await res.json()) as { applied: number; skipped: Array<{ clockNumber: string; date?: string; reason: string }> };
      queryClient.invalidateQueries({ queryKey: ["/api/payroll/exports"] });
      queryClient.invalidateQueries({ queryKey: ["/api/payroll/exports", reimport.batchId, "report"] });
      toast({
        title: `${data.applied} change(s) applied`,
        description: data.skipped.length ? `${data.skipped.length} row(s) skipped — see details.` : undefined,
      });
      setReimport(null);
    } catch (err) {
      const detail = isApiError(err) ? (err.payload as { message?: string })?.message || err.message : undefined;
      toast({ title: "Apply failed", description: detail, variant: "destructive" });
    } finally {
      setReimportBusy(false);
    }
  };

  // Custom / split export: generate one CSV file per selected split group and
  // download each. Preview (default) downloads without changing batch status.
  const doCustomExport = async () => {
    if (!customBatchId) return;
    const batch = batches.find((b) => b.id === customBatchId);
    setCustomBusy(true);
    try {
      const res = await apiRequest("POST", `/api/payroll/exports/${customBatchId}/custom-report`, {
        format: customFormat,
        splitBy: Array.from(customSplits),
        preview: customPreview,
      });
      const data = (await res.json()) as { files: Array<{ filename: string; content: string }> };
      (data.files ?? []).forEach((f, i) => {
        setTimeout(() => {
          const blob = new Blob([f.content], { type: "text/csv" });
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = f.filename;
          a.click();
          URL.revokeObjectURL(url);
        }, i * 300);
      });
      if (!customPreview) queryClient.invalidateQueries({ queryKey: ["/api/payroll/exports"] });
      toast({
        title: `${data.files?.length ?? 0} report file(s) downloaded`,
        description: customPreview ? "Draft — batch status unchanged." : `Batch ${batch?.startDate} marked exported.`,
      });
      setCustomBatchId(null);
    } catch (err) {
      const detail = isApiError(err) ? (err.payload as { message?: string })?.message || err.message : undefined;
      toast({ title: "Custom export failed", description: detail, variant: "destructive" });
    } finally {
      setCustomBusy(false);
    }
  };

  // "Send to Payroll Company": generate one report per payroll company (and per
  // location when the saved default says so). Three modes:
  //   • deliver "download", markSent false → just download, batch stays Exported.
  //   • deliver "download", markSent true  → download AND mark the batch Sent.
  //   • deliver "email"                    → email each company its report; always
  //     marks Sent. companyIds narrows which companies get it (omit = all).
  // Guards on pending adjustments (409) → confirm dialog to go back or send anyway.
  const doSend = async (id: string, opts: SendOpts = {}) => {
    const deliver = opts.deliver ?? "download";
    setSendingId(id);
    try {
      const res = await apiRequest("POST", `/api/payroll/exports/${id}/send-to-payroll`, {
        deliver,
        markSent: opts.markSent ?? false,
        ...(opts.companyIds ? { companyIds: opts.companyIds } : {}),
        acknowledgeAdjustments: opts.acknowledgeAdjustments ?? false,
      });
      const data = await res.json() as {
        version: number;
        marked?: boolean;
        delivered?: string;
        files: Array<{ filename: string; content: string; payrollId?: string | null }>;
        emailResults?: Array<{ payrollCompany: string; to: string | null; ok: boolean; error?: string }>;
      };
      const assignedIds = (data.files ?? []).map((f) => f.payrollId).filter((x): x is string => !!x);

      if (deliver === "download") {
        (data.files ?? []).forEach((f, i) => {
          setTimeout(() => {
            const blob = new Blob([f.content], { type: "text/csv" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = f.filename;
            a.click();
            URL.revokeObjectURL(url);
          }, i * 300);
        });
      }

      setSendAdjWarn(null);
      setSendDialog(null);
      queryClient.invalidateQueries({ queryKey: ["/api/payroll/exports"] });

      if (deliver === "email") {
        const ok = (data.emailResults ?? []).filter((r) => r.ok).length;
        const failed = (data.emailResults ?? []).filter((r) => !r.ok);
        toast({
          title: failed.length ? `Emailed ${ok}, ${failed.length} failed` : `Emailed ${ok} payroll ${ok === 1 ? "company" : "companies"}`,
          description: failed.length
            ? failed.map((f) => `${f.payrollCompany}: ${f.error ?? "failed"}`).join(" · ")
            : `${assignedIds.length ? `Payroll ID ${assignedIds.join(", ")} · ` : ""}batch marked sent · export v${data.version}`,
          variant: failed.length ? "destructive" : undefined,
        });
      } else {
        toast({
          title: data.marked ? "Sent to payroll company" : "Reports downloaded",
          description: data.marked
            ? `${assignedIds.length ? `Payroll ID ${assignedIds.join(", ")} · ` : ""}${data.files?.length ?? 0} report(s) downloaded · batch marked sent · export v${data.version}`
            : `${data.files?.length ?? 0} report(s) downloaded · batch not marked sent`,
        });
      }
    } catch (err) {
      if (isApiError(err) && err.status === 409 && (err.payload as { requiresAdjustmentAck?: boolean })?.requiresAdjustmentAck) {
        const count = (err.payload as { pendingAdjustments?: number }).pendingAdjustments ?? 0;
        setSendAdjWarn({ id, count, opts });
      } else {
        toast({ title: "Could not send to payroll", description: err instanceof Error ? err.message : undefined, variant: "destructive" });
      }
    } finally {
      setSendingId(null);
    }
  };

  // Open the "email to payroll company" dialog: load which companies the batch
  // pays and pre-select the ones that have an email on file.
  const openEmailDialog = async (batchId: string) => {
    setSendDialog({ batchId });
    setPayingCompanies(null);
    setPayingBusy(true);
    try {
      const res = await apiRequest("GET", `/api/payroll/exports/${batchId}/paying-companies`);
      const data = await res.json() as PayingCompany[];
      setPayingCompanies(data);
      setSelectedCompanyIds(new Set(data.filter((c) => c.companyId && c.email).map((c) => c.companyId as string)));
    } catch (err) {
      toast({ title: "Could not load payroll companies", description: err instanceof Error ? err.message : undefined, variant: "destructive" });
      setSendDialog(null);
    } finally {
      setPayingBusy(false);
    }
  };

  const getStatusBadge = (status: string) => {
    switch (status) {
      case "draft": return <Badge variant="secondary">Draft</Badge>;
      case "exported": return <Badge variant="default" className="bg-green-600">Exported</Badge>;
      case "sent": return <Badge variant="default" className="bg-blue-600"><Send className="h-3 w-3 mr-1" /> Sent to payroll</Badge>;
      case "locked": return <Badge variant="outline" className="border-amber-500 text-amber-600"><Lock className="h-3 w-3 mr-1" /> Locked</Badge>;
      default: return <Badge variant="outline">{status}</Badge>;
    }
  };

  const formatDriftValue = (field: string, value: number | null) => {
    if (value === null) return "—";
    if (field === "bonusAmount") return formatCurrency(value);
    return formatHoursMinutes(value);
  };

  // At-a-glance source-data drift indicator for an exported/locked batch.
  const renderDriftIndicator = (batch: EnrichedPayrollExport) => {
    if (batch.status !== "exported" && batch.status !== "locked") return null;
    const result = driftResults[batch.id];
    const isChecking = checkingDriftId === batch.id || autoCheckingIds.has(batch.id);

    if (!result) {
      if (isChecking) {
        return (
          <span className="inline-flex items-center text-xs text-muted-foreground" data-testid={`text-checking-drift-${batch.id}`}>
            <Loader2 className="h-3 w-3 mr-1 animate-spin" /> Checking…
          </span>
        );
      }
      return (
        <Button
          variant="ghost"
          size="sm"
          className="h-6 px-2 text-xs text-muted-foreground"
          onClick={() => checkDrift(batch.id)}
          data-testid={`button-check-drift-${batch.id}`}
        >
          <RefreshCw className="h-3 w-3 mr-1" />
          Check changes
        </Button>
      );
    }

    if (result.driftStatus === "matches") {
      return (
        <div className="flex items-center gap-1">
          <Badge variant="outline" className="border-green-600 text-green-600" data-testid={`badge-drift-${batch.id}`}>
            <CheckCircle className="h-3 w-3 mr-1" /> Matches source
          </Badge>
          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6 text-muted-foreground"
            onClick={() => checkDrift(batch.id)}
            disabled={isChecking}
            data-testid={`button-recheck-drift-${batch.id}`}
            aria-label="Re-check for changes"
          >
            {isChecking ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
          </Button>
        </div>
      );
    }

    return (
      <button
        type="button"
        onClick={() => setDriftReviewId(batch.id)}
        className="inline-flex"
        data-testid={`button-review-drift-${batch.id}`}
      >
        <Badge variant="outline" className="border-red-500 text-red-600 hover-elevate" data-testid={`badge-drift-${batch.id}`}>
          <AlertTriangle className="h-3 w-3 mr-1" /> {result.changedCount} changed
        </Badge>
      </button>
    );
  };

  const reviewResult = driftReviewId ? driftResults[driftReviewId] : null;
  const reviewBatch = driftReviewId ? batches.find((b) => b.id === driftReviewId) : null;

  return (
    <div className="w-full space-y-6" data-testid="payroll-prep-page">
      <PageHeader
        title="Payroll Prep"
        subtitle="Create, validate, and export payroll batches"
        actions={
          <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
          <DialogTrigger asChild>
            <Button data-testid="button-create-batch"><Plus className="h-4 w-4 mr-1" /> Create Batch</Button>
          </DialogTrigger>
          <DialogContent data-testid="dialog-create-batch">
            <DialogHeader>
              <DialogTitle>Create Payroll Batch</DialogTitle>
              <DialogDescription>Define the pay period for this batch.</DialogDescription>
            </DialogHeader>
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div><Label>Period Start *</Label><Input type="date" value={form.periodStart} onChange={(e) => setForm({ ...form, periodStart: e.target.value })} data-testid="input-period-start" /></div>
                <div><Label>Period End *</Label><Input type="date" value={form.periodEnd} onChange={(e) => setForm({ ...form, periodEnd: e.target.value })} data-testid="input-period-end" /></div>
              </div>
              <div><Label>Notes</Label><Input value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} placeholder="Optional notes" data-testid="input-batch-notes" /></div>
            </div>
            <DialogFooter>
              <Button onClick={createBatch} disabled={!form.periodStart || !form.periodEnd || createMutation.isPending} data-testid="button-save-batch">
                {createMutation.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
                Create Batch
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        }
      />

      <ReadyForPayroll />

      <Card data-testid="card-batch-list">
        <CardContent className="p-0">
          {isLoading ? (
            <div className="p-8 space-y-3">
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
            </div>
          ) : batches.length === 0 ? (
            <EmptyState
              icon={FileText}
              title="No payroll batches"
              description="Create a batch to validate and export payroll for a pay period."
              testId="text-no-batches"
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="text-xs font-medium uppercase tracking-wider">Period</TableHead>
                  <TableHead className="text-xs font-medium uppercase tracking-wider">Employees</TableHead>
                  <TableHead className="text-xs font-medium uppercase tracking-wider">Total Hours</TableHead>
                  <TableHead className="text-xs font-medium uppercase tracking-wider">OT Hours</TableHead>
                  <TableHead className="text-xs font-medium uppercase tracking-wider">Bonus Pay</TableHead>
                  <TableHead className="text-xs font-medium uppercase tracking-wider">Est. Pay</TableHead>
                  <TableHead className="text-xs font-medium uppercase tracking-wider">Status</TableHead>
                  <TableHead className="text-xs font-medium uppercase tracking-wider">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {batches.map((batch) => (
                  <TableRow key={batch.id} data-testid={`row-batch-${batch.id}`}>
                    <TableCell className="font-medium" data-testid={`text-batch-period-${batch.id}`}>
                      {formatDateRange(batch.startDate, batch.endDate)}
                      {batch.payrollIds && batch.payrollIds.length > 0 && (
                        <div className="mt-1 flex flex-col gap-0.5" data-testid={`text-batch-payroll-ids-${batch.id}`}>
                          {batch.payrollIds.map((p) => (
                            <span
                              key={p.payrollId}
                              className="inline-flex w-fit items-center rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] font-normal text-muted-foreground"
                              title={`${p.companyLabel}${p.locationLabel ? ` · ${p.locationLabel}` : ""}`}
                            >
                              {p.payrollId}
                            </span>
                          ))}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="tabular-nums" data-testid={`text-batch-employees-${batch.id}`}>{batch.employeeCount}</TableCell>
                    <TableCell className="tabular-nums" data-testid={`text-batch-hours-${batch.id}`}>{formatHoursMinutes(batch.totalHours)}</TableCell>
                    <TableCell data-testid={`text-batch-ot-${batch.id}`}>
                      <span className={batch.totalOvertimeHours > 0 ? "text-amber-500 font-bold" : ""}>
                        {formatHoursMinutes(batch.totalOvertimeHours)}
                      </span>
                    </TableCell>
                    <TableCell className="tabular-nums" data-testid={`text-batch-bonus-${batch.id}`}>
                      {batch.totalBonusAmount > 0 ? formatCurrency(batch.totalBonusAmount) : "—"}
                    </TableCell>
                    <TableCell className="tabular-nums font-medium" data-testid={`text-batch-pay-${batch.id}`}>{formatCurrency(batch.totalEstimatedPay)}</TableCell>
                    <TableCell data-testid={`badge-batch-status-${batch.id}`}>
                      <div className="flex flex-col items-start gap-1">
                        {getStatusBadge(batch.status)}
                        {renderDriftIndicator(batch)}
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className="flex gap-1">
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button variant="outline" size="sm" data-testid={`button-view-${batch.id}`}>
                              <Eye className="h-3 w-3 mr-1" /> View <ChevronDown className="h-3 w-3 ml-1" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem onClick={() => setSummaryBatchId(batch.id)} data-testid={`menu-view-report-${batch.id}`}>
                              Report <span className="ml-1 text-xs text-muted-foreground">(totals)</span>
                            </DropdownMenuItem>
                            <DropdownMenuItem onClick={() => setDetailBatchId(batch.id)} data-testid={`menu-view-detailed-${batch.id}`}>
                              Detailed report <span className="ml-1 text-xs text-muted-foreground">(daily)</span>
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                        {batch.status !== "locked" && (
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button variant="outline" size="sm" disabled={exportingId === batch.id} data-testid={`button-export-${batch.id}`}>
                                {exportingId === batch.id ? <Loader2 className="h-3 w-3 mr-1 animate-spin" /> : <Download className="h-3 w-3 mr-1" />}
                                Export <ChevronDown className="h-3 w-3 ml-1" />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuItem onClick={() => exportBatch(batch.id, "summary")} data-testid={`menu-export-report-${batch.id}`}>
                                Report <span className="ml-1 text-xs text-muted-foreground">(totals)</span>
                              </DropdownMenuItem>
                              <DropdownMenuItem onClick={() => exportBatch(batch.id, "detailed")} data-testid={`menu-export-detailed-${batch.id}`}>
                                Detailed report <span className="ml-1 text-xs text-muted-foreground">(daily)</span>
                              </DropdownMenuItem>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem onClick={() => doExport(batch.id, "summary", true)} data-testid={`menu-draft-report-${batch.id}`}>
                                Download draft — Report <span className="ml-1 text-xs text-muted-foreground">(no status change)</span>
                              </DropdownMenuItem>
                              <DropdownMenuItem onClick={() => doExport(batch.id, "detailed", true)} data-testid={`menu-draft-detailed-${batch.id}`}>
                                Download draft — Detailed <span className="ml-1 text-xs text-muted-foreground">(no status change)</span>
                              </DropdownMenuItem>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem
                                onClick={() => { setCustomBatchId(batch.id); setCustomFormat("summary"); setCustomSplits(new Set()); setCustomPreview(true); }}
                                data-testid={`menu-custom-export-${batch.id}`}
                              >
                                Custom export… <span className="ml-1 text-xs text-muted-foreground">(split / choose)</span>
                              </DropdownMenuItem>
                              {batch.status !== "sent" && (
                                <>
                                  <DropdownMenuSeparator />
                                  <DropdownMenuItem onClick={() => downloadForEditing(batch.id, "summary")} data-testid={`menu-edit-summary-${batch.id}`}>
                                    Download to edit — Summary <span className="ml-1 text-xs text-muted-foreground">(+/- adjust)</span>
                                  </DropdownMenuItem>
                                  <DropdownMenuItem onClick={() => downloadForEditing(batch.id, "detailed")} data-testid={`menu-edit-detailed-${batch.id}`}>
                                    Download to edit — Detailed <span className="ml-1 text-xs text-muted-foreground">(overwrite days)</span>
                                  </DropdownMenuItem>
                                  <DropdownMenuItem onClick={() => pickImportFile(batch.id, "summary")} data-testid={`menu-import-summary-${batch.id}`}>
                                    Import edited CSV — Summary
                                  </DropdownMenuItem>
                                  <DropdownMenuItem onClick={() => pickImportFile(batch.id, "detailed")} data-testid={`menu-import-detailed-${batch.id}`}>
                                    Import edited CSV — Detailed
                                  </DropdownMenuItem>
                                </>
                              )}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        )}
                        {(batch.status === "draft" || batch.status === "exported") && (
                          <Button variant="outline" size="sm" onClick={() => setDeleteBatch(batch)} data-testid={`button-rebuild-${batch.id}`}>
                            <RefreshCw className="h-3 w-3 mr-1" /> Rebuild
                          </Button>
                        )}
                        {(batch.status === "exported" || batch.status === "sent") && (
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button
                                variant={batch.status === "sent" ? "outline" : "default"}
                                size="sm"
                                disabled={sendingId === batch.id}
                                data-testid={`button-send-payroll-${batch.id}`}
                              >
                                {sendingId === batch.id ? <Loader2 className="h-3 w-3 mr-1 animate-spin" /> : <Send className="h-3 w-3 mr-1" />}
                                {batch.status === "sent" ? `Re-send${(batch.exportVersion ?? 0) > 0 ? ` (v${(batch.exportVersion ?? 0) + 1})` : ""}` : "Send to Payroll Company"}
                                <ChevronDown className="h-3 w-3 ml-1" />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="w-72">
                              <DropdownMenuLabel>Email directly</DropdownMenuLabel>
                              <DropdownMenuItem onClick={() => openEmailDialog(batch.id)} data-testid={`menu-send-email-${batch.id}`}>
                                <Mail className="h-3.5 w-3.5 mr-2" />
                                Email to payroll company…
                                <span className="ml-auto text-xs text-muted-foreground">marks sent</span>
                              </DropdownMenuItem>
                              <DropdownMenuSeparator />
                              <DropdownMenuLabel>Download &amp; send manually</DropdownMenuLabel>
                              <DropdownMenuItem onClick={() => doSend(batch.id, { deliver: "download", markSent: false })} data-testid={`menu-send-download-${batch.id}`}>
                                <Download className="h-3.5 w-3.5 mr-2" />
                                Download report(s)
                                <span className="ml-auto text-xs text-muted-foreground">no status change</span>
                              </DropdownMenuItem>
                              <DropdownMenuItem onClick={() => doSend(batch.id, { deliver: "download", markSent: true })} data-testid={`menu-send-download-mark-${batch.id}`}>
                                <Send className="h-3.5 w-3.5 mr-2" />
                                Download &amp; mark as sent
                                <span className="ml-auto text-xs text-muted-foreground">marks sent</span>
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        )}
                        {(batch.status === "locked" || batch.status === "sent") && (
                          <Button variant="outline" size="sm" onClick={() => reopenMutation.mutate(batch.id)} disabled={reopenMutation.isPending} data-testid={`button-reopen-${batch.id}`}>
                            <Unlock className="h-3 w-3 mr-1" /> Reopen
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Dialog open={!!sendDialog} onOpenChange={(open) => { if (!open) { setSendDialog(null); setPayingCompanies(null); } }}>
        <DialogContent className="max-w-lg" data-testid="dialog-send-email">
          <DialogHeader>
            <DialogTitle>Email reports to payroll companies</DialogTitle>
            <DialogDescription>
              Each selected company gets its own report as a CSV attachment, sent to the email on its profile in Settings → Companies. Sending marks this batch as sent.
            </DialogDescription>
          </DialogHeader>
          {payingBusy ? (
            <div className="flex items-center justify-center py-8 text-muted-foreground">
              <Loader2 className="h-4 w-4 mr-2 animate-spin" /> Loading payroll companies…
            </div>
          ) : (
            <div className="space-y-3">
              {(payingCompanies ?? []).length === 0 && (
                <p className="text-sm text-muted-foreground">No payroll companies found in this batch.</p>
              )}
              <div className="flex items-center justify-between">
                <span className="text-xs text-muted-foreground">{selectedCompanyIds.size} selected</span>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 text-xs"
                  onClick={() => {
                    const eligible = (payingCompanies ?? []).filter((c) => c.companyId && c.email).map((c) => c.companyId as string);
                    setSelectedCompanyIds((prev) => prev.size === eligible.length ? new Set() : new Set(eligible));
                  }}
                  data-testid="button-send-email-selectall"
                >
                  {selectedCompanyIds.size === (payingCompanies ?? []).filter((c) => c.companyId && c.email).length && selectedCompanyIds.size > 0 ? "Clear all" : "Select all with email"}
                </Button>
              </div>
              <div className="space-y-1 max-h-72 overflow-y-auto">
                {(payingCompanies ?? []).map((c) => {
                  const hasEmail = !!(c.companyId && c.email);
                  const checked = c.companyId ? selectedCompanyIds.has(c.companyId) : false;
                  return (
                    <label
                      key={c.companyId ?? c.name}
                      className={`flex items-center gap-3 rounded-md border p-2 ${hasEmail ? "cursor-pointer hover-elevate" : "opacity-60"}`}
                      data-testid={`row-send-company-${c.companyId ?? "none"}`}
                    >
                      <Checkbox
                        checked={checked}
                        disabled={!hasEmail}
                        onCheckedChange={(v) => {
                          if (!c.companyId) return;
                          setSelectedCompanyIds((prev) => {
                            const next = new Set(prev);
                            if (v) next.add(c.companyId as string); else next.delete(c.companyId as string);
                            return next;
                          });
                        }}
                      />
                      <div className="flex-1 min-w-0">
                        <div className="font-medium truncate">{c.name}</div>
                        <div className="text-xs text-muted-foreground truncate">
                          {hasEmail ? c.email : (c.companyId ? "No email on file — add one in Settings → Companies" : "Not a configured payroll company")}
                        </div>
                      </div>
                      <span className="text-xs text-muted-foreground whitespace-nowrap">{c.employeeCount} {c.employeeCount === 1 ? "person" : "people"}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => { setSendDialog(null); setPayingCompanies(null); }} data-testid="button-send-email-cancel">Cancel</Button>
            <Button
              onClick={() => { if (sendDialog) doSend(sendDialog.batchId, { deliver: "email", companyIds: Array.from(selectedCompanyIds) }); }}
              disabled={selectedCompanyIds.size === 0 || (sendDialog ? sendingId === sendDialog.batchId : false)}
              data-testid="button-send-email-confirm"
            >
              {sendDialog && sendingId === sendDialog.batchId ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Mail className="h-4 w-4 mr-2" />}
              Email {selectedCompanyIds.size} {selectedCompanyIds.size === 1 ? "company" : "companies"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!sendAdjWarn} onOpenChange={(open) => !open && setSendAdjWarn(null)}>
        <AlertDialogContent data-testid="dialog-send-adjustments-warning">
          <AlertDialogHeader>
            <AlertDialogTitle>Adjustments waiting for approval</AlertDialogTitle>
            <AlertDialogDescription>
              There {sendAdjWarn?.count === 1 ? "is" : "are"} {sendAdjWarn?.count ?? 0} adjustment{sendAdjWarn?.count === 1 ? "" : "s"} in the Adjustments box still waiting for your approval.
              You can go back and approve or deny them first, or send this batch now and leave them pending for a later payroll.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-send-adj-review">Close &amp; review</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => { if (sendAdjWarn) doSend(sendAdjWarn.id, { ...sendAdjWarn.opts, acknowledgeAdjustments: true }); }}
              data-testid="button-send-adj-anyway"
            >
              Send anyway
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!deleteBatch} onOpenChange={(open) => !open && setDeleteBatch(null)}>
        <AlertDialogContent data-testid="dialog-rebuild-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>Rebuild this {deleteBatch?.status === "exported" ? "exported" : "draft"} batch?</AlertDialogTitle>
            <AlertDialogDescription>
              {deleteBatch ? `This deletes the ${deleteBatch.status === "exported" ? "exported batch" : "draft"} for ${formatDateRange(deleteBatch.startDate, deleteBatch.endDate)} and pre-fills the generator with its dates so you can regenerate it — picking up the latest rates, split-pay settings, and timesheet corrections. ` : ""}
              {deleteBatch?.status === "exported" ? "This batch was only exported (a report was generated), not sent to payroll, so rebuilding is safe. You'll generate the report again after. " : ""}
              Its confirmed days are released back to "ready" and any back-pay it carried is returned to the pending-paid queue — nothing owed is lost. Sent batches can't be rebuilt; their changes go through Adjustments.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-rebuild-cancel">Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => deleteBatch && deleteMutation.mutate(deleteBatch)}
              disabled={deleteMutation.isPending}
              data-testid="button-rebuild-confirm"
            >
              {deleteMutation.isPending ? "Deleting…" : (deleteBatch?.status === "exported" ? "Delete & rebuild" : "Delete draft")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <PunctualityBonusReview />

      {/* Hidden file input for reimport */}
      <input
        ref={importFileRef}
        type="file"
        accept=".csv,text/csv"
        className="hidden"
        onChange={(e) => { const f = e.target.files?.[0]; if (f) onImportFileChosen(f); }}
        data-testid="input-reimport-file"
      />

      {/* Reimport review (before → after) dialog */}
      <Dialog open={!!reimport} onOpenChange={(open) => !open && setReimport(null)}>
        <DialogContent className="max-w-4xl max-h-[85vh] overflow-y-auto" data-testid="dialog-reimport-review">
          <DialogHeader>
            <DialogTitle>Review changes before applying</DialogTitle>
            <DialogDescription>
              {reimport?.format === "detailed"
                ? "Each changed day will overwrite that day's hours."
                : "Edit either the Adjust Hours / Adjust $ columns (a +/- delta) or the Current Hours / Current Amount total directly — both are picked up."}
              {" "}Nothing is applied until you click Apply.
            </DialogDescription>
          </DialogHeader>
          {reimport && (() => {
            const changed = reimport.changes.filter((c) => c.status === "changed");
            const unknown = reimport.changes.filter((c) => c.status === "unknown");
            const errored = reimport.changes.filter((c) => c.status === "error");
            const money = (n: number) => `$${n.toFixed(2)}`;
            return (
              <div className="space-y-3">
                <div className="flex gap-2 text-xs">
                  <Badge variant="default" className="bg-green-600">{changed.length} changed</Badge>
                  {unknown.length > 0 && <Badge variant="outline" className="border-amber-500 text-amber-600">{unknown.length} unknown Clock #</Badge>}
                  {errored.length > 0 && <Badge variant="destructive">{errored.length} error</Badge>}
                </div>
                {!reimport.openForEdit && (
                  <div className="flex items-center gap-2 rounded-md border border-amber-500 bg-amber-50 p-2 text-sm text-amber-700" data-testid="text-reimport-locked">
                    <AlertTriangle className="h-4 w-4" /> This batch has been sent/locked — reimport edits are only allowed on open batches.
                  </div>
                )}
                {changed.length === 0 && (
                  <p className="text-sm text-muted-foreground">No changes detected in the file.</p>
                )}
                {changed.length > 0 && (
                  <div className="rounded-md border">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead className="text-xs">Clock #</TableHead>
                          <TableHead className="text-xs">Name</TableHead>
                          {reimport.format === "detailed" && <TableHead className="text-xs">Date</TableHead>}
                          <TableHead className="text-xs text-right">Hours: old → new</TableHead>
                          <TableHead className="text-xs text-right">Amount: old → new</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {changed.map((c, i) => (
                          <TableRow key={i} data-testid={`row-reimport-change-${i}`}>
                            <TableCell className="text-sm tabular-nums">{c.clockNumber}</TableCell>
                            <TableCell className="text-sm">
                              {c.name}
                              {c.note && <div className="text-[11px] text-muted-foreground">{c.note}</div>}
                            </TableCell>
                            {reimport.format === "detailed" && <TableCell className="text-sm tabular-nums">{c.date}</TableCell>}
                            <TableCell className="text-sm text-right tabular-nums">
                              {formatHoursMinutes(c.oldHours)} <ArrowRight className="inline h-3 w-3" /> <strong>{formatHoursMinutes(c.newHours)}</strong>
                              {reimport.format === "summary" && c.adjustHours ? <span className="ml-1 text-xs text-muted-foreground">({c.adjustHours >= 0 ? "+" : ""}{c.adjustHours}h)</span> : null}
                            </TableCell>
                            <TableCell className="text-sm text-right tabular-nums">
                              {money(c.oldAmount)} <ArrowRight className="inline h-3 w-3" /> <strong>{money(c.newAmount)}</strong>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}
                {(unknown.length > 0 || errored.length > 0) && (
                  <div className="text-xs text-muted-foreground space-y-1">
                    {unknown.map((c, i) => <div key={`u${i}`}>Skipped Clock # {c.clockNumber || "(blank)"}{c.date ? ` / ${c.date}` : ""}: {c.note}</div>)}
                    {errored.map((c, i) => <div key={`e${i}`} className="text-destructive">Clock # {c.clockNumber || "(blank)"}: {c.note}</div>)}
                  </div>
                )}
              </div>
            );
          })()}
          <DialogFooter>
            <Button variant="outline" onClick={() => setReimport(null)} data-testid="button-reimport-cancel">Cancel</Button>
            <Button
              onClick={applyReimport}
              disabled={reimportBusy || !reimport?.openForEdit || reimport.changes.filter((c) => c.status === "changed").length === 0}
              data-testid="button-reimport-apply"
            >
              {reimportBusy ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <CheckCircle className="h-4 w-4 mr-1" />}
              Apply changes
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Custom / split export dialog */}
      <Dialog open={!!customBatchId} onOpenChange={(open) => !open && setCustomBatchId(null)}>
        <DialogContent data-testid="dialog-custom-export">
          <DialogHeader>
            <DialogTitle>Custom export</DialogTitle>
            <DialogDescription>
              Choose the format and how to split the report. Each split group downloads as its own CSV file.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label className="text-sm font-medium">Format</Label>
              <div className="flex gap-2">
                <Button
                  variant={customFormat === "summary" ? "default" : "outline"}
                  size="sm"
                  onClick={() => setCustomFormat("summary")}
                  data-testid="button-custom-format-summary"
                >
                  Report (totals)
                </Button>
                <Button
                  variant={customFormat === "detailed" ? "default" : "outline"}
                  size="sm"
                  onClick={() => setCustomFormat("detailed")}
                  data-testid="button-custom-format-detailed"
                >
                  Detailed (daily)
                </Button>
              </div>
            </div>
            <div className="space-y-2">
              <Label className="text-sm font-medium">Split into separate files by</Label>
              <p className="text-xs text-muted-foreground">Pick none for one combined file, or combine several (e.g. company + location).</p>
              <div className="space-y-2">
                {SPLIT_OPTIONS.map((opt) => (
                  <label key={opt.key} className="flex items-center gap-2 text-sm cursor-pointer" data-testid={`check-split-${opt.key}`}>
                    <Checkbox
                      checked={customSplits.has(opt.key)}
                      onCheckedChange={(v) => {
                        setCustomSplits((prev) => {
                          const next = new Set(prev);
                          if (v) next.add(opt.key); else next.delete(opt.key);
                          return next;
                        });
                      }}
                    />
                    {opt.label}
                  </label>
                ))}
              </div>
            </div>
            <label className="flex items-center gap-2 text-sm cursor-pointer" data-testid="check-custom-preview">
              <Checkbox checked={customPreview} onCheckedChange={(v) => setCustomPreview(!!v)} />
              Draft only — don't mark the batch exported
            </label>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCustomBatchId(null)} data-testid="button-custom-cancel">Cancel</Button>
            <Button onClick={doCustomExport} disabled={customBusy} data-testid="button-custom-download">
              {customBusy ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Download className="h-4 w-4 mr-1" />}
              Download
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!detailBatchId} onOpenChange={(open) => !open && setDetailBatchId(null)}>
        <DialogContent className="max-w-5xl max-h-[85vh] overflow-y-auto" data-testid="dialog-batch-detail">
          <DialogHeader>
            <DialogTitle>
              Batch Detail{detailBatch ? `: ${formatDateRange(detailBatch.startDate, detailBatch.endDate)}` : ""}
            </DialogTitle>
            <DialogDescription>
              Per-day pay breakdown including day-of-week and early-arrival bonuses.
            </DialogDescription>
          </DialogHeader>
          {isDetailLoading ? (
            <div className="space-y-2 py-4">
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
            </div>
          ) : sortedDetailRecords.length === 0 ? (
            <EmptyState
              icon={FileText}
              title="No records in this batch"
              description="This batch has no payroll records for the selected period."
              testId="text-no-detail-records"
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="text-xs font-medium uppercase tracking-wider">Employee</TableHead>
                  <TableHead className="text-xs font-medium uppercase tracking-wider">Payroll Company</TableHead>
                  <TableHead className="text-xs font-medium uppercase tracking-wider">Date</TableHead>
                  <TableHead className="text-xs font-medium uppercase tracking-wider">Type</TableHead>
                  <TableHead className="text-xs font-medium uppercase tracking-wider text-right">Rate</TableHead>
                  <TableHead className="text-xs font-medium uppercase tracking-wider text-right">Regular</TableHead>
                  <TableHead className="text-xs font-medium uppercase tracking-wider text-right">OT</TableHead>
                  <TableHead className="text-xs font-medium uppercase tracking-wider text-right">PTO</TableHead>
                  <TableHead className="text-xs font-medium uppercase tracking-wider text-right">Bonus Hrs</TableHead>
                  <TableHead className="text-xs font-medium uppercase tracking-wider text-right">Bonus $</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sortedDetailRecords.map((r) => {
                  const bonusHours = r.bonusHours || 0;
                  const bonusAmount = r.bonusAmount || 0;
                  const hasBonus = bonusHours > 0 || bonusAmount > 0;
                  return (
                    <TableRow key={r.id} data-testid={`row-batch-record-${r.id}`}>
                      <TableCell data-testid={`text-record-employee-${r.id}`}>{r.employeeName}</TableCell>
                      <TableCell data-testid={`text-record-payroll-company-${r.id}`}>
                        {r.payrollCompanyName || <span className="text-muted-foreground">—</span>}
                      </TableCell>
                      <TableCell className="tabular-nums" data-testid={`text-record-date-${r.id}`}>{formatDate(r.workDate)}</TableCell>
                      <TableCell><Badge variant="outline">{formatRecordType(r.recordType)}</Badge></TableCell>
                      <TableCell className="tabular-nums text-right" data-testid={`text-record-rate-${r.id}`}>
                        {r.hourlyRate ? `${formatCurrency(r.hourlyRate)}/hr` : <span className="text-muted-foreground">—</span>}
                      </TableCell>
                      <TableCell className="tabular-nums text-right">{formatHoursMinutes(r.regularHours || 0)}</TableCell>
                      <TableCell className="tabular-nums text-right">
                        <span className={(r.overtimeHours || 0) > 0 ? "text-amber-500 font-bold" : ""}>
                          {formatHoursMinutes(r.overtimeHours || 0)}
                        </span>
                      </TableCell>
                      <TableCell className="tabular-nums text-right">{formatHoursMinutes(r.ptoHours || 0)}</TableCell>
                      <TableCell className="tabular-nums text-right" data-testid={`text-record-bonus-hours-${r.id}`}>
                        {hasBonus ? formatHoursMinutes(bonusHours) : <span className="text-muted-foreground">—</span>}
                      </TableCell>
                      <TableCell className="tabular-nums text-right font-medium" data-testid={`text-record-bonus-amount-${r.id}`}>
                        {hasBonus ? (
                          <div className="flex items-center justify-end gap-1">
                            <span>{formatCurrency(bonusAmount)}</span>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <button
                                  type="button"
                                  className="text-muted-foreground hover:text-foreground"
                                  data-testid={`tooltip-trigger-bonus-${r.id}`}
                                  aria-label="Bonus rule details"
                                >
                                  <Info className="h-3.5 w-3.5" />
                                </button>
                              </TooltipTrigger>
                              <TooltipContent className="max-w-xs" data-testid={`tooltip-content-bonus-${r.id}`}>
                                {r.bonusDescription || "Bonus applied; rule description unavailable"}
                              </TooltipContent>
                            </Tooltip>
                          </div>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
                <TableRow className="font-medium border-t-2" data-testid="row-batch-detail-totals">
                  <TableCell colSpan={5}>Totals</TableCell>
                  <TableCell className="tabular-nums text-right" data-testid="text-detail-total-regular">{formatHoursMinutes(detailTotals.regular)}</TableCell>
                  <TableCell className="tabular-nums text-right" data-testid="text-detail-total-overtime">{formatHoursMinutes(detailTotals.overtime)}</TableCell>
                  <TableCell className="tabular-nums text-right" data-testid="text-detail-total-pto">{formatHoursMinutes(detailTotals.pto)}</TableCell>
                  <TableCell className="tabular-nums text-right" data-testid="text-detail-total-bonus-hours">{formatHoursMinutes(detailTotals.bonusHours)}</TableCell>
                  <TableCell className="tabular-nums text-right" data-testid="text-detail-total-bonus-amount">{formatCurrency(detailTotals.bonusAmount)}</TableCell>
                </TableRow>
              </TableBody>
            </Table>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={!!summaryBatchId} onOpenChange={(open) => !open && setSummaryBatchId(null)}>
        <DialogContent className="max-w-5xl max-h-[85vh] overflow-y-auto" data-testid="dialog-batch-summary">
          <DialogHeader>
            <DialogTitle>
              Payroll Report{summaryBatch ? `: ${formatDateRange(summaryBatch.startDate, summaryBatch.endDate)}` : ""}
            </DialogTitle>
            <DialogDescription>
              One line per employee — totals only, no daily breakdown.
            </DialogDescription>
          </DialogHeader>
          {isSummaryLoading ? (
            <div className="space-y-2 py-4">
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
            </div>
          ) : !summaryReport || summaryReport.employees.length === 0 ? (
            <EmptyState icon={FileText} title="No records in this batch" />
          ) : (
            <div className="overflow-x-auto">
              <Table data-testid="table-batch-summary">
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs font-medium uppercase tracking-wider">Employee Name</TableHead>
                    <TableHead className="text-xs font-medium uppercase tracking-wider">Tax Classification</TableHead>
                    <TableHead className="text-xs font-medium uppercase tracking-wider">Payroll Company</TableHead>
                    <TableHead className="text-xs font-medium uppercase tracking-wider">Payee</TableHead>
                    <TableHead className="text-xs font-medium uppercase tracking-wider">Memo</TableHead>
                    <TableHead className="text-xs font-medium uppercase tracking-wider">Pay Type</TableHead>
                    <TableHead className="text-xs font-medium uppercase tracking-wider">Department</TableHead>
                    <TableHead className="text-xs font-medium uppercase tracking-wider text-right">Pay Rate</TableHead>
                    <TableHead className="text-xs font-medium uppercase tracking-wider text-right">Paid Hours</TableHead>
                    <TableHead className="text-xs font-medium uppercase tracking-wider text-right">Bonus</TableHead>
                    <TableHead className="text-xs font-medium uppercase tracking-wider text-right">Amount</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {summaryReport.employees.map((e) => (
                    <TableRow key={e.employeeId} data-testid={`row-summary-${e.employeeId}`}>
                      <TableCell className="font-medium">{e.employeeName}</TableCell>
                      <TableCell>{e.taxClassification}</TableCell>
                      <TableCell>{e.payrollCompany || "—"}</TableCell>
                      <TableCell>{e.payee || "—"}</TableCell>
                      <TableCell className="max-w-[160px] truncate" title={e.payeeMemo}>{e.payeeMemo || "—"}</TableCell>
                      <TableCell>{e.payType || "—"}</TableCell>
                      <TableCell>{e.department || "—"}</TableCell>
                      <TableCell className="text-right tabular-nums">{e.payRate > 0 ? `${formatCurrency(e.payRate)}/hr` : "—"}</TableCell>
                      <TableCell className="text-right tabular-nums">{e.totalPaidHours.toFixed(2)}</TableCell>
                      <TableCell className="text-right tabular-nums">{e.totalBonusAmount > 0 ? formatCurrency(e.totalBonusAmount) : "—"}</TableCell>
                      <TableCell className="text-right tabular-nums font-medium">{formatCurrency(e.totalAmount)}</TableCell>
                    </TableRow>
                  ))}
                  <TableRow className="border-t-2 font-semibold">
                    <TableCell colSpan={7}>Totals — {summaryReport.employees.length} employee{summaryReport.employees.length === 1 ? "" : "s"}</TableCell>
                    <TableCell />
                    <TableCell className="text-right tabular-nums">
                      {summaryReport.employees.reduce((s, e) => s + e.totalPaidHours, 0).toFixed(2)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatCurrency(summaryReport.employees.reduce((s, e) => s + e.totalBonusAmount, 0))}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatCurrency(summaryReport.employees.reduce((s, e) => s + e.totalAmount, 0))}
                    </TableCell>
                  </TableRow>
                </TableBody>
              </Table>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={!!driftReviewId} onOpenChange={(open) => !open && setDriftReviewId(null)}>
        <DialogContent className="max-w-4xl max-h-[85vh] overflow-y-auto" data-testid="dialog-drift-review">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-red-500" />
              Source Data Changes{reviewBatch ? `: ${formatDateRange(reviewBatch.startDate, reviewBatch.endDate)}` : ""}
            </DialogTitle>
            <DialogDescription>
              These records were paid using a frozen snapshot taken at export. The current source data
              (punches, edits, or PTO) no longer matches. Reopen and re-export to bring the batch in
              line, or lock it as-is to keep the exported figures.
            </DialogDescription>
          </DialogHeader>
          {reviewResult && reviewResult.changedRecords.length > 0 ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="text-xs font-medium uppercase tracking-wider">Employee</TableHead>
                  <TableHead className="text-xs font-medium uppercase tracking-wider">Date</TableHead>
                  <TableHead className="text-xs font-medium uppercase tracking-wider">Type</TableHead>
                  <TableHead className="text-xs font-medium uppercase tracking-wider">Source ID</TableHead>
                  <TableHead className="text-xs font-medium uppercase tracking-wider">Field</TableHead>
                  <TableHead className="text-xs font-medium uppercase tracking-wider text-right">Exported</TableHead>
                  <TableHead className="text-xs font-medium uppercase tracking-wider text-center"></TableHead>
                  <TableHead className="text-xs font-medium uppercase tracking-wider text-right">Current</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {reviewResult.changedRecords.map((rec) => {
                  const rows = rec.changes.length > 0 ? rec.changes : [null];
                  return rows.map((chg, idx) => (
                    <TableRow key={`${rec.recordId}-${chg ? chg.field : "issue"}`} data-testid={`row-drift-${rec.recordId}-${chg ? chg.field : "issue"}`}>
                      {idx === 0 ? (
                        <>
                          <TableCell rowSpan={rows.length} data-testid={`text-drift-employee-${rec.recordId}`}>{rec.employeeName}</TableCell>
                          <TableCell rowSpan={rows.length} className="tabular-nums">{formatDate(rec.workDate)}</TableCell>
                          <TableCell rowSpan={rows.length}><Badge variant="outline">{formatRecordType(rec.recordType)}</Badge></TableCell>
                          <TableCell rowSpan={rows.length} className="font-mono text-xs text-muted-foreground" data-testid={`text-drift-source-${rec.recordId}`}>
                            {(() => {
                              const src = rec.punchLogId ?? rec.timeOffRequestId;
                              return src ? <span title={src}>{src.slice(0, 8)}…</span> : <span className="italic">none</span>;
                            })()}
                          </TableCell>
                        </>
                      ) : null}
                      {chg ? (
                        <>
                          <TableCell>{chg.label}</TableCell>
                          <TableCell className="tabular-nums text-right">{formatDriftValue(chg.field, chg.snapshot)}</TableCell>
                          <TableCell className="text-center text-muted-foreground"><ArrowRight className="h-3 w-3 inline" /></TableCell>
                          <TableCell className="tabular-nums text-right font-medium text-red-600">{formatDriftValue(chg.field, chg.current)}</TableCell>
                        </>
                      ) : (
                        <TableCell colSpan={4} className="text-sm text-red-600">{rec.issue || "Source data changed"}</TableCell>
                      )}
                    </TableRow>
                  ));
                })}
              </TableBody>
            </Table>
          ) : (
            <p className="py-8 text-center text-muted-foreground">No differences found.</p>
          )}
          {reviewResult && reviewResult.changedRecords.some((r) => r.issue) && (
            <p className="text-xs text-muted-foreground">
              Rows flagged in red whose source could not be recomputed (deleted punch, cancelled
              time-off, or an incomplete day) are shown with the reason in place of the value.
            </p>
          )}
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!reExportWarning} onOpenChange={() => setReExportWarning(null)}>
        <AlertDialogContent data-testid="dialog-reexport-warning">
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-amber-500" />
              Re-Export Warning
            </AlertDialogTitle>
            <AlertDialogDescription>
              This batch has already been exported. Re-exporting may cause duplicate payroll processing. Are you sure you want to continue?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-cancel-reexport">Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => reExportWarning && doExport(reExportWarning.id, reExportWarning.format)} data-testid="button-confirm-reexport">
              Re-Export
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

type ReadyCompany = {
  payrollCompanyId: string | null;
  payrollCompanyName: string | null;
  employeeCount: number;
  dayCount: number;
};
type ReadyEmployee = {
  employeeId: string;
  employeeName: string;
  payrollCompanyId: string | null;
  payrollCompanyName: string | null;
  dayCount: number;
  firstDate: string;
  lastDate: string;
};
type ReadyForPayrollData = {
  startDate: string;
  endDate: string;
  totalEmployees: number;
  totalDays: number;
  employees: ReadyEmployee[];
  byCompany: ReadyCompany[];
};
type PeriodRoster = {
  startDate: string;
  endDate: string;
  inactiveWithActivity: Array<{ employeeId: string; employeeName: string; deactivatedAt: string | null; dayCount: number }>;
  activeNoWork: Array<{ employeeId: string; employeeName: string }>;
};

// "Ready for Payroll": the confirmed (Send-to-Payroll) days for a pay period that
// are not yet in a batch, grouped by paying company. The admin generates one
// batch report per paying company to hand to that payroll processor; generating
// pulls those days into a batch (below) so they are never paid twice.
function ReadyForPayroll() {
  const { toast } = useToast();
  const { has } = usePermissions();
  const canGenerate = has("payroll.manage");
  const canManageDefaults = has("payroll.manage");
  const [range, setRange] = useState<DateRange>(() => currentPayrollPeriod());
  const [showEmployees, setShowEmployees] = useState(false);
  const [generatingKey, setGeneratingKey] = useState<string | null>(null);
  // Work-location scope. Empty = all locations. Seeded from the saved default.
  const [selectedLocationIds, setSelectedLocationIds] = useState<string[]>([]);
  const [locsInitialized, setLocsInitialized] = useState(false);

  const { data: locations = [] } = useQuery<Array<{ id: string; name: string }>>({
    queryKey: ["/api/locations"],
  });
  const { data: batchDefaults } = useQuery<{ locationIds: string[]; reportSplitByLocation: boolean }>({
    queryKey: ["/api/payroll/batch-defaults"],
  });
  // Seed the selection from the saved default, once.
  useEffect(() => {
    if (!locsInitialized && batchDefaults) {
      setSelectedLocationIds(batchDefaults.locationIds ?? []);
      setLocsInitialized(true);
    }
  }, [batchDefaults, locsInitialized]);

  const saveDefault = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("PUT", "/api/payroll/batch-defaults", {
        locationIds: selectedLocationIds,
        reportSplitByLocation: batchDefaults?.reportSplitByLocation ?? false,
      });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/payroll/batch-defaults"] });
      toast({ title: "Saved as default", description: selectedLocationIds.length === 0 ? "All locations" : `${selectedLocationIds.length} location(s)` });
    },
    onError: (err: Error) => toast({ title: "Could not save default", description: err.message, variant: "destructive" }),
  });

  const locParam = selectedLocationIds.join(",");
  const toggleLocation = (id: string) =>
    setSelectedLocationIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  const locationLabel =
    selectedLocationIds.length === 0
      ? "All locations"
      : selectedLocationIds.length === 1
        ? (locations.find((l) => l.id === selectedLocationIds[0])?.name ?? "1 location")
        : `${selectedLocationIds.length} locations`;

  const [tab, setTab] = useState("ready");

  const { data, isLoading } = useQuery<ReadyForPayrollData>({
    queryKey: ["/api/payroll/ready-for-payroll", range.start, range.end, locParam],
    queryFn: async () => {
      const p = new URLSearchParams({ startDate: range.start, endDate: range.end });
      if (locParam) p.set("locationIds", locParam);
      const res = await apiRequest("GET", `/api/payroll/ready-for-payroll?${p.toString()}`);
      return res.json();
    },
  });

  const { data: roster } = useQuery<PeriodRoster>({
    queryKey: ["/api/payroll/period-roster", range.start, range.end, locParam],
    queryFn: async () => {
      const p = new URLSearchParams({ startDate: range.start, endDate: range.end });
      if (locParam) p.set("locationIds", locParam);
      const res = await apiRequest("GET", `/api/payroll/period-roster?${p.toString()}`);
      return res.json();
    },
  });

  const generate = useMutation({
    mutationFn: async (company: ReadyCompany) => {
      const res = await apiRequest("POST", "/api/payroll/exports", {
        startDate: range.start,
        endDate: range.end,
        confirmedOnly: true,
        payrollCompanyId: company.payrollCompanyId ?? undefined,
        companyId: company.payrollCompanyId ?? undefined,
        locationIds: selectedLocationIds,
        notes: company.payrollCompanyName ? `Confirmed days · ${company.payrollCompanyName}` : "Confirmed days",
      });
      return res.json();
    },
    onSuccess: (_d, company) => {
      queryClient.invalidateQueries({ queryKey: ["/api/payroll/ready-for-payroll"] });
      queryClient.invalidateQueries({ queryKey: ["/api/payroll/exports"] });
      toast({ title: "Batch report generated", description: company.payrollCompanyName || undefined });
    },
    onError: (err: Error) => {
      toast({ title: "Could not generate batch", description: err.message, variant: "destructive" });
    },
    onSettled: () => setGeneratingKey(null),
  });

  const step = (n: number) => setRange((r) => shiftBiweekly(r, n));
  const goCurrent = () => setRange(currentPayrollPeriod());
  const isCurrent = range.start === currentPayrollPeriod().start;

  const companies = data?.byCompany ?? [];
  const employees = data?.employees ?? [];

  return (
    <Card data-testid="card-ready-for-payroll">
      <CardContent className="p-0">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b">
          <div>
            <h3 className="text-sm font-semibold flex items-center gap-2">
              <Send className="h-4 w-4 text-green-600" /> Ready for Payroll
            </h3>
            <p className="text-xs text-muted-foreground">
              Confirmed days not yet batched. Generate a report per paying company to send to payroll.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="sm" className="h-8" data-testid="button-ready-locations">
                    <MapPin className="h-4 w-4 mr-1" /> {locationLabel} <ChevronDown className="h-3 w-3 ml-1" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56">
                  <DropdownMenuLabel>Work locations</DropdownMenuLabel>
                  <DropdownMenuCheckboxItem
                    checked={selectedLocationIds.length === 0}
                    onCheckedChange={() => setSelectedLocationIds([])}
                    data-testid="menu-location-all"
                  >
                    All locations
                  </DropdownMenuCheckboxItem>
                  <DropdownMenuSeparator />
                  {locations.map((l) => (
                    <DropdownMenuCheckboxItem
                      key={l.id}
                      checked={selectedLocationIds.includes(l.id)}
                      onCheckedChange={() => toggleLocation(l.id)}
                      onSelect={(e) => e.preventDefault()}
                      data-testid={`menu-location-${l.id}`}
                    >
                      {l.name}
                    </DropdownMenuCheckboxItem>
                  ))}
                  {canManageDefaults && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        onSelect={(e) => { e.preventDefault(); saveDefault.mutate(); }}
                        data-testid="menu-location-save-default"
                      >
                        {saveDefault.isPending ? <Loader2 className="h-3.5 w-3.5 mr-2 animate-spin" /> : <CheckCircle className="h-3.5 w-3.5 mr-2" />}
                        Save as default
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
            <div className="flex items-center gap-1" data-testid="ready-period-nav">
              <Button variant="outline" size="icon" className="h-8 w-8" onClick={() => step(-1)} aria-label="Previous pay period" data-testid="button-ready-prev">
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <span className="text-sm font-medium text-center whitespace-nowrap px-1" data-testid="text-ready-period">
                {formatRangeLabel(range)}{isCurrent ? " · current" : ""}
              </span>
              <Button variant="outline" size="icon" className="h-8 w-8" onClick={() => step(1)} disabled={isCurrent} aria-label="Next pay period" data-testid="button-ready-next">
                <ChevronRight className="h-4 w-4" />
              </Button>
              {!isCurrent && (
                <Button variant="secondary" size="sm" className="h-8" onClick={goCurrent} data-testid="button-ready-current">
                  <CalendarClock className="h-4 w-4 mr-1" /> Current
                </Button>
              )}
            </div>
          </div>
        </div>

        <Tabs value={tab} onValueChange={setTab}>
          <div className="px-4 pt-3">
            <TabsList data-testid="ready-tabs">
              <TabsTrigger value="ready" data-testid="tab-ready">
                Ready{data && data.totalEmployees > 0 ? ` (${data.totalEmployees})` : ""}
              </TabsTrigger>
              <TabsTrigger value="inactive" data-testid="tab-inactive">
                Inactive{roster && roster.inactiveWithActivity.length > 0 ? ` (${roster.inactiveWithActivity.length})` : ""}
              </TabsTrigger>
              <TabsTrigger value="didntwork" data-testid="tab-didntwork">
                Didn't work{roster && roster.activeNoWork.length > 0 ? ` (${roster.activeNoWork.length})` : ""}
              </TabsTrigger>
              <TabsTrigger value="adjustments" data-testid="tab-adjustments">Adjustments</TabsTrigger>
            </TabsList>
          </div>

          <TabsContent value="ready" className="mt-2">
        {isLoading ? (
          <div className="p-6 space-y-2">
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
          </div>
        ) : !data || data.totalDays === 0 ? (
          <div className="px-4 py-8 text-center text-sm text-muted-foreground" data-testid="text-ready-empty">
            No confirmed days waiting for this period. Confirm complete days from an employee's Review Time Sheet with “Send to Payroll”.
          </div>
        ) : (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="text-xs font-medium uppercase tracking-wider">Paying Company</TableHead>
                  <TableHead className="text-xs font-medium uppercase tracking-wider text-right">Employees</TableHead>
                  <TableHead className="text-xs font-medium uppercase tracking-wider text-right">Confirmed Days</TableHead>
                  <TableHead className="text-xs font-medium uppercase tracking-wider text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {companies.map((c) => {
                  const key = c.payrollCompanyId ?? "__none__";
                  const noCompany = !c.payrollCompanyId;
                  const busy = generate.isPending && generatingKey === key;
                  return (
                    <TableRow key={key} data-testid={`row-ready-company-${key}`}>
                      <TableCell className="font-medium" data-testid={`text-ready-company-${key}`}>
                        {c.payrollCompanyName || <span className="text-amber-600 inline-flex items-center gap-1"><AlertTriangle className="h-3 w-3" /> No paying company set</span>}
                      </TableCell>
                      <TableCell className="tabular-nums text-right">{c.employeeCount}</TableCell>
                      <TableCell className="tabular-nums text-right">{c.dayCount}</TableCell>
                      <TableCell className="text-right">
                        {noCompany ? (
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <span tabIndex={0} className="text-xs text-muted-foreground cursor-help">Fix employee first</span>
                            </TooltipTrigger>
                            <TooltipContent className="max-w-xs">
                              Set a paying company on these employees' profiles, then their confirmed days can be batched.
                            </TooltipContent>
                          </Tooltip>
                        ) : (
                          <Button
                            size="sm"
                            disabled={!canGenerate || generate.isPending}
                            onClick={() => { setGeneratingKey(key); generate.mutate(c); }}
                            data-testid={`button-generate-batch-${key}`}
                          >
                            {busy ? <Loader2 className="h-3 w-3 mr-1 animate-spin" /> : <FileText className="h-3 w-3 mr-1" />}
                            Generate batch report
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>

            <div className="px-4 py-2 border-t">
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs text-muted-foreground"
                onClick={() => setShowEmployees((v) => !v)}
                data-testid="button-toggle-ready-employees"
              >
                <Users className="h-3 w-3 mr-1" />
                {data.totalEmployees} employee{data.totalEmployees === 1 ? "" : "s"} · {data.totalDays} confirmed day{data.totalDays === 1 ? "" : "s"}
                <ChevronDown className={`h-3 w-3 ml-1 transition-transform ${showEmployees ? "rotate-180" : ""}`} />
              </Button>
              {showEmployees && (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="text-xs font-medium uppercase tracking-wider">Employee</TableHead>
                      <TableHead className="text-xs font-medium uppercase tracking-wider">Paying Company</TableHead>
                      <TableHead className="text-xs font-medium uppercase tracking-wider">Days</TableHead>
                      <TableHead className="text-xs font-medium uppercase tracking-wider text-right">Confirmed Days</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {employees.map((e) => (
                      <TableRow key={e.employeeId} data-testid={`row-ready-employee-${e.employeeId}`}>
                        <TableCell className="font-medium">{e.employeeName}</TableCell>
                        <TableCell>{e.payrollCompanyName || <span className="text-amber-600">—</span>}</TableCell>
                        <TableCell className="tabular-nums text-xs text-muted-foreground">
                          {formatDateRange(e.firstDate, e.lastDate)}
                        </TableCell>
                        <TableCell className="tabular-nums text-right">{e.dayCount}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </div>
          </>
        )}
          </TabsContent>

          <TabsContent value="inactive" className="mt-2">
            {!roster || roster.inactiveWithActivity.length === 0 ? (
              <div className="px-4 py-8 text-center text-sm text-muted-foreground" data-testid="text-inactive-empty">
                No inactive employees worked in this period.
              </div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs font-medium uppercase tracking-wider">Employee</TableHead>
                    <TableHead className="text-xs font-medium uppercase tracking-wider">Deactivated</TableHead>
                    <TableHead className="text-xs font-medium uppercase tracking-wider text-right">Days Worked</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {roster.inactiveWithActivity.map((e) => (
                    <TableRow key={e.employeeId} data-testid={`row-inactive-${e.employeeId}`}>
                      <TableCell className="font-medium">{e.employeeName}</TableCell>
                      <TableCell className="text-xs text-muted-foreground tabular-nums">{e.deactivatedAt ? formatDate(e.deactivatedAt) : "—"}</TableCell>
                      <TableCell className="tabular-nums text-right">{e.dayCount}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
            <p className="px-4 py-2 text-xs text-muted-foreground border-t">
              Inactive (deactivated) employees who still worked in this period — e.g. terminated mid-period. Confirm their final pay from their timesheet.
            </p>
          </TabsContent>

          <TabsContent value="didntwork" className="mt-2">
            {!roster || roster.activeNoWork.length === 0 ? (
              <div className="px-4 py-8 text-center text-sm text-muted-foreground" data-testid="text-didntwork-empty">
                Every active employee in scope has activity this period.
              </div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs font-medium uppercase tracking-wider">Employee</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {roster.activeNoWork.map((e) => (
                    <TableRow key={e.employeeId} data-testid={`row-didntwork-${e.employeeId}`}>
                      <TableCell className="font-medium">{e.employeeName}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
            <p className="px-4 py-2 text-xs text-muted-foreground border-t">
              Active employees with no work in this period — e.g. on leave or time off. Shown so nobody is missed.
            </p>
          </TabsContent>

          <TabsContent value="adjustments" className="mt-2">
            <BackpayReview />
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  );
}

type PunctualityBonusWeekRow = {
  id: string;
  employeeId: string;
  employeeName: string;
  weekStartDate: string;
  status: string;
  reason: string | null;
  bonusPerHour: number;
  regularHours: number;
  overtimeHours: number;
  doubleTimeHours: number;
  bonusAmount: number;
};

// Manager review of Weekly Punctuality Rate Bonus weeks that need a decision
// (an employee missed a scheduled day with no approved PTO — never-late weeks
// auto-qualify and any-late weeks auto-forfeit without landing here).
type BackpayItemRow = {
  id: string; employeeName: string; workDate: string; reason: string;
  regularHours: number; overtimeHours: number; doubleTimeHours: number;
  hourlyRate: number | null; overtimeMultiplier: number | null; doubleTimeMultiplier: number | null;
  sourcePayrollExportId: string | null;
};

function BackpayReview() {
  const { toast } = useToast();
  const { data: items = [], isLoading } = useQuery<BackpayItemRow[]>({
    queryKey: ["/api/payroll/backpay/pending"],
    queryFn: async () => {
      const res = await apiRequest("GET", "/api/payroll/backpay/pending");
      return res.json();
    },
  });

  const decideMutation = useMutation({
    mutationFn: async ({ id, decision, routeChoice }: { id: string; decision: "approve" | "reject"; routeChoice?: "next_period" | "add_to_sent" }) => {
      await apiRequest("POST", `/api/payroll/backpay/${id}/${decision}`, decision === "approve" ? { routeChoice: routeChoice ?? "next_period" } : undefined);
    },
    onSuccess: (_data, vars) => {
      queryClient.invalidateQueries({ queryKey: ["/api/payroll/backpay/pending"] });
      queryClient.invalidateQueries({ queryKey: ["/api/payroll/exports"] });
      toast({
        title: vars.decision === "reject"
          ? "Adjustment denied"
          : vars.routeChoice === "add_to_sent"
            ? "Added to the sent report — re-export it to include the change"
            : "Approved — will ride the next payroll",
      });
    },
    onError: (error: any) => {
      toast({ title: "Could not save decision", description: error?.message || "Please try again.", variant: "destructive" });
    },
  });

  if (!isLoading && items.length === 0) {
    return (
      <div className="px-4 py-8 text-center text-sm text-muted-foreground" data-testid="text-adjustments-empty">
        Nothing waiting for approval. Corrections to already-sent periods (and manager edits) show up here for you to approve or deny.
      </div>
    );
  }

  const estimate = (it: BackpayItemRow) => {
    const rate = it.hourlyRate ?? 0;
    const otM = it.overtimeMultiplier ?? 1.5;
    const dtM = it.doubleTimeMultiplier ?? 2;
    return it.regularHours * rate + it.overtimeHours * rate * otM + it.doubleTimeHours * rate * dtM;
  };
  const fmtHrs = (it: BackpayItemRow) => {
    const parts: string[] = [];
    if (it.regularHours) parts.push(`${it.regularHours} reg`);
    if (it.overtimeHours) parts.push(`${it.overtimeHours} OT`);
    if (it.doubleTimeHours) parts.push(`${it.doubleTimeHours} DT`);
    return parts.length ? parts.join(", ") : "0";
  };

  return (
    <Card data-testid="card-backpay-review">
      <CardContent className="p-0">
        <div className="px-4 py-3 border-b">
          <h3 className="text-sm font-semibold">Adjustments — Pending Admin Approval</h3>
          <p className="text-xs text-muted-foreground">
            Corrections to days in an already-sent period (a late/added day, a fixed missing punch, or a manager's edit). Approve into the next payroll, or fold it back into the already-sent report; a negative amount is a claw-back. Deny to drop it.
          </p>
        </div>
        {isLoading ? (
          <div className="p-6 space-y-2"><Skeleton className="h-8 w-full" /><Skeleton className="h-8 w-full" /></div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="text-xs font-medium uppercase tracking-wider">Employee</TableHead>
                <TableHead className="text-xs font-medium uppercase tracking-wider">Day</TableHead>
                <TableHead className="text-xs font-medium uppercase tracking-wider">Hours</TableHead>
                <TableHead className="text-xs font-medium uppercase tracking-wider">Reason</TableHead>
                <TableHead className="text-xs font-medium uppercase tracking-wider text-right">Est. $</TableHead>
                <TableHead className="text-xs font-medium uppercase tracking-wider text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((it) => (
                <TableRow key={it.id} data-testid={`row-backpay-${it.id}`}>
                  <TableCell className="font-medium" data-testid={`text-backpay-employee-${it.id}`}>{it.employeeName}</TableCell>
                  <TableCell className="tabular-nums">{formatDate(it.workDate)}</TableCell>
                  <TableCell className="text-xs tabular-nums">{fmtHrs(it)}</TableCell>
                  <TableCell className="text-xs text-muted-foreground max-w-md">{it.reason || "—"}</TableCell>
                  <TableCell className="text-right tabular-nums" data-testid={`text-backpay-amount-${it.id}`}>{formatCurrency(estimate(it))}</TableCell>
                  <TableCell className="text-right">
                    <div className="flex gap-2 justify-end">
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button size="sm" disabled={decideMutation.isPending} data-testid={`button-backpay-approve-${it.id}`}>
                            <CheckCircle className="h-3 w-3 mr-1" /> Approve <ChevronDown className="h-3 w-3 ml-1" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-64">
                          <DropdownMenuItem
                            onClick={() => decideMutation.mutate({ id: it.id, decision: "approve", routeChoice: "next_period" })}
                            data-testid={`menu-backpay-next-${it.id}`}
                          >
                            <ArrowRight className="h-3.5 w-3.5 mr-2" />
                            <div>
                              <div className="text-sm">Add to next payroll</div>
                              <div className="text-xs text-muted-foreground">Rides the next batch you process</div>
                            </div>
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            disabled={!it.sourcePayrollExportId}
                            onClick={() => decideMutation.mutate({ id: it.id, decision: "approve", routeChoice: "add_to_sent" })}
                            data-testid={`menu-backpay-sent-${it.id}`}
                          >
                            <RefreshCw className="h-3.5 w-3.5 mr-2" />
                            <div>
                              <div className="text-sm">Add to the already-sent report</div>
                              <div className="text-xs text-muted-foreground">
                                {it.sourcePayrollExportId ? "Folds into that batch — re-export to include it" : "No source batch for this item"}
                              </div>
                            </div>
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                      <Button size="sm" variant="outline" disabled={decideMutation.isPending}
                        onClick={() => decideMutation.mutate({ id: it.id, decision: "reject" })}
                        data-testid={`button-backpay-reject-${it.id}`}>
                        <XCircle className="h-3 w-3 mr-1" /> Deny
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

function PunctualityBonusReview() {
  const { toast } = useToast();
  const { data: weeks = [], isLoading } = useQuery<PunctualityBonusWeekRow[]>({
    queryKey: ["/api/payroll/punctuality-bonus/weeks", "pending_review"],
    queryFn: async () => {
      const res = await apiRequest("GET", "/api/payroll/punctuality-bonus/weeks?status=pending_review");
      return res.json();
    },
  });

  const decideMutation = useMutation({
    mutationFn: async ({ id, decision }: { id: string; decision: "approve" | "deny" }) => {
      await apiRequest("POST", `/api/payroll/punctuality-bonus/${id}/decision`, { decision });
    },
    onSuccess: (_data, vars) => {
      queryClient.invalidateQueries({ queryKey: ["/api/payroll/punctuality-bonus/weeks", "pending_review"] });
      toast({ title: vars.decision === "approve" ? "Bonus approved" : "Bonus denied" });
    },
    onError: (error: any) => {
      toast({ title: "Could not save decision", description: error?.message || "Please try again.", variant: "destructive" });
    },
  });

  if (!isLoading && weeks.length === 0) return null;

  return (
    <Card data-testid="card-punctuality-review">
      <CardContent className="p-0">
        <div className="px-4 py-3 border-b">
          <h3 className="text-sm font-semibold">Punctuality Bonus — Pending Review</h3>
          <p className="text-xs text-muted-foreground">
            These weeks were never late but missed a scheduled day with no approved PTO. Approve to pay the bonus, or deny.
          </p>
        </div>
        {isLoading ? (
          <div className="p-6 space-y-2">
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="text-xs font-medium uppercase tracking-wider">Employee</TableHead>
                <TableHead className="text-xs font-medium uppercase tracking-wider">Week Of</TableHead>
                <TableHead className="text-xs font-medium uppercase tracking-wider">Reason</TableHead>
                <TableHead className="text-xs font-medium uppercase tracking-wider text-right">Bonus $</TableHead>
                <TableHead className="text-xs font-medium uppercase tracking-wider text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {weeks.map((w) => (
                <TableRow key={w.id} data-testid={`row-punctuality-${w.id}`}>
                  <TableCell className="font-medium" data-testid={`text-punctuality-employee-${w.id}`}>{w.employeeName}</TableCell>
                  <TableCell className="tabular-nums">{formatDate(w.weekStartDate)}</TableCell>
                  <TableCell className="text-xs text-muted-foreground max-w-md">{w.reason || "—"}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatCurrency(w.bonusAmount || 0)}</TableCell>
                  <TableCell className="text-right">
                    <div className="flex gap-2 justify-end">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={decideMutation.isPending}
                        onClick={() => decideMutation.mutate({ id: w.id, decision: "approve" })}
                        data-testid={`button-punctuality-approve-${w.id}`}
                      >
                        <CheckCircle className="h-3 w-3 mr-1" /> Approve
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={decideMutation.isPending}
                        onClick={() => decideMutation.mutate({ id: w.id, decision: "deny" })}
                        data-testid={`button-punctuality-deny-${w.id}`}
                      >
                        <XCircle className="h-3 w-3 mr-1" /> Deny
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
