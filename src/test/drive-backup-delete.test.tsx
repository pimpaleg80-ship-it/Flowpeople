import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { encryptToken, handleGoogleDriveDeleteBackup } from "@/lib/server-google-drive";

const mockDeleteEq = vi.fn().mockResolvedValue({ error: null });

vi.mock("@tanstack/react-router", async () => {
  const actual = await vi.importActual<typeof import("@tanstack/react-router")>("@tanstack/react-router");
  return {
    ...actual,
    useNavigate: () => vi.fn(),
  };
});

vi.mock("@/hooks/use-session", () => ({
  useSession: () => ({
    session: null,
    user: { id: "user-admin", email: "hr@example.com" },
    organizationId: "org-1",
    organizationName: "Fluxora Technologies",
    orgRole: "org_admin",
    workLocationId: null,
    roles: ["admin"],
    fullName: "Priya HR",
    departmentId: null,
    departmentName: "HR",
    department: "HR",
    employeeId: "emp-hr",
    employeeCode: "HR001",
    designation: "HR Administrator",
    isSuperadmin: false,
    loading: false,
    isAdmin: true,
    isManager: false,
    isEmployee: false,
    isStaff: true,
    isKiosk: false,
    hasAccess: true,
  }),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getSession: vi.fn().mockResolvedValue({ data: { session: { access_token: "test-jwt" } } }),
    },
    from: (table: string) => {
      if (table === "drive_backups") {
        return {
          select: () => ({
            order: () => ({
              limit: async () => ({
                data: [
                  {
                    id: "bkp-att-1",
                    file_name: "attendance_2026-11-30.pdf",
                    file_type: "attendance",
                    status: "success",
                    drive_file_id: "drive-file-123",
                    drive_link: "https://drive.google.com/file/d/drive-file-123/view",
                    created_at: "2026-11-30T06:00:00Z",
                  },
                ],
                error: null,
              }),
            }),
            eq: () => ({
              order: () => ({
                limit: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
              }),
            }),
          }),
        };
      }
      if (table === "settings" || table === "drive_connection") {
        return {
          select: () => ({
            eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
            limit: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
            maybeSingle: async () => ({ data: null, error: null }),
          }),
        };
      }
      return {
        select: () => ({
          eq: () => ({
            neq: () => ({ not: async () => ({ data: [], error: null }) }),
            maybeSingle: async () => ({ data: null, error: null }),
          }),
          order: async () => ({ data: [], error: null }),
        }),
      };
    },
  },
}));

import { Route as SettingsRoute } from "@/routes/_authenticated/settings";

