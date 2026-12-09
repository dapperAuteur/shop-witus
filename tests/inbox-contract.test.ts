import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

// The WitUS Inbox refuses a whole submission (400) when one top-level field breaks its ingest
// schema. Pinned here (2026-12-09 sender check, witus plans/46):
//   1. every event is shaped with toInboxContract before it is sent;
//   2. a refusal is logged with form_type and status only;
//   3. the merchant-signup event, fired from Better Auth's user-create hook, is registered with
//      after() instead of being a floating `void` promise that Vercel can cut off.

const h = vi.hoisted(() => ({
  sendToInbox: vi.fn(),
  after: vi.fn(),
  notifyMerchantSignup: vi.fn(async () => {}),
}));

vi.mock("@/lib/env", () => ({
  env: {
    INBOX_INGEST_URL: "https://inbox.example.test/api/ingest",
    INBOX_SOURCE_SLUG: "shop-witus",
    INBOX_INGEST_SECRET: "x".repeat(32),
  },
  hasInbox: true,
}));
vi.mock("@/lib/inbox-sender", () => ({ sendToInbox: h.sendToInbox }));
vi.mock("next/server", () => ({ after: h.after }));

// The Inbox's schema, copied from witus-inbox app/api/ingest/route.ts (origin/main 2026-12-09).
const InboxIngest = z.object({
  form_type: z.string().min(1).max(120),
  submitter_email: z.string().email().max(255).optional(),
  submitter_name: z.string().min(1).max(255).optional(),
  priority: z.enum(["normal", "high"]).default("normal"),
  payload: z.record(z.string(), z.unknown()),
});

// Better Auth's magic-link plugin checks the address with z.email() and no length cap, so a
// 272-character address can create an account; the Inbox caps submitter_email at 255.
const LONG_EMAIL = `${"a".repeat(260)}@example.com`;

describe("toInboxContract", () => {
  it("leaves out a blank name and a refusable email, and caps lengths", async () => {
    const { toInboxContract } = await import("@/lib/inbox-contract");
    expect(z.email().safeParse(LONG_EMAIL).success).toBe(true);

    for (const blank of ["", "   "]) {
      const shaped = toInboxContract({ form_type: "x", submitter_name: blank, payload: {} });
      expect("submitter_name" in shaped).toBe(false);
    }
    for (const bad of [LONG_EMAIL, "sam@example.c", "first&last@example.com", "  "]) {
      const shaped = toInboxContract({ form_type: "x", submitter_email: bad, payload: {} });
      expect("submitter_email" in shaped).toBe(false);
      expect(InboxIngest.safeParse(shaped).success).toBe(true);
    }
    const long = toInboxContract({ form_type: "x", submitter_name: "n".repeat(300), payload: {} });
    expect(long.submitter_name).toHaveLength(255);
    expect(toInboxContract({ form_type: "x", submitter_email: " a@b.co ", payload: {} }).submitter_email).toBe(
      "a@b.co",
    );
  });
});

describe("ecosystem events", () => {
  beforeEach(() => h.sendToInbox.mockReset());
  afterEach(() => vi.restoreAllMocks());

  it("shapes the signup event: an address the Inbox would refuse is left out, not sent", async () => {
    h.sendToInbox.mockResolvedValue({ ok: true, status: 200, id: "sub_1" });
    const { notifyMerchantSignup } = await import("@/lib/ecosystem-events");

    await notifyMerchantSignup({ email: LONG_EMAIL, shopId: "shop_1", shopSlug: "sam-abc123" });

    const sent = h.sendToInbox.mock.calls[0]?.[0]?.submission;
    expect("submitter_email" in sent).toBe(false);
    expect(InboxIngest.safeParse(sent).success).toBe(true);
    expect(sent.payload).toEqual({ shop_id: "shop_1", shop_slug: "sam-abc123" });
  });

  it("keeps a good address", async () => {
    h.sendToInbox.mockResolvedValue({ ok: true, status: 200, id: "sub_1" });
    const { notifyMerchantSignup } = await import("@/lib/ecosystem-events");
    await notifyMerchantSignup({ email: "sam@example.com", shopId: "shop_1", shopSlug: "s" });
    expect(h.sendToInbox.mock.calls[0]?.[0]?.submission.submitter_email).toBe("sam@example.com");
  });

  it("logs a refusal with form_type and status only", async () => {
    h.sendToInbox.mockResolvedValue({ ok: false, status: 400, detail: '{"ok":false}' });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { notifyMerchantSignup } = await import("@/lib/ecosystem-events");

    await notifyMerchantSignup({ email: "sam@example.com", shopId: "shop_1", shopSlug: "s" });

    const logged = JSON.stringify(warn.mock.calls);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(logged).toContain("shop-witus-signup");
    expect(logged).toContain("400");
    expect(logged).not.toContain("sam@example.com");
  });
});

describe("afterResponse", () => {
  beforeEach(() => h.after.mockReset());

  it("hands the task to after() inside a request", async () => {
    const { afterResponse } = await import("@/lib/after-response");
    const task = vi.fn(async () => {});
    await afterResponse(task);
    expect(h.after).toHaveBeenCalledWith(task);
    expect(task).not.toHaveBeenCalled();
  });

  it("runs the task now when there is no request scope", async () => {
    h.after.mockImplementationOnce(() => {
      throw new Error("`after` was called outside a request scope.");
    });
    const { afterResponse } = await import("@/lib/after-response");
    const task = vi.fn(async () => {});
    await afterResponse(task);
    expect(task).toHaveBeenCalledTimes(1);
  });
});

describe("createShopForNewUser", () => {
  beforeEach(() => {
    vi.resetModules();
    h.after.mockReset();
    h.notifyMerchantSignup.mockClear();
  });

  it("registers the signup event with after() instead of a floating promise", async () => {
    vi.doMock("@/lib/ecosystem-events", () => ({ notifyMerchantSignup: h.notifyMerchantSignup }));
    vi.doMock("drizzle-orm", async (importOriginal) => ({
      ...(await importOriginal<typeof import("drizzle-orm")>()),
      eq: () => ({}),
    }));
    vi.doMock("@/db/client", () => {
      const values = () =>
        Object.assign(Promise.resolve(undefined), { returning: async () => [{ id: "shop_1" }] });
      return {
        db: {
          select: () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) }),
          insert: () => ({ values }),
        },
        schema: { shopUserRoles: { shopId: "shop_id", userId: "user_id" }, shops: { id: "id" } },
      };
    });
    const { createShopForNewUser } = await import("@/lib/shop-bootstrap");

    await createShopForNewUser("user_1", "sam@example.com");

    // Not fired inline: the old code called it directly with `void` and never used after().
    expect(h.notifyMerchantSignup).not.toHaveBeenCalled();
    expect(h.after).toHaveBeenCalledTimes(1);

    const task = h.after.mock.calls[0]?.[0] as () => Promise<void>;
    await task();
    expect(h.notifyMerchantSignup).toHaveBeenCalledWith(
      expect.objectContaining({ email: "sam@example.com", shopId: "shop_1" }),
    );
  });
});
