import { Switch, Route, Router, useLocation } from "wouter";
import { queryClient } from "./lib/queryClient";
import { QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ThemeProvider } from "@/components/theme-provider";
import { AuthProvider, useAuth } from "@/lib/auth";
import { lazy, Suspense, useEffect, useRef } from "react";
import { trackPageview } from "@/lib/activity-tracker";

// ---- SPA pageview tracking --------------------------------------------------
// The site's own beacon (client/src/lib/activity-tracker.ts) records every
// view including the first. Each wouter location change fires it, so deep
// navigations (e.g. /condos/the-river, /mls/A2305467) register as their own
// events rather than the landing page being the only thing ever seen.
function usePageviewTracker() {
  const [location] = useLocation();
  const firstRender = useRef(true);
  useEffect(() => {
    if (firstRender.current) {
      // The server-rendered <title> is already right, so record it now — a
      // delay here would lose every visitor who bounces straight away.
      firstRender.current = false;
      trackPageview();
      return;
    }
    // After a client-side navigation, give the new page a moment to set its
    // <title> before it is recorded.
    const t = window.setTimeout(trackPageview, 300);
    return () => window.clearTimeout(t);
  }, [location]);
}

// Public pages
import HomePage from "@/pages/home";
const MlsSearchPage = lazy(() => import("@/pages/mls-search"));
import MlsDetailPage from "@/pages/mls-detail";
import NeighbourhoodsIndexPage from "@/pages/neighbourhoods-index";
import NeighbourhoodDetailPage from "@/pages/neighbourhood-detail";
import CondosIndexPage from "@/pages/condos-index";
import CondoDetailPage from "@/pages/condo-detail";
import AboutPage from "@/pages/about";
import BlogIndexPage from "@/pages/blog-index";
import BlogDetailPage from "@/pages/blog-detail";
import ContactPage from "@/pages/contact";
import HomeEvaluationPage from "@/pages/home-evaluation";
import WorkWithDetailPage, { WorkWithIndexPage } from "@/pages/work-with";
import AssignmentsPage from "@/pages/assignments";
import PrivacyPolicyPage from "@/pages/privacy-policy";
// Imported eagerly: server/ssr.ts renders these, and a lazy page renders as
// an empty Suspense fallback until its chunk loads — that empty page was what
// got cached and served to Google, hiding /book's links to each booking page.
import BookIndexPage from "@/pages/book-index";
import BookEventPage from "@/pages/book-event";
const BookManagePage = lazy(() => import("@/pages/book-manage"));

