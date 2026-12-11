import { useExternalCheckoutLaunch } from './useExternalCheckoutLaunch';
import { useBillingRefresh } from '@/hooks/useBillingRefresh';
import ExternalCheckoutButton from './ExternalCheckoutButton';
import { usesExternalCheckout, openExternalCheckout, finishAppCheckout } from '@/lib/externalCheckout';
import CheckoutPresentation, { prefersCheckoutSheet } from './CheckoutPresentation';
import BillingPaywall from './BillingPaywall';
import { isReactNativeWebView } from '@/lib/nativeApp';
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { useAuth } from "@/context/AuthContext";
import { supabase } from "@/lib/supabase";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Loader2,
  Sparkles,
  CheckCircle,
  Crown,
  Check,
  Zap,
  Package,
  MapPin,
  ArrowUpRight,
  ShieldCheck,
  CreditCard,
  AlertTriangle,
  Coins,
} from "lucide-react";
import {
  cancelUserSubscription,
  getStripePlanById,
  getStripePlans,
  upgradeSubscription,
  syncStripeSubscription,
  billingErrorMessage,
} from "@/lib/stripe";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { useNavigate } from "react-router-dom";
import { Elements } from "@stripe/react-stripe-js";
import CheckoutForm from "./CheckoutForm";
import PaymentMethodForm from "./PaymentMethodForm";
import { stripePromise } from "@/lib/stripe";
import { ModalMessage, type ModalType } from "@/components/layout/ModalMessage";
import { useTranslation } from "react-i18next";
import { resolvePlanCopilotLimits } from "@/lib/copilotPlans";
import { AppDownloadBanner } from "@/components/layout/AppDownloadBanner";



