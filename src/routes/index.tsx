import AppCheckoutPage, { CheckoutReturnPage } from '@/pages/billing/AppCheckoutPage';
import { pendingAppCheckout } from '@/lib/externalCheckout';
import { isReactNativeWebView } from '@/lib/nativeApp';
// routes/index.tsx - ACTUALIZADO
import { useAuth } from "@/context/AuthContext";
import LoginPage from "@/pages/auth/login";
import ResetPasswordPage from '@/pages/auth/ResetPasswordPage';
import DeleteAccountPage from '@/pages/auth/DeleteAccountPage';
import HomeScreen from "@/pages/dashboard/home";
import BillingPage from "@/pages/billing";
import { DashboardLayout } from "@/components/layout/DashboardLayout";
import {
  createBrowserRouter,
  Navigate,
  RouterProvider,
  useLocation,
} from "react-router-dom";
import { useEffect, useState } from "react";
import { supabase, syncUserProfile } from "@/lib/supabase";
import { SmartLabelsPage } from "@/pages/smart-labels";
import BinDetailsPage from "@/pages/dashboard/binDetail";
import { LocationsManager } from "@/pages/dashboard/Locations";
import SocialScreen from "@/pages/dashboard/SocialScreen";
import ActiveSubscriptionPage from "@/pages/billing/ActiveSubscriptionPage";
import { TemplatesView } from "@/pages/smart-labels/components/TemplatesView";
import LoginByToken from "@/pages/auth/login-by-token";
import ExportInventory from "@/pages/dashboard/ExportInventory";
import SalesListScreen from "@/pages/dashboard/SalesList";
import HowItWorksPage from "@/pages/HowItWorks";
import NotFoundPage from "./NotFoundPage";
import TokensPurchasePage from "@/pages/billing/TokensPage";

// Componente para proteger rutas
const ProtectedRoute = ({ children, requireSubscription = true }: { children: React.ReactNode; requireSubscription?: boolean }) => {
  const { currentUser, loading } = useAuth();
  const [hasSubscription, setHasSubscription] = useState(false);
  const [subscriptionLoading, setSubscriptionLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    const checkSubscription = async () => {
      if (currentUser) {
        await syncUserProfile(currentUser);
        const { data } = await supabase
          .from("subscriptions")
          .select("id")
          .eq("userId", currentUser.uid)
          .in("status", ["active", "trialing"])
          .limit(1);
        if (!alive) return;
        setHasSubscription(Boolean(data && data.length > 0));
      }
      if (alive) setSubscriptionLoading(false);
    };

    checkSubscription();
    return () => { alive = false; };
  }, [currentUser]);

  if (loading || subscriptionLoading) {
    if (isReactNativeWebView()) return null;
    return (
      <div className="flex h-screen items-center justify-center">
        <div className="animate-spin rounded-full h-32 w-32 border-b-2 border-primary"></div>
      </div>
    );
  }

  if (!currentUser) {
    return <Navigate to="/login" replace />;
  }

  if (requireSubscription && !hasSubscription) {
    return <Navigate to="/billing" replace />;
  }

  return <DashboardLayout>{children}</DashboardLayout>;
};

const ProtectedRouteLayout = ({ children }: { children: React.ReactNode }) => {
  const { currentUser, loading } = useAuth();
  const [hasSubscription, setHasSubscription] = useState(false);
  const [subscriptionLoading, setSubscriptionLoading] = useState(true);

  useEffect(() => {
    const checkSubscription = async () => {
      if (currentUser) {
        const { data } = await supabase
          .from("subscriptions")
          .select("id")
          .eq("userId", currentUser.uid)
          .in("status", ["active", "trialing"])
          .limit(1);
        setHasSubscription(Boolean(data && data.length > 0));
      }
      setSubscriptionLoading(false);
    };

    checkSubscription();
  }, [currentUser]);

  if (loading || subscriptionLoading) {
    if (isReactNativeWebView()) return null;
    return (
      <div className="flex h-screen items-center justify-center">
        <div className="animate-spin rounded-full h-32 w-32 border-b-2 border-primary"></div>
      </div>
    );
  }

  if (!currentUser) {
    return <Navigate to="/login" replace />;
  }

  if (hasSubscription) {
    return <Navigate to="/home" replace />;
  }

  return <>{children}</>;
};

const ProtectedAuthRouteLayout = ({ children }: { children: React.ReactNode }) => {
  const { currentUser, loading } = useAuth();

  if (loading) {
    if (isReactNativeWebView()) return null;
    return (
      <div className="flex h-screen items-center justify-center">
        <div className="animate-spin rounded-full h-32 w-32 border-b-2 border-primary"></div>
      </div>
    );
  }

  if (!currentUser) {
    return <Navigate to="/login" replace />;
  }

  return <>{children}</>;
};