// Admin (existing dashboard) pages — mounted under /admin/*
import NotFound from "@/pages/not-found";
const AuthPage = lazy(() => import("@/pages/auth"));
const DashboardPage = lazy(() => import("@/pages/dashboard"));
const ListingsPage = lazy(() => import("@/pages/listings"));
const MyListingPage = lazy(() => import("@/pages/my-listing"));
const ListingEditPage = lazy(() => import("@/pages/listing-edit"));
import ListingPublicPage from "@/pages/listing-public";
const LeadsPage = lazy(() => import("@/pages/leads"));
const MlsSyncPage = lazy(() => import("@/pages/mls-sync"));
const AdminCalendarPage = lazy(() => import("@/pages/admin-calendar"));
const AdminMarketingPage = lazy(() => import("@/pages/admin-marketing"));
const IntelligencePage = lazy(() => import("@/pages/admin-intelligence"));
const AdminAnalyticsPage = lazy(() => import("@/pages/admin-analytics"));
const AdminSavedSearchesPage = lazy(() => import("@/pages/admin-saved-searches"));
const AdminCondosPage = lazy(() => import("@/pages/admin-condos"));
const AdminBlogPage = lazy(() => import("@/pages/admin-blog"));
const AdminHomePage = lazy(() => import("@/pages/admin-home"));
const AdminNeighbourhoodsPage = lazy(() => import("@/pages/admin-neighbourhoods"));
const AdminSeoPage = lazy(() => import("@/pages/admin-seo"));
const AdminAiVisibilityPage = lazy(() => import("@/pages/admin-ai-visibility"));
const AdminSchedulingPage = lazy(() => import("@/pages/admin-scheduling"));
const AdminCrmPage = lazy(() => import("@/pages/admin-crm"));
const AdminInboxPage = lazy(() => import("@/pages/admin-inbox"));
const AdminAutomationsPage = lazy(() => import("@/pages/admin-automations"));
const AdminTemplatesPage = lazy(() => import("@/pages/admin-templates"));
const AdminBulkTextPage = lazy(() => import("@/pages/admin-bulk-text"));
const AdminEmailLogPage = lazy(() => import("@/pages/admin-email-log"));
const AdminMarketPage = lazy(() => import("@/pages/admin-market"));
const AdminMarketReportsPage = lazy(() => import("@/pages/admin-market-reports"));
const AdminCustomReportsPage = lazy(() => import("@/pages/admin-market-reports").then((m) => ({ default: m.AdminCustomReportsPage })));
const AdminNewsletterPage = lazy(() => import("@/pages/admin-newsletter"));
const AdminDealsPage = lazy(() => import("@/pages/admin-deals"));
const AdminDealPage = lazy(() => import("@/pages/admin-deal"));
const AdminDocumentPage = lazy(() => import("@/pages/admin-document"));
const AdminDealFormPage = lazy(() => import("@/pages/admin-deal-form"));
const AdminFormsPage = lazy(() => import("@/pages/admin-forms"));
const AdminFormTemplatePage = lazy(() => import("@/pages/admin-form-template"));

// E-signature — the signer's private page (/sign/<token>)
const SignPage = lazy(() => import("@/pages/sign"));
const SignEnvelopePage = lazy(() => import("@/pages/sign-envelope"));

// Consumer portal (/account/*) pages
const AccountLoginPage = lazy(() => import("@/pages/account-login"));
const AccountDashboardPage = lazy(() => import("@/pages/account-dashboard"));
const AccountFavoritesPage = lazy(() => import("@/pages/account-favorites"));
const AccountSearchesPage = lazy(() => import("@/pages/account-searches"));
const AccountNotesPage = lazy(() => import("@/pages/account-notes"));
const AccountToursPage = lazy(() => import("@/pages/account-tours"));
const AccountReportsPage = lazy(() => import("@/pages/account-reports"));
const AccountCalendarPage = lazy(() => import("@/pages/account-calendar"));
const AccountDocumentsPage = lazy(() => import("@/pages/account-documents"));

function ProtectedRoute({ component: Component }: { component: React.ComponentType<any> }) {
  const { user, loading } = useAuth();
  const [, setLocation] = useLocation();

  useEffect(() => {
    if (!loading && !user) setLocation("/admin");
  }, [loading, user, setLocation]);

  if (loading) {
    return (
      <div className="h-[100dvh] flex items-center justify-center bg-background">
        <div className="font-display text-[11px] tracking-[0.22em] text-muted-foreground">
          LOADING
        </div>
      </div>
    );
  }
  if (!user) return null;
  return <Component />;
}

function AuthGate({ component: Component }: { component: React.ComponentType<any> }) {
  // If already signed in, send the user to the admin dashboard.
  const { user, loading } = useAuth();
  const [, setLocation] = useLocation();
  useEffect(() => {
    if (!loading && user) setLocation("/admin/dashboard");
  }, [loading, user, setLocation]);
  return <Component />;
}