describe("Google Drive Attendance Backup Deletion (Frontend & Backend)", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("renders Delete button on backup history row and sends DELETE request when confirmed", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          deleted_id: "bkp-att-1",
          file_name: "attendance_2026-11-30.pdf",
          drive_deleted: true,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const SettingsComponent = SettingsRoute.options.component!;
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <SettingsComponent />
      </QueryClientProvider>,
    );

    const deleteBtn = await screen.findByRole("button", {
      name: /Delete backup attendance_2026-11-30\.pdf/i,
    });
    fireEvent.click(deleteBtn);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/integrations/google-drive/delete?backup_id=bkp-att-1",
        expect.objectContaining({
          method: "DELETE",
          headers: expect.objectContaining({ Authorization: "Bearer test-jwt" }),
          body: JSON.stringify({ backup_id: "bkp-att-1" }),
        }),
      );
    });
  });

  it("deletes remote Google Drive file and drive_backups DB record for authorized admin", async () => {
    const secret = "test-service-role-secret-for-unit-test";
    const encryptedRefresh = await encryptToken("refresh-token-xyz", secret);
    const fetchCalls: { url: string; method?: string }[] = [];

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      fetchCalls.push({ url, method: init?.method || "GET" });

      if (url.includes("/auth/v1/user")) {
        return new Response(JSON.stringify({ id: "user-admin" }), { status: 200 });
      }
      if (url.includes("/rest/v1/employees")) {
        return new Response(JSON.stringify({ is_superadmin: false }), { status: 200 });
      }
      if (url.includes("/rest/v1/user_roles")) {
        return new Response(JSON.stringify({ role: "admin" }), { status: 200 });
      }
      if (url.includes("/rest/v1/organization_members")) {
        return new Response(JSON.stringify({ role: "org_admin" }), { status: 200 });
      }
      if (url.includes("/rest/v1/drive_backups") && (init?.method || "GET") === "GET") {
        return new Response(
          JSON.stringify({
            id: "bkp-att-1",
            file_name: "attendance_2026-11-30.pdf",
            drive_file_id: "drive-file-123",
          }),
          { status: 200 },
        );
      }
      if (url.includes("/rest/v1/drive_connection")) {
        return new Response(
          JSON.stringify({ refresh_token_encrypted: encryptedRefresh }),
          { status: 200 },
        );
      }
      if (url === "https://oauth2.googleapis.com/token") {
        return new Response(JSON.stringify({ access_token: "google-access-token" }), { status: 200 });
      }
      if (url === "https://www.googleapis.com/drive/v3/files/drive-file-123") {
        expect(init?.method).toBe("DELETE");
        return new Response(null, { status: 204 });
      }
      if (url.includes("/rest/v1/drive_backups") && init?.method === "DELETE") {
        mockDeleteEq();
        return new Response(null, { status: 204 });
      }
      return new Response("{}", { status: 200 });
    }) as typeof fetch;

    const req = new Request("https://app.example.com/api/integrations/google-drive/delete", {
      method: "DELETE",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer valid-admin-jwt",
      },
      body: JSON.stringify({ backup_id: "bkp-att-1" }),
    });

    const res = await handleGoogleDriveDeleteBackup(req, {
      SUPABASE_URL: "https://example.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: secret,
      GOOGLE_CLIENT_ID: "google-client-id",
      GOOGLE_CLIENT_SECRET: "google-client-secret",
    });

    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      success: boolean;
      deleted_id: string;
      drive_deleted: boolean;
    };
    expect(json).toEqual({
      success: true,
      deleted_id: "bkp-att-1",
      file_name: "attendance_2026-11-30.pdf",
      drive_deleted: true,
    });
    expect(
      fetchCalls.some(
        (c) => c.url === "https://www.googleapis.com/drive/v3/files/drive-file-123" && c.method === "DELETE",
      ),
    ).toBe(true);
    expect(
      fetchCalls.some((c) => c.url.includes("/rest/v1/audit_logs") && c.method === "POST"),
    ).toBe(true);
    expect(mockDeleteEq).toHaveBeenCalledTimes(1);
  });

  it("deletes DB record with warning via query param when Drive is disconnected", async () => {
    const secret = "test-service-role-secret-for-unit-test";
    const fetchCalls: { url: string; method?: string }[] = [];

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      fetchCalls.push({ url, method: init?.method || "GET" });

      if (url.includes("/auth/v1/user")) {
        return new Response(JSON.stringify({ id: "user-admin" }), { status: 200 });
      }
      if (url.includes("/rest/v1/employees")) {
        return new Response(JSON.stringify({ is_superadmin: true }), { status: 200 });
      }
      if (url.includes("/rest/v1/user_roles") || url.includes("/rest/v1/organization_members")) {
        return new Response(JSON.stringify(null), { status: 200 });
      }
      if (url.includes("/rest/v1/drive_backups") && (init?.method || "GET") === "GET") {
        return new Response(
          JSON.stringify({
            id: "bkp-att-1",
            file_name: "attendance_2026-11-30.pdf",
            drive_file_id: "drive-file-123",
          }),
          { status: 200 },
        );
      }
      if (url.includes("/rest/v1/drive_connection")) {
        return new Response(JSON.stringify(null), { status: 200 });
      }
      if (url.includes("/rest/v1/drive_backups") && init?.method === "DELETE") {
        mockDeleteEq();
        return new Response(null, { status: 204 });
      }
      return new Response("{}", { status: 200 });
    }) as typeof fetch;

    const req = new Request(
      "https://app.example.com/api/integrations/google-drive/delete?backup_id=bkp-att-1",
      {
        method: "DELETE",
        headers: {
          Authorization: "Bearer valid-superadmin-jwt",
        },
      },
    );

    const res = await handleGoogleDriveDeleteBackup(req, {
      SUPABASE_URL: "https://example.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: secret,
    });

    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      success: boolean;
      deleted_id: string;
      file_name: string;
      drive_deleted: boolean;
      warning?: string;
    };
    expect(json).toEqual({
      success: true,
      deleted_id: "bkp-att-1",
      file_name: "attendance_2026-11-30.pdf",
      drive_deleted: false,
      warning: "Google Drive is not connected; removed backup record from database only.",
    });
    expect(fetchCalls.some((c) => c.url.includes("googleapis.com"))).toBe(false);
    expect(mockDeleteEq).toHaveBeenCalledTimes(1);
  });
});
