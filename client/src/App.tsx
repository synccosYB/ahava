import { Switch, Route, Redirect } from "wouter";
import { queryClient } from "./lib/queryClient";
import { QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useAuth } from "@/hooks/use-auth";
import { AppLayout } from "@/components/app-layout";
import { ProtectedRoute } from "@/components/protected-route";
import LoginPage from "@/pages/login";
import Dashboard from "@/pages/dashboard";
import MyAttendance from "@/pages/my-attendance";
import TimeOff from "@/pages/time-off";
import ProfilePage from "@/pages/profile";
import ManagerDashboardPage from "@/pages/manager-dashboard";
import ApprovalQueuePage from "@/pages/approval-queue";
import AdminDashboardPage from "@/pages/admin-dashboard";
import ReportsPage from "@/pages/reports";
import TimeSheetReviewPage from "@/pages/timesheet-review";
import PunchChangesPage from "@/pages/punch-changes";
import EmployeesPage from "@/pages/employees";
import LocationsDepartmentsPage from "@/pages/locations-departments";
import CompaniesPage from "@/pages/companies";
import PtoLeavePage from "@/pages/pto-leave";
import RulesControlsPage from "@/pages/rules-controls";
import PayrollPrepPage from "@/pages/payroll-prep";
import RequestsApprovalsPage from "@/pages/requests-approvals";
import AlertsPage from "@/pages/alerts";
import AuditLogPage from "@/pages/audit-log";
import PermissionsPage from "@/pages/permissions";
import RoleManagementPage from "@/pages/role-management";
import KioskManagementPage from "@/pages/kiosk-management";
import FingerprintClocksPage from "@/pages/fingerprint-clocks";
import ChangePasswordPage from "@/pages/change-password";
import MyPayrollDocsPage from "@/pages/my-payroll-docs";
import AdminPayrollDocsPage from "@/pages/admin-payroll-docs";
import NotFound from "@/pages/not-found";
import { Loader2 } from "lucide-react";
import KioskPage from "@/pages/kiosk";
import ManualPage from "@/pages/manual";
import BiometricsPage from "@/pages/biometrics";
import BackgroundJobsPage from "@/pages/background-jobs";
import ReconciliationPage from "@/pages/reconciliation";
import ForgotPasswordPage from "@/pages/forgot-password";
import ResetPasswordPage from "@/pages/reset-password";
import { ActiveCompanyProvider } from "@/hooks/use-active-company";
import { IdleLogout } from "@/components/idle-logout";