function AppRouter() {
  usePageviewTracker();
  return (
    <Suspense fallback={<div className="min-h-screen bg-background" />}>
    <Switch>
      {/* PUBLIC marketing site */}
      <Route path="/" component={HomePage} />
      <Route path="/mls" component={MlsSearchPage} />
      <Route path="/mls/:id" component={MlsDetailPage} />
      <Route path="/neighbourhoods" component={NeighbourhoodsIndexPage} />
      <Route path="/neighbourhoods/:slug" component={NeighbourhoodDetailPage} />
      <Route path="/condos" component={CondosIndexPage} />
      <Route path="/condos/:slug" component={CondoDetailPage} />
      <Route path="/about" component={AboutPage} />
      <Route path="/blog" component={BlogIndexPage} />
      <Route path="/blog/:slug" component={BlogDetailPage} />
      <Route path="/contact" component={ContactPage} />
      <Route path="/home-evaluation" component={HomeEvaluationPage} />
      <Route path="/work-with" component={WorkWithIndexPage} />
      <Route path="/work-with/:slug" component={WorkWithDetailPage} />
      <Route path="/assignments" component={AssignmentsPage} />
      <Route path="/privacy-policy" component={PrivacyPolicyPage} />

      {/* BOOKING — the public scheduler. /book/manage/:uid must be matched
          before /book/:slug so a manage link isn't read as a meeting type. */}
      <Route path="/book" component={BookIndexPage} />
      <Route path="/book/manage/:uid" component={BookManagePage} />
      <Route path="/book/:slug" component={BookEventPage} />

      {/* Public-facing single-listing page (slug-based, agent's own listings) */}
      <Route path="/p/:slug" component={ListingPublicPage} />

      {/* E-SIGNATURE — one signer's private page; the token is the credential */}
      <Route path="/sign/e/:token" component={SignEnvelopePage} />
      <Route path="/sign/:token" component={SignPage} />

      {/* CONSUMER PORTAL — /account/* */}
      <Route path="/account" component={AccountLoginPage} />
      <Route path="/account/login" component={AccountLoginPage} />
      <Route path="/account/dashboard" component={AccountDashboardPage} />
      <Route path="/account/favorites" component={AccountFavoritesPage} />
      <Route path="/account/searches" component={AccountSearchesPage} />
      <Route path="/account/notes" component={AccountNotesPage} />
      <Route path="/account/tours" component={AccountToursPage} />
      <Route path="/account/reports" component={AccountReportsPage} />
      <Route path="/account/calendar" component={AccountCalendarPage} />
      <Route path="/account/documents" component={AccountDocumentsPage} />

      {/* ADMIN — agent back office */}
      <Route path="/admin" component={() => <AuthGate component={AuthPage} />} />
      <Route path="/admin/login" component={() => <AuthGate component={AuthPage} />} />
      <Route
        path="/admin/dashboard"
        component={() => <ProtectedRoute component={DashboardPage} />}
      />
      <Route
        path="/admin/listings"
        component={() => <ProtectedRoute component={ListingsPage} />}
      />
      <Route
        path="/admin/listings/mls/:id"
        component={(p: any) => (
          <ProtectedRoute component={() => <MyListingPage {...p} />} />
        )}
      />
      <Route
        path="/admin/listings/:id"
        component={(p: any) => (
          <ProtectedRoute component={() => <ListingEditPage {...p} />} />
        )}
      />
      <Route
        path="/admin/leads"
        component={() => <ProtectedRoute component={LeadsPage} />}
      />
      <Route
        path="/admin/calendar"
        component={() => <ProtectedRoute component={AdminCalendarPage} />}
      />
      <Route
        path="/admin/scheduling"
        component={() => <ProtectedRoute component={AdminSchedulingPage} />}
      />
      <Route
        path="/admin/crm"
        component={() => <ProtectedRoute component={AdminCrmPage} />}
      />
      <Route
        path="/admin/templates"
        component={() => <ProtectedRoute component={AdminTemplatesPage} />}
      />
      <Route
        path="/admin/bulk-text"
        component={() => <ProtectedRoute component={AdminBulkTextPage} />}
      />
      <Route
        path="/admin/email-log"
        component={() => <ProtectedRoute component={AdminEmailLogPage} />}
      />
      <Route
        path="/admin/automations/:id"
        component={(p: any) => <ProtectedRoute component={() => <AdminAutomationsPage id={Number(p.params.id)} />} />}
      />
      <Route
        path="/admin/automations"
        component={() => <ProtectedRoute component={() => <AdminAutomationsPage />} />}
      />
      <Route
        path="/admin/inbox"
        component={() => <ProtectedRoute component={AdminInboxPage} />}
      />
      <Route
        path="/admin/market"
        component={() => <ProtectedRoute component={AdminMarketPage} />}
      />
      <Route
        path="/admin/market-reports"
        component={() => <ProtectedRoute component={AdminMarketReportsPage} />}
      />
      <Route
        path="/admin/custom-reports"
        component={() => <ProtectedRoute component={AdminCustomReportsPage} />}
      />
      <Route
        path="/admin/newsletter"
        component={() => <ProtectedRoute component={AdminNewsletterPage} />}
      />
      <Route
        path="/admin/deals"
        component={() => <ProtectedRoute component={AdminDealsPage} />}
      />
      <Route
        path="/admin/deals/:id"
        component={() => <ProtectedRoute component={AdminDealPage} />}
      />
      <Route
        path="/admin/deals/:dealId/documents/:id"
        component={() => <ProtectedRoute component={AdminDocumentPage} />}
      />
      <Route
        path="/admin/deals/:id/forms/:templateId"
        component={() => <ProtectedRoute component={AdminDealFormPage} />}
      />
      <Route
        path="/admin/forms"
        component={() => <ProtectedRoute component={AdminFormsPage} />}
      />
      <Route
        path="/admin/forms/:id"
        component={() => <ProtectedRoute component={AdminFormTemplatePage} />}
      />
      <Route
        path="/admin/marketing"
        component={() => <ProtectedRoute component={AdminMarketingPage} />}
      />
      <Route path="/admin/intelligence" component={() => <ProtectedRoute component={IntelligencePage} />} />
      <Route
        path="/admin/analytics"
        component={() => <ProtectedRoute component={AdminAnalyticsPage} />}
      />
      <Route
        path="/admin/saved-searches"
        component={() => <ProtectedRoute component={AdminSavedSearchesPage} />}
      />
      <Route
        path="/admin/condos"
        component={() => <ProtectedRoute component={AdminCondosPage} />}
      />
      <Route
        path="/admin/home"
        component={() => <ProtectedRoute component={AdminHomePage} />}
      />
      <Route
        path="/admin/blog"
        component={() => <ProtectedRoute component={AdminBlogPage} />}
      />
      <Route
        path="/admin/neighbourhoods"
        component={() => <ProtectedRoute component={AdminNeighbourhoodsPage} />}
      />
      <Route
        path="/admin/seo"
        component={() => <ProtectedRoute component={AdminSeoPage} />}
      />
      <Route
        path="/admin/ai-visibility"
        component={() => <ProtectedRoute component={AdminAiVisibilityPage} />}
      />
      <Route
        path="/admin/mls-sync"
        component={() => <ProtectedRoute component={MlsSyncPage} />}
      />

      <Route component={NotFound} />
    </Switch>
    </Suspense>
  );
}

// `ssrPath`/`ssrSearch` pin wouter to the requested URL during server
// rendering; `client` lets the server pass a per-request QueryClient (the
// browser keeps using the module singleton). Both are undefined in the
// browser, so client behaviour is unchanged.
function App({
  ssrPath,
  ssrSearch,
  client = queryClient,
}: {
  ssrPath?: string;
  ssrSearch?: string;
  client?: typeof queryClient;
} = {}) {
  return (
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <TooltipProvider>
          <Toaster />
          <Router ssrPath={ssrPath} ssrSearch={ssrSearch}>
            <AuthProvider>
              <AppRouter />
            </AuthProvider>
          </Router>
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}

export default App;
