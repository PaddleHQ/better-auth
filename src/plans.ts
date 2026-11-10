import type { PaddlePlan } from "./types";

export async function resolvePlans(
  plans: PaddlePlan[] | (() => Promise<PaddlePlan[]>),
): Promise<PaddlePlan[]> {
  return typeof plans === "function" ? plans() : plans;
}

export function resolvePriceId(
  plans: PaddlePlan[],
  name: string,
  annual?: boolean,
): { plan: PaddlePlan; priceId: string } | null {
  const plan = plans.find((p) => p.name.toLowerCase() === name.toLowerCase());
  if (!plan) return null;
  return { plan, priceId: annual && plan.annualPriceId ? plan.annualPriceId : plan.priceId };
}

export function planNameByPriceId(plans: PaddlePlan[], priceId: string): string | null {
  const plan = plans.find((p) => p.priceId === priceId || p.annualPriceId === priceId);
  return plan?.name ?? null;
}