export default function ActiveSubscriptionPage({ initialUpgradePrice }: { initialUpgradePrice?: string } = {}) {
  const { t, i18n } = useTranslation();
  const { currentUser } = useAuth();
  const navigate = useNavigate();
  const [subscription, setSubscription] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [redirecting, setRedirecting] = useState(false);
  const [showPaymentForm, setShowPaymentForm] = useState(false);
  const [loadWarning, setLoadWarning] = useState<string | null>(null);
  const requiresPayment = ['past_due', 'unpaid', 'incomplete'].includes(subscription?.status);
  const ended = ['canceled', 'incomplete_expired'].includes(subscription?.status);

  const [modalState, setModalState] = useState<{
    isOpen: boolean;
    type: ModalType;
    message: string;
    title?: string;
  }>({
    isOpen: false,
    type: "info",
    message: "",
  });

  const closeModal = () => {
    setModalState((prev) => ({ ...prev, isOpen: false }));
  };

  const [showCancelDialog, setShowCancelDialog] = useState(false);

  // Upgrade state
  const [compactPaywall] = useState(prefersCheckoutSheet);
  const [showUpgradeModal, setShowUpgradeModal] = useState(false);
  const [plans, setPlans] = useState<any[]>([]);
  const [plansLoading, setPlansLoading] = useState(false);
  const [plansError, setPlansError] = useState<any>(null);
  const [upgradingToPlan, setUpgradingToPlan] = useState<any>(null);
  const canUpgrade = !subscription?.stripeSubscriptionId;
  const [selectedPlan, setSelectedPlan] = useState<string>("");
  const external = useExternalCheckoutLaunch();
  const selectOffer = (id: string) => {
    if (usesExternalCheckout() && plans.some(offer => offer.id === id && offer.unit_amount > 0)) {
      void external.open(canUpgrade ? 'subscription' : 'manage', id);
    } else setSelectedPlan(id);
  };

  const handleCancelSubscription = async () => {
    setUpgradingToPlan(null);
    if (!subscription?.userId) return;
    setRedirecting(true);

    try {
      await cancelUserSubscription(
        subscription.stripeSubscriptionId || "",
        subscription.userId
      );
      setSubscription(null);
      if (!finishAppCheckout()) window.location.reload();
    } catch (error) {
      console.error("Error cancelling subscription:", error);
      setModalState({
        isOpen: true,
        type: "error",
        message: t('subscriptionDetails.cancelFailed'),
      });
    } finally {
      setRedirecting(false);
    }
  };

  const fetchPlans = useCallback(async () => {
    try {
      setPlansLoading(true);
      setPlansError(null);
      const stripePlans = await getStripePlans();

      const currentPlanPrice = subscription?.price || 0;
      const superiorPlans = stripePlans.filter((plan: any) => {
        const planPrice = (plan.unit_amount || 0) / 100;
        return planPrice > currentPlanPrice;
      });

      const filteredPlans = superiorPlans.filter((plan: any) => {
        return !!plan.recurring && (plan.metadata?.bins !== undefined || plan.metadata?.items !== undefined);
      });

      const sortedPlans = filteredPlans.sort(
        (a: any, b: any) => a.unit_amount - b.unit_amount
      );

      setPlans(sortedPlans);
    } catch (error) {
      console.error("Error fetching plans:", error);
      setPlansError(t('subscriptionDetails.plansFailed'));
    } finally {
      setPlansLoading(false);
    }
  }, [subscription?.price]);

  const [initialUpgradeOpened, setInitialUpgradeOpened] = useState(false);
  useEffect(() => {
    if (!initialUpgradePrice || initialUpgradeOpened || !subscription?.stripeSubscriptionId || subscription.price == null || requiresPayment || ended) return;
    setInitialUpgradeOpened(true); setShowUpgradeModal(true);
    void fetchPlans();
    setSelectedPlan(initialUpgradePrice);
  }, [initialUpgradePrice, initialUpgradeOpened, subscription?.stripeSubscriptionId, subscription?.price, requiresPayment, ended, fetchPlans]);

  const handleUpgradeClick = () => {
    if (!subscription || ended) { navigate('/billing'); return; }
    if (requiresPayment) { setShowPaymentForm(true); return; }
    setShowUpgradeModal(true);
    fetchPlans();
  };

  const handleUpgradeToPlan = async (newPriceId: string) => {
    if (!subscription?.stripeSubscriptionId || !currentUser?.uid) return;

    try {
      setUpgradingToPlan(newPriceId);
      if (usesExternalCheckout()) {
        await openExternalCheckout('manage', currentUser.id, newPriceId);
        return;
      }
      const result = await upgradeSubscription({
        subscriptionId: subscription.stripeSubscriptionId,
        newPriceId,
        userId: currentUser.uid,
      });

      console.log("Upgrade successful:", result);
      toast.success(t('subscriptionDetails.updated'));
      if (!finishAppCheckout()) window.location.reload();
    } catch (error: any) {
      console.error("Error updating plan:", error);
      toast.error(billingErrorMessage(error));
    } finally {
      setUpgradingToPlan(null);
    }
  };

  const subscriptionRequest = useRef(0);
  useEffect(() => () => { subscriptionRequest.current++; }, [currentUser?.uid]);
  const fetchSubscription = useCallback(async () => {
    if (!currentUser?.uid) { setLoading(false); return; }
    const request = ++subscriptionRequest.current;
    setLoadWarning(null);
    try {
      const { data: sub, error } = await supabase.from('subscriptions').select('*').eq('userId', currentUser.uid).maybeSingle();
      if (request !== subscriptionRequest.current) return;
      if (error) throw error;
      setSubscription((previous: any) => sub ? { ...(previous?.planId === sub.planId ? previous : {}), ...sub } : null);
      if (sub?.planId) {
        try {
          const stripePlan = await getStripePlanById(sub.planId);
          if (request !== subscriptionRequest.current) return;
          setSubscription({
            ...sub, plan: stripePlan.product?.name, price: stripePlan.unit_amount / 100,
            currency: stripePlan.currency, interval: stripePlan.recurring?.interval,
            metadata: stripePlan.metadata ?? {},
          });
        } catch { if (request === subscriptionRequest.current) setLoadWarning(t('billingRecovery.planDetailsUnavailable')); }
      }
    } catch { if (request === subscriptionRequest.current) setLoadWarning(t('billingRecovery.loadFailed')); }
    finally { if (request === subscriptionRequest.current) setLoading(false); }
  }, [currentUser?.uid, t]);

  useBillingRefresh(() => { void fetchSubscription(); }, currentUser?.uid);

  const refreshSubscription = async () => {
    setRedirecting(true);
    try {
      if (subscription?.stripeSubscriptionId) await syncStripeSubscription(subscription.stripeSubscriptionId);
      await fetchSubscription();
    } catch (error) { setLoadWarning(billingErrorMessage(error)); }
    finally { setRedirecting(false); }
  };

  if (loading) {
    if (isReactNativeWebView()) return null;
    return (
      <div className="flex h-screen items-center justify-center bg-slate-50/50">
        <div className="text-center space-y-3">
          <Loader2 className="w-8 h-8 animate-spin text-slate-700 mx-auto" />
          <p className="text-xs font-medium text-slate-500">
            {t("subscription.loading") || "Loading subscription details..."}
          </p>
        </div>
      </div>
    );
  }

  const isReactNative = Boolean((window as any).ReactNativeWebView);
  const isActive = ["active", "trialing"].includes(subscription?.status);
  const planName = subscription?.plan || t(subscription ? 'subscription.planUnknown' : 'subscription.noPlan');
  const planPrice = subscription?.price != null ? new Intl.NumberFormat(undefined, { style: "currency", currency: subscription.currency || "usd" }).format(subscription.price) : "—";
  const interval = subscription?.interval || "month";
  const binsLimit = subscription?.metadata?.bins || "—";
  const itemsLimit = subscription?.metadata?.items || "—";
  const locationsLimit = subscription?.metadata?.locations || "—";
  const copilotLimits = resolvePlanCopilotLimits(
    subscription?.plan || "",
    Math.round((subscription?.price || 0) * 100),
    subscription?.metadata || {}
  );

  return (
    <div className="min-h-screen bg-slate-50/50 selection:bg-brand-100 selection:text-brand-900 pb-12 font-sans">
      <div className="container mx-auto px-4 sm:px-6 py-5 max-w-5xl space-y-4">
        <AppDownloadBanner variant="compact" />
        {/* Top Header Bar */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-xl font-bold text-slate-900 tracking-tight">
                {t("subscription.title") || "Subscription & Plans"}
              </h1>
              <Badge
                variant="outline"
                className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${isActive
                  ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                  : requiresPayment
                  ? "bg-amber-50 text-amber-700 border-amber-200"
                  : "bg-slate-100 text-slate-700 border-slate-200"
                  }`}
              >
                {subscription?.status ? t(`billingRecovery.status.${subscription.status}`, { defaultValue: subscription.status }) : t('subscription.statusInactive')}
              </Badge>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              {t("subscription.details") ||
                "View and manage your current subscription tier, storage quotas, and upgrades."}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => navigate(isReactNative ? "/tokens-ai" : "/tokensai")}
              className="h-8 text-xs font-medium border-slate-200 bg-white hover:bg-slate-50 text-slate-700 shadow-2xs"
            >
              <Coins className="w-3.5 h-3.5 mr-1.5 text-amber-600" />
              {t('subscriptionDetails.tokensStore')}
            </Button>
            <Button
              size="sm"
              onClick={handleUpgradeClick}
              disabled={redirecting}
              className="h-8 px-3.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg shadow-2xs flex items-center gap-1.5 transition-colors"
            >
              <Sparkles className="w-3.5 h-3.5 text-brand-400" />
              <span>{t(requiresPayment ? "billingRecovery.updateCard" : "subscription.upgrade")}</span>
            </Button>
          </div>
        </div>

        {loadWarning && <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
          <p>{loadWarning}</p>
          <Button variant="outline" onClick={refreshSubscription} disabled={redirecting}>{t('subscription.tryAgain')}</Button>
        </div>}
        {ended && <div className="rounded-xl border p-3 text-sm">
          <p>{t('billingRecovery.subscriptionEnded')}</p>
          <Button onClick={() => navigate('/billing')}>{t('billingRecovery.choosePlan')}</Button>
        </div>}
        {requiresPayment && (
          <div className="bg-amber-50 border border-amber-200 rounded-xl p-3.5 text-amber-800 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-2xs">
            <div className="flex items-center gap-2.5">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
              <span>
                {t('billingRecovery.paymentRequired')}
              </span>
            </div>
            <Button
              size="sm"
              onClick={() => setShowPaymentForm(true)}
              className="h-7 text-xs bg-amber-600 hover:bg-amber-700 text-white shrink-0 self-start sm:self-auto"
            >
              {t('billingRecovery.updateCard')}
            </Button>
          </div>
        )}

        {/* Compact KPI Stats Ribbon */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="bg-white rounded-xl border border-slate-200/80 p-3 shadow-2xs flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-brand-50 text-brand-700 flex items-center justify-center shrink-0">
              <Crown className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="text-[11px] font-medium text-slate-500 uppercase tracking-wider">
                {t('subscriptionDetails.currentTier')}
              </div>
              <div className="text-sm font-bold text-slate-900 truncate">
                {planName}
              </div>
            </div>
          </div>

          <div className="bg-white rounded-xl border border-slate-200/80 p-3 shadow-2xs flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-emerald-50 text-emerald-700 flex items-center justify-center shrink-0">
              <CreditCard className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="text-[11px] font-medium text-slate-500 uppercase tracking-wider">
                {t('subscriptionDetails.rateCycle')}
              </div>
              <div className="text-sm font-bold text-slate-900 truncate">
                {planPrice} <span className="text-xs font-normal text-slate-500">/{t(`subscription.interval.${interval}`)}</span>
              </div>
            </div>
          </div>

          <div className="bg-white rounded-xl border border-slate-200/80 p-3 shadow-2xs flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-slate-100 text-slate-700 flex items-center justify-center shrink-0">
              <Package className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="text-[11px] font-medium text-slate-500 uppercase tracking-wider">
                {t('subscriptionDetails.binsQuota')}
              </div>
              <div className="text-sm font-bold text-slate-900 truncate">
                {binsLimit} <span className="text-xs font-normal text-slate-500">{t('subscriptionDetails.bins')}</span>
              </div>
            </div>
          </div>

          <div className="bg-white rounded-xl border border-slate-200/80 p-3 shadow-2xs flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-brand-50 text-brand-700 flex items-center justify-center shrink-0">
              <Zap className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="text-[11px] font-medium text-slate-500 uppercase tracking-wider">
                {t('subscriptionDetails.itemsQuota')}
              </div>
              <div className="text-sm font-bold text-slate-900 truncate">
                {itemsLimit} <span className="text-xs font-normal text-slate-500">{t('subscriptionDetails.items')}</span>
              </div>
            </div>
          </div>
        </div>

        {/* Main Content Layout: 2 Columns */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {/* Main Plan Card (2 cols) */}
          <div className="lg:col-span-2 space-y-4">
            <Card className="border-slate-200/80 shadow-2xs bg-white rounded-xl overflow-hidden">
              <CardHeader className="p-4 border-b border-slate-100 flex flex-row items-center justify-between">
                <div>
                  <CardTitle className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-brand-600" />
                    {t("subscription.yourSubscription") || "Active Plan Entitlements"}
                  </CardTitle>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {t("subscription.manage") || "Usage limits and included features for your organization."}
                  </p>
                </div>
                <Badge
                  variant="outline"
                  className="text-xs font-mono font-medium text-slate-600 bg-slate-50 border-slate-200"
                >
                  {subscription?.stripeSubscriptionId ? `ID: ${subscription.stripeSubscriptionId.slice(0, 14)}...` : t('subscriptionDetails.localPlan')}
                </Badge>
              </CardHeader>

              <CardContent className="p-4 space-y-5">
                {/* Quota breakdown tiles */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="p-3 rounded-lg border border-slate-200/70 bg-slate-50/50">
                    <div className="flex items-center justify-between text-xs text-slate-500 mb-1">
                      <span className="font-medium flex items-center gap-1.5">
                        <Package className="w-3.5 h-3.5 text-slate-600" />
                        {t("subscription.includedBins") || "Storage Bins"}
                      </span>
                    </div>
                    <div className="text-lg font-bold text-slate-900">
                      {binsLimit}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      {t('subscriptionDetails.maxBins')}
                    </div>
                  </div>

                  <div className="p-3 rounded-lg border border-slate-200/70 bg-slate-50/50">
                    <div className="flex items-center justify-between text-xs text-slate-500 mb-1">
                      <span className="font-medium flex items-center gap-1.5">
                        <Zap className="w-3.5 h-3.5 text-slate-600" />
                        {t("subscription.includedItems") || "Tracked Items"}
                      </span>
                    </div>
                    <div className="text-lg font-bold text-slate-900">
                      {itemsLimit}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      {t('subscriptionDetails.itemCatalog')}
                    </div>
                  </div>

                  <div className="p-3 rounded-lg border border-slate-200/70 bg-slate-50/50">
                    <div className="flex items-center justify-between text-xs text-slate-500 mb-1">
                      <span className="font-medium flex items-center gap-1.5">
                        <MapPin className="w-3.5 h-3.5 text-slate-600" />
                        {t("subscription.locations") || "Warehouse Locations"}
                      </span>
                    </div>
                    <div className="text-lg font-bold text-slate-900">
                      {locationsLimit}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      {t('subscriptionDetails.sites')}
                    </div>
                  </div>
                </div>

                {/* Copilot AI Monthly Allowances */}
                <div className="border border-slate-200/70 rounded-lg p-3.5 bg-slate-50/40 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-xs font-semibold text-slate-900 uppercase tracking-wider flex items-center gap-1.5">
                      <Sparkles className="w-3.5 h-3.5 text-brand-600" />
                      {t('subscriptionDetails.copilotMonthly')}
                    </h4>
                    <span className="text-[11px] text-slate-500">
                      {t('subscriptionDetails.extraTokens')}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs text-slate-700">
                    <div className="rounded-md border border-slate-200/70 bg-white px-2.5 py-2">
                      <div className="text-[10px] text-slate-500 uppercase">{t('subscriptionDetails.savedChats')}</div>
                      <div className="font-bold text-slate-900">{copilotLimits.maxChats} <span className="font-normal text-slate-500">({copilotLimits.maxMessagesPerChat} {t('subscriptionDetails.messagesPerChat')}</span></div>
                    </div>
                    <div className="rounded-md border border-slate-200/70 bg-white px-2.5 py-2">
                      <div className="text-[10px] text-slate-500 uppercase">{t('subscriptionDetails.queries')}</div>
                      <div className="font-bold text-slate-900">{copilotLimits.monthlyMessages} <span className="font-normal text-slate-500">{t('subscriptionDetails.monthShort')}</span></div>
                    </div>
                    <div className="rounded-md border border-slate-200/70 bg-white px-2.5 py-2">
                      <div className="text-[10px] text-slate-500 uppercase">{t('subscriptionDetails.photosImages')}</div>
                      <div className="font-bold text-slate-900">{copilotLimits.monthlyUploads} <span className="font-normal text-slate-500">{t('subscriptionDetails.uploadsShort')}</span> {copilotLimits.monthlyImages} <span className="font-normal text-slate-500">{t('subscriptionDetails.generatedShort')}</span></div>
                    </div>
                    <div className="rounded-md border border-slate-200/70 bg-white px-2.5 py-2">
                      <div className="text-[10px] text-slate-500 uppercase">{t('subscriptionDetails.voiceVideo')}</div>
                      <div className="font-bold text-slate-900">{copilotLimits.monthlyVoiceMinutes}m <span className="font-normal text-slate-500">{t('subscriptionDetails.voiceShort')}</span> {copilotLimits.monthlyVideos} <span className="font-normal text-slate-500">vid</span></div>
                    </div>
                  </div>
                </div>

                {/* Plan Highlights */}
                <div className="border border-slate-200/70 rounded-lg p-3.5 bg-white space-y-2.5">
                  <h4 className="text-xs font-semibold text-slate-900 uppercase tracking-wider">
                    {t('subscriptionDetails.highlights')}
                  </h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-slate-600">
                    <div className="flex items-center gap-2">
                      <CheckCircle className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      <span>{t('subscriptionDetails.labels')}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <CheckCircle className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      <span>{t('subscriptionDetails.exports')}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <CheckCircle className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      <span>{t('subscriptionDetails.collaboration')}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <CheckCircle className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      <span>{t('subscriptionDetails.scanning')}</span>
                    </div>
                  </div>
                </div>

                {/* Actions row */}
                <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2 border-t border-slate-100">
                  <Button
                    onClick={handleUpgradeClick}
                    className="w-full sm:w-auto h-9 px-4 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg shadow-2xs flex items-center justify-center gap-2"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-brand-400" />
                    <span>{t(requiresPayment ? "billingRecovery.updateCard" : "subscription.upgrade")}</span>
                  </Button>

                  {subscription?.stripeSubscriptionId && !ended && <Button variant="outline" onClick={() => setShowPaymentForm(true)} className="h-auto min-h-9 whitespace-normal text-xs">
                    <CreditCard className="w-4 h-4 mr-2" />{t('billingRecovery.updateCard')}
                  </Button>}
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={redirecting || !subscription || ended}
                    onClick={() => setShowCancelDialog(true)}
                    className="text-xs text-red-600 hover:text-red-700 hover:bg-red-50 h-8 px-3"
                  >
                    {t("subscription.cancel") || "Cancel Subscription"}
                  </Button>
                </div>
              </CardContent>
            </Card>
          </div>

          {/* Right Sidebar: Billing & AI info (1 col) */}
          <div className="space-y-4">
            {/* AI Tokens Card */}
            <Card className="border-slate-200/80 shadow-2xs bg-white rounded-xl p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
                  <Coins className="w-4 h-4 text-amber-600" />
                  {t('subscriptionDetails.credits')}
                </span>
                <Badge variant="outline" className="text-[10px] font-semibold bg-amber-50 text-amber-700 border-amber-200">
                  {t('subscriptionDetails.addon')}
                </Badge>
              </div>
              <p className="text-xs text-slate-500 leading-relaxed">
                {t('subscriptionDetails.tokenInfo')}
              </p>
              <Button
                variant="outline"
                size="sm"
                onClick={() => navigate(isReactNative ? "/tokens-ai" : "/tokensai")}
                className="w-full h-8 text-xs font-medium border-slate-200 hover:bg-slate-50 text-slate-700 flex items-center justify-center gap-1.5"
              >
                <span>{t('subscriptionDetails.buyTokens')}</span>
                <ArrowUpRight className="w-3.5 h-3.5 text-slate-400" />
              </Button>
            </Card>

            {/* Payment & Invoicing Info */}
            <Card className="border-slate-200/80 shadow-2xs bg-white rounded-xl p-4 space-y-3">
              <h4 className="text-xs font-semibold text-slate-900">
                {t('subscriptionDetails.paymentInfo')}
              </h4>
              <p className="text-xs text-slate-500 leading-relaxed">
                {t('subscriptionDetails.paymentDescription')}
              </p>
              <div className="pt-2 border-t border-slate-100 flex items-center gap-2 text-[11px] text-slate-500">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                <span>{t('subscriptionDetails.compliance')}</span>
              </div>
            </Card>
          </div>
        </div>
      </div>

      {/* Cancel Confirmation Dialog */}
      <AlertDialog open={showCancelDialog} onOpenChange={setShowCancelDialog}>
        <AlertDialogContent className="sm:max-w-[420px] bg-white rounded-xl border border-slate-200 p-5 shadow-xl">
          <AlertDialogHeader className="space-y-2">
            <div className="w-10 h-10 rounded-full bg-red-50 text-red-600 flex items-center justify-center">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <AlertDialogTitle className="text-base font-bold text-slate-900">
              {t("subscription.cancelConfirmTitle") || "Cancel Subscription?"}
            </AlertDialogTitle>
            <AlertDialogDescription className="text-xs text-slate-500 leading-relaxed">
              {t("subscription.cancelConfirmMsg") ||
                "Are you sure you want to cancel your plan? You will lose access to premium container quotas at the end of the billing cycle."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="mt-4 gap-2">
            <AlertDialogCancel className="h-8 text-xs font-medium border-slate-200 text-slate-700">
              {t("subscription.cancelKeep") || "Keep Subscription"}
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={handleCancelSubscription}
              disabled={redirecting}
              className="h-8 text-xs font-semibold bg-red-600 hover:bg-red-700 text-white"
            >
              {redirecting ? (
                <span className="flex items-center gap-1.5">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  <span>{t("subscription.cancelling") || "Cancelling..."}</span>
                </span>
              ) : (
                t("subscription.cancelYes") || "Yes, Cancel Plan"
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Upgrade Tier Modal */}
      <Dialog open={showUpgradeModal} onOpenChange={open => { if (!upgradingToPlan) { setShowUpgradeModal(open); if (!open) setSelectedPlan(""); } }}>
        <DialogContent className="max-w-[95vw] sm:max-w-4xl max-h-[90vh] flex flex-col bg-white rounded-xl border border-slate-200 p-0 overflow-hidden shadow-2xl">
          <DialogHeader className="p-5 border-b border-slate-100 flex-shrink-0 bg-slate-50/50">
            <div className="flex items-center gap-2">
              <Crown className="w-4 h-4 text-brand-600" />
              <DialogTitle className="text-base font-bold text-slate-900">
                {t("subscription.upgradeTitle") || "Upgrade Subscription Tier"}
              </DialogTitle>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              {t("subscription.upgradeSubtitle") ||
                "Select a higher tier to expand storage containers, item records, and automated scanner quotas."}
            </p>
          </DialogHeader>

          <div className="flex-1 overflow-y-auto p-5">
            {plansLoading ? (
              <div className="flex flex-col items-center justify-center py-12 space-y-3">
                <Loader2 className="w-7 h-7 text-slate-700 animate-spin" />
                <p className="text-xs font-medium text-slate-500">
                  {t("subscription.loadingPlans") || "Loading available plans..."}
                </p>
              </div>
            ) : plansError ? (
              <div className="text-center py-8 space-y-3">
                <AlertTriangle className="w-8 h-8 text-red-500 mx-auto" />
                <h3 className="text-sm font-semibold text-slate-900">
                  {t("subscription.errorTitle") || "Failed to load plans"}
                </h3>
                <p className="text-xs text-slate-500 max-w-sm mx-auto">{plansError}</p>
                <Button
                  onClick={fetchPlans}
                  size="sm"
                  variant="outline"
                  className="h-8 text-xs border-slate-200"
                >
                  {t("subscription.tryAgain") || "Try Again"}
                </Button>
              </div>
            ) : plans.length === 0 ? (
              <div className="text-center py-10 space-y-3">
                <div className="w-10 h-10 rounded-full bg-emerald-50 text-emerald-600 flex items-center justify-center mx-auto">
                  <Check className="w-5 h-5" />
                </div>
                <h3 className="text-base font-bold text-slate-900">
                  {t("subscription.alreadyTopTitle") || "You're on the Highest Tier"}
                </h3>
                <p className="text-xs text-slate-500 max-w-sm mx-auto">
                  {t("subscription.alreadyTopMsg") ||
                    "Your organization already has our highest tier active. Need custom enterprise volume? Contact support."}
                </p>
              </div>
            ) : (
              <div className="space-y-6">
                {compactPaywall ? <>
                {external.error && <p role="alert" className="text-sm text-red-600">{external.error}</p>}
                <BillingPaywall title={t('billingSheet.plansTitle')} subtitle={t('subscription.upgradeSubtitle')}
                  selected={external.opening || selectedPlan} disabled={!!external.opening} onSelect={selectOffer} selectLabel={t('subscription.selectPlan')} footnote={t('subscription.cancelAnytime')}
                  offers={plans.map((plan: any) => ({ id: plan.id, name: plan.product?.name || t('subscription.defaultPlan'),
                    price: new Intl.NumberFormat(undefined, { style: 'currency', currency: plan.currency || 'usd' }).format((plan.unit_amount || 0) / 100), interval: t(`subscription.interval.${plan.recurring?.interval || 'month'}`),
                    detail: plan.product?.description || t('subscription.billedRecurring'), benefits: [t('subscription.planSummary', { bins: plan.metadata?.bins || '—', items: plan.metadata?.items || '—' }), t('subscription.cloudBackup')],
                  }))} /></> : <div
                  className={`grid gap-4 grid-cols-1 ${plans.length === 1
                    ? "sm:grid-cols-1 max-w-sm mx-auto"
                    : plans.length === 2
                      ? "sm:grid-cols-2"
                      : "sm:grid-cols-3"
                    }`}
                >
                  {plans.map((plan: any) => {
                    const isSelected = selectedPlan === plan.id;
                    const isUpgradingThis = upgradingToPlan === plan.id;
                    const priceFormatted = ((plan.unit_amount || 0) / 100).toFixed(2);
                    const tierCopilot = resolvePlanCopilotLimits(plan.product?.name || "", plan.unit_amount || 0, plan.metadata || {});

                    return (
                      <div
                        key={plan.id}
                        onClick={() => {
                          selectOffer(plan.id);
                        }}
                        className={`group relative rounded-xl border p-4 cursor-pointer transition-all flex flex-col justify-between ${isSelected
                          ? "border-slate-900 ring-2 ring-slate-900 bg-slate-50/40 shadow-sm"
                          : plan.popular
                            ? "border-brand-300 bg-white shadow-2xs hover:border-slate-400"
                            : "border-slate-200 bg-white hover:border-slate-300 shadow-2xs"
                          }`}
                      >
                        {plan.popular && (
                          <div className="absolute -top-2.5 left-1/2 transform -translate-x-1/2">
                            <span className="bg-brand-600 text-white text-[10px] font-bold px-2 py-0.5 rounded-full uppercase tracking-wider shadow-2xs">
                              {t("subscription.planPopular") || "Recommended"}
                            </span>
                          </div>
                        )}

                        <div className="space-y-3">
                          <div className="flex items-center justify-between">
                            <h3 className="text-sm font-bold text-slate-900">
                              {plan.product?.name || t("subscription.planDefaultName") || "Tier"}
                            </h3>
                            {isSelected && (
                              <Badge className="bg-slate-900 text-white text-[10px] h-5 px-1.5">
                                {t('subscriptionDetails.selected')}
                              </Badge>
                            )}
                          </div>

                          <div className="flex items-baseline gap-1">
                            <span className="text-2xl font-extrabold text-slate-900">
                              ${priceFormatted}
                            </span>
                            <span className="text-xs text-slate-500 font-medium">
                              /{plan.recurring?.interval || "mo"}
                            </span>
                          </div>

                          {plan.product?.description && (
                            <p className="text-xs text-slate-500 line-clamp-2">
                              {plan.product.description}
                            </p>
                          )}

                          <div className="pt-2 border-t border-slate-100 space-y-2 text-xs text-slate-600">
                            {plan.metadata?.bins && (
                              <div className="flex items-center gap-2">
                                <Package className="w-3.5 h-3.5 text-slate-500" />
                                <span><strong>{plan.metadata.bins}</strong> {t('subscriptionDetails.binsTitle')}</span>
                              </div>
                            )}
                            {plan.metadata?.items && (
                              <div className="flex items-center gap-2">
                                <Zap className="w-3.5 h-3.5 text-slate-500" />
                                <span><strong>{plan.metadata.items}</strong> {t('subscriptionDetails.itemsTitle')}</span>
                              </div>
                            )}
                            {plan.metadata?.locations && (
                              <div className="flex items-center gap-2">
                                <MapPin className="w-3.5 h-3.5 text-slate-500" />
                                <span><strong>{plan.metadata.locations}</strong> {t('subscriptionDetails.locations')}</span>
                              </div>
                            )}
                            <div className="flex items-center gap-2 pt-1 text-[11px] text-slate-500">
                              <Sparkles className="w-3.5 h-3.5 text-brand-600 shrink-0" />
                              <span>
                                <strong>{tierCopilot.monthlyMessages}</strong> {t('subscriptionDetails.messagesShort')} <strong>{tierCopilot.maxChats}</strong> {t('subscriptionDetails.chatsShort')} <strong>{tierCopilot.monthlyVoiceMinutes}m</strong> {t('subscriptionDetails.voiceShort')} <strong>{tierCopilot.monthlyImages}</strong> {t('subscriptionDetails.imagesShort')}
                              </span>
                            </div>
                          </div>
                        </div>

                        <Button
                          size="sm"
                          disabled={isUpgradingThis}
                          onClick={(e) => {
                            e.stopPropagation();
                            selectOffer(plan.id);
                          }}
                          className={`w-full mt-4 h-8 text-xs font-semibold rounded-lg transition-colors ${isSelected
                            ? "bg-slate-900 text-white hover:bg-slate-800"
                            : "bg-white border border-slate-200 text-slate-900 hover:bg-slate-50"
                            }`}
                        >
                          {isUpgradingThis ? (
                            <span className="flex items-center justify-center gap-1.5">
                              <Loader2 className="w-3 h-3 animate-spin" />
                              <span>{t('subscriptionDetails.processing')}</span>
                            </span>
                          ) : isSelected ? (
                            t('subscriptionDetails.currentSelection')
                          ) : (
                            t('subscription.selectPlan')
                          )}
                        </Button>
                      </div>
                    );
                  })}
                </div>}

                {selectedPlan && plans.some(plan => plan.id === selectedPlan) && (
                  <CheckoutPresentation key={selectedPlan} title={t("subscription.checkoutTitle")} description={plans.find((p: any) => p.id === selectedPlan)?.product?.name}
                    summary={{ price: `${new Intl.NumberFormat(undefined, { style: 'currency', currency: plans.find(p => p.id === selectedPlan)?.currency || 'usd' }).format((plans.find(p => p.id === selectedPlan)?.unit_amount || 0) / 100)} / ${t(`subscription.interval.${plans.find(p => p.id === selectedPlan)?.recurring?.interval || 'month'}`)}`, note: t('billingSheet.renewalNote') }}
                    onDismiss={() => setSelectedPlan("")} busy={!!upgradingToPlan}>
                  <div className="checkout-upgrade-content mt-6 p-4 rounded-xl border border-slate-200 bg-slate-50/50">
                    <h4 className="text-xs font-semibold text-slate-900 mb-3">
                      {t("subscription.checkoutTitle")}
                    </h4>
                    {canUpgrade ? <Elements stripe={stripePromise} options={{ locale: i18n.resolvedLanguage === 'es' ? 'es' : 'en' }}>
                      <CheckoutForm
                        userId={currentUser?.uid}
                        planId={selectedPlan}
                        planName={plans.find((p: any) => p.id === selectedPlan)?.product?.name || "BoxBin"}
                        recurring={plans.find((p: any) => p.id === selectedPlan)?.recurring}
                        currency={plans.find((p: any) => p.id === selectedPlan)?.currency || "usd"}
                        originalPrice={
                          plans.find((p: any) => p.id === selectedPlan)?.unit_amount || 0
                        }
                      />
                    </Elements> : <div className="space-y-4">
                      <p className="text-lg font-semibold">{new Intl.NumberFormat(undefined, { style: "currency", currency: plans.find((p: any) => p.id === selectedPlan)?.currency || "usd" }).format((plans.find((p: any) => p.id === selectedPlan)?.unit_amount || 0) / 100)} / {t(`subscription.interval.${plans.find((p: any) => p.id === selectedPlan)?.recurring?.interval || "month"}`)}</p>
                      <p className="text-sm text-slate-600">{t("billingSheet.savedMethod")}</p>
                      {usesExternalCheckout() ? <ExternalCheckoutButton kind="manage" priceId={selectedPlan} /> : <Button className="w-full" disabled={!!upgradingToPlan} onClick={() => handleUpgradeToPlan(selectedPlan)}>{t(upgradingToPlan ? "subscription.checkout.processing" : "billingSheet.confirmUpgrade")}</Button>}
                    </div>}
                  </div>
                  </CheckoutPresentation>
                )}
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {showPaymentForm && <CheckoutPresentation desktopDialog title={t('billingRecovery.updateCard')} onDismiss={() => setShowPaymentForm(false)}>
          <Elements stripe={stripePromise} options={{ locale: i18n.resolvedLanguage === 'es' ? 'es' : 'en' }}>
            <PaymentMethodForm onSuccess={() => {
              setShowPaymentForm(false);
              toast.success(t('billingRecovery.cardUpdated'));
              void fetchSubscription();
            }} />
          </Elements>
      </CheckoutPresentation>}

      <ModalMessage
        isOpen={modalState.isOpen}
        onClose={closeModal}
        type={modalState.type}
        message={modalState.message}
        title={modalState.title}
      />
    </div>
  );
}
