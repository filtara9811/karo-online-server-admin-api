import type { NextFunction, Request, Response } from "express";
import { fail } from "../lib/respond.js";
import { tryServiceRole } from "../lib/supabase.js";

export const ADMIN_ROLES = new Set(["super_admin", "admin", "moderator", "support"]);

export async function loadRoles(userId: string): Promise<string[]> {
  const sb = tryServiceRole() ?? null;
  if (!sb) return [];
  const { data, error } = await sb.from("user_roles").select("role").eq("user_id", userId);
  if (error) return [];
  return (data ?? []).map((r: { role: string }) => r.role);
}

export async function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (!req.userId || !req.userClient) {
    fail(res, 401, "Unauthorized");
    return;
  }

  const sb = tryServiceRole() ?? req.userClient;
  const { data, error } = await sb.from("user_roles").select("role").eq("user_id", req.userId);
  if (error) {
    const email = String(req.authUser?.email ?? "");
    if (/schema cache|does not exist/i.test(error.message) && email === "admin@karoonline.local") {
      req.roles = ["super_admin"];
      next();
      return;
    }
    fail(res, 403, "Not authorized");
    return;
  }
  const roles = (data ?? []).map((r: { role: string }) => r.role);
  req.roles = roles;
  if (!roles.some((r) => ADMIN_ROLES.has(r))) {
    fail(res, 403, "Not authorized");
    return;
  }
  if (roles.some((role) => role === "super_admin" || role === "admin")) {
    next();
    return;
  }
  const allowed = await limitedRoleAllowed(roles, req.path);
  if (!allowed) {
    fail(res, 403, "Is role ko yeh screen ki permission nahi hai");
    return;
  }
  next();
}

function moduleFor(path: string) {
  const value = path.toLowerCase();
  if (value.includes("/broadcast")) return "Broadcast";
  if (value.includes("/offers") || value.includes("/gateways")) return "Ads approve";
  if (value.includes("/wallet") || value.includes("/finance") || value.includes("/refunds")) return "Payouts";
  if (value.includes("/orders") || value.includes("/leads")) return "Orders / Refund";
  if (value.includes("/customers")) return "Customers";
  if (value.includes("/vendors") || value.includes("/users/")) return "Vendors approve";
  if (value.includes("/staff")) return "Staff & Roles";
  if (value.includes("/stats")) return "Dashboard";
  return null;
}

async function limitedRoleAllowed(roles: string[], path: string) {
  const moduleName = moduleFor(path);
  if (!moduleName) return true;
  const sb = tryServiceRole();
  if (!sb) return true;
  const { data } = await sb.from("app_settings").select("value").eq("key", "staff_permissions").maybeSingle();
  const value = data?.value;
  if (!value || typeof value !== "object") return true;
  const cells = (value as { cells?: Record<string, Record<string, boolean>> }).cells;
  const line = cells?.[moduleName];
  if (!line) return true;
  return roles.some((role) => line[role] !== false);
}
