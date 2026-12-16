import { z } from "zod";

const staffPermission = (prefix, method) =>
  `${prefix}.${["GET", "HEAD"].includes(method) ? "read" : "manage"}`;

export function staffRoutePath(baseUrl, path) {
  return `${baseUrl}${path}`.replace(/^\/api\/staff(?=\/|$)/, "") || "/";
}

export function permissionForStaffRoute(method, pathname) {
  const verb = method.toUpperCase();
  if (/^\/users(?:\/|$)/.test(pathname))
    return staffPermission("staff.users", verb);
  if (/^\/roles(?:\/|$)/.test(pathname) || pathname === "/permissions")
    return "staff.roles.manage";
  if (pathname === "/workflow-settings")
    return "staff.workflow.manage";
  if (pathname === "/audit-logs" || pathname === "/security-logins")
    return "staff.audit.read";
  if (pathname === "/system-status") return "staff.security.read";
  if (pathname === "/me" || pathname === "/change-password")
    return "staff.access";
  if (/^\/portal-(?:users|preview|agreements)(?:\/|$)/.test(pathname))
    return "staff.portal.manage";
  if (/^\/quotes\/[^/]+\/convert$/.test(pathname))
    return "staff.operations.manage";
  if (/^\/dashboard(?:\/|$)/.test(pathname))
    return staffPermission("staff.operations", verb);
  if (/^\/quotes(?:\/|$)/.test(pathname))
    return staffPermission("staff.quotes", verb);
  if (/^\/leads(?:\/|$)/.test(pathname))
    return staffPermission("staff.crm", verb);
  if (/^\/entities(?:\/|$)/.test(pathname))
    return staffPermission("staff.entities", verb);
  if (/^\/(?:site|site-media|services)(?:\/|$)/.test(pathname))
    return "staff.website.manage";
  if (/^\/finance(?:\/|$)/.test(pathname)) {
    const readOnly = ["GET", "HEAD"].includes(verb);
    return `staff.finance.${readOnly ? "read" : "manage"}`;
  }
  if (/^\/operations\/estimate-rules(?:\/|$)/.test(pathname)) {
    const readOnly = ["GET", "HEAD"].includes(verb);
    return `staff.finance.${readOnly ? "read" : "manage"}`;
  }
  if (/^\/operations(?:\/|$)/.test(pathname))
    return staffPermission("staff.operations", verb);
  if (/^\/charges(?:\/|$)/.test(pathname))
    return "staff.finance.read";
  if (/^\/files\/[^/]+\/(?:cost-lines|approve-estimate|invoice)(?:\/|$)/.test(pathname))
    return "staff.finance.manage";
  if (/^\/reports(?:\/|$)/.test(pathname))
    return "staff.reports.read";
  if (pathname === "/hr/staff-options")
    return "staff.hr.manage";
  if (/^\/hr(?:\/|$)/.test(pathname))
    return staffPermission("staff.hr", verb);
  if (/^\/excel(?:\/|$)/.test(pathname))
    return staffPermission("staff.workbooks", verb);
  if (/^\/(?:files|trips|documents)(?:\/|$)/.test(pathname))
    return staffPermission("staff.operations", verb);
  return null;
}

export const workflowStepSchema = z
  .array(z.string().trim().min(1).max(120))
  .refine((steps) => steps.length === 44 || steps.length === 51, {
    message: "A workflow must contain exactly 44 or 51 steps",
  });

export const workflowSettingsSchema = z.object({
  workflow_key: z.string().trim().min(1).max(60).regex(/^[a-z0-9][a-z0-9_-]*$/),
  name: z.string().trim().min(2).max(120),
  steps: workflowStepSchema,
});