// Componente para redirigir usuarios autenticados
const RedirectIfAuthenticated = ({
  children,
}: {
  children: React.ReactNode;
}) => {
  const { currentUser, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    if (isReactNativeWebView()) return null;
    return (
      <div className="flex h-screen items-center justify-center">
        <div className="animate-spin rounded-full h-32 w-32 border-b-2 border-primary"></div>
      </div>
    );
  }

  if (currentUser) {
    if (location.pathname === "/login-by-token") {
      return <>{children}</>;
    }
    return <Navigate to="/home" replace />;
  }

  return <>{children}</>;

};

// Public guide: shown inside the dashboard layout when signed in, standalone otherwise.
const HowItWorksRoute = () => {
  const { currentUser, loading } = useAuth();
  if (loading) {
    if (isReactNativeWebView()) return null;
    return (
      <div className="flex h-screen items-center justify-center">
        <div className="animate-spin rounded-full h-32 w-32 border-b-2 border-primary"></div>
      </div>
    );
  }
  return currentUser ? (
    <DashboardLayout>
      <HowItWorksPage embedded />
    </DashboardLayout>
  ) : (
    <HowItWorksPage />
  );
};

function HomeWithCheckoutResume() {
  const pending = pendingAppCheckout();
  return pending ? <Navigate to={pending} replace /> : <ProtectedRoute><HomeScreen /></ProtectedRoute>;
}

const router = createBrowserRouter([
  { path: '/delete-account', element: <DeleteAccountPage /> },
  { path: '/reset-password', element: <ResetPasswordPage /> },
  { path: '/app-checkout', element: <AppCheckoutPage /> },
  { path: '/checkout-return', element: <CheckoutReturnPage /> },
  {
    path: "/how-it-works",
    element: <HowItWorksRoute />,
  },
  {
    path: "/",
    element: <Navigate to="/home" replace />,
  },
  {
    path: "/smart-labels",
    element: (
      <ProtectedRoute>
        <SmartLabelsPage />
      </ProtectedRoute>
    ),
  },
  {
    path: "/smart-labels/templates",
    element: (
      <ProtectedRoute>
        <TemplatesView />
      </ProtectedRoute>
    ),
  },
  {
    path: "/billing",
    element: (
      <ProtectedRouteLayout>
        {" "}
        <BillingPage />{" "}
      </ProtectedRouteLayout>
    ),
  },
  {
    path: "/login",
    element: (
      <RedirectIfAuthenticated>
        <LoginPage />
      </RedirectIfAuthenticated>
    ),
  },
  {
    path: "/login-by-token",
    element: (
      <RedirectIfAuthenticated>
        <LoginByToken />
      </RedirectIfAuthenticated>
    ),
  },
  {
    path: "/home",
    element: (
      <HomeWithCheckoutResume />
    ),
  },
  {
    path: "/locations",
    element: (
      <ProtectedRoute>
        <LocationsManager />
      </ProtectedRoute>
    ),
  },
  {
    path: "/sales",
    element: (
      <ProtectedRoute>
        <SalesListScreen />
      </ProtectedRoute>
    ),
  },
  {
    path: "/bin-details/:id",
    element: (
      <ProtectedRoute>
        <BinDetailsPage />
      </ProtectedRoute>
    ),
  },
  {
    path: "/shared",
    element: (
      <ProtectedRoute>
        <SocialScreen />
      </ProtectedRoute>
    ),
  },
  {
    path: "/subscription",
    element: (
      <ProtectedRoute requireSubscription={false}>
        <ActiveSubscriptionPage />
      </ProtectedRoute>
    ),
  },
  {
    path: "/billing/active-subscription",
    element: (
      <ProtectedRoute requireSubscription={false}>
        <ActiveSubscriptionPage />
      </ProtectedRoute>
    ),
  },
  {
    path: "/billing/subscription",
    element: (
      <ProtectedRoute requireSubscription={false}>
        <ActiveSubscriptionPage />
      </ProtectedRoute>
    ),
  },
  {
    path: "/billing/tokens",
    element: (
      <ProtectedRoute requireSubscription={false}>
        <TokensPurchasePage />
      </ProtectedRoute>
    ),
  },
  {
    path: "/profile",
    element: <Navigate to="/subscription" replace />,
  },
  {
    path: "/settings",
    element: <Navigate to="/subscription" replace />,
  },
  {
    path: "/tokensai",
    element: (
      <ProtectedRoute requireSubscription={false}>
        <TokensPurchasePage />
      </ProtectedRoute>
    ),
  },
  {
    path: "/tokens-ai",
    element: (
      <ProtectedAuthRouteLayout>
        <TokensPurchasePage />
      </ProtectedAuthRouteLayout>
    ),
  },
  {
    path: "/subscriptions",
    element: (
      <ProtectedAuthRouteLayout>
        <ActiveSubscriptionPage />
      </ProtectedAuthRouteLayout>
    ),
  },
  {
    path: "/export-inventory",
    element: (
      <ProtectedRoute>
        <ExportInventory />
      </ProtectedRoute>
    ),
  },
  {
    path: "*",
    element: <NotFoundPage />,
  },
]);

export default function Routes() {
  return <RouterProvider router={router} />;
}