function AuthenticatedRouter() {
  return (
    <AppLayout>
      <Switch>
        <Route path="/" component={Dashboard} />
        <Route path="/manual" component={ManualPage} />
        <Route path="/attendance" component={MyAttendance} />
        <Route path="/time-off" component={TimeOff} />
        <Route path="/my-pay-docs" component={MyPayrollDocsPage} />
        <Route path="/profile" component={ProfilePage} />
        <Route path="/team">{() => (
          <ProtectedRoute roles={["manager", "admin"]}>
            <ManagerDashboardPage />
          </ProtectedRoute>
        )}</Route>
        <Route path="/approvals">{() => (
          <ProtectedRoute roles={["manager", "admin"]}>
            <ApprovalQueuePage />
          </ProtectedRoute>
        )}</Route>
        <Route path="/requests-approvals">{() => (
          <ProtectedRoute roles={["manager", "admin"]}>
            <RequestsApprovalsPage />
          </ProtectedRoute>
        )}</Route>
        <Route path="/company">{() => (
          <ProtectedRoute roles={["admin"]}>
            <AdminDashboardPage />
          </ProtectedRoute>
        )}</Route>
        <Route path="/employees">{() => (
          <ProtectedRoute roles={["admin"]} anyPermission={["users.view"]}>
            <EmployeesPage />
          </ProtectedRoute>
        )}</Route>
        <Route path="/locations">{() => (
          <ProtectedRoute roles={["admin"]}>
            <LocationsDepartmentsPage />
          </ProtectedRoute>
        )}</Route>
        <Route path="/companies">{() => (
          <ProtectedRoute roles={["admin"]}>
            <CompaniesPage />
          </ProtectedRoute>
        )}</Route>
        <Route path="/alerts-exceptions">{() => (
          <ProtectedRoute roles={["admin"]}>
            <Redirect to="/pto-leave?tab=alerts-exceptions" />
          </ProtectedRoute>
        )}</Route>
        <Route path="/pto-leave">{() => (
          <ProtectedRoute roles={["admin"]}>
            <PtoLeavePage />
          </ProtectedRoute>
        )}</Route>
        <Route path="/rules-controls">{() => (
          <ProtectedRoute roles={["admin"]}>
            <RulesControlsPage />
          </ProtectedRoute>
        )}</Route>
        <Route path="/payroll-prep">{() => (
          <ProtectedRoute roles={["admin"]}>
            <PayrollPrepPage />
          </ProtectedRoute>
        )}</Route>
        <Route path="/reports">{() => (
          <ProtectedRoute roles={["manager", "admin"]}>
            <ReportsPage />
          </ProtectedRoute>
        )}</Route>
        <Route path="/timesheet-review">{() => (
          <ProtectedRoute roles={["manager", "admin"]} anyPermission={["attendance.view_all", "reports.view"]}>
            <TimeSheetReviewPage />
          </ProtectedRoute>
        )}</Route>
        <Route path="/punch-changes">{() => (
          <ProtectedRoute roles={["admin"]} anyPermission={["audit.view"]}>
            <PunchChangesPage />
          </ProtectedRoute>
        )}</Route>
        <Route path="/alerts">{() => (
          <ProtectedRoute roles={["manager", "admin"]}>
            <AlertsPage />
          </ProtectedRoute>
        )}</Route>
        <Route path="/audit-log">{() => (
          <ProtectedRoute roles={["admin"]}>
            <AuditLogPage />
          </ProtectedRoute>
        )}</Route>
        <Route path="/permissions">{() => (
          <ProtectedRoute roles={["admin"]}>
            <PermissionsPage />
          </ProtectedRoute>
        )}</Route>
        <Route path="/role-management">{() => (
          <ProtectedRoute roles={["admin"]}>
            <RoleManagementPage />
          </ProtectedRoute>
        )}</Route>
        <Route path="/payroll-documents">{() => (
          <ProtectedRoute roles={["admin"]}>
            <AdminPayrollDocsPage />
          </ProtectedRoute>
        )}</Route>
        <Route path="/kiosk-management">{() => (
          <ProtectedRoute roles={["admin"]}>
            <KioskManagementPage />
          </ProtectedRoute>
        )}</Route>
        <Route path="/fingerprint-clocks">{() => (
          <ProtectedRoute roles={["admin"]}>
            <FingerprintClocksPage />
          </ProtectedRoute>
        )}</Route>
        <Route path="/biometrics">{() => (
          <ProtectedRoute roles={["admin"]}>
            <BiometricsPage />
          </ProtectedRoute>
        )}</Route>
        <Route path="/background-jobs">{() => (
          <ProtectedRoute roles={["admin"]}>
            <BackgroundJobsPage />
          </ProtectedRoute>
        )}</Route>
        <Route path="/reconciliation">{() => (
          <ProtectedRoute roles={["admin"]}>
            <ReconciliationPage />
          </ProtectedRoute>
        )}</Route>
        <Route component={NotFound} />
      </Switch>
    </AppLayout>
  );
}

function AppContent() {
  const { isLoading, isAuthenticated, user } = useAuth();

  if (isLoading) {
    return (
      <div className="min-h-screen w-full flex items-center justify-center bg-background" data-testid="loading-screen">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  if (!isAuthenticated) {
    return <LoginPage />;
  }

  if (user?.forcePasswordChange) {
    return <ChangePasswordPage />;
  }

  return (
    <ActiveCompanyProvider>
      {/* Idle auto-logout for the authenticated app shell only (the kiosk route
          lives outside AppContent, so it is never affected). */}
      <IdleLogout />
      <AuthenticatedRouter />
    </ActiveCompanyProvider>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <Toaster />
        <Switch>
          <Route path="/kiosk" component={KioskPage} />
          <Route path="/forgot-password" component={ForgotPasswordPage} />
          <Route path="/reset-password" component={ResetPasswordPage} />
          <Route>
            {() => <AppContent />}
          </Route>
        </Switch>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
